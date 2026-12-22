/**
 * Regression coverage: wallet-login challenges are bound to the configured
 * origin and network (#1733). A signature for another deployment context must
 * not authenticate here, and the wallet prompt must carry the full context.
 */
const { createHash } = require('crypto');
const { Keypair } = require('@stellar/stellar-sdk');

const mockStore = new Map();

jest.mock('../../src/config/redis', () => ({
  client: {
    setEx: jest.fn(async (key, _ttl, value) => {
      mockStore.set(key, value);
      return 'OK';
    }),
    get: jest.fn(async (key) => mockStore.get(key) ?? null),
    getDel: jest.fn(async (key) => {
      const value = mockStore.get(key) ?? null;
      mockStore.delete(key);
      return value;
    }),
  },
  connectPromise: Promise.resolve(),
}));

const {
  authService,
  ChallengeContextError,
  InvalidSignatureError,
} = require('../../src/services/auth.service');

function signChallenge(keypair, challenge) {
  const hash = createHash('sha256')
    .update(`Stellar Signed Message:\n${challenge}`, 'utf8')
    .digest();
  return keypair.sign(hash).toString('base64');
}

describe('wallet login binds signed challenges to origin and network (#1733)', () => {
  const ORIGINAL_ENV = { ...process.env };

  beforeEach(() => {
    mockStore.clear();
    process.env.AUTH_CHALLENGE_ORIGIN = 'https://play.example';
    process.env.AUTH_CHALLENGE_NETWORK = 'testnet';
    process.env.STELLAR_NETWORK = 'testnet';
  });

  afterEach(() => {
    process.env = { ...ORIGINAL_ENV };
  });

  test('the signed challenge displays origin, network, address, issue and expiry', async () => {
    const keypair = Keypair.random();
    const address = keypair.publicKey();
    const now = 1_700_000_000_000;

    const challenge = await authService.createChallenge(address, now);

    expect(challenge).toContain('Sign in to StellarCade');
    expect(challenge).toContain('Origin: https://play.example');
    expect(challenge).toContain('Network: testnet');
    expect(challenge).toContain(`Address: ${address}`);
    expect(challenge).toContain(`Issued: ${new Date(now).toISOString()}`);
    expect(challenge).toContain(`Expires: ${new Date(now + 5 * 60 * 1000).toISOString()}`);
    expect(challenge).toMatch(/Nonce: [0-9a-f]{32}/);
  });

  test('the intended deployment login still works', async () => {
    const keypair = Keypair.random();
    const address = keypair.publicKey();

    const challenge = await authService.createChallenge(address);
    const signature = signChallenge(keypair, challenge);

    await expect(authService.verifySignature(address, signature)).resolves.toBeUndefined();
  });

  test('a signature bound to a different origin cannot authenticate', async () => {
    const keypair = Keypair.random();
    const address = keypair.publicKey();

    process.env.AUTH_CHALLENGE_ORIGIN = 'https://evil.example';
    const foreignChallenge = await authService.createChallenge(address);
    const foreignSignature = signChallenge(keypair, foreignChallenge);

    process.env.AUTH_CHALLENGE_ORIGIN = 'https://play.example';
    await expect(
      authService.verifySignature(address, foreignSignature)
    ).rejects.toThrow(ChallengeContextError);
  });

  test('a signature bound to a different network cannot authenticate', async () => {
    const keypair = Keypair.random();
    const address = keypair.publicKey();

    process.env.AUTH_CHALLENGE_NETWORK = 'public';
    const foreignChallenge = await authService.createChallenge(address);
    const foreignSignature = signChallenge(keypair, foreignChallenge);

    process.env.AUTH_CHALLENGE_NETWORK = 'testnet';
    await expect(
      authService.verifySignature(address, foreignSignature)
    ).rejects.toThrow(ChallengeContextError);
  });

  test('a signature for a different address cannot authenticate', async () => {
    const signer = Keypair.random();
    const claimed = Keypair.random().publicKey();

    // Craft a record whose signed payload names the signer, not the claim.
    const challenge = await authService.createChallenge(claimed);
    // Signing as the claimed address is required; a foreign key fails verify.
    const signature = signChallenge(signer, challenge);

    await expect(authService.verifySignature(claimed, signature)).rejects.toThrow(
      InvalidSignatureError
    );
  });

  test('a stored challenge whose address field does not match the claim is rejected', async () => {
    const keypair = Keypair.random();
    const claimed = keypair.publicKey();
    const other = Keypair.random().publicKey();

    const challenge = await authService.createChallenge(claimed);
    const raw = JSON.parse(mockStore.get(`auth:login-challenge:${claimed}`));
    raw.address = other;
    mockStore.set(`auth:login-challenge:${claimed}`, JSON.stringify(raw));

    const signature = signChallenge(keypair, challenge);
    await expect(authService.verifySignature(claimed, signature)).rejects.toThrow(
      ChallengeContextError
    );
  });

  test('a legacy challenge without deployment context is rejected', async () => {
    const keypair = Keypair.random();
    const address = keypair.publicKey();

    const legacyChallenge = `Sign in to StellarCade\n\nNonce: ${'ab'.repeat(16)}`;
    mockStore.set(
      `auth:login-challenge:${address}`,
      JSON.stringify({
        challenge: legacyChallenge,
        expiresAt: Date.now() + 60_000,
      })
    );
    const signature = signChallenge(keypair, legacyChallenge);

    await expect(authService.verifySignature(address, signature)).rejects.toThrow(
      ChallengeContextError
    );
  });
});

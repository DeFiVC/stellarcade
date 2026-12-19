/**
 * Regression coverage: wallet login must preserve a valid challenge after an
 * invalid signature attempt (#1732). Consuming the shared challenge before
 * verification let any bystander interrupt the real owner's login. These
 * tests exercise the real authService boundary with a Redis-shaped store.
 */
const { createHash } = require('crypto');
const { Keypair } = require('@stellar/stellar-sdk');

const mockStore = new Map();
/** Optional hook invoked after GET returns, before getDel — used to race a replacement. */
let mockAfterGet = null;

jest.mock('../../src/config/redis', () => ({
  client: {
    setEx: jest.fn(async (key, _ttl, value) => {
      mockStore.set(key, value);
      return 'OK';
    }),
    get: jest.fn(async (key) => {
      const value = mockStore.get(key) ?? null;
      if (mockAfterGet) {
        const hook = mockAfterGet;
        mockAfterGet = null;
        await hook(key);
      }
      return value;
    }),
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
  ChallengeNotFoundError,
  InvalidSignatureError,
} = require('../../src/services/auth.service');

function signChallenge(keypair, challenge) {
  const hash = createHash('sha256')
    .update(`Stellar Signed Message:\n${challenge}`, 'utf8')
    .digest();
  return keypair.sign(hash).toString('base64');
}

describe('wallet login preserves valid challenges after an invalid signature (#1732)', () => {
  beforeEach(() => {
    mockStore.clear();
    mockAfterGet = null;
  });

  test('an invalid signature leaves the legitimate challenge usable', async () => {
    const keypair = Keypair.random();
    const address = keypair.publicKey();

    const challenge = await authService.createChallenge(address);
    const goodSignature = signChallenge(keypair, challenge);

    // Bystander submits garbage against the shared challenge.
    await expect(authService.verifySignature(address, 'bm90LWEtc2ln')).rejects.toThrow(
      InvalidSignatureError
    );

    // The owner can still complete login with the same challenge.
    await expect(
      authService.verifySignature(address, goodSignature)
    ).resolves.toBeUndefined();
  });

  test('a second invalid signature still does not consume the pending challenge', async () => {
    const keypair = Keypair.random();
    const address = keypair.publicKey();

    const challenge = await authService.createChallenge(address);
    const goodSignature = signChallenge(keypair, challenge);

    await expect(authService.verifySignature(address, 'Ym9ndXM=')).rejects.toThrow(
      InvalidSignatureError
    );
    await expect(authService.verifySignature(address, 'Ym9ndXM=')).rejects.toThrow(
      InvalidSignatureError
    );
    await expect(
      authService.verifySignature(address, goodSignature)
    ).resolves.toBeUndefined();
  });

  test('two valid concurrent verifications yield one success', async () => {
    const keypair = Keypair.random();
    const address = keypair.publicKey();

    const challenge = await authService.createChallenge(address);
    const signature = signChallenge(keypair, challenge);

    const [first, second] = await Promise.allSettled([
      authService.verifySignature(address, signature),
      authService.verifySignature(address, signature),
    ]);

    const outcomes = [first, second].map((r) => r.status);
    expect(outcomes.filter((s) => s === 'fulfilled')).toHaveLength(1);
    expect(outcomes.filter((s) => s === 'rejected')).toHaveLength(1);

    const rejected = [first, second].find((r) => r.status === 'rejected');
    expect(rejected.reason).toBeInstanceOf(ChallengeNotFoundError);
  });

  test('a challenge replaced during verification survives the older verifier', async () => {
    const keypair = Keypair.random();
    const address = keypair.publicKey();

    const originalChallenge = await authService.createChallenge(address);
    const originalSignature = signChallenge(keypair, originalChallenge);

    // After the verifier fetches the original record, a replacement lands.
    mockAfterGet = async (key) => {
      await authService.createChallenge(address);
      expect(mockStore.has(key)).toBe(true);
    };

    await expect(
      authService.verifySignature(address, originalSignature)
    ).rejects.toThrow(ChallengeNotFoundError);

    // The replacement challenge must still be pending (not deleted).
    const raw = mockStore.get(`auth:login-challenge:${address}`);
    expect(raw).toBeTruthy();
    const replacement = JSON.parse(raw);
    expect(replacement.challenge).not.toEqual(originalChallenge);

    // And the owner can sign the replacement.
    const replacementSignature = signChallenge(keypair, replacement.challenge);
    await expect(
      authService.verifySignature(address, replacementSignature)
    ).resolves.toBeUndefined();
  });

  test('successful verification still consumes the challenge exactly once', async () => {
    const keypair = Keypair.random();
    const address = keypair.publicKey();

    const challenge = await authService.createChallenge(address);
    const signature = signChallenge(keypair, challenge);

    await expect(authService.verifySignature(address, signature)).resolves.toBeUndefined();
    await expect(authService.verifySignature(address, signature)).rejects.toThrow(
      ChallengeNotFoundError
    );
  });
});

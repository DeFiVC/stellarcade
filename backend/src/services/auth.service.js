/**
 * Wallet-signature login. Proves control of a Stellar address without ever
 * seeing a secret key: the client signs a server-issued challenge with its
 * wallet, the server verifies that signature against the claimed address,
 * then issues a JWT. Challenges live in Redis so every backend instance
 * sees the same pending logins and a challenge can be consumed exactly once.
 */
const { randomBytes, createHash } = require('crypto');
const jwt = require('jsonwebtoken');
const { Keypair } = require('@stellar/stellar-sdk');
const { client } = require('../config/redis');

const CHALLENGE_TTL_MS = 5 * 60 * 1000;
const CHALLENGE_TTL_SECONDS = Math.ceil(CHALLENGE_TTL_MS / 1000);
const CHALLENGE_KEY_PREFIX = 'auth:login-challenge:';
const JWT_EXPIRES_IN = '7d';
const DEFAULT_JWT_ISSUER = 'stellarcade';
const DEFAULT_JWT_AUDIENCE = 'stellarcade-api';
const DEFAULT_CHALLENGE_ORIGIN = 'http://localhost:3000';
const DEFAULT_CHALLENGE_NETWORK = 'testnet';

class ChallengeNotFoundError extends Error {
  constructor() {
    super('No pending login challenge for this address. Request a new one.');
    this.name = 'ChallengeNotFoundError';
    this.statusCode = 400;
    this.code = 'CHALLENGE_NOT_FOUND';
  }
}

class ChallengeExpiredError extends Error {
  constructor() {
    super('Login challenge expired. Request a new one.');
    this.name = 'ChallengeExpiredError';
    this.statusCode = 400;
    this.code = 'CHALLENGE_EXPIRED';
  }
}

class ChallengeContextError extends Error {
  constructor() {
    super(
      'Login challenge does not match this deployment (origin, network, or address). Request a new one.'
    );
    this.name = 'ChallengeContextError';
    this.statusCode = 400;
    this.code = 'CHALLENGE_CONTEXT_MISMATCH';
  }
}

class InvalidAddressError extends Error {
  constructor() {
    super('A valid Stellar public key (G...) is required.');
    this.name = 'InvalidAddressError';
    this.statusCode = 400;
    this.code = 'INVALID_ADDRESS';
  }
}

class InvalidSignatureError extends Error {
  constructor() {
    super('Signature does not verify against the given address.');
    this.name = 'InvalidSignatureError';
    this.statusCode = 401;
    this.code = 'INVALID_SIGNATURE';
  }
}

class AuthNotConfiguredError extends Error {
  constructor() {
    super('Login is not available: JWT_SECRET is not configured.');
    this.name = 'AuthNotConfiguredError';
    this.statusCode = 503;
    this.code = 'AUTH_NOT_CONFIGURED';
  }
}

/**
 * Wallets (Freighter et al.) that implement signMessage don't sign raw
 * bytes, they sign sha256("Stellar Signed Message:\n" + message), the
 * same convention as SEP-53 and Ethereum's personal_sign.
 */
function stellarSignedMessageHash(message) {
  return createHash('sha256').update(`Stellar Signed Message:\n${message}`, 'utf8').digest();
}

function assertValidAddress(address) {
  if (typeof address !== 'string') {
    throw new InvalidAddressError();
  }
  try {
    Keypair.fromPublicKey(address);
  } catch {
    throw new InvalidAddressError();
  }
}

function challengeKey(address) {
  return `${CHALLENGE_KEY_PREFIX}${address}`;
}

function getJwtIssuer() {
  return process.env.JWT_ISSUER || DEFAULT_JWT_ISSUER;
}

function getJwtAudience() {
  return process.env.JWT_AUDIENCE || DEFAULT_JWT_AUDIENCE;
}

/** Canonical origin the signed challenge is bound to. */
function getChallengeOrigin() {
  const configured = process.env.AUTH_CHALLENGE_ORIGIN;
  if (configured) {
    return configured.replace(/\/$/, '');
  }
  const cors = process.env.CORS_ORIGINS;
  if (cors) {
    const first = cors.split(',')[0].trim();
    if (first) {
      return first.replace(/\/$/, '');
    }
  }
  return DEFAULT_CHALLENGE_ORIGIN;
}

/** Network identity the signed challenge is bound to. */
function getChallengeNetwork() {
  return (
    process.env.AUTH_CHALLENGE_NETWORK || process.env.STELLAR_NETWORK || DEFAULT_CHALLENGE_NETWORK
  );
}

/**
 * Domain-separated challenge text. Every field the wallet is asked to
 * authorize is visible in the prompt, and verification re-checks the same
 * fields against this deployment.
 */
function buildChallengeMessage({ address, origin, network, issuedAt, expiresAt, nonce }) {
  return [
    'Sign in to StellarCade',
    '',
    `Origin: ${origin}`,
    `Network: ${network}`,
    `Address: ${address}`,
    `Issued: ${new Date(issuedAt).toISOString()}`,
    `Expires: ${new Date(expiresAt).toISOString()}`,
    '',
    `Nonce: ${nonce}`,
  ].join('\n');
}

function parseChallengeRecord(raw) {
  let record;
  try {
    record = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!record || typeof record.challenge !== 'string') {
    return null;
  }
  return record;
}

function assertChallengeContext(record, address) {
  const expectedOrigin = getChallengeOrigin();
  const expectedNetwork = getChallengeNetwork();
  if (
    record.origin !== expectedOrigin ||
    record.network !== expectedNetwork ||
    record.address !== address
  ) {
    throw new ChallengeContextError();
  }
}

const authService = {
  /** Store a short-lived challenge in the shared Redis instance. */
  async createChallenge(address, now = Date.now()) {
    assertValidAddress(address);

    const origin = getChallengeOrigin();
    const network = getChallengeNetwork();
    const issuedAt = now;
    const expiresAt = now + CHALLENGE_TTL_MS;
    const nonce = randomBytes(16).toString('hex');
    const challenge = buildChallengeMessage({
      address,
      origin,
      network,
      issuedAt,
      expiresAt,
      nonce,
    });
    const record = {
      id: randomBytes(16).toString('hex'),
      challenge,
      address,
      origin,
      network,
      issuedAt,
      expiresAt,
      nonce,
    };
    await client.setEx(challengeKey(address), CHALLENGE_TTL_SECONDS, JSON.stringify(record));
    return challenge;
  },

  /**
   * Verify the signature against the fetched challenge, then atomically
   * consume that exact challenge only after successful verification. An
   * invalid signature leaves the pending challenge usable, and a challenge
   * replaced mid-verification is never deleted by the older verifier.
   * Two concurrent valid verifications of the same record yield one success.
   *
   * Throws on any failure; callers let that propagate to error middleware.
   */
  async verifySignature(address, signatureBase64, now = Date.now()) {
    assertValidAddress(address);

    if (typeof signatureBase64 !== 'string' || signatureBase64.length === 0) {
      throw new InvalidSignatureError();
    }

    const key = challengeKey(address);
    const raw = await client.get(key);
    if (!raw) {
      throw new ChallengeNotFoundError();
    }

    const record = parseChallengeRecord(raw);
    if (!record) {
      throw new ChallengeNotFoundError();
    }
    if (now >= record.expiresAt) {
      throw new ChallengeExpiredError();
    }
    assertChallengeContext(record, address);

    let valid = false;
    try {
      const keypair = Keypair.fromPublicKey(address);
      const signature = Buffer.from(signatureBase64, 'base64');
      valid = keypair.verify(stellarSignedMessageHash(record.challenge), signature);
    } catch {
      valid = false;
    }

    if (!valid) {
      throw new InvalidSignatureError();
    }

    const consumedRaw = await client.getDel(key);
    if (!consumedRaw) {
      // Another verifier already consumed this exact challenge.
      throw new ChallengeNotFoundError();
    }

    const consumed = parseChallengeRecord(consumedRaw);
    if (!consumed || consumed.id !== record.id) {
      // A replacement challenge was written after we fetched the verified
      // record. Put it back; the verifier of the older record must not
      // delete the replacement.
      const remainingMs =
        consumed && typeof consumed.expiresAt === 'number' ? consumed.expiresAt - now : CHALLENGE_TTL_MS;
      const remainingSeconds = Math.max(1, Math.ceil(remainingMs / 1000));
      await client.setEx(key, remainingSeconds, consumedRaw);
      throw new ChallengeNotFoundError();
    }
  },

  /**
   * @param {{ id: number, wallet_address: string }} user
   * @returns {string} a signed HS256 JWT
   */
  issueToken(user) {
    if (!process.env.JWT_SECRET) {
      throw new AuthNotConfiguredError();
    }

    return jwt.sign(
      { id: user.id, walletAddress: user.wallet_address, address: user.wallet_address },
      process.env.JWT_SECRET,
      {
        algorithm: 'HS256',
        expiresIn: JWT_EXPIRES_IN,
        issuer: getJwtIssuer(),
        audience: getJwtAudience(),
      }
    );
  },
};

module.exports = {
  authService,
  ChallengeNotFoundError,
  ChallengeExpiredError,
  ChallengeContextError,
  InvalidAddressError,
  InvalidSignatureError,
  AuthNotConfiguredError,
  getJwtIssuer,
  getJwtAudience,
  getChallengeOrigin,
  getChallengeNetwork,
};

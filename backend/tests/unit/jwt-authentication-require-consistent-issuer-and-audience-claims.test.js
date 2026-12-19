/**
 * Regression coverage: JWT authentication requires consistent issuer and
 * audience claims (#1734). Mandatory and optional auth must agree, and
 * identity claims are type-checked before req.user is attached.
 */
const jwt = require('jsonwebtoken');
const { Keypair } = require('@stellar/stellar-sdk');

const mockLogger = { error: jest.fn(), info: jest.fn(), warn: jest.fn(), debug: jest.fn() };
jest.mock('../../src/utils/logger', () => mockLogger);

const authMiddleware = require('../../src/middleware/auth.middleware');
const { optionalAuth, isValidIdentityClaim } = authMiddleware;
const { authService } = require('../../src/services/auth.service');

const SECRET = 'test-secret';
const ISSUER = 'stellarcade';
const AUDIENCE = 'stellarcade-api';

const makeRes = () => {
  const res = {
    statusCode: null,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
  };
  return res;
};

const runMandatory = (authorization) => {
  const req = { headers: authorization ? { authorization } : {}, ip: '127.0.0.1' };
  const res = makeRes();
  let nextCalled = false;
  authMiddleware(req, res, () => {
    nextCalled = true;
  });
  return { req, res, nextCalled };
};

const runOptional = (authorization) => {
  const req = { headers: authorization ? { authorization } : {}, ip: '127.0.0.1' };
  const res = makeRes();
  let nextCalled = false;
  optionalAuth(req, res, () => {
    nextCalled = true;
  });
  return { req, res, nextCalled };
};

const sign = (payload, options = {}) =>
  jwt.sign(payload, SECRET, {
    algorithm: 'HS256',
    expiresIn: '1h',
    issuer: ISSUER,
    audience: AUDIENCE,
    ...options,
  });

describe('JWT authentication requires consistent issuer and audience (#1734)', () => {
  const ORIGINAL_ENV = { ...process.env };

  beforeEach(() => {
    jest.clearAllMocks();
    process.env.JWT_SECRET = SECRET;
    process.env.JWT_ISSUER = ISSUER;
    process.env.JWT_AUDIENCE = AUDIENCE;
  });

  afterEach(() => {
    process.env = { ...ORIGINAL_ENV };
  });

  test('intended claims authenticate correctly (mandatory and optional agree)', () => {
    const user = { id: 7, wallet_address: Keypair.random().publicKey() };
    process.env.JWT_SECRET = SECRET;
    const token = authService.issueToken(user);

    const mandatory = runMandatory(`Bearer ${token}`);
    expect(mandatory.nextCalled).toBe(true);
    expect(mandatory.req.user).toEqual(
      expect.objectContaining({ id: 7, walletAddress: user.wallet_address })
    );
    expect(mandatory.req.user.iss).toBe(ISSUER);
    expect(mandatory.req.user.aud).toBe(AUDIENCE);

    const optional = runOptional(`Bearer ${token}`);
    expect(optional.nextCalled).toBe(true);
    expect(optional.req.user).toEqual(
      expect.objectContaining({ id: 7, walletAddress: user.wallet_address })
    );
  });

  test('wrong issuer is rejected by mandatory and optional auth', () => {
    const token = sign(
      { id: 1, walletAddress: 'GALICE', address: 'GALICE' },
      { issuer: 'someone-else' }
    );

    const mandatory = runMandatory(`Bearer ${token}`);
    expect(mandatory.nextCalled).toBe(false);
    expect(mandatory.res.statusCode).toBe(401);
    expect(mandatory.res.body.code).toBe('AUTH_TOKEN_INVALID');

    const optional = runOptional(`Bearer ${token}`);
    expect(optional.nextCalled).toBe(true);
    expect(optional.req.user).toBeNull();
  });

  test('wrong audience is rejected by mandatory and optional auth', () => {
    const token = sign(
      { id: 1, walletAddress: 'GALICE', address: 'GALICE' },
      { audience: 'other-api' }
    );

    const mandatory = runMandatory(`Bearer ${token}`);
    expect(mandatory.nextCalled).toBe(false);
    expect(mandatory.res.statusCode).toBe(401);

    const optional = runOptional(`Bearer ${token}`);
    expect(optional.nextCalled).toBe(true);
    expect(optional.req.user).toBeNull();
  });

  test('missing identity claims are rejected', () => {
    const token = sign({});

    const mandatory = runMandatory(`Bearer ${token}`);
    expect(mandatory.nextCalled).toBe(false);
    expect(mandatory.res.statusCode).toBe(401);

    const optional = runOptional(`Bearer ${token}`);
    expect(optional.nextCalled).toBe(true);
    expect(optional.req.user).toBeNull();
  });

  test('malformed identity claim types are rejected', () => {
    const badId = sign({ id: { nested: true }, walletAddress: 'GALICE' });
    const badWallet = sign({ id: 1, walletAddress: 42 });

    for (const token of [badId, badWallet]) {
      const mandatory = runMandatory(`Bearer ${token}`);
      expect(mandatory.nextCalled).toBe(false);
      expect(mandatory.res.statusCode).toBe(401);

      const optional = runOptional(`Bearer ${token}`);
      expect(optional.nextCalled).toBe(true);
      expect(optional.req.user).toBeNull();
    }
  });

  test('tokens without issuer/audience (pre-policy sessions) are rejected', () => {
    const legacy = jwt.sign(
      { id: 3, walletAddress: 'GALICE', address: 'GALICE' },
      SECRET,
      { algorithm: 'HS256', expiresIn: '7d' }
    );

    const mandatory = runMandatory(`Bearer ${legacy}`);
    expect(mandatory.nextCalled).toBe(false);
    expect(mandatory.res.statusCode).toBe(401);
  });

  test('isValidIdentityClaim accepts issued identity and rejects gaps', () => {
    expect(isValidIdentityClaim({ id: 1, walletAddress: 'G' })).toBe(true);
    expect(isValidIdentityClaim({ id: 'abc', address: 'G' })).toBe(true);
    expect(isValidIdentityClaim({ id: 1 })).toBe(false);
    expect(isValidIdentityClaim({ walletAddress: 'G' })).toBe(false);
    expect(isValidIdentityClaim(null)).toBe(false);
  });
});

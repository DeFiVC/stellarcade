/**
 * Regression coverage: backend readiness exposes worker progress separately
 * from dependency connectivity (#1735). Reachable DB/RPC with a stale enabled
 * worker must not report ready; disabled workers, first startup, failed
 * cycles and recovery have deterministic statuses.
 */
const mockLogger = { error: jest.fn(), info: jest.fn(), warn: jest.fn(), debug: jest.fn() };
jest.mock('../../src/utils/logger', () => mockLogger);

const healthService = require('../../src/services/health.service');

const healthyDependencies = () => ({
  status: 'healthy',
  timestamp: new Date().toISOString(),
  dependencies: {
    db: { status: 'healthy', latency_ms: 1, timeout_ms: 5000, timed_out: false },
    redis: { status: 'healthy', latency_ms: 1, timeout_ms: 5000, timed_out: false },
    stellar: { status: 'healthy', latency_ms: 1, timeout_ms: 5000, timed_out: false },
  },
  soroban: { status: 'healthy', latency_ms: 1 },
  contracts: {},
});

describe('backend readiness exposes worker progress separately (#1735)', () => {
  const ORIGINAL_ENV = { ...process.env };

  beforeEach(() => {
    healthService.resetWorkerProgress('oracle');
    healthService.resetWorkerProgress('indexer');
    process.env.ORACLE_ENABLED = 'true';
    process.env.INDEXER_ENABLED = 'true';
    process.env.WORKER_READINESS_STALENESS_MS = '60000';
  });

  afterEach(() => {
    process.env = { ...ORIGINAL_ENV };
  });

  test('healthy DB/RPC plus a stale enabled worker is not ready', async () => {
    const now = Date.now();
    const staleAt = now - 10 * 60 * 1000;

    healthService.recordWorkerCycleSuccess('oracle', staleAt);
    healthService.recordWorkerCycleSuccess('indexer', staleAt);

    const result = await healthService.readinessCheck({
      dependencies: healthyDependencies(),
      now,
      stalenessMs: 60_000,
    });

    expect(result.ready).toBe(false);
    expect(result.status).toBe('not_ready');
    expect(result.workers.oracle.status).toBe('stale');
    expect(result.workers.indexer.status).toBe('stale');
    // Dependency connectivity is reported separately and stays healthy.
    expect(result.dependencies.db.status).toBe('healthy');
  });

  test('healthy dependencies plus fresh worker cycles report ready', async () => {
    const now = Date.now();
    healthService.recordWorkerCycleSuccess('oracle', now - 1000);
    healthService.recordWorkerCycleSuccess('indexer', now - 1000);

    const result = await healthService.readinessCheck({
      dependencies: healthyDependencies(),
      now,
      stalenessMs: 60_000,
    });

    expect(result.ready).toBe(true);
    expect(result.status).toBe('ready');
    expect(result.workers.oracle.status).toBe('ok');
    expect(result.workers.indexer.status).toBe('ok');
  });

  test('disabled workers do not block readiness and are marked disabled', async () => {
    process.env.ORACLE_ENABLED = 'false';
    process.env.INDEXER_ENABLED = 'false';

    const result = await healthService.readinessCheck({
      dependencies: healthyDependencies(),
      now: Date.now(),
      stalenessMs: 60_000,
    });

    expect(result.ready).toBe(true);
    expect(result.workers.oracle).toMatchObject({ enabled: false, status: 'disabled', ready: true });
    expect(result.workers.indexer).toMatchObject({ enabled: false, status: 'disabled', ready: true });
  });

  test('first startup of an enabled worker has a deterministic pending status', async () => {
    const result = await healthService.readinessCheck({
      dependencies: healthyDependencies(),
      now: Date.now(),
      stalenessMs: 60_000,
    });

    expect(result.ready).toBe(false);
    expect(result.workers.oracle.status).toBe('pending');
    expect(result.workers.indexer.status).toBe('pending');
  });

  test('a failed cycle is visible and recovery returns the worker to ok', async () => {
    const now = Date.now();

    healthService.recordWorkerCycleAttempt('oracle', now - 5000);
    healthService.recordWorkerCycleFailure('oracle', new Error('rpc timeout'), now - 5000);

    const failing = await healthService.readinessCheck({
      dependencies: healthyDependencies(),
      now,
      stalenessMs: 60_000,
    });
    expect(failing.workers.oracle.consecutiveFailures).toBe(1);
    expect(failing.workers.oracle.lastFailureAt).toBeTruthy();
    expect(failing.ready).toBe(false);

    healthService.recordWorkerCycleSuccess('oracle', now);
    healthService.recordWorkerCycleSuccess('indexer', now);

    const recovered = await healthService.readinessCheck({
      dependencies: healthyDependencies(),
      now,
      stalenessMs: 60_000,
    });
    expect(recovered.workers.oracle.status).toBe('ok');
    expect(recovered.workers.oracle.consecutiveFailures).toBe(0);
    expect(recovered.workers.oracle.lastFailureAt).toBeNull();
    expect(recovered.ready).toBe(true);
  });

  test('readiness never exposes seed material or credentials', async () => {
    healthService.recordWorkerCycleFailure(
      'oracle',
      new Error('seed=deadbeef secret=SSECRET'),
      Date.now()
    );
    healthService.recordWorkerCycleSuccess('indexer', Date.now());

    const result = await healthService.readinessCheck({
      dependencies: healthyDependencies(),
      now: Date.now(),
    });

    const serialized = JSON.stringify(result);
    expect(serialized).not.toMatch(/ORACLE_SECRET_KEY|SSECRET|deadbeef|secret/i);
    // Timestamps and counts only — no error text or secret-bearing fields.
    expect(Object.keys(result.workers.oracle).sort()).toEqual(
      [
        'consecutiveFailures',
        'enabled',
        'lastAttemptedAt',
        'lastFailureAt',
        'lastSuccessAt',
        'ready',
        'stale',
        'stalenessMs',
        'status',
      ].sort()
    );
  });
});

/**
 * Unit tests for jest globalSetup safety guards (#3476, #4335).
 *
 * The globalSetup runs BEFORE any test suite, so its own behaviour can't be
 * observed from inside a test. These tests exercise the module as a plain
 * async function — the same entry point jest uses — while mocking mongoose
 * and config to avoid touching a real database.
 *
 * globalSetup has two sequential phases:
 *  Phase 1: connect → dropDatabase → disconnect (DB drop)
 *  Phase 2: connect → loadModels → migrations.run → disconnect (migrations pre-run)
 * Phase 2 uses an explicit guard — tests that mock config without
 * `files.mongooseModels` skip the migrations phase (with a console.warn).
 */
import { jest, describe, test, expect, beforeEach, afterEach } from '@jest/globals';

const connect = jest.fn(async () => {});
const dropDatabase = jest.fn(async () => {});
const disconnect = jest.fn(async () => {});

jest.unstable_mockModule('mongoose', () => ({
  default: {
    connect,
    disconnect,
    connection: { dropDatabase },
  },
}));

describe('scripts/jest.globalSetup safety guards', () => {
  const originalNodeEnv = process.env.NODE_ENV;
  const originalRunPid = process.env.DEVKIT_TEST_RUN_PID;
  let warnSpy;

  beforeEach(() => {
    connect.mockClear();
    dropDatabase.mockClear();
    disconnect.mockClear();
    warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    warnSpy.mockRestore();
    // Restore the original NODE_ENV — `process.env` coerces values to strings,
    // so assigning `undefined` would leave the literal string "undefined". Use
    // `delete` when the variable was originally absent.
    if (originalNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = originalNodeEnv;
    if (originalRunPid === undefined) delete process.env.DEVKIT_TEST_RUN_PID;
    else process.env.DEVKIT_TEST_RUN_PID = originalRunPid;
    jest.resetModules();
  });

  test('throws (aborts the run) when NODE_ENV is a project env resolving a non-test DB', async () => {
    process.env.NODE_ENV = 'myproject';
    jest.unstable_mockModule('../../config/index.js', () => ({
      default: { db: { uri: 'mongodb://localhost:27017/MyProjectDev' } },
    }));
    const { default: globalSetup } = await import('../jest.globalSetup.js');

    await expect(globalSetup()).rejects.toThrow(
      'jest refuses to run against "MyProjectDev": the database name must contain "test"',
    );
    expect(connect).not.toHaveBeenCalled();
    expect(dropDatabase).not.toHaveBeenCalled();
  });

  test('throws when NODE_ENV=test but the resolved DB name does not contain "test"', async () => {
    process.env.NODE_ENV = 'test';
    jest.unstable_mockModule('../../config/index.js', () => ({
      default: { db: { uri: 'mongodb://localhost:27017/ProductionDb' }, files: { mongooseModels: [] } },
    }));
    const { default: globalSetup } = await import('../jest.globalSetup.js');

    await expect(globalSetup()).rejects.toThrow('"ProductionDb"');
    expect(connect).not.toHaveBeenCalled();
    expect(dropDatabase).not.toHaveBeenCalled();
  });

  test('skips the drop but lets the run go on when NODE_ENV is not "test" and the DB is a test DB', async () => {
    process.env.NODE_ENV = 'myproject';
    jest.unstable_mockModule('../../config/index.js', () => ({
      default: { db: { uri: 'mongodb://localhost:27017/MyProjectTest' } },
    }));
    const { default: globalSetup } = await import('../jest.globalSetup.js');

    await expect(globalSetup()).resolves.toBeUndefined();
    expect(connect).not.toHaveBeenCalled();
    expect(dropDatabase).not.toHaveBeenCalled();
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('NODE_ENV is "myproject"'));
  });

  test('skips the drop when NODE_ENV is undefined and the DB is a test DB', async () => {
    delete process.env.NODE_ENV;
    jest.unstable_mockModule('../../config/index.js', () => ({
      default: { db: { uri: 'mongodb://localhost:27017/NodeTest' } },
    }));
    const { default: globalSetup } = await import('../jest.globalSetup.js');

    await expect(globalSetup()).resolves.toBeUndefined();
    expect(dropDatabase).not.toHaveBeenCalled();
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('NODE_ENV is "undefined"'));
  });

  test('drops database when NODE_ENV=test and DB name contains "test" (case-insensitive)', async () => {
    process.env.NODE_ENV = 'test';
    jest.unstable_mockModule('../../config/index.js', () => ({
      default: { db: { uri: 'mongodb://localhost:27017/NodeTest' }, files: { mongooseModels: [] } },
    }));
    const { default: globalSetup } = await import('../jest.globalSetup.js');

    await globalSetup();

    // Phase 1 (drop): connect → dropDatabase → disconnect
    expect(connect).toHaveBeenCalledWith('mongodb://localhost:27017/NodeTest', undefined);
    expect(dropDatabase).toHaveBeenCalledTimes(1);
    // Phase 2 (migrations): connects again with mongooseModels: [] → no models to load,
    // migrations.run skipped, disconnect called via finally block
    // Minimum: both phases connected + disconnected at least once each
    expect(connect.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(disconnect.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  test('exports the run pid as DEVKIT_TEST_RUN_PID for the workers and globalTeardown (#4367)', async () => {
    process.env.NODE_ENV = 'test';
    delete process.env.DEVKIT_TEST_RUN_PID;
    jest.unstable_mockModule('../../config/index.js', () => ({
      default: { db: { uri: 'mongodb://localhost:27017/NodeTest' }, files: { mongooseModels: [] } },
    }));
    const { default: globalSetup } = await import('../jest.globalSetup.js');

    await globalSetup();

    expect(process.env.DEVKIT_TEST_RUN_PID).toBe(String(process.pid));
  });

  test('accepts a multi-host URI: skips the drop outside NODE_ENV=test without throwing', async () => {
    process.env.NODE_ENV = 'development';
    jest.unstable_mockModule('../../config/index.js', () => ({
      default: { db: { uri: 'mongodb://m1:27017,m2:27017/NodeTest?replicaSet=rs0' }, files: { mongooseModels: [] } },
    }));
    const { default: globalSetup } = await import('../jest.globalSetup.js');

    await expect(globalSetup()).resolves.toBeUndefined();
    expect(dropDatabase).not.toHaveBeenCalled();
  });

  test('swallows errors when MongoDB is unreachable', async () => {
    process.env.NODE_ENV = 'test';
    connect.mockRejectedValueOnce(new Error('ECONNREFUSED'));
    jest.unstable_mockModule('../../config/index.js', () => ({
      default: { db: { uri: 'mongodb://localhost:27017/NodeTest' }, files: { mongooseModels: [] } },
    }));
    const { default: globalSetup } = await import('../jest.globalSetup.js');

    await expect(globalSetup()).resolves.toBeUndefined();
    // Phase 1 connect threw → dropDatabase never reached
    expect(dropDatabase).not.toHaveBeenCalled();
    // Phase 2 still tries to connect after the Phase 1 failure (second call)
    expect(connect.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(disconnect).toHaveBeenCalledTimes(1);
  });

  test('disconnects even when dropDatabase() fails (no dangling connection)', async () => {
    process.env.NODE_ENV = 'test';
    dropDatabase.mockRejectedValueOnce(new Error('drop failed'));
    jest.unstable_mockModule('../../config/index.js', () => ({
      default: { db: { uri: 'mongodb://localhost:27017/NodeTest' }, files: { mongooseModels: [] } },
    }));
    const { default: globalSetup } = await import('../jest.globalSetup.js');

    await expect(globalSetup()).resolves.toBeUndefined();
    // Phase 1: dropDatabase failed but disconnect is always called (finally block)
    expect(dropDatabase).toHaveBeenCalledTimes(1);
    // Both phases call disconnect via finally blocks — no dangling connections
    expect(disconnect.mock.calls.length).toBeGreaterThanOrEqual(2);
  });
});

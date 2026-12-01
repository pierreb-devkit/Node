/**
 * Unit tests for jest globalTeardown (#3515, #4367).
 *
 * Mirrors the globalSetup contract: refuse to drop when NODE_ENV is not
 * "test" or when the resolved DB name does not match /test/i, swallow
 * connection errors, and always close the connection even when a drop fails.
 * Drops every `<base>_p<pid>_w<n>` database of the run, and only those.
 */
import { jest, describe, test, expect, beforeEach, afterEach } from '@jest/globals';

let serverDbs = [];
const dropDatabase = jest.fn(async () => {});
const close = jest.fn(async () => {});
const listDatabases = jest.fn(async () => ({ databases: serverDbs.map((name) => ({ name })) }));
const conn = {
  client: {
    db: (name) => ({ admin: () => ({ listDatabases }), dropDatabase: () => dropDatabase(name) }),
  },
  close,
};
const asPromise = jest.fn(async () => conn);
const connect = jest.fn(() => ({ asPromise }));

jest.unstable_mockModule('mongoose', () => ({
  default: { createConnection: connect },
}));

const dropped = () => dropDatabase.mock.calls.map(([name]) => name);

describe('scripts/jest.globalTeardown safety guards', () => {
  const originalNodeEnv = process.env.NODE_ENV;
  let warnSpy;

  beforeEach(() => {
    connect.mockClear();
    asPromise.mockClear();
    dropDatabase.mockClear();
    close.mockClear();
    serverDbs = [];
    warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    warnSpy.mockRestore();
    if (originalNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = originalNodeEnv;
    jest.resetModules();
  });

  test('refuses to drop when NODE_ENV is not "test"', async () => {
    process.env.NODE_ENV = 'myproject';
    const { default: globalTeardown } = await import('../jest.globalTeardown.js');

    await globalTeardown();

    expect(connect).not.toHaveBeenCalled();
    expect(dropDatabase).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('NODE_ENV is "myproject"'));
  });

  test('refuses to drop when resolved DB name does not contain "test"', async () => {
    process.env.NODE_ENV = 'test';
    jest.unstable_mockModule('../../config/index.js', () => ({
      default: { db: { uri: 'mongodb://localhost:27017/ProductionDb' } },
    }));
    const { default: globalTeardown } = await import('../jest.globalTeardown.js');

    await globalTeardown();

    expect(connect).not.toHaveBeenCalled();
    expect(dropDatabase).not.toHaveBeenCalled();
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('Refusing to drop "ProductionDb"'));
  });

  test('drops the per-pid DB resolved from config (no hardcoded NodeTest)', async () => {
    process.env.NODE_ENV = 'test';
    const perPidUri = `mongodb://localhost:27017/NodeTest_${process.pid}`;
    jest.unstable_mockModule('../../config/index.js', () => ({
      default: { db: { uri: perPidUri } },
    }));
    const { default: globalTeardown } = await import('../jest.globalTeardown.js');

    await globalTeardown();

    // Critical: teardown must use the resolved URI, not a hardcoded string —
    // otherwise per-pid orphan DBs would accumulate forever.
    expect(connect).toHaveBeenCalledWith(perPidUri);
    expect(dropped()).toEqual([`NodeTest_${process.pid}`]);
    expect(close).toHaveBeenCalledTimes(1);
  });

  test('drops a multi-host test DB (same name parsing as globalSetup)', async () => {
    process.env.NODE_ENV = 'test';
    const uri = 'mongodb://m1:27017,m2:27017/NodeTest_7?replicaSet=rs0';
    jest.unstable_mockModule('../../config/index.js', () => ({
      default: { db: { uri } },
    }));
    const { default: globalTeardown } = await import('../jest.globalTeardown.js');

    await globalTeardown();

    expect(connect).toHaveBeenCalledWith(uri);
    expect(dropped()).toEqual(['NodeTest_7']);
  });

  test('drops every worker DB of the run and nothing else (#4367)', async () => {
    process.env.NODE_ENV = 'test';
    jest.unstable_mockModule('../../config/index.js', () => ({
      default: { db: { uri: 'mongodb://localhost:27017/NodeTest_p123_w0' } },
    }));
    serverDbs = [
      'admin',
      'NodeTest_p123_w0',
      'NodeTest_p123_w1',
      'NodeTest_p123_w12',
      'NodeTest_p1234_w1', // another run whose pid starts with 123
      'NodeTest_p12_w1', // another run whose pid is a prefix of 123
      'NodeTest_p123_w1_x', // not a worker DB
      'OtherTest_p123_w1', // another base
    ];
    const { default: globalTeardown } = await import('../jest.globalTeardown.js');

    await globalTeardown();

    expect(dropped()).toEqual(['NodeTest_p123_w0', 'NodeTest_p123_w1', 'NodeTest_p123_w12']);
    expect(close).toHaveBeenCalledTimes(1);
  });

  test('swallows errors when MongoDB is unreachable (no failed exit code)', async () => {
    process.env.NODE_ENV = 'test';
    asPromise.mockRejectedValueOnce(new Error('ECONNREFUSED'));
    jest.unstable_mockModule('../../config/index.js', () => ({
      default: { db: { uri: 'mongodb://localhost:27017/NodeTest_999' } },
    }));
    const { default: globalTeardown } = await import('../jest.globalTeardown.js');

    await expect(globalTeardown()).resolves.toBeUndefined();
    expect(dropDatabase).not.toHaveBeenCalled();
    // Connect rejected → no live connection → close must NOT be called
    // (it would pollute the warn log with a misleading second error).
    expect(close).not.toHaveBeenCalled();
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('Skipped drop'));
  });

  test('closes the connection even when dropDatabase() fails (no dangling connection)', async () => {
    process.env.NODE_ENV = 'test';
    dropDatabase.mockRejectedValueOnce(new Error('drop failed'));
    jest.unstable_mockModule('../../config/index.js', () => ({
      default: { db: { uri: 'mongodb://localhost:27017/NodeTest_42' } },
    }));
    const { default: globalTeardown } = await import('../jest.globalTeardown.js');

    await expect(globalTeardown()).resolves.toBeUndefined();
    expect(connect).toHaveBeenCalledTimes(1);
    expect(dropDatabase).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledTimes(1);
  });
});

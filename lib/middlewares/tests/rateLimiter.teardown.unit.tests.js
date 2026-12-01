/**
 * Module dependencies.
 */
import { jest, describe, test, expect, beforeEach, afterEach } from '@jest/globals';

// Mock config only: the limiters run on the real express-rate-limit, so the
// MemoryStore cleanup interval they start is real (under fake timers).
let mockRateLimitConfig;
jest.unstable_mockModule('../../../config/index.js', () => ({
  default: {
    get rateLimit() { return mockRateLimitConfig; },
  },
}));

const { default: limiters, createLimiter, closeLimiters } = await import('../rateLimiter.js');

describe('rateLimiter teardown unit tests:', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(async () => {
    await closeLimiters();
    jest.useRealTimers();
  });

  test('a closed app leaves no live store interval', async () => {
    mockRateLimitConfig = { teardownA: { windowMs: 60 * 1000, max: 5 }, teardownB: { windowMs: 1000, max: 5 } };
    limiters.teardownA;
    limiters.teardownB;
    expect(jest.getTimerCount()).toBe(2);

    await closeLimiters();
    expect(jest.getTimerCount()).toBe(0);
  });

  test('createLimiter tracks a project limiter so closeLimiters stops it too', async () => {
    createLimiter({ windowMs: 1000, max: 5 });
    expect(jest.getTimerCount()).toBe(1);

    await closeLimiters();
    expect(jest.getTimerCount()).toBe(0);
  });

  test('createLimiter keeps a custom store and closes it', async () => {
    const store = {
      increment: jest.fn(async () => ({ totalHits: 1, resetTime: undefined })),
      decrement: jest.fn(async () => {}),
      resetKey: jest.fn(async () => {}),
      shutdown: jest.fn(),
    };
    createLimiter({ windowMs: 1000, max: 5, store });

    await closeLimiters();
    expect(store.shutdown).toHaveBeenCalledTimes(1);
  });

  test('closeLimiters waits for an asynchronous store shutdown', async () => {
    let done = false;
    const store = {
      increment: async () => ({ totalHits: 1, resetTime: undefined }),
      decrement: async () => {},
      resetKey: async () => {},
      shutdown: async () => { await Promise.resolve(); done = true; },
    };
    createLimiter({ windowMs: 1000, max: 5, store });
    await closeLimiters();
    expect(done).toBe(true);
  });

  test('closeLimiters tolerates a store without shutdown and runs once per store', async () => {
    const store = {
      increment: async () => ({ totalHits: 1, resetTime: undefined }),
      decrement: async () => {},
      resetKey: async () => {},
    };
    createLimiter({ windowMs: 1000, max: 5, store });
    await expect(closeLimiters()).resolves.toBeUndefined();
    await expect(closeLimiters()).resolves.toBeUndefined();
  });
});

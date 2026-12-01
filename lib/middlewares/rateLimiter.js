/**
 * Centralized rate limiter middleware.
 * Reads named profiles from config.rateLimit and exports a limiter for each.
 * When a profile is missing (e.g. in dev), returns a passthrough middleware.
 */
import rateLimit, { ipKeyGenerator, MemoryStore } from 'express-rate-limit';

import config from '../../config/index.js';

/**
 * @desc No-op middleware used when a rate-limit profile is not configured.
 * @param {import('express').Request} req - Express request object
 * @param {import('express').Response} res - Express response object
 * @param {import('express').NextFunction} next - Express next function
 * @returns {void}
 */
const passthrough = (req, res, next) => next();

/**
 * @desc Default rate-limit key generator. Uses the authenticated user id when
 * available, otherwise falls back to an IPv6-safe IP key via ipKeyGenerator.
 * @param {import('express').Request} req - Express request object
 * @returns {string} User id when available, otherwise IPv6-safe IP key
 */
const defaultKeyGenerator = (req) => req.user?._id?.toString() || ipKeyGenerator(req.ip);

/**
 * Stores of every limiter built by {@link createLimiter}, kept so they can be closed.
 * A MemoryStore runs a cleanup setInterval that is never cleared on its own: in a
 * test run each app start would keep its whole module graph alive through it.
 * The set lives on the global object under a registered symbol so the jest
 * per-file teardown can close it without importing this module.
 * @type {Set<import('express-rate-limit').Store | import('express-rate-limit').LegacyStore>}
 */
const stores = (globalThis[Symbol.for('devkit.rateLimiter.stores')] ??= new Set());

/**
 * @desc Build an express-rate-limit middleware whose store is tracked so
 * {@link closeLimiters} can shut it down. Use it instead of calling
 * `rateLimit()` directly for any limiter that should be closed with the app.
 * @param {Partial<import('express-rate-limit').Options>} [opts] - express-rate-limit options; a missing `store` defaults to a new MemoryStore
 * @returns {import('express-rate-limit').RateLimitRequestHandler} Rate-limit middleware
 */
const createLimiter = (opts = {}) => {
  const store = opts.store ?? new MemoryStore();
  stores.add(store);
  return rateLimit({ ...opts, store });
};

/**
 * @desc Shut down every store created by {@link createLimiter} (clears the
 * MemoryStore cleanup interval and its hit counters). Call it when the app closes.
 * Waits for stores whose `shutdown()` is asynchronous; synchronous stores and
 * stores without `shutdown` are supported.
 * A store whose shutdown throws or rejects is logged and never stops the others.
 * Keep in step with the copy in scripts/jest.setupAfterEnv.js.
 * @returns {Promise<void>} Resolves once every store has shut down; never rejects
 */
const closeLimiters = async () => {
  const closing = [...stores];
  stores.clear();
  const results = await Promise.allSettled(closing.map(async (store) => /** @type {import('express-rate-limit').Store} */ (store).shutdown?.()));
  const failed = results.filter((r) => r.status === 'rejected');
  if (!failed.length) return;
  // console, not the logger: the logger pulls the whole config chain, which a unit test may have mocked.
  failed.forEach((r) => {
    console.warn(`Rate-limit store shutdown failed: ${r.reason?.message ?? r.reason}`);
  });
};

/**
 * @desc Proxy that lazily creates rate-limit middleware for each named profile.
 * Returns the configured limiter or a passthrough when the profile is missing.
 * Each property read (e.g. `limiters.api`) yields an Express middleware.
 * @type {Record<string, import('express').RequestHandler>}
 */
const limiters = new Proxy({}, {
  get(target, name) {
    if (name in target) return target[name];
    const opts = config.rateLimit?.[name];
    if (opts) {
      const keyGenerator = opts.keyGenerator ?? defaultKeyGenerator;
      target[name] = createLimiter({ ...opts, keyGenerator });
      return target[name];
    }
    return passthrough;
  },
});

export { createLimiter, closeLimiters };
export default limiters;

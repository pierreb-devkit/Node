/**
 * Jest per-file setup — closes the rate-limit stores a test file created.
 *
 * Under --experimental-vm-modules each test file's timers live in that file's
 * vm context. A MemoryStore cleanup interval that is never cleared keeps the
 * file's whole module graph alive until the end of the run, so a long
 * --runInBand run grows until it runs out of memory. Many test files start the
 * app and never close it, so the teardown runs here, once per file, rather than
 * in a hook each file must remember.
 *
 * The stores are read from the file's global object (see lib/middlewares/rateLimiter.js),
 * never by importing the limiter: an import would load the real config chain
 * under whatever module mocks the test file registered.
 */
import { afterAll } from '@jest/globals';

afterAll(async () => {
  const stores = globalThis[Symbol.for('devkit.rateLimiter.stores')];
  if (!stores) return;
  // Keep in step with closeLimiters in lib/middlewares/rateLimiter.js.
  const closing = [...stores];
  stores.clear();
  await Promise.allSettled(closing.map(async (store) => store.shutdown?.()));
});

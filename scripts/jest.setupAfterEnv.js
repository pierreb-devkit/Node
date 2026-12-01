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
 * The import is dynamic and inside afterAll: a top-level import would load the
 * real config before a test file registers its own module mocks. A file that
 * mocks the rate limiter gets its mock back, without closeLimiters.
 */
import { afterAll } from '@jest/globals';

afterAll(async () => {
  const { closeLimiters } = await import('../lib/middlewares/rateLimiter.js');
  closeLimiters?.();
});

/**
 * @module organizations/lib/organizations.removal.registry
 * @description Subscriber registry for organization-removal cleanup.
 *   Optional modules register a handler at load time via `onOrganizationRemoved`;
 *   `runOrganizationRemovedHandlers` runs every handler sequentially, ISOLATING each —
 *   one handler throwing never prevents the remaining handlers from running (so a bug
 *   in one module's cleanup can't orphan another module's org-scoped rows). Failures are
 *   collected and, after the full run, re-raised together as a single AggregateError to
 *   ITS caller (no silent swallow inside this module). The current sole caller,
 *   organizations.crud.service.js#remove, calls this AFTER the org doc and its
 *   memberships are already gone, and deliberately catches + logs each aggregated error
 *   there (best-effort) so a handler bug can never leave a zombie org or abort an
 *   unrelated caller's own work (#3965) — see that function's docblock. Config-free,
 *   import-safe leaf — it must not import organization/tasks services (avoids an
 *   import cycle).
 *
 *   Guards (`onBeforeOrganizationRemoved`) are the other half: they run BEFORE anything
 *   is deleted and may REFUSE the removal by throwing (an AppError with a 4xx status,
 *   e.g. an optional module refusing while a paid subscription is live). Unlike handlers they are
 *   not isolated: the first throw stops the run and propagates unchanged to the caller.
 */

const guards = new Set();
const handlers = new Set();
const memberHandlers = new Set();
const userHandlers = new Set();

/**
 * @desc Run handlers one after the other, isolating each: a failing one never stops the
 *   next, and every failure is re-raised together once the full run completes.
 * @param {Set<Function>} registered - the handlers to run
 * @param {Object} payload - handed to each handler
 * @param {string} label - names the hook in the error message
 * @returns {Promise<void>}
 * @throws {AggregateError} If one or more handlers threw — carries every handler error.
 */
const runIsolated = async (registered, payload, label) => {
  const errors = [];
  for (const fn of registered) {
    try {
      await fn(payload); // sequential: each handler must resolve before the next runs
    } catch (err) {
      errors.push(err); // isolate: a failing handler must not block the remaining ones
    }
  }
  if (errors.length > 0) {
    throw new AggregateError(errors, `${errors.length} ${label} handler(s) failed`);
  }
};

/**
 * @function onBeforeOrganizationRemoved
 * @description Register a guard run before an organization is removed. A guard refuses
 *   the removal by throwing (an AppError with a 4xx status and a stable code is what a
 *   client can show); resolving lets the removal go on. De-duped like handlers.
 * @param {Function} fn - async (payload) => void; payload is { organizationId, organization }.
 * @returns {void}
 */
export const onBeforeOrganizationRemoved = (fn) => {
  if (typeof fn !== 'function') throw new TypeError('onBeforeOrganizationRemoved: fn must be a function');
  guards.add(fn);
};

/**
 * @function runBeforeOrganizationRemovedGuards
 * @description Run every registered guard sequentially. The first guard that throws stops
 *   the run and its error propagates as-is (never wrapped), so its status/code reach the client.
 * @param {Object} payload - { organizationId, organization }.
 * @returns {Promise<void>}
 * @throws {Error} The first guard error — the removal must not proceed.
 */
export const runBeforeOrganizationRemovedGuards = async (payload) => {
  for (const fn of guards) {
    await fn(payload); // sequential, fail-fast: a refusal stops the removal
  }
};

/**
 * @function onOrganizationRemoved
 * @description Register a cleanup handler fired when an organization is removed.
 *   Uses a Set so duplicate registrations (e.g. a module init running twice) are
 *   silently de-duped — each handler function identity is unique in the Set.
 * @param {Function} fn - async (payload) => void; payload is { organizationId, organization }.
 * @returns {void}
 */
export const onOrganizationRemoved = (fn) => {
  if (typeof fn !== 'function') throw new TypeError('onOrganizationRemoved: fn must be a function');
  handlers.add(fn);
};

/**
 * @function runOrganizationRemovedHandlers
 * @description Run every registered handler sequentially, isolating each: a handler
 *   throwing is caught so every later handler still runs, then all failures are re-raised
 *   together as a single AggregateError once the full run completes (not swallowed).
 * @param {Object} payload - { organizationId, organization }.
 * @returns {Promise<void>}
 * @throws {AggregateError} If one or more handlers threw — carries every handler error.
 */
export const runOrganizationRemovedHandlers = (payload) => runIsolated(handlers, payload, 'organization-removed');

/**
 * @function onBeforeMemberRemoved
 * @description Register a handler run before a member's row is deleted (removed by an
 *   owner/admin, or leaving by themselves). Use it to drop whatever would let that person
 *   back in without being added again. De-duped like the other handlers.
 * @param {Function} fn - async (payload) => void; payload is { organizationId, userId }.
 * @returns {void}
 */
export const onBeforeMemberRemoved = (fn) => {
  if (typeof fn !== 'function') throw new TypeError('onBeforeMemberRemoved: fn must be a function');
  memberHandlers.add(fn);
};

/**
 * @function runBeforeMemberRemovedHandlers
 * @description Run every member-removal handler sequentially. A failure propagates and the
 *   member is kept, so a removal never reports success with its cleanup missing.
 * @param {Object} payload - { organizationId, userId }, both as strings.
 * @returns {Promise<void>}
 * @throws {Error} The first handler error — the member must not be removed.
 */
export const runBeforeMemberRemovedHandlers = async (payload) => {
  for (const fn of memberHandlers) {
    await fn(payload); // sequential, fail-fast: the caller can retry the whole removal
  }
};

/**
 * @function onUserRemoved
 * @description Register a cleanup handler run once a user account is deleted. Use it to
 *   delete or anonymize what still names that person. De-duped like the other handlers.
 * @param {Function} fn - async (payload) => void; payload is { userId, email, emailVerified, organizationIds }.
 * @returns {void}
 */
export const onUserRemoved = (fn) => {
  if (typeof fn !== 'function') throw new TypeError('onUserRemoved: fn must be a function');
  userHandlers.add(fn);
};

/**
 * @function runUserRemovedHandlers
 * @description Run every user-removal handler sequentially, isolated like
 *   runOrganizationRemovedHandlers. The account is already gone: the caller logs, never rethrows.
 * @param {{userId: string, email: string, emailVerified: boolean, organizationIds: string[]}} payload -
 *   `email` is read before the deletion ('' when the account had none); `emailVerified` tells
 *   whether the person proved it is theirs; `organizationIds` are the organizations
 *   the person was an active member of and that still exist.
 * @returns {Promise<void>}
 * @throws {AggregateError} If one or more handlers threw — carries every handler error.
 */
export const runUserRemovedHandlers = (payload) => runIsolated(userHandlers, payload, 'user-removed');

/**
 * @function _reset
 * @description Test helper — clears all registered guards and handlers.
 * @returns {void}
 */
export const _reset = () => {
  guards.clear();
  handlers.clear();
  memberHandlers.clear();
  userHandlers.clear();
};

export default { onBeforeOrganizationRemoved, runBeforeOrganizationRemovedGuards, onOrganizationRemoved, runOrganizationRemovedHandlers, onBeforeMemberRemoved, runBeforeMemberRemovedHandlers, onUserRemoved, runUserRemovedHandlers, _reset };

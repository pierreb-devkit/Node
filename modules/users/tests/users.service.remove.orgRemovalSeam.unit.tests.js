/**
 * Unit tests — deleting the sole-owner user of an organization must route the org
 * deletion through the canonical org-removal seam (organizations.crud.service.js#remove,
 * which calls runOrganizationRemovedHandlers) rather than the repository directly.
 * Otherwise modules that register an onOrganizationRemoved handler (e.g. tasks —
 * see modules/tasks/tasks.init.js) never get to clean up org-scoped data. Issue #3965.
 *
 * Also asserts the atomicity contract added to close a Phase-0 BLOCK finding: the org
 * removal seam is atomic-by-ordering (org doc + memberships always gone together,
 * handlers run best-effort AFTER), so a throwing onOrganizationRemoved handler can
 * never leave a zombie org, and a STRUCTURAL failure in the seam propagates and aborts
 * the whole user deletion (the user is never deleted on top of an inconsistent org).
 *
 * Uses the REAL org-removal registry (not mocked) so the assertion exercises the actual
 * seam, mirroring the pattern in organizations.crud.orgRemoval.unit.tests.js.
 */
import { jest, describe, test, expect, beforeEach, afterEach } from '@jest/globals';

const mockMembershipServiceListByUser = jest.fn();
const mockMembershipServiceCount = jest.fn();
const mockMembershipServiceDeleteMany = jest.fn();
const mockMembershipRepositoryList = jest.fn();
const mockMembershipRepositoryDeleteMany = jest.fn();
const mockUserRepositoryFindWithFilter = jest.fn();
const mockUserRepositoryUpdateById = jest.fn();
const mockUserRepositoryRemove = jest.fn();
const mockOrgRepositoryRemove = jest.fn();

jest.unstable_mockModule('../../../lib/services/logger.js', () => ({
  default: { error: jest.fn(), warn: jest.fn(), info: jest.fn() },
}));

jest.unstable_mockModule('../repositories/users.repository.js', () => ({
  default: {
    list: jest.fn(),
    create: jest.fn(),
    get: jest.fn(),
    update: jest.fn(),
    remove: mockUserRepositoryRemove,
    stats: jest.fn(),
    updateById: mockUserRepositoryUpdateById,
    findWithFilter: mockUserRepositoryFindWithFilter,
    findByIdAndUpdatePopulated: jest.fn(),
    searchByNameOrEmail: jest.fn(),
    search: jest.fn(),
  },
}));

jest.unstable_mockModule('../../organizations/services/organizations.membership.service.js', () => ({
  default: {
    listByUser: mockMembershipServiceListByUser,
    count: mockMembershipServiceCount,
    deleteMany: mockMembershipServiceDeleteMany,
  },
}));

jest.unstable_mockModule('../../organizations/repositories/organizations.repository.js', () => ({
  default: {
    remove: mockOrgRepositoryRemove,
    findOne: jest.fn().mockResolvedValue(null),
    list: jest.fn().mockResolvedValue([]),
    create: jest.fn(),
    update: jest.fn(),
    get: jest.fn(),
    exists: jest.fn().mockResolvedValue(false),
    updateById: jest.fn(),
  },
}));

jest.unstable_mockModule('../../organizations/repositories/organizations.membership.repository.js', () => ({
  default: {
    list: mockMembershipRepositoryList,
    findOne: jest.fn(),
    create: jest.fn(),
    deleteMany: mockMembershipRepositoryDeleteMany,
    update: jest.fn(),
    remove: jest.fn(),
    count: jest.fn(),
  },
}));

jest.unstable_mockModule('../../../config/index.js', () => ({
  default: { organizations: { enabled: true } },
}));

jest.unstable_mockModule('../lib/users.sanitizeUser.js', () => ({
  removeSensitive: jest.fn((u) => u),
}));

jest.unstable_mockModule('lodash', () => ({
  default: { pick: jest.fn((o) => o) },
}));

const { default: UsersService } = await import('../services/users.service.js');
const { default: logger } = await import('../../../lib/services/logger.js');
const { onBeforeOrganizationRemoved, onOrganizationRemoved, onUserRemoved, _reset } = await import('../../organizations/lib/organizations.removal.registry.js');

describe('users.service.remove — sole-owner org deletion routes through the org-removal seam (#3965):', () => {
  const orgId = 'orgX';
  const ownerUser = { _id: 'ownerUid', id: 'ownerUid', currentOrganization: { _id: orgId } };

  beforeEach(() => {
    jest.clearAllMocks();
    _reset();
    mockUserRepositoryRemove.mockResolvedValue({ deletedCount: 1 });
    mockMembershipServiceDeleteMany.mockResolvedValue({});
    mockMembershipRepositoryDeleteMany.mockResolvedValue({});
    mockOrgRepositoryRemove.mockResolvedValue({});
    mockMembershipServiceCount.mockResolvedValue(1); // sole owner
    mockUserRepositoryFindWithFilter.mockResolvedValue([]); // no co-members to reassign
    mockMembershipRepositoryList.mockResolvedValue([]);
    mockMembershipServiceListByUser.mockResolvedValue([
      { _id: 'm1', role: 'owner', organizationId: { _id: orgId }, status: 'active' },
    ]);
  });

  afterEach(() => {
    _reset();
  });

  test('fires the registered onOrganizationRemoved handler for the sole-owned org (task cleanup would run)', async () => {
    const handler = jest.fn().mockResolvedValue(undefined);
    onOrganizationRemoved(handler);

    await UsersService.remove(ownerUser);

    expect(handler).toHaveBeenCalledTimes(1);
    expect(handler).toHaveBeenCalledWith({ organizationId: orgId, organization: { _id: orgId } });
    // The org itself must still be removed after the handler runs
    expect(mockOrgRepositoryRemove).toHaveBeenCalledWith({ _id: orgId });
  });

  test('still deletes the user AND fully removes the org when a registered handler throws (no zombie org, no aborted user deletion)', async () => {
    const failingHandler = jest.fn().mockRejectedValue(new Error('task cleanup failed'));
    onOrganizationRemoved(failingHandler);

    await expect(UsersService.remove(ownerUser)).resolves.not.toThrow();

    expect(failingHandler).toHaveBeenCalledTimes(1);
    // The org doc must still be removed despite the handler failure — a handler error
    // is best-effort (logged) inside the removal seam, never a reason to leave a
    // zombie org doc with its memberships already wiped.
    expect(mockOrgRepositoryRemove).toHaveBeenCalledWith({ _id: orgId });
    // User deletion must still complete despite the downstream handler failure
    expect(mockUserRepositoryRemove).toHaveBeenCalledWith(ownerUser);
  });

  test('with zero handlers registered, still removes the org (no regression for orgs with no cleanup consumers)', async () => {
    await expect(UsersService.remove(ownerUser)).resolves.not.toThrow();
    expect(mockOrgRepositoryRemove).toHaveBeenCalledWith({ _id: orgId });
    expect(mockUserRepositoryRemove).toHaveBeenCalledWith(ownerUser);
  });

  test('aborts the user deletion when the org removal seam hits a STRUCTURAL failure (org repository delete throws) — user is NOT removed', async () => {
    const structuralError = new Error('org repository delete failed (simulated DB error)');
    mockOrgRepositoryRemove.mockRejectedValueOnce(structuralError);

    await expect(UsersService.remove(ownerUser)).rejects.toThrow('org repository delete failed');

    // The user must never be deleted on top of a teardown that genuinely broke.
    expect(mockUserRepositoryRemove).not.toHaveBeenCalled();
  });

  test('aborts the user deletion when the org removal seam hits a STRUCTURAL failure (membership wipe throws) — user is NOT removed', async () => {
    const structuralError = new Error('membership wipe failed (simulated DB error)');
    mockMembershipRepositoryDeleteMany.mockRejectedValueOnce(structuralError);

    await expect(UsersService.remove(ownerUser)).rejects.toThrow('membership wipe failed');

    expect(mockOrgRepositoryRemove).not.toHaveBeenCalled();
    expect(mockUserRepositoryRemove).not.toHaveBeenCalled();
  });

  test('a removal guard refusing a sole-owned org aborts the whole deletion before anything is deleted (#4321)', async () => {
    const refusal = Object.assign(new Error('Cancel the subscription first'), { status: 409, code: 'ORGANIZATION_HAS_LIVE_SUBSCRIPTION' });
    // Plain membership listed FIRST: without the pre-flight it would be deleted before the refusal.
    mockMembershipServiceListByUser.mockResolvedValue([
      { _id: 'm0', role: 'member', organizationId: { _id: 'orgY' }, status: 'active' },
      { _id: 'm1', role: 'owner', organizationId: { _id: orgId }, status: 'active' },
    ]);
    const guard = jest.fn(async ({ organizationId }) => {
      if (String(organizationId) === orgId) throw refusal;
    });
    onBeforeOrganizationRemoved(guard);

    await expect(UsersService.remove(ownerUser)).rejects.toBe(refusal);

    expect(guard).toHaveBeenCalledWith({ organizationId: orgId, organization: { _id: orgId } });
    expect(mockMembershipServiceDeleteMany).not.toHaveBeenCalled();
    expect(mockMembershipRepositoryDeleteMany).not.toHaveBeenCalled();
    expect(mockOrgRepositoryRemove).not.toHaveBeenCalled();
    expect(mockUserRepositoryRemove).not.toHaveBeenCalled();
  });

  test('multi-org pre-flight: org A passes, org B refuses — org A is NOT deleted and the user stays (#4321)', async () => {
    const refusal = Object.assign(new Error('Cancel the subscription first'), { status: 409, code: 'ORGANIZATION_HAS_LIVE_SUBSCRIPTION' });
    // Org A listed FIRST: without the pre-flight it would be removed before org B refuses.
    mockMembershipServiceListByUser.mockResolvedValue([
      { _id: 'mA', role: 'owner', organizationId: { _id: 'orgA', name: 'Org A' }, status: 'active' },
      { _id: 'mB', role: 'owner', organizationId: { _id: 'orgB', name: 'Org B' }, status: 'active' },
    ]);
    const guard = jest.fn(async ({ organizationId }) => {
      if (String(organizationId) === 'orgB') throw refusal;
    });
    onBeforeOrganizationRemoved(guard);

    await expect(UsersService.remove(ownerUser)).rejects.toBe(refusal);

    expect(guard).toHaveBeenCalledTimes(2);
    // The guard receives the populated organization, so it can name it in the refusal.
    expect(guard).toHaveBeenNthCalledWith(1, { organizationId: 'orgA', organization: { _id: 'orgA', name: 'Org A' } });
    expect(guard).toHaveBeenNthCalledWith(2, { organizationId: 'orgB', organization: { _id: 'orgB', name: 'Org B' } });
    expect(mockOrgRepositoryRemove).not.toHaveBeenCalled();
    expect(mockMembershipRepositoryDeleteMany).not.toHaveBeenCalled();
    expect(mockMembershipServiceDeleteMany).not.toHaveBeenCalled();
    expect(mockUserRepositoryRemove).not.toHaveBeenCalled();
  });

  describe('onUserRemoved handlers (#4502)', () => {
    const user = { _id: 'uid', id: 'uid', email: ' Gone@Test.com ', emailVerified: true };

    test('run after the deletion, with the address and the organizations that still exist', async () => {
      mockMembershipServiceListByUser.mockResolvedValue([
        { _id: 'm0', role: 'member', organizationId: { _id: 'orgKept' }, status: 'active' },
        { _id: 'm1', role: 'owner', organizationId: { _id: orgId }, status: 'active' },
      ]);
      const handler = jest.fn(async () => { expect(mockUserRepositoryRemove).toHaveBeenCalledTimes(1); });
      onUserRemoved(handler);

      await expect(UsersService.remove(user)).resolves.toEqual({ deletedCount: 1 });

      expect(handler).toHaveBeenCalledTimes(1);
      expect(handler).toHaveBeenCalledWith({ userId: 'uid', email: 'gone@test.com', emailVerified: true, organizationIds: ['orgKept'] });
      expect(logger.error).not.toHaveBeenCalled();
    });

    test('each failure is logged with the user id only, and the deletion still succeeds', async () => {
      const later = jest.fn();
      onUserRemoved(async () => { throw new Error('cleanup down'); });
      onUserRemoved(later);

      await expect(UsersService.remove(user)).resolves.toEqual({ deletedCount: 1 });

      expect(later).toHaveBeenCalledTimes(1);
      expect(logger.error).toHaveBeenCalledTimes(1);
      const [, details] = logger.error.mock.calls[0];
      expect(details).toEqual({ userId: 'uid', message: 'cleanup down', stack: expect.any(String) });
    });

    test('never run when no user was deleted, or when a failed signup is rolled back', async () => {
      const handler = jest.fn();
      onUserRemoved(handler);

      await UsersService.remove(user, { rollback: true });
      mockUserRepositoryRemove.mockResolvedValueOnce({ deletedCount: 0 });
      await UsersService.remove(user);
      mockUserRepositoryRemove.mockRejectedValueOnce(new Error('db down'));
      await expect(UsersService.remove(user)).rejects.toThrow('db down');

      expect(handler).not.toHaveBeenCalled();
    });
  });

  describe('last owner of an organization with other members (#4502)', () => {
    /**
     * Answer count() per organization: one owner everywhere, `members` active members.
     * @param {Object<string, number>} members - active members by organization id
     * @returns {void}
     */
    const countMembers = (members) => mockMembershipServiceCount.mockImplementation(async ({ organizationId, role }) => (role ? 1 : members[organizationId]));

    test('refuses before the guards and before any deletion, whichever organization it is', async () => {
      mockMembershipServiceListByUser.mockResolvedValue([
        { _id: 'm0', role: 'member', organizationId: { _id: 'orgY' }, status: 'active' },
        { _id: 'mA', role: 'owner', organizationId: { _id: 'orgA', name: 'Alone' }, status: 'active' },
        { _id: 'mB', role: 'owner', organizationId: { _id: 'orgB', name: 'Shared' }, status: 'active' },
      ]);
      countMembers({ orgA: 1, orgB: 2 });
      const guard = jest.fn();
      const handler = jest.fn();
      onBeforeOrganizationRemoved(guard);
      onUserRemoved(handler);

      const message = '"Shared" still has other members. Remove them before you delete this account.';
      await expect(UsersService.remove(ownerUser)).rejects.toMatchObject({
        status: 409, code: 'ORGANIZATION_NEEDS_NEW_OWNER', message, description: message,
      });

      // Pending requests do not count: only ACTIVE members are looked up.
      expect(mockMembershipServiceCount).toHaveBeenCalledWith({ organizationId: 'orgB', status: 'active' });
      for (const never of [guard, handler, mockMembershipServiceDeleteMany, mockMembershipRepositoryDeleteMany, mockOrgRepositoryRemove, mockUserRepositoryRemove]) {
        expect(never).not.toHaveBeenCalled();
      }
    });

    test('names no organization when its name is unknown', async () => {
      countMembers({ [orgId]: 3 });
      await expect(UsersService.remove(ownerUser)).rejects.toThrow('An organization of this account still has other members.');
    });

    test('an organization with a second owner is kept, and only the membership goes', async () => {
      mockMembershipServiceCount.mockResolvedValue(2);

      await expect(UsersService.remove(ownerUser)).resolves.toEqual({ deletedCount: 1 });

      expect(mockOrgRepositoryRemove).not.toHaveBeenCalled();
      expect(mockMembershipServiceDeleteMany).toHaveBeenCalledWith({ _id: 'm1' });
    });
  });
});

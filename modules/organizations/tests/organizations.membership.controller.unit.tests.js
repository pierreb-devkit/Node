/**
 * Module dependencies.
 */
import { jest, describe, test, expect, beforeEach } from '@jest/globals';
import { MEMBERSHIP_ROLES } from '../lib/organizations.constants.js';

const mockList = jest.fn();
const mockUpdateRole = jest.fn();
const mockRemove = jest.fn();
const mockGet = jest.fn();
const mockAddMember = jest.fn();
const mockFindUserByExactEmail = jest.fn();

jest.unstable_mockModule('../services/organizations.membership.service.js', () => ({
  default: {
    list: mockList,
    updateRole: mockUpdateRole,
    remove: mockRemove,
    get: mockGet,
    addMember: mockAddMember,
    findUserByExactEmail: mockFindUserByExactEmail,
  },
}));

const { default: membershipController } = await import('../controllers/organizations.membership.controller.js');
const { default: AppError } = await import('../../../lib/helpers/AppError.js');

/**
 * Unit tests for the membership controller RBAC guards.
 */
describe('Membership controller unit tests:', () => {
  /**
   * @desc Build a minimal Express-like req object
   * @param {Object} overrides
   * @returns {Object} mock request
   */
  function mockReq(overrides = {}) {
    return {
      query: {},
      body: {},
      user: { _id: 'u1', roles: ['user'] },
      organization: { _id: 'org1' },
      membership: { role: MEMBERSHIP_ROLES.OWNER },
      membershipDoc: { id: 'mem1', role: MEMBERSHIP_ROLES.MEMBER, organizationId: 'org1' },
      ...overrides,
    };
  }

  /**
   * @desc Build a minimal Express-like res object with spies
   * @returns {Object} mock response
   */
  function mockRes() {
    const res = {};
    res.status = jest.fn().mockReturnValue(res);
    res.json = jest.fn().mockReturnValue(res);
    return res;
  }

  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('list', () => {
    test('parses page, perPage and search from the query', async () => {
      mockList.mockResolvedValue([]);
      const req = mockReq({ query: { page: '2', perPage: '10', search: ' ada ' } });
      const res = mockRes();
      await membershipController.list(req, res);
      expect(mockList).toHaveBeenCalledWith('org1', 'ada', 2, 10);
      expect(res.status).toHaveBeenCalledWith(200);
    });

    test('no query → unpaginated, no search', async () => {
      mockList.mockResolvedValue([]);
      const req = mockReq({ query: { search: '' } });
      await membershipController.list(req, mockRes());
      expect(mockList).toHaveBeenCalledWith('org1', undefined, undefined, undefined);
    });

    test.each([[{ page: '-1' }], [{ perPage: 'abc' }], [{ search: ['a', 'b'] }]])('invalid query %j → 400', async (query) => {
      const req = mockReq({ query });
      const res = mockRes();
      await membershipController.list(req, res);
      expect(res.status).toHaveBeenCalledWith(400);
      expect(mockList).not.toHaveBeenCalled();
    });
  });

  describe('updateRole', () => {
    test('should reject when req.membership is missing (fail closed)', async () => {
      const req = mockReq({ membership: undefined });
      const res = mockRes();

      await membershipController.updateRole(req, res);

      expect(res.status).toHaveBeenCalledWith(403);
      expect(mockUpdateRole).not.toHaveBeenCalled();
    });

    test('should reject when actor is not an owner', async () => {
      const req = mockReq({ membership: { role: MEMBERSHIP_ROLES.ADMIN } });
      const res = mockRes();

      await membershipController.updateRole(req, res);

      expect(res.status).toHaveBeenCalledWith(403);
      expect(mockUpdateRole).not.toHaveBeenCalled();
    });

    test('should allow owner to update role', async () => {
      const updatedMembership = { id: 'mem1', role: MEMBERSHIP_ROLES.ADMIN };
      mockUpdateRole.mockResolvedValue(updatedMembership);

      const req = mockReq({ membership: { role: MEMBERSHIP_ROLES.OWNER }, body: { role: MEMBERSHIP_ROLES.ADMIN } });
      const res = mockRes();

      await membershipController.updateRole(req, res);

      expect(mockUpdateRole).toHaveBeenCalledTimes(1);
      expect(res.status).not.toHaveBeenCalledWith(403);
    });

    test('should allow global admin with no org membership to change a role', async () => {
      const updatedMembership = { id: 'mem1', role: MEMBERSHIP_ROLES.OWNER };
      mockUpdateRole.mockResolvedValue(updatedMembership);

      const req = mockReq({
        user: { _id: 'adm', roles: ['user', 'admin'] },
        membership: undefined,
        body: { role: MEMBERSHIP_ROLES.OWNER },
      });
      const res = mockRes();

      await membershipController.updateRole(req, res);

      expect(mockUpdateRole).toHaveBeenCalledTimes(1);
      expect(mockUpdateRole).toHaveBeenCalledWith(req.membershipDoc, MEMBERSHIP_ROLES.OWNER);
      expect(res.status).not.toHaveBeenCalledWith(403);
    });

    test.each([
      ['non-admin non-owner (member)', { role: MEMBERSHIP_ROLES.MEMBER }, MEMBERSHIP_ROLES.ADMIN],
      ['org-level admin (not global)', { role: MEMBERSHIP_ROLES.ADMIN }, MEMBERSHIP_ROLES.OWNER],
    ])('should still reject a %s trying to change a role', async (_label, membership, targetRole) => {
      const req = mockReq({
        user: { _id: 'u1', roles: ['user'] },
        membership,
        body: { role: targetRole },
      });
      const res = mockRes();

      await membershipController.updateRole(req, res);

      expect(res.status).toHaveBeenCalledWith(403);
      expect(mockUpdateRole).not.toHaveBeenCalled();
    });
  });

  describe('remove', () => {
    test('should reject when actor is a member (cannot remove anyone)', async () => {
      const req = mockReq({ membership: { role: MEMBERSHIP_ROLES.MEMBER }, membershipDoc: { id: 'mem2', role: MEMBERSHIP_ROLES.MEMBER } });
      const res = mockRes();

      await membershipController.remove(req, res);

      expect(res.status).toHaveBeenCalledWith(403);
      expect(mockRemove).not.toHaveBeenCalled();
    });

    test('should reject when req.membership is missing', async () => {
      const req = mockReq({ membership: undefined, membershipDoc: { id: 'mem2', role: MEMBERSHIP_ROLES.MEMBER } });
      const res = mockRes();

      await membershipController.remove(req, res);

      expect(res.status).toHaveBeenCalledWith(403);
      expect(mockRemove).not.toHaveBeenCalled();
    });

    test('should reject when admin tries to remove an owner', async () => {
      const req = mockReq({ membership: { role: MEMBERSHIP_ROLES.ADMIN }, membershipDoc: { id: 'mem2', role: MEMBERSHIP_ROLES.OWNER } });
      const res = mockRes();

      await membershipController.remove(req, res);

      expect(res.status).toHaveBeenCalledWith(403);
      expect(mockRemove).not.toHaveBeenCalled();
    });

    test('should reject when admin tries to remove an admin', async () => {
      const req = mockReq({ membership: { role: MEMBERSHIP_ROLES.ADMIN }, membershipDoc: { id: 'mem2', role: MEMBERSHIP_ROLES.ADMIN } });
      const res = mockRes();

      await membershipController.remove(req, res);

      expect(res.status).toHaveBeenCalledWith(403);
      expect(mockRemove).not.toHaveBeenCalled();
    });

    test('should allow admin to remove a member', async () => {
      mockRemove.mockResolvedValue({ success: true });

      const req = mockReq({ membership: { role: MEMBERSHIP_ROLES.ADMIN }, membershipDoc: { id: 'mem2', role: MEMBERSHIP_ROLES.MEMBER } });
      const res = mockRes();

      await membershipController.remove(req, res);

      expect(mockRemove).toHaveBeenCalledTimes(1);
      expect(res.status).not.toHaveBeenCalledWith(403);
    });

    test('should allow owner to remove any member', async () => {
      mockRemove.mockResolvedValue({ success: true });

      const req = mockReq({ membership: { role: MEMBERSHIP_ROLES.OWNER }, membershipDoc: { id: 'mem2', role: MEMBERSHIP_ROLES.ADMIN } });
      const res = mockRes();

      await membershipController.remove(req, res);

      expect(mockRemove).toHaveBeenCalledTimes(1);
      expect(res.status).not.toHaveBeenCalledWith(403);
    });

    test('should allow global admin with no org membership to remove any member', async () => {
      mockRemove.mockResolvedValue({ success: true });

      const req = mockReq({
        user: { _id: 'adm', roles: ['user', 'admin'] },
        membership: undefined,
        membershipDoc: { id: 'mem2', role: MEMBERSHIP_ROLES.OWNER },
      });
      const res = mockRes();

      await membershipController.remove(req, res);

      expect(mockRemove).toHaveBeenCalledTimes(1);
      expect(res.status).not.toHaveBeenCalledWith(403);
    });

    test('should allow global admin to remove an owner even without being in the org', async () => {
      mockRemove.mockResolvedValue({ success: true });

      const req = mockReq({
        user: { _id: 'adm', roles: ['admin'] },
        membership: undefined,
        membershipDoc: { id: 'mem2', role: MEMBERSHIP_ROLES.OWNER },
      });
      const res = mockRes();

      await membershipController.remove(req, res);

      expect(mockRemove).toHaveBeenCalledTimes(1);
      expect(res.status).not.toHaveBeenCalledWith(403);
    });
  });

  describe('addMember', () => {
    test('owner can add a plain member → delegates to the service', async () => {
      mockAddMember.mockResolvedValue({ id: 'mNew', status: 'pending', source: 'owner_add' });
      const req = mockReq({ membership: { role: MEMBERSHIP_ROLES.OWNER }, body: { userId: 'u9' } });
      const res = mockRes();

      await membershipController.addMember(req, res);

      expect(mockAddMember).toHaveBeenCalledTimes(1);
      // (organizationId, userId, role, addedBy)
      expect(mockAddMember).toHaveBeenCalledWith('org1', 'u9', MEMBERSHIP_ROLES.MEMBER, 'u1');
      expect(res.status).not.toHaveBeenCalledWith(403);
    });

    test('a member is added by email (email wins over userId)', async () => {
      mockFindUserByExactEmail.mockResolvedValue({ id: 'u9', email: 'ada@x.com' });
      mockAddMember.mockResolvedValue({ id: 'mNew' });
      const req = mockReq({ membership: { role: MEMBERSHIP_ROLES.OWNER }, body: { email: 'ada@x.com', userId: 'other' } });
      const res = mockRes();

      await membershipController.addMember(req, res);

      expect(mockFindUserByExactEmail).toHaveBeenCalledWith('ada@x.com');
      expect(mockAddMember).toHaveBeenCalledWith('org1', 'u9', MEMBERSHIP_ROLES.MEMBER, 'u1');
    });

    test('an email with no account → 404, service not called', async () => {
      mockFindUserByExactEmail.mockResolvedValue(null);
      const req = mockReq({ membership: { role: MEMBERSHIP_ROLES.OWNER }, body: { email: 'none@x.com' } });
      const res = mockRes();

      await membershipController.addMember(req, res);

      expect(res.status).toHaveBeenCalledWith(404);
      expect(mockAddMember).not.toHaveBeenCalled();
    });

    test('admin can add a plain member', async () => {
      mockAddMember.mockResolvedValue({ id: 'mNew' });
      const req = mockReq({ membership: { role: MEMBERSHIP_ROLES.ADMIN }, body: { userId: 'u9' } });
      const res = mockRes();

      await membershipController.addMember(req, res);

      expect(mockAddMember).toHaveBeenCalledTimes(1);
      expect(res.status).not.toHaveBeenCalledWith(403);
    });

    test('a plain MEMBER cannot add anyone → 403, service not called', async () => {
      const req = mockReq({ membership: { role: MEMBERSHIP_ROLES.MEMBER }, body: { userId: 'u9' } });
      const res = mockRes();

      await membershipController.addMember(req, res);

      expect(res.status).toHaveBeenCalledWith(403);
      expect(mockAddMember).not.toHaveBeenCalled();
    });

    test('a non-member (no req.membership) cannot add anyone → 403, fail closed', async () => {
      const req = mockReq({ user: { _id: 'u1', roles: ['user'] }, membership: undefined, body: { userId: 'u9' } });
      const res = mockRes();

      await membershipController.addMember(req, res);

      expect(res.status).toHaveBeenCalledWith(403);
      expect(mockAddMember).not.toHaveBeenCalled();
    });

    test('admin CANNOT add an elevated role (owner/admin) → 403, service not called', async () => {
      const req = mockReq({ membership: { role: MEMBERSHIP_ROLES.ADMIN }, body: { userId: 'u9', role: MEMBERSHIP_ROLES.ADMIN } });
      const res = mockRes();

      await membershipController.addMember(req, res);

      expect(res.status).toHaveBeenCalledWith(403);
      expect(mockAddMember).not.toHaveBeenCalled();
    });

    test('owner CAN add an elevated role', async () => {
      mockAddMember.mockResolvedValue({ id: 'mNew' });
      const req = mockReq({ membership: { role: MEMBERSHIP_ROLES.OWNER }, body: { userId: 'u9', role: MEMBERSHIP_ROLES.OWNER } });
      const res = mockRes();

      await membershipController.addMember(req, res);

      expect(mockAddMember).toHaveBeenCalledWith('org1', 'u9', MEMBERSHIP_ROLES.OWNER, 'u1');
      expect(res.status).not.toHaveBeenCalledWith(403);
    });

    test('global admin can add an elevated role even with no org membership', async () => {
      mockAddMember.mockResolvedValue({ id: 'mNew' });
      const req = mockReq({
        user: { _id: 'adm', roles: ['admin'] },
        membership: undefined,
        body: { userId: 'u9', role: MEMBERSHIP_ROLES.ADMIN },
      });
      const res = mockRes();

      await membershipController.addMember(req, res);

      expect(mockAddMember).toHaveBeenCalledTimes(1);
      expect(res.status).not.toHaveBeenCalledWith(403);
    });

    test('a service rejection keeps its own status (409 duplicate)', async () => {
      mockAddMember.mockRejectedValue(Object.assign(new Error('User is already a member of this organization'), { status: 409 }));
      const req = mockReq({ membership: { role: MEMBERSHIP_ROLES.OWNER }, body: { userId: 'u9' } });
      const res = mockRes();

      await membershipController.addMember(req, res);

      expect(res.status).toHaveBeenCalledWith(409);
    });
  });

  describe('findUserByEmail', () => {
    test('owner gets the email of a matched user, never the account id', async () => {
      mockFindUserByExactEmail.mockResolvedValue({ id: 'u9', email: 'ada@x.com' });
      const req = mockReq({ membership: { role: MEMBERSHIP_ROLES.OWNER }, query: { email: 'ada@x.com' } });
      const res = mockRes();

      await membershipController.findUserByEmail(req, res);

      expect(mockFindUserByExactEmail).toHaveBeenCalledWith('ada@x.com');
      expect(res.status).not.toHaveBeenCalledWith(403);
      expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ message: 'user lookup', data: { email: 'ada@x.com' } }));
    });

    test('a plain MEMBER cannot enumerate users → 403 (CASL read is too broad for this surface)', async () => {
      const req = mockReq({ membership: { role: MEMBERSHIP_ROLES.MEMBER }, query: { email: 'ada@x.com' } });
      const res = mockRes();

      await membershipController.findUserByEmail(req, res);

      expect(res.status).toHaveBeenCalledWith(403);
      expect(mockFindUserByExactEmail).not.toHaveBeenCalled();
    });

    test('missing email query → 422', async () => {
      const req = mockReq({ membership: { role: MEMBERSHIP_ROLES.OWNER }, query: {} });
      const res = mockRes();

      await membershipController.findUserByEmail(req, res);

      expect(res.status).toHaveBeenCalledWith(422);
      expect(mockFindUserByExactEmail).not.toHaveBeenCalled();
    });
  });

  describe('error status (#4304): a failed service call answers the HTTP status the error carries', () => {
    test('list: an unexpected error answers 500, never 422', async () => {
      mockList.mockRejectedValueOnce(new Error('db down'));
      const res = mockRes();
      await membershipController.list(mockReq(), res);
      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json.mock.calls[0][0]).toMatchObject({ message: 'Internal Server Error', errorCode: 'SERVER_ERROR' });
    });

    test('findUserByEmail: an unexpected error answers 500', async () => {
      mockFindUserByExactEmail.mockRejectedValueOnce(new Error('db down'));
      const res = mockRes();
      await membershipController.findUserByEmail(mockReq({ query: { email: 'ada@acme.test' } }), res);
      expect(mockFindUserByExactEmail).toHaveBeenCalledWith('ada@acme.test');
      expect(res.status).toHaveBeenCalledWith(500);
    });

    test('updateRole: a last-owner AppError 409 answers 409 Conflict', async () => {
      mockUpdateRole.mockRejectedValueOnce(new AppError('Organization must have at least one active owner', { status: 409, code: 'CONFLICT' }));
      const res = mockRes();
      await membershipController.updateRole(mockReq({ body: { role: MEMBERSHIP_ROLES.MEMBER } }), res);
      expect(res.status).toHaveBeenCalledWith(409);
      expect(res.json.mock.calls[0][0]).toMatchObject({ message: 'Conflict', errorCode: 'CONFLICT' });
    });

    test('remove: an AppError 403 from the service answers 403 Forbidden', async () => {
      mockRemove.mockRejectedValueOnce(new AppError('You are not a member of this organization', { status: 403, code: 'FORBIDDEN' }));
      const res = mockRes();
      await membershipController.remove(mockReq(), res);
      expect(res.status).toHaveBeenCalledWith(403);
      expect(res.json.mock.calls[0][0]).toMatchObject({ message: 'Forbidden', errorCode: 'FORBIDDEN' });
    });
  });
});

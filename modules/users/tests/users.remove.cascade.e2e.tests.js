/**
 * E2E test: an account deletion never takes an organization away from its other members (#4502),
 * and a member of a removed organization can still sign in (#3709).
 */
import request from 'supertest';
import mongoose from 'mongoose';
import { beforeAll, beforeEach, afterEach, afterAll, describe, test, expect } from '@jest/globals';

import { bootstrap } from '../../../lib/app.js';
import mongooseService from '../../../lib/services/mongoose.js';
import config from '../../../config/index.js';

describe('Account deletion of an organization owner:', () => {
  let app;
  let User;
  let Organization;
  let Membership;
  let owner;
  let member;
  let orgX;
  let membership;
  const password = 'W@os.jsI$Aw3$0m3';
  const originalOrganizations = config.organizations;

  /**
   * Sign a user up, with their own organization.
   * @param {string} name - fixture name
   * @returns {Promise<{agent: Object, id: string, email: string, organization: Object}>} the signed-in user
   */
  const signup = async (name) => {
    const agent = request.agent(app);
    const email = `owner-removal-${name}@test.com`;
    const res = await agent.post('/api/auth/signup').send({ firstName: 'Owner', lastName: 'Removal', email, password, provider: 'local' }).expect(200);
    return { agent, id: res.body.user.id, email, organization: res.body.organization };
  };

  /**
   * Delete every fixture row.
   * @returns {Promise<void>}
   */
  const cleanup = async () => {
    const users = await User.find({ email: /^owner-removal-/ }).select('_id').lean();
    const ids = users.map((u) => u._id);
    const rows = await Membership.find({ userId: { $in: ids } }).lean();
    const orgIds = rows.map((m) => m.organizationId);
    await Membership.deleteMany({ $or: [{ userId: { $in: ids } }, { organizationId: { $in: orgIds } }] });
    await Organization.deleteMany({ _id: { $in: orgIds } });
    await User.deleteMany({ _id: { $in: ids } });
  };

  beforeAll(async () => {
    app = (await bootstrap()).app;
    User = mongoose.model('User');
    Organization = mongoose.model('Organization');
    Membership = mongoose.model('Membership');
    config.organizations = { ...originalOrganizations, enabled: true, domainMatching: false };
    await cleanup();
  });

  beforeEach(async () => {
    owner = await signup('a');
    member = await signup('b');
    orgX = String(owner.organization._id || owner.organization.id);
    membership = await Membership.create({ userId: member.id, organizationId: orgX, role: 'member', status: 'active' });
    await User.updateOne({ _id: member.id }, { $set: { currentOrganization: orgX } });
  });

  afterEach(cleanup);

  afterAll(async () => {
    config.organizations = originalOrganizations;
    await mongooseService.disconnect();
  });

  test('the only owner is refused while another member is there, and nothing is deleted', async () => {
    const { name } = await Organization.findById(orgX).lean();
    const admin = await signup('admin');
    await User.updateOne({ _id: admin.id }, { $set: { roles: ['user', 'admin'] } });

    for (const refused of [owner.agent.delete('/api/users'), admin.agent.delete(`/api/admin/users/${owner.id}`)]) {
      const res = await refused.expect(409);
      expect(res.body.errorCode).toBe('ORGANIZATION_NEEDS_NEW_OWNER');
      expect(res.body.description).toBe(`"${name}" still has other members. Remove them before you delete this account.`);
    }

    expect(await User.exists({ _id: owner.id })).toBeTruthy();
    expect(await Organization.exists({ _id: orgX })).toBeTruthy();
    expect(await Membership.countDocuments({ organizationId: orgX })).toBe(2);
  });

  test('once the members are removed, the account and its organization go', async () => {
    await owner.agent.delete(`/api/organizations/${orgX}/members/${membership.id}`).expect(200);

    await owner.agent.delete('/api/users').expect(200);

    expect(await User.exists({ _id: owner.id })).toBeFalsy();
    expect(await Organization.exists({ _id: orgX })).toBeFalsy();
    await request(app).post('/api/auth/signin').send({ email: member.email, password }).expect(200);
  });

  test('once another owner is named, the account goes and the organization stays', async () => {
    await owner.agent.put(`/api/organizations/${orgX}/members/${membership.id}`).send({ role: 'owner' }).expect(200);

    await owner.agent.delete('/api/users').expect(200);

    expect(await User.exists({ _id: owner.id })).toBeFalsy();
    expect(await Organization.exists({ _id: orgX })).toBeTruthy();
    expect(await Membership.countDocuments({ organizationId: orgX })).toBe(1);
  });

  test('a pending request does not block the deletion', async () => {
    await Membership.updateOne({ _id: membership._id }, { $set: { status: 'pending', source: 'join_request' } });

    await owner.agent.delete('/api/users').expect(200);

    expect(await Organization.exists({ _id: orgX })).toBeFalsy();
  });

  test('with organizations switched off, an account and its hidden organization go as before', async () => {
    config.organizations = { ...config.organizations, enabled: false };
    try {
      const solo = await signup('solo');
      const [{ organizationId }, ...others] = await Membership.find({ userId: solo.id }).lean();
      expect(others).toHaveLength(0);

      await solo.agent.delete('/api/users').expect(200);

      expect(await User.exists({ _id: solo.id })).toBeFalsy();
      expect(await Organization.exists({ _id: organizationId })).toBeFalsy();
      expect(await Membership.countDocuments({ organizationId })).toBe(0);
    } finally {
      config.organizations = { ...config.organizations, enabled: true };
    }
  });

  test('a member whose current organization is removed can still sign in (#3709)', async () => {
    // A second organization, so the "last organization" protection does not answer first.
    const second = await Organization.create({ name: 'Owner removal second', slug: 'owner-removal-second', plan: 'free' });
    await Membership.create({ userId: owner.id, organizationId: second._id, role: 'owner', status: 'active' });

    await owner.agent.delete(`/api/organizations/${orgX}`).expect(200);

    const res = await request(app).post('/api/auth/signin').send({ email: member.email, password }).expect(200);
    const current = res.body.user.currentOrganization?._id || res.body.user.currentOrganization;
    expect(String(current)).not.toBe(orgX);
  });
});

/**
 * Module dependencies.
 */
import path from 'path';
import request from 'supertest';
import mongoose from 'mongoose';
import { jest, beforeAll, beforeEach, afterEach, describe, test, expect } from '@jest/globals';

import { bootstrap } from '../../../lib/app.js';
import mailer from '../../../lib/helpers/mailer/index.js';

/**
 * Approving a join request asks for a verified address when the app sends mail: the address
 * may have changed since the request. Real routes and test database; only the mailer is replaced.
 */
describe('Approve a join request, address verification:', () => {
  const password = 'W@os.jsI$Aw3$0m3';
  let app;
  let UserService;
  let OrganizationsRepository;
  let MembershipRepository;
  let owner;
  let person;
  let ownerAgent;
  let personAgent;
  let organization;

  beforeAll(async () => {
    ({ app } = await bootstrap());
    UserService = (await import(path.resolve('./modules/users/services/users.service.js'))).default;
    OrganizationsRepository = (await import(path.resolve('./modules/organizations/repositories/organizations.repository.js'))).default;
    MembershipRepository = (await import(path.resolve('./modules/organizations/repositories/organizations.membership.repository.js'))).default;
  });

  beforeEach(async () => {
    const key = String(new mongoose.Types.ObjectId());
    /**
     * @desc Sign up an account.
     * @param {string} name - local part of the address
     * @returns {Promise<{agent: Object, user: Object}>} the signed-in agent and its user
     */
    const signup = async (name) => {
      const agent = request.agent(app);
      const res = await agent.post('/api/auth/signup').send({
        firstName: 'Approve', lastName: 'Test', email: `${name}-${key}@example.com`, password, provider: 'local',
      }).expect(200);
      return { agent, user: res.body.user };
    };
    ({ agent: ownerAgent, user: owner } = await signup('approve-owner'));
    ({ agent: personAgent, user: person } = await signup('approve-person'));
    organization = await OrganizationsRepository.create({ name: 'Approve verified', slug: `approve-verified-${key}` });
    await MembershipRepository.create({ userId: owner.id, organizationId: organization._id, role: 'owner', status: 'active' });
    await UserService.updateById(person.id, { emailVerified: true });
    jest.spyOn(mailer, 'isConfigured').mockReturnValue(true);
    jest.spyOn(mailer, 'sendMail').mockResolvedValue({ accepted: ['x'] });
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    await MembershipRepository.deleteMany({ organizationId: organization._id });
    await UserService.remove(person);
    await UserService.remove(owner);
    await OrganizationsRepository.deleteMany({ _id: organization._id });
  });

  /**
   * @desc Ask to join the organization.
   * @returns {Promise<Object>} the pending membership
   */
  const ask = async () => {
    await personAgent.post(`/api/organizations/${organization._id}/requests`).expect(200);
    return MembershipRepository.findOne({ userId: person.id, organizationId: organization._id });
  };
  const approve = ({ _id }) => ownerAgent.put(`/api/organizations/${organization._id}/requests/${_id}/approve`);
  const status = async ({ _id }) => (await MembershipRepository.get(_id)).status;

  test('address verified → approved', async () => {
    const membership = await ask();
    await approve(membership).expect(200);
    expect(await status(membership)).toBe('active');
  });

  test('address changed since the request → refused until the new one is verified', async () => {
    const membership = await ask();
    await personAgent.put('/api/users').send({ email: `new-${person.email}`, currentPassword: password }).expect(200);
    await approve(membership).expect(409);
    expect(await status(membership)).toBe('pending');

    await UserService.updateById(person.id, { emailVerified: true });
    await approve(membership).expect(200);
    expect(await status(membership)).toBe('active');
  });

  test('address not verified → the request can still be rejected', async () => {
    const membership = await ask();
    await UserService.updateById(person.id, { emailVerified: false });
    await ownerAgent.put(`/api/organizations/${organization._id}/requests/${membership._id}/reject`).expect(200);
  });

  test('no mailer → approved, nothing can be verified there', async () => {
    const membership = await ask();
    await UserService.updateById(person.id, { emailVerified: false });
    mailer.isConfigured.mockReturnValue(false);
    await approve(membership).expect(200);
  });
});

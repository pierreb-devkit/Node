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
 * Accepting an invitation asks for a verified address when the app sends mail, as a join
 * request does. Real routes and test database; only the mailer is replaced.
 */
describe('Accept an organization invitation, address verification:', () => {
  let app;
  let UserService;
  let OrganizationsRepository;
  let MembershipRepository;
  let organization;
  let invitee;
  let agent;
  let membership;

  beforeAll(async () => {
    ({ app } = await bootstrap());
    UserService = (await import(path.resolve('./modules/users/services/users.service.js'))).default;
    OrganizationsRepository = (await import(path.resolve('./modules/organizations/repositories/organizations.repository.js'))).default;
    MembershipRepository = (await import(path.resolve('./modules/organizations/repositories/organizations.membership.repository.js'))).default;
  });

  beforeEach(async () => {
    const key = String(new mongoose.Types.ObjectId());
    organization = await OrganizationsRepository.create({ name: 'Accept verified', slug: `accept-verified-${key}` });
    agent = request.agent(app);
    const res = await agent.post('/api/auth/signup').send({
      firstName: 'Accept', lastName: 'Test', email: `accept-verified-${key}@example.com`, password: 'W@os.jsI$Aw3$0m3', provider: 'local',
    }).expect(200);
    invitee = res.body.user;
    membership = await MembershipRepository.create({ userId: invitee.id, organizationId: organization._id, role: 'member', status: 'pending', source: 'owner_add' });
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    await MembershipRepository.deleteMany({ organizationId: organization._id });
    await UserService.remove(invitee);
    await OrganizationsRepository.deleteMany({ _id: organization._id });
  });

  /**
   * @desc Put the account in the given verification state, with the mailer on or off.
   * @param {boolean} emailVerified - The state of the address
   * @param {boolean} mailerOn - Whether the app sends mail
   * @returns {Promise<void>}
   */
  const setup = async (emailVerified, mailerOn) => {
    await UserService.updateById(invitee.id, { emailVerified });
    jest.spyOn(mailer, 'isConfigured').mockReturnValue(mailerOn);
    jest.spyOn(mailer, 'sendMail').mockResolvedValue({ accepted: ['x'] });
  };

  const accept = () => agent.put(`/api/membership-requests/${membership._id}/accept`);
  const status = async () => (await MembershipRepository.get(membership._id)).status;

  test('address not verified → 403, the invitation stays pending and can be accepted later', async () => {
    await setup(false, true);
    await accept().expect(403);
    expect(await status()).toBe('pending');

    await UserService.updateById(invitee.id, { emailVerified: true });
    await accept().expect(200);
    expect(await status()).toBe('active');
  });

  test('address verified → accepted', async () => {
    await setup(true, true);
    await accept().expect(200);
    expect(await status()).toBe('active');
  });

  test.each([
    ['never verified → its pending invitations are withdrawn', false, 0],
    ['verified → its pending invitations are kept', true, 1],
  ])('address changed, the old one was %s', async (_label, emailVerified, left) => {
    await setup(emailVerified, true);
    await agent.put('/api/users').send({ email: `new-${invitee.email}`, currentPassword: 'W@os.jsI$Aw3$0m3' }).expect(200);
    expect(await MembershipRepository.count({ userId: invitee.id, status: 'pending' })).toBe(left);
    // Accepting asks for the new address to be verified in both cases.
    await accept().expect(left ? 403 : 404);
    await UserService.updateById(invitee.id, { emailVerified: true });
    await accept().expect(left ? 200 : 404);
  });

  test('no mailer → accepted, nothing can be verified there', async () => {
    await setup(false, false);
    await accept().expect(200);
    expect(await status()).toBe('active');
  });

  test('address not verified → the invitation can still be declined', async () => {
    await setup(false, true);
    await agent.delete(`/api/membership-requests/${membership._id}`).expect(200);
  });

  test('address not verified, invitation of somebody else → 404, as before', async () => {
    await setup(false, true);
    const other = await MembershipRepository.create({ userId: new mongoose.Types.ObjectId(), organizationId: organization._id, role: 'member', status: 'pending', source: 'owner_add' });
    await agent.put(`/api/membership-requests/${other._id}/accept`).expect(404);
  });
});

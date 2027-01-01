/**
 * Module dependencies.
 */
import path from 'path';
import request from 'supertest';
import mongoose from 'mongoose';
import { jest, beforeAll, beforeEach, afterEach, describe, test, expect } from '@jest/globals';

import { bootstrap } from '../../../lib/app.js';
import config from '../../../config/index.js';
import mails from '../../../lib/helpers/mailer/index.js';

/**
 * A password reset by email verifies the address and sets up the workspace. Runs against
 * the real app and the test database: the one-use guarantee cannot be shown with mocks.
 */
describe('Password reset verifies the address:', () => {
  const newPassword = 'NewP@ss!Word123';
  const originalOrganizations = config.organizations;
  let app;
  let UserService;
  let User;
  let Organization;
  let Membership;
  let created;
  let orgIds;

  beforeAll(async () => {
    ({ app } = await bootstrap());
    UserService = (await import(path.resolve('./modules/users/services/users.service.js'))).default;
    User = mongoose.model('User');
    Organization = mongoose.model('Organization');
    Membership = mongoose.model('Membership');
  });

  beforeEach(() => {
    config.organizations = { ...originalOrganizations, enabled: true, autoCreate: true };
    jest.spyOn(mails, 'isConfigured').mockReturnValue(true);
    jest.spyOn(mails, 'sendMail').mockResolvedValue({ accepted: ['x'] });
    orgIds = [];
  });

  afterEach(async () => {
    config.organizations = originalOrganizations;
    jest.restoreAllMocks();
    const memberships = await Membership.find({ userId: created._id }).lean();
    await Membership.deleteMany({ userId: created._id });
    await Organization.deleteMany({ _id: { $in: [...orgIds, ...memberships.map((m) => m.organizationId)] } });
    await User.deleteOne({ _id: created._id });
  });

  /**
   * @desc Create a user holding a live reset token.
   * @param {Object} fields - Fields over the defaults.
   * @returns {Promise<string>} The reset token.
   */
  const withToken = async (fields = {}) => {
    const token = `reset-${new mongoose.Types.ObjectId()}`;
    created = await User.create({
      firstName: 'Reset',
      lastName: 'Verify',
      email: `reset-verify-${new mongoose.Types.ObjectId()}@example.com`,
      provider: 'local',
      emailVerified: false,
      resetPasswordToken: token,
      resetPasswordExpires: new Date(Date.now() + 3600000),
      ...fields,
    });
    return token;
  };

  /**
   * @desc Reset the password.
   * @param {string} token - The reset token.
   * @returns {import('supertest').Test} The request.
   */
  const reset = (token) => request(app).post('/api/auth/reset').send({ token, newPassword });

  test('requests sent together with one token: one succeeds, one workspace', async () => {
    const token = await withToken();
    const statuses = (await Promise.all([reset(token), reset(token), reset(token)])).map((res) => res.status).sort();
    expect(statuses).toEqual([200, 400, 400]);
    expect(await Membership.countDocuments({ userId: created._id })).toBe(1);
  });

  test('drops the linked sign-ins of an address nobody had proved, keeps them otherwise', async () => {
    const additionalProvidersData = { google: { sub: 'g-1' } };
    await reset(await withToken({ additionalProvidersData })).expect(200);
    expect((await User.findById(created._id).lean()).additionalProvidersData).toBeUndefined();
    await Membership.deleteMany({ userId: created._id });
    await User.deleteOne({ _id: created._id });

    await reset(await withToken({ additionalProvidersData, emailVerified: true })).expect(200);
    expect((await User.findById(created._id).lean()).additionalProvidersData).toEqual(additionalProvidersData);
    expect(await Membership.countDocuments({ userId: created._id })).toBe(0);
  });

  test('answers the current organization of the user, not the first one', async () => {
    const token = await withToken();
    for (const name of ['first', 'second']) {
      const org = await Organization.create({ name, slug: `${name}-${created._id}`, createdBy: created._id });
      orgIds.push(org._id);
      await Membership.create({ userId: created._id, organizationId: org._id, role: 'member', status: 'active' });
    }
    await User.updateOne({ _id: created._id }, { currentOrganization: orgIds[1] });

    const res = await reset(token).expect(200);
    const { currentOrganization } = res.body.user;
    expect(String(currentOrganization?._id ?? currentOrganization)).toBe(String(orgIds[1]));
  });

  test('still answers with a session when the user cannot be read again', async () => {
    const token = await withToken();
    jest.spyOn(UserService, 'get').mockRejectedValueOnce(new Error('db down'));
    const res = await reset(token).expect(200);
    expect(res.headers['set-cookie'][0]).toMatch(/^TOKEN=/);
    expect(res.body.user.emailVerified).toBe(true);
  });

  test('refuses the token when the address changed since it was read', async () => {
    const token = await withToken();
    const stale = await UserService.getBrut({ resetPasswordToken: token });
    await User.updateOne({ _id: created._id }, { email: `moved-${created._id}@example.com` });

    expect(await UserService.consumeResetPasswordToken(stale, token, 'hash')).toBeNull();
    const after = await User.findById(created._id).lean();
    expect(after.email).toBe(`moved-${created._id}@example.com`);
    expect(after.emailVerified).toBe(false);
  });

  test('verifies the address with sign-in off, and opens no session', async () => {
    const token = await withToken();
    const { in: signIn } = config.sign;
    config.sign.in = false;
    try {
      const res = await reset(token).expect(200);
      expect(res.headers['set-cookie']).toBeUndefined();
      expect(res.body.user).toBeUndefined();
    } finally {
      config.sign.in = signIn;
    }
    expect((await User.findById(created._id).lean()).emailVerified).toBe(true);
    expect(await Membership.countDocuments({ userId: created._id })).toBe(1);
  });
});

/**
 * Module dependencies.
 */
import path from 'path';
import request from 'supertest';
import mongoose from 'mongoose';
import { jest, beforeAll, beforeEach, afterEach, describe, test, expect } from '@jest/globals';

import { bootstrap } from '../../../lib/app.js';
import mailer from '../../../lib/helpers/mailer/index.js';
import config from '../../../config/index.js';

/**
 * A request that started before a password change must not outlive it: neither its renewed
 * session nor its save. Runs on the real app and the test database.
 */
describe('Requests that overlap a password change:', () => {
  const password = 'W@os.jsI$Aw3$0m3';
  let app;
  let UserService;
  let UploadsService;
  let OrganizationCrudService;
  let AuthService;
  let User;
  let agent;
  let user;

  beforeAll(async () => {
    ({ app } = await bootstrap());
    UserService = (await import(path.resolve('./modules/users/services/users.service.js'))).default;
    UploadsService = (await import(path.resolve('./modules/uploads/services/uploads.service.js'))).default;
    AuthService = (await import(path.resolve('./modules/auth/services/auth.service.js'))).default;
    OrganizationCrudService = (await import(path.resolve('./modules/organizations/services/organizations.crud.service.js'))).default;
    User = mongoose.model('User');
  });

  beforeEach(async () => {
    agent = request.agent(app);
    const res = await agent.post('/api/auth/signup').send({
      firstName: 'Race', lastName: 'Test', email: `pwd-race-${new mongoose.Types.ObjectId()}@example.com`, password, provider: 'local',
    }).expect(200);
    ({ user } = res.body);
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    await UserService.remove(user);
  });

  /**
   * @desc Change the password as a reset does, in the next second: session dates are whole seconds.
   * @returns {Promise<void>}
   */
  const changePassword = async () => {
    await new Promise((resolve) => { setTimeout(resolve, 1100); });
    await User.updateOne({ _id: user.id }, { password: await AuthService.hashPassword('NewP@ss!Word123'), passwordChangedAt: new Date() });
  };

  test('a session renewed during the change is refused after it', async () => {
    const original = OrganizationCrudService.autoSetCurrentOrganization;
    jest.spyOn(OrganizationCrudService, 'autoSetCurrentOrganization').mockImplementationOnce(async (...args) => {
      await changePassword();
      return original(...args);
    });
    await agent.get('/api/auth/token').expect(200);
    await agent.get('/api/auth/token').expect(401);
  });

  test('a session renewed by an organization switch during the change is refused after it', async () => {
    const { currentOrganization } = await User.findById(user.id).lean();
    const original = OrganizationCrudService.switchOrganization;
    jest.spyOn(OrganizationCrudService, 'switchOrganization').mockImplementationOnce(async (...args) => {
      await changePassword();
      return original(...args);
    });
    await agent.post(`/api/organizations/${currentOrganization}/switch`).expect(200);
    await agent.get('/api/auth/token').expect(401);
  });

  test('a renewed session keeps working, with a later end', async () => {
    const first = await agent.get('/api/auth/token').expect(200);
    await new Promise((resolve) => { setTimeout(resolve, 1100); });
    const second = await agent.get('/api/auth/token').expect(200);
    expect(second.body.tokenExpiresIn).toBeGreaterThan(first.body.tokenExpiresIn);
    const [, payload] = second.headers['set-cookie'][0].match(/^TOKEN=[^.]+\.([^.]+)\./);
    const { exp } = JSON.parse(Buffer.from(payload, 'base64url'));
    expect(Math.abs(exp * 1000 - second.body.tokenExpiresIn)).toBeLessThan(2000);
    await agent.get('/api/auth/token').expect(200);
  });

  test('a save of a user read before the change is refused and restores nothing', async () => {
    const stale = await UserService.getBrut({ id: user.id });
    await changePassword();
    const outcome = await UserService.update(stale, { firstName: 'Late', email: `late-${user.email}` }).catch((err) => err);
    const after = await User.findById(user.id).lean();
    expect(await AuthService.comparePassword('NewP@ss!Word123', after.password)).toBe(true);
    expect(after.email).toBe(user.email);
    expect(after.firstName).toBe('Race');
    expect(outcome).toMatchObject({ status: 409 });
  });

  test('an avatar change that is refused keeps the current file', async () => {
    await agent.post('/api/users/avatar').attach('avatar', './modules/users/tests/img/default.jpeg').expect(200);
    const { avatar } = await User.findById(user.id).lean();
    const original = UserService.update;
    jest.spyOn(UserService, 'update').mockImplementationOnce(async (...args) => {
      await changePassword();
      return original(...args);
    });
    await agent.delete('/api/users/avatar').expect(409);
    expect((await User.findById(user.id).lean()).avatar).toBe(avatar);
    expect(await UploadsService.get(avatar)).toBeTruthy();
  });

  test('a replaced avatar is saved even when the old file cannot be deleted', async () => {
    const send = () => agent.post('/api/users/avatar').attach('avatar', './modules/users/tests/img/default.jpeg');
    await send().expect(200);
    const { avatar } = await User.findById(user.id).lean();
    jest.spyOn(UploadsService, 'remove').mockRejectedValue(new Error('down'));
    await send().expect(200);
    expect((await User.findById(user.id).lean()).avatar).not.toBe(avatar);
    await agent.delete('/api/users/avatar').expect(200);
    expect((await User.findById(user.id).lean()).avatar).toBe('');
  });

  test('a save of an account read before its first password is refused', async () => {
    await User.updateOne({ _id: user.id }, { $unset: { password: 1 } });
    const stale = await UserService.getBrut({ id: user.id });
    await UserService.update(await UserService.getBrut({ id: user.id }), { firstName: 'Free' });
    await changePassword();
    await expect(UserService.update(stale, { firstName: 'Late' })).rejects.toMatchObject({ status: 409 });
    expect((await User.findById(user.id).lean()).firstName).toBe('Free');
  });

  test.each(['604800', '7d'])('a session is renewed when its length is the text %s', async (text) => {
    const { expiresIn } = config.jwt;
    config.jwt.expiresIn = text;
    try {
      await agent.get('/api/auth/token').expect(200);
      await agent.get('/api/auth/token').expect(200);
    } finally {
      config.jwt.expiresIn = expiresIn;
    }
  });

  test('a save that repeats an address changed in the meantime leaves the new one', async () => {
    jest.spyOn(mailer, 'isConfigured').mockReturnValue(true);
    jest.spyOn(mailer, 'sendMail').mockResolvedValue({ accepted: [] });
    const stale = await UserService.getBrut({ id: user.id });
    const email = `new-${user.email}`;
    await UserService.update(await UserService.getBrut({ id: user.id }), { email });
    const { emailVerificationToken } = await User.findById(user.id).lean();
    expect(emailVerificationToken).toBeTruthy();
    const saved = await UserService.update(stale, { firstName: 'Late', email: user.email });
    expect(saved).toMatchObject({ firstName: 'Late', email });
    expect(await User.findById(user.id).lean()).toMatchObject({ firstName: 'Late', email, emailVerified: false, emailVerificationToken });
  });

  test.each([{ emailVerified: true }, { emailVerificationToken: 'signup-token' }])('a verification of the address read before a change is refused: %j', async (edit) => {
    jest.spyOn(mailer, 'isConfigured').mockReturnValue(true);
    jest.spyOn(mailer, 'sendMail').mockResolvedValue({ accepted: [] });
    const stale = await UserService.getBrut({ id: user.id });
    await UserService.update(await UserService.getBrut({ id: user.id }), { email: `new-${user.email}` });
    const before = await User.findById(user.id).lean();
    await expect(UserService.update(stale, edit, 'recover')).rejects.toMatchObject({ status: 409 });
    expect(await User.findById(user.id).lean()).toMatchObject({ emailVerified: false, emailVerificationToken: before.emailVerificationToken });
  });

  test('a save writes only its own fields', async () => {
    const stale = await UserService.getBrut({ id: user.id });
    await User.updateOne({ _id: user.id }, { roles: ['user', 'admin'], lastName: 'Kept' });
    const saved = await UserService.update(stale, { firstName: 'Only' });
    expect(saved).toMatchObject({ firstName: 'Only', lastName: 'Kept', roles: ['user', 'admin'] });
  });
});

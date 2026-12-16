/**
 * Module dependencies.
 */
import { jest, describe, beforeAll, beforeEach, afterEach, afterAll, test, expect } from '@jest/globals';
import request from 'supertest';
import path from 'path';

import { bootstrap } from '../../../lib/app.js';
import mongooseService from '../../../lib/services/mongoose.js';
import mailer from '../../../lib/helpers/mailer/index.js';

const MINUTE = 60000;

describe('Account mails leave once in a row:', () => {
  const emails = ['mail-cooldown@test.com', 'mail-cooldown-new@test.com'];
  let UserService;
  let agent;
  let user;
  let sendMail;

  /** @returns {Promise<Object>} The full user document */
  const readUser = () => UserService.getBrut({ id: user.id });

  /**
   * @desc Mails sent so far for one template.
   * @param {string} template - Template name
   * @returns {Array<Object>} The mails
   */
  const sent = (template) => sendMail.mock.calls.map(([mail]) => mail).filter((mail) => mail.template === template);

  /**
   * @desc Poll until a condition holds (the mails leave in the background).
   * @param {Function} condition - May be async
   * @returns {Promise<void>}
   */
  const waitFor = async (condition) => {
    for (let i = 0; i < 250; i += 1) {
      if (await condition()) return;
      await new Promise((resolve) => { setTimeout(resolve, 20); });
    }
    throw new Error('condition not met');
  };

  /** @returns {Promise<void>} Leave time for a background mail that must not be sent. */
  const settle = () => new Promise((resolve) => { setTimeout(resolve, 300); });

  /**
   * @desc Ask for a password reset mail.
   * @param {string} email - The address
   * @returns {Promise<Object>} The response body
   */
  const forgot = async (email) => (await agent.post('/api/auth/forgot').send({ email }).expect(200)).body;

  /** @returns {Promise<Object>} The response body of a verification re-send */
  const resend = async () => (await agent.post('/api/auth/resend-verification').expect(200)).body;

  /**
   * @desc Move a saved expiry back, as if its mail had left earlier.
   * @param {string} field - The expiry field
   * @param {number} ms - How long
   * @returns {Promise<void>}
   */
  const moveBack = async (field, ms) => {
    const current = await readUser();
    await UserService.updateById(user.id, { [field]: new Date(current[field].getTime() - ms) });
  };

  beforeAll(async () => {
    const init = await bootstrap();
    UserService = (await import(path.resolve('./modules/users/services/users.service.js'))).default;
    agent = request.agent(init.app);
  });

  beforeEach(async () => {
    for (const email of emails) {
      const stale = await UserService.getBrut({ email });
      if (stale) await UserService.remove(stale);
    }
    jest.spyOn(mailer, 'isConfigured').mockReturnValue(true);
    sendMail = jest.spyOn(mailer, 'sendMail').mockImplementation(async (mail) => ({ accepted: [mail.to] }));
    const res = await agent
      .post('/api/auth/signup')
      .send({ firstName: 'Mail', lastName: 'Cooldown', email: emails[0], password: 'W@os.jsI$Aw3$0m3', provider: 'local' })
      .expect(200);
    user = res.body.user;
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    await UserService.remove(user);
  });

  afterAll(async () => {
    await mongooseService.disconnect();
  });

  test('forgot: should send one mail, keep its link, and give the same answer each time', async () => {
    const first = await forgot(emails[0]);
    await waitFor(() => sent('reset-password-email').length === 1);
    const { resetPasswordToken } = await readUser();

    const second = await forgot(emails[0]);
    await settle();

    expect(second).toEqual(first);
    expect(sent('reset-password-email')).toHaveLength(1);
    expect((await readUser()).resetPasswordToken).toBe(resetPasswordToken);
    expect(sent('reset-password-email')[0].params.url).toContain(resetPasswordToken);
  });

  test('forgot: should send one mail for requests that arrive together', async () => {
    await Promise.all(Array.from({ length: 8 }, () => forgot(emails[0])));
    await waitFor(() => sent('reset-password-email').length >= 1);
    await settle();

    expect(sent('reset-password-email')).toHaveLength(1);
  });

  test('forgot: should send a new mail a few minutes later', async () => {
    await forgot(emails[0]);
    await waitFor(() => sent('reset-password-email').length === 1);
    await moveBack('resetPasswordExpires', 6 * MINUTE);

    await forgot(emails[0]);
    await waitFor(() => sent('reset-password-email').length === 2);
  });

  test('forgot: should send a new mail right after one that failed', async () => {
    sendMail.mockRejectedValueOnce(new Error('mail down'));
    await forgot(emails[0]);
    await waitFor(async () => {
      const { resetPasswordExpires } = await readUser();
      return resetPasswordExpires && resetPasswordExpires.getTime() < Date.now() + 56 * MINUTE;
    });

    await forgot(emails[0]);
    await waitFor(() => sent('reset-password-email').length === 2);
  });

  test('forgot: should mail an address that was just changed', async () => {
    await forgot(emails[0]);
    await waitFor(() => sent('reset-password-email').length === 1);
    await agent.put('/api/users').send({ email: emails[1], currentPassword: 'W@os.jsI$Aw3$0m3' }).expect(200);

    await forgot(emails[1]);
    await waitFor(() => sent('reset-password-email').length === 2);
    expect(sent('reset-password-email')[1].to).toBe(emails[1]);
  });

  test('verification: should not send again right after signup, and keep the first link', async () => {
    const { emailVerificationToken } = await readUser();
    expect(sent('verify-email')).toHaveLength(1);

    expect((await resend()).data).toEqual({ status: true });

    expect(sent('verify-email')).toHaveLength(1);
    expect((await readUser()).emailVerificationToken).toBe(emailVerificationToken);
  });

  test('verification: should send again a few minutes later', async () => {
    await moveBack('emailVerificationExpires', 6 * MINUTE);

    await resend();

    expect(sent('verify-email')).toHaveLength(2);
    expect(sent('verify-email')[1].params.url).toContain((await readUser()).emailVerificationToken);
  });

  test('verification: should send again right after one that failed', async () => {
    await moveBack('emailVerificationExpires', 6 * MINUTE);
    sendMail.mockRejectedValueOnce(new Error('mail down'));
    await agent.post('/api/auth/resend-verification').expect(500);

    await resend();

    expect(sent('verify-email')).toHaveLength(3);
  });

  test('verification: should send again right after one the mail server refused', async () => {
    await moveBack('emailVerificationExpires', 6 * MINUTE);
    sendMail.mockResolvedValueOnce({ accepted: [] });
    await agent.post('/api/auth/resend-verification').expect(400);

    await resend();

    expect(sent('verify-email')).toHaveLength(3);
  });

  test('verification: should still answer when a failed mail cannot be recorded', async () => {
    await moveBack('emailVerificationExpires', 6 * MINUTE);
    const UserRepository = (await import(path.resolve('./modules/users/repositories/users.repository.js'))).default;
    jest.spyOn(UserRepository, 'setMailTokenExpiry').mockRejectedValueOnce(new Error('db down'));
    sendMail.mockRejectedValueOnce(new Error('mail down'));

    await agent.post('/api/auth/resend-verification').expect(500);
  });

  test('verification: should mail an address changed right after signup, even when the first try fails', async () => {
    sendMail.mockRejectedValueOnce(new Error('mail down'));
    await agent.put('/api/users').send({ email: emails[1], currentPassword: 'W@os.jsI$Aw3$0m3' }).expect(200);
    expect(sent('verify-email')[1].to).toBe(emails[1]);
    await waitFor(async () => (await readUser()).emailVerificationExpires.getTime() < Date.now() + (24 * 60 - 4) * MINUTE);

    await resend();

    expect(sent('verify-email')).toHaveLength(3);
    expect(sent('verify-email')[2].to).toBe(emails[1]);
  });
});

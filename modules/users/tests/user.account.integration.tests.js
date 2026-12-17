/**
 * Module dependencies.
 */
import request from 'supertest';
import path from 'path';
import _ from 'lodash';
import jwt from 'jsonwebtoken';
import { jest } from '@jest/globals';

import config from '../../../config/index.js';
import { bootstrap } from '../../../lib/app.js';
import mongooseService from '../../../lib/services/mongoose.js';

/**
 * Unit tests
 */
describe('User integration tests:', () => {
  let UserService = null;
  let app; // Express app instance for fresh (unauthenticated) requests (#3472)
  let agent;
  let credentials;
  let user;
  let userEdited;
  let _user;
  let _userEdited;

  //  init
  //  init
  beforeAll(async () => {
    try {
      const init = await bootstrap();
      UserService = (await import(path.resolve('./modules/users/services/users.service.js'))).default;
      app = init.app;
      agent = request.agent(app);
    } catch (err) {
      console.log(err);
      expect(err).toBeFalsy();
    }
  });

  /**
   * User routes tests
   */
  describe('Logged', () => {
    beforeEach(async () => {
      // users credentials
      credentials = [
        {
          email: 'account@test.com',
          password: 'W@os.jsI$Aw3$0m3',
        },
        {
          email: 'account2@test.com',
          password: 'W@os.jsI$Aw3$0m3',
        },
      ];

      // users
      _user = {
        firstName: 'First',
        lastName: 'Last',
        email: credentials[0].email,
        password: credentials[0].password,
        provider: 'local',
      };
      _userEdited = _.clone(_user);
      _userEdited.email = credentials[1].email;
      _userEdited.password = credentials[1].password;

      // add user
      try {
        const result = await agent.post('/api/auth/signup').send(_user).expect(200);
        user = result.body.user;
      } catch (err) {
        console.log(err);
        expect(err).toBeFalsy();
      }
    });

    test('should be able to change user own password successfully', async () => {
      const newPassword = 'Waos.azs@^:SA3$&2';
      try {
        const result = await agent
          .post('/api/users/password')
          .send({
            newPassword,
            verifyPassword: newPassword,
            currentPassword: credentials[0].password,
          })
          .expect(200);
        expect(result.body.message).toBe('Password changed successfully');
      } catch (err) {
        expect(err).toBeFalsy();
      }

      // Regression guard (#3925): the STORED password must be a bcrypt hash,
      // never the raw plaintext. updatePassword previously persisted the
      // plaintext verbatim (the model has no pre-save hash hook), which both
      // stored credentials in the clear and locked the user out on next signin.
      // This shipped undetected precisely because no test read the persisted
      // value — assert the hash format at rest, then confirm via signin oracle.
      try {
        const stored = await UserService.getBrut({ id: user.id });
        expect(stored.password).toMatch(/^\$2[aby]\$/);
        expect(stored.password).not.toBe(newPassword);

        // Runtime oracle: the NEW password authenticates, the OLD one does not.
        await request(app).post('/api/auth/signin').send({ email: credentials[0].email, password: newPassword }).expect(200);
        await request(app).post('/api/auth/signin').send({ email: credentials[0].email, password: credentials[0].password }).expect(401);
      } catch (err) {
        console.log(err);
        expect(err).toBeFalsy();
      }
    });

    test('should date the password change and keep the session it opens', async () => {
      const earlier = jwt.sign({ userId: user.id, iat: Math.floor(Date.now() / 1000) - 60 }, config.jwt.secret, { expiresIn: config.jwt.expiresIn });
      const readToken = (cookie) => request(app).get('/api/auth/token').set('Cookie', cookie);
      await readToken(`TOKEN=${earlier}`).expect(200); // no date yet: nothing changes

      const newPassword = 'Waos.azs@^:SA3$&2';
      const result = await agent
        .post('/api/users/password')
        .send({ newPassword, verifyPassword: newPassword, currentPassword: credentials[0].password })
        .expect(200);

      expect((await UserService.getBrut({ id: user.id })).passwordChangedAt).toBeInstanceOf(Date);
      await readToken(`TOKEN=${earlier}`).expect(401);
      await readToken(result.headers['set-cookie'][0].split(';')[0]).expect(200);
    });

    test('should not be able to change user own password if wrong verifyPassword is given', async () => {
      try {
        const result = await agent
          .post('/api/users/password')
          .send({
            newPassword: '1234567890Aa$',
            verifyPassword: '1234567890-ABC-123-Aa$',
            currentPassword: credentials[0].password,
          })
          .expect(422);
        expect(result.body.message).toEqual('Unprocessable Entity');
        expect(result.body.description).toBe('Passwords do not match');
      } catch (err) {
        console.log(err);
        expect(err).toBeFalsy();
      }
    });

    test('should not be able to change user own password if wrong currentPassword is given', async () => {
      try {
        const result = await agent
          .post('/api/users/password')
          .send({
            newPassword: '1234567890Aa$',
            verifyPassword: '1234567890Aa$',
            currentPassword: 'some_wrong_passwordAa$',
          })
          .expect(422);
        expect(result.body.message).toEqual('Unprocessable Entity');
        expect(result.body.description).toBe('Current password is incorrect');
      } catch (err) {
        console.log(err);
        expect(err).toBeFalsy();
      }
    });

    test('should limit password change attempts per user and leave sign-in and other users as they are', async () => {
      const { max } = config.rateLimit.passwordChange;
      const wrong = { newPassword: 'Waos.azs@^:SA3$&2', verifyPassword: 'Waos.azs@^:SA3$&2', currentPassword: 'some_wrong_passwordAa$' };
      for (let i = 0; i < max; i += 1) await agent.post('/api/users/password').send(wrong).expect(422);
      await agent.post('/api/users/password').send({ ...wrong, currentPassword: credentials[0].password }).expect(429);

      // sign-in keeps its own count
      await request(app).post('/api/auth/signin').send({ email: credentials[0].email, password: credentials[0].password }).expect(200);

      // the limit follows the user, not the address the request comes from
      const otherAgent = request.agent(app);
      const other = await otherAgent.post('/api/auth/signup').send({ ..._user, email: 'account-other@test.com' }).expect(200);
      try {
        await otherAgent.post('/api/users/password').send(wrong).expect(422);
      } finally {
        await UserService.remove(other.body.user);
      }
    });

    test('should not be able to change user own password if no new password is at all given', async () => {
      try {
        const result = await agent
          .post('/api/users/password')
          .send({
            newPassword: '',
            verifyPassword: '',
            currentPassword: credentials[0].password,
          })
          .expect(422);
        expect(result.body.message).toEqual('Schema validation error');
        expect(result.body.description).toBe('Password must not be blank. ');
      } catch (err) {
        console.log(err);
        expect(err).toBeFalsy();
      }
    });

    test('should not be able to change user own password successfully if new password is too easy', async () => {
      try {
        const result = await agent
          .post('/api/users/password')
          .send({
            newPassword: 'OpenSource',
            verifyPassword: 'OpenSource',
            currentPassword: credentials[0].password,
          })
          .expect(422);
        expect(result.body.message).toEqual('Unprocessable Entity');
        expect(result.body.description).toBe('Password too weak.');
        expect(JSON.parse(result.body.error).details).toBeInstanceOf(Array);
      } catch (err) {
        console.log(err);
        expect(err).toBeFalsy();
      }
    });

    test('should be able to get own user details successfully', async () => {
      try {
        const result = await agent.get('/api/users/me').expect(200);
        expect(result.body.type).toBe('success');
        expect(result.body.message).toBe('user get');
        expect(result.body.data).toBeInstanceOf(Object);
        expect(result.body.data.email).toBe(user.email);
        expect(result.body.data.password).toBeFalsy();
      } catch (err) {
        console.log(err);
        expect(err).toBeFalsy();
      }
    });

    // #3963: providerData holds OAuth access+refresh tokens (see
    // auth/strategies/auth.{google,apple}.strategy.js). A local-signup user's providerData
    // is an empty object, which would trivially pass a naive "is it falsy" check —
    // simulate a linked OAuth account (real tokens) to prove the leak is actually
    // closed, not just absent because this fixture never had anything to leak.
    test('should NOT include providerData (OAuth tokens) in /me response', async () => {
      try {
        await UserService.updateById(user.id, {
          providerData: { accessToken: 'leaked-me-access-token', refreshToken: 'leaked-me-refresh-token' },
        });

        const result = await agent.get('/api/users/me').expect(200);
        expect(result.body.data.providerData).toBeUndefined();
        expect(JSON.stringify(result.body.data)).not.toContain('leaked-me-access-token');
        expect(JSON.stringify(result.body.data)).not.toContain('leaked-me-refresh-token');

        // legit fields still present
        expect(result.body.data.email).toBe(user.email);
        expect(result.body.data.id).toBe(String(user.id));
        expect(result.body.data.roles).toBeInstanceOf(Array);
      } catch (err) {
        console.log(err);
        expect(err).toBeFalsy();
      }
    });

    test('should include terms in user details after signing them', async () => {
      // Sign terms first (written straight to the stored user — no route sets it)
      const mongoose = (await import('mongoose')).default;
      await mongoose.model('User').updateOne({ _id: user.id }, { terms: new Date() });

      // Then get user — terms should be populated
      try {
        const result = await agent.get('/api/users/me').expect(200);
        expect(result.body.data.terms).toBeDefined();
      } catch (err) {
        console.log(err);
        expect(err).toBeFalsy();
      }
    });

    test('should be able to update own user details', async () => {
      const userUpdate = {
        firstName: 'userUpdateFirst',
        lastName: 'userUpdateLast',
      };

      try {
        const result = await agent.put('/api/users').send(userUpdate).expect(200);
        expect(result.body.type).toBe('success');
        expect(result.body.message).toBe('user updated');
        expect(result.body.data).toBeInstanceOf(Object);
        expect(result.body.data.firstName).toBe('userUpdateFirst');
        expect(result.body.data.lastName).toBe('userUpdateLast');
        expect(result.body.data.roles).toBeInstanceOf(Array);
        expect(result.body.data.roles).toHaveLength(1);
        expect(result.body.data.roles).toEqual(expect.arrayContaining(['user']));
        expect(result.body.data.id).toBe(String(user.id));
      } catch (err) {
        console.log(err);
        expect(err).toBeFalsy();
      }
    });

    test('should not be able to update own user details with existing email', async () => {
      try {
        const result = await agent.post('/api/auth/signup').send(_userEdited).expect(200);
        userEdited = result.body.user;
      } catch (err) {
        console.log(err);
        expect(err).toBeFalsy();
      }

      try {
        const userUpdate = {
          firstName: _userEdited.firstName,
          lastName: _userEdited.lastName,
          email: _user.email,
          currentPassword: _userEdited.password,
        };

        const result = await agent.put('/api/users').send(userUpdate).expect(422);
        expect(result.body.message).toEqual('Unprocessable Entity');
        expect(result.body.description).toBe('Email already exists.');
      } catch (err) {
        console.log(err);
        expect(err).toBeFalsy();
      }

      try {
        await UserService.remove(userEdited);
      } catch (err) {
        console.log(err);
        expect(err).toBeFalsy();
      }
    });

    test('should not be able to update secure fields', async () => {
      try {
        const userUpdate = {
          firstName: 'adminUpdateFirst',
          lastName: 'adminUpdateLast',
          password: 'Aw3$0m3P@sswordWaos',
          created: new Date(2000, 9, 9),
          resetPasswordToken: 'tweeked-reset-token',
        };

        await agent.put('/api/users').send(userUpdate).expect(200);
      } catch (err) {
        console.log(err);
        expect(err).toBeFalsy();
      }

      try {
        const result = await UserService.get(user);

        expect(result.password).toBe(user.password);
        expect(result.createdAt.getTime()).toBe(new Date(user.createdAt).getTime());
        expect(result.resetPasswordToken).toBeFalsy();
      } catch (err) {
        console.log(err);
        expect(err).toBeFalsy();
      }
    });

    // #4162 — emailPreferences is on the self-editable profile allowlist: a client
    // CAN change its own product-email opt-out via the same PUT /api/users surface.
    test('should be able to update own emailPreferences via PUT /api/users', async () => {
      try {
        const result = await agent.put('/api/users').send({ emailPreferences: { onboarding: true, news: false } }).expect(200);
        expect(result.body.data.emailPreferences).toEqual({ onboarding: true, news: false });
      } catch (err) {
        console.log(err);
        expect(err).toBeFalsy();
      }

      try {
        const raw = await UserService.getBrut({ id: user.id });
        expect(raw.emailPreferences.onboarding).toBe(true);
        expect(raw.emailPreferences.news).toBe(false);
      } catch (err) {
        console.log(err);
        expect(err).toBeFalsy();
      }
    });

    // #4162 — emailPreferences is writable, but that must not open the door to
    // anything else: roles stays mass-assignment-blocked even in the SAME request.
    test('mass-assignment is still blocked for other fields when emailPreferences is also sent', async () => {
      try {
        await agent.put('/api/users').send({ emailPreferences: { onboarding: true, news: true }, roles: ['admin'] }).expect(200);
      } catch (err) {
        console.log(err);
        expect(err).toBeFalsy();
      }

      try {
        const raw = await UserService.getBrut({ id: user.id });
        expect(raw.roles).toEqual(['user']);
        expect(raw.emailPreferences.news).toBe(true);
      } catch (err) {
        console.log(err);
        expect(err).toBeFalsy();
      }
    });

    // #4162 follow-up (Vue#4708) — GET /api/auth/token is a SEPARATE read path from
    // PUT /api/users: it re-derives req.user via the JWT strategy's `getBrut()`,
    // a real mongoose document whose `emailPreferences` is a nested subdocument
    // (unlike `complementary`, which is `Mixed`). The `me()`/PUT round-trip above
    // doesn't exercise that path, and that gap is exactly what let the explicit
    // allowlist in auth.controller.js#token omit the field despite #4168 adding it
    // everywhere else. This proves the real end-to-end shape: a stored opt-out
    // survives a token refresh, not just the sanitized plain-object projection.
    test('should return the stored emailPreferences from GET /api/auth/token after a PUT /api/users update', async () => {
      try {
        await agent.put('/api/users').send({ emailPreferences: { onboarding: true, news: false } }).expect(200);
      } catch (err) {
        console.log(err);
        expect(err).toBeFalsy();
      }

      try {
        const result = await agent.get('/api/auth/token').expect(200);
        expect(result.body.user.emailPreferences).toEqual({ onboarding: true, news: false });
      } catch (err) {
        console.log(err);
        expect(err).toBeFalsy();
      }
    });

    // P8a / E20: referredBy is a server-only referral field — a client must never be
    // able to self-assign a referrer via the self-update endpoint. It is absent from
    // config.whitelists.users.update, so removeSensitive strips it. This proves the
    // whitelist blocks it (the deliverable is the test, not new stripping code).
    test('should NOT be able to set referredBy via PUT /api/users (server-only referral field)', async () => {
      try {
        const userUpdate = {
          firstName: 'refUpdateFirst',
          referredBy: '64b2f0000000000000000abc', // attacker-supplied referrer id
        };
        await agent.put('/api/users').send(userUpdate).expect(200);
      } catch (err) {
        console.log(err);
        expect(err).toBeFalsy();
      }

      try {
        // Read the raw doc — the whitelisted firstName landed, referredBy did NOT.
        const result = await UserService.getBrut({ id: user.id });
        expect(result.firstName).toBe('refUpdateFirst');
        expect(result.referredBy == null).toBe(true);
      } catch (err) {
        console.log(err);
        expect(err).toBeFalsy();
      }
    });

    test('should be able to remove current user', async () => {
      // Init user edited
      _userEdited.email = 'register_new_user_@test.com';

      try {
        const result = await agent.post('/api/auth/signup').send(_userEdited).expect(200);
        userEdited = result.body.user;

        expect(result.body.user._id).toBe(result.body.user.id);
        expect(result.body.user.email).toBe(_userEdited.email);
        expect(result.body.user.provider).toBe('local');
        expect(result.body.user.roles).toBeInstanceOf(Array);
        expect(result.body.user.roles).toHaveLength(1);
        expect(result.body.user.roles).toEqual(expect.arrayContaining(['user']));
      } catch (err) {
        console.log(err);
        expect(err).toBeFalsy();
      }

      // delete user
      try {
        const result = await agent.delete('/api/users').expect(200);

        expect(result.body.type).toBe('success');
        expect(result.body.message).toBe('user deleted');
        expect(result.body.data.id).toBe(userEdited.id);
        expect(result.body.data.deletedCount).toBe(1);
      } catch (err) {
        console.log(err);
        expect(err).toBeFalsy();
      }
    });

    test('should be able to change profile avatar if signed in', async () => {
      try {
        const result = await agent.post('/api/users/avatar').attach('avatar', './modules/users/tests/img/default.jpeg').expect(200);
        expect(result.body.type).toBe('success');
        expect(result.body.message).toBe('profile avatar updated');
        expect(result.body.data).toBeInstanceOf(Object);
        expect(typeof result.body.data.avatar).toBe('string');
        expect(result.body.data.id).toBe(String(user.id));

        await agent.delete(`/api/uploads/${result.body.data.avatar}`).expect(200);
      } catch (err) {
        expect(err).toBeFalsy();
      }
    });

    test('should not be able to change profile avatar if attach a avatar with a different field name', async () => {
      try {
        const result = await agent.post('/api/users/avatar').attach('fieldThatDoesntWork', './modules/users/tests/img/default.jpeg').expect(422);
        expect(result.body.message).toEqual('Unprocessable Entity');
        expect(result.body.description).toEqual('Unexpected file field.');
      } catch (err) {
        expect(err).toBeFalsy();
      }
    });

    test('should not be able to upload a non-image file as a profile avatar', async () => {
      try {
        const result = await agent.post('/api/users/avatar').attach('avatar', './modules/users/tests/img/text-file.txt').expect(422);
        expect(result.body.message).toEqual('Unprocessable Entity');
        expect(result.body.description).toEqual('Only image/png,image/jpeg,image/jpg,image/gif files allowed.');
      } catch (err) {
        expect(err).toBeFalsy();
      }
    });

    test('should be able to remove profile avatar when user has no avatar', async () => {
      try {
        const result = await agent.delete('/api/users/avatar').expect(200);
        expect(result.body.type).toBe('success');
        expect(result.body.message).toBe('profile avatar updated');
        expect(result.body.data.avatar).toBeFalsy();
      } catch (err) {
        console.log(err);
        expect(err).toBeFalsy();
      }
    });

    test('should be able to remove profile avatar when user has an existing avatar', async () => {
      // First upload an avatar
      let avatarFilename;
      try {
        const uploadResult = await agent.post('/api/users/avatar').attach('avatar', './modules/users/tests/img/default.jpeg').expect(200);
        avatarFilename = uploadResult.body.data.avatar;
        expect(avatarFilename).toBeDefined();
      } catch (err) {
        console.log(err);
        expect(err).toBeFalsy();
      }

      // Then remove it
      try {
        const result = await agent.delete('/api/users/avatar').expect(200);
        expect(result.body.type).toBe('success');
        expect(result.body.message).toBe('profile avatar updated');
        expect(result.body.data.avatar).toBeFalsy();
      } catch (err) {
        console.log(err);
        expect(err).toBeFalsy();
      }
    });

    // TOFIX issue on supertest for large file https://github.com/ladjs/supertest/issues/824
    // test('should not be able to change profile avatar to too big of a file', async () => {
    //   try {
    //     const result = await agent.post('/api/users/avatar').attach('avatar', './modules/users/tests/img/default-big.jpeg').expect(422);
    //     expect(result.body.message).toEqual('Unprocessable Entity');
    //     expect(result.body.description).toEqual('Only files lower than 0.05mo are allowed.');
    //   } catch (err) {
    //     console.log('toto', err);
    //     expect(err).toBeFalsy();
    //   }
    // });

    afterEach(async () => {
      // del user
      try {
        await UserService.remove(user);
      } catch (err) {
        console.log(err);
      }
    });
  });

  // Unauthenticated ("logged out") route tests. Use a fresh `request(app)` per
  // test instead of the shared `agent` so a stale cookie from a previous
  // describe block (user deleted in afterEach) can never invalidate subsequent
  // authenticated tests in later describes. See #3472.
  describe('Logout', () => {
    test('should not be able to change user own password if not signed in', async () => {
      try {
        await request(app)
          .post('/api/users/password')
          .send({
            newPassword: '1234567890Aa$',
            verifyPassword: '1234567890Aa$',
            currentPassword: 'W@os.jsI$Aw3$0m3',
          })
          .expect(401);
        // TODO error message
        // result.body.message.should.equal('User is not signed in');
      } catch (err) {
        expect(err).toBeFalsy();
        console.log(err);
      }
    });

    test('should not be able to get any user details if not logged in', async () => {
      try {
        await request(app).get('/api/users/me').expect(401);
        // TODO error message
        // result.body.message.should.equal('User is not signed in');
      } catch (err) {
        expect(err).toBeFalsy();
        console.log(err);
      }
    });

    test('should not be able to update own user details if not logged-in', async () => {
      try {
        const userUpdate = {
          firstName: 'user_update_first',
          lastName: 'user_update_last',
        };

        await request(app).put('/api/users').send(userUpdate).expect(401);
        // TODO error message
        // result.body.message.should.equal('User is not signed in');
      } catch (err) {
        expect(err).toBeFalsy();
        console.log(err);
      }
    });

    test('should not be able to update own user profile avatar without being logged-in', async () => {
      try {
        await request(app).post('/api/users/avatar').send({}).expect(401);
        // TODO error message
        // result.body.message.should.equal('User is not signed in');
      } catch (err) {
        expect(err).toBeFalsy();
        console.log(err);
      }
    });

    test('should be able to get a users stats', async () => {
      try {
        const result = await request(app).get('/api/users/stats').expect(200);
        expect(result.body.type).toBe('success');
        expect(result.body.message).toBe('users stats');
      } catch (err) {
        expect(err).toBeFalsy();
        console.log(err);
      }
    });
  });

  describe('Errors', () => {
    let errorUser;

    beforeAll(async () => {
      try {
        const result = await agent.post('/api/auth/signup').send({
          firstName: 'Error',
          lastName: 'User',
          email: 'accounterror@test.com',
          password: 'W@os.jsI$Aw3$0m3',
          provider: 'local',
        }).expect(200);
        errorUser = result.body.user;
        // set bio and position so me() controller branches are covered
        await agent.put('/api/users').send({
          firstName: 'Error',
          lastName: 'User',
          bio: 'Test bio',
          position: 'developer',
        }).expect(200);
      } catch (err) {
        console.log(err);
        expect(err).toBeFalsy();
      }
    });

    test('should return 500 when remove fails', async () => {
      jest.spyOn(UserService, 'remove').mockRejectedValueOnce(new Error('DB error'));
      const result = await agent.delete('/api/users').expect(500);
      expect(result.body.type).toBe('error');
      expect(result.body.message).toBe('Internal Server Error');
      expect(result.body.description).toBe('DB error.');
    });

    test('should return 500 when stats returns an error', async () => {
      jest.spyOn(UserService, 'stats').mockResolvedValueOnce({ err: new Error('DB error') });
      const result = await agent.get('/api/users/stats').expect(500);
      expect(result.body.type).toBe('error');
      expect(result.body.message).toBe('Internal Server Error');
      expect(result.body.description).toBe('DB error.');
    });

    test('should return 500 when updatePassword fails', async () => {
      jest.spyOn(UserService, 'update').mockRejectedValueOnce(new Error('DB error'));
      const result = await agent.post('/api/users/password').send({
        currentPassword: 'W@os.jsI$Aw3$0m3',
        newPassword: 'NewP@ss!W0rd123',
        verifyPassword: 'NewP@ss!W0rd123',
      }).expect(500);
      expect(result.body.type).toBe('error');
      expect(result.body.message).toBe('Internal Server Error');
      expect(result.body.description).toBe('DB error.');
    });

    test('should return 422 when updatePassword has mismatched passwords', async () => {
      const result = await agent.post('/api/users/password').send({
        currentPassword: 'W@os.jsI$Aw3$0m3',
        newPassword: 'NewP@ss!W0rd123',
        verifyPassword: 'DifferentP@ss!W0rd',
      }).expect(422);
      expect(result.body.type).toBe('error');
      expect(result.body.message).toBe('Unprocessable Entity');
      expect(result.body.description).toBe('Passwords do not match');
    });

    test('should return bio and position in me response', async () => {
      const result = await agent.get('/api/users/me').expect(200);
      expect(result.body.data.bio).toBe('Test bio');
      expect(result.body.data.position).toBe('developer');
    });

    test('should return 500 when removeAvatar update fails', async () => {
      jest.spyOn(UserService, 'update').mockRejectedValueOnce(new Error('DB error'));
      const result = await agent.delete('/api/users/avatar').expect(500);
      expect(result.body.type).toBe('error');
      expect(result.body.message).toBe('Internal Server Error');
      expect(result.body.description).toBe('DB error.');
    });

    afterAll(async () => {
      try {
        await UserService.remove(errorUser);
      } catch (_) { /* cleanup – ignore errors */ }
    });
  });

  // Mongoose disconnect
  afterAll(async () => {
    try {
      await mongooseService.disconnect();
    } catch (err) {
      console.log(err);
      expect(err).toBeFalsy();
    }
  });
});

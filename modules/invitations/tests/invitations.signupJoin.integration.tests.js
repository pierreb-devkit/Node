/**
 * Module dependencies.
 */
import request from 'supertest';
import path from 'path';
import mongoose from 'mongoose';
import passport from 'passport';

import { beforeAll, afterAll, beforeEach, afterEach, describe, test, expect, jest } from '@jest/globals';
import { bootstrap } from '../../../lib/app.js';
import config from '../../../config/index.js';
import mails from '../../../lib/helpers/mailer/index.js';

/**
 * Signup join — real HTTP routes, real DB.
 *
 * A person signing up through an ORGANIZATION invitation joins that organization with the
 * invited role: no personal workspace, no signup grant (no org created by them), current
 * organization = the org. Matrix: local token × {verification off, strict + mailer (join at
 * verifyEmail)}, open vs closed signup, OAuth with and without the invite link, revoked / expired /
 * already-claimed token, org removed before the join. The platform (no-org) invite is unchanged.
 */
describe('Invitations signup join:', () => {
  let app;
  let UserService;
  let MembershipRepository;
  let OrganizationsRepository;
  let InvitationsService;
  let InvitationRepository;
  let Invitation;

  const password = 'W@os.jsI$Aw3$0m3';
  const suffix = Date.now();
  const email = (name) => `sjoin-${name}-${suffix}@test.com`;

  const savedOrganizations = { ...config.organizations };
  const savedUp = config.sign.up;
  const savedCap = config.sign.cap;
  const savedInvitations = { ...config.invitations };

  let owner;
  let ownerAgent;
  let org;
  let orgId;
  const createdOrgIds = [];
  const userKeys = new Set();

  /**
   * @desc Local signup through the HTTP route, optionally with an invite token.
   * @param {string} key - fixture key (email local part)
   * @param {string} [token] - invite token, sent as `?inviteToken=`
   * @returns {Promise<Object>} supertest response
   */
  const signup = (key, token) => {
    userKeys.add(key);
    return request(app)
      .post(`/api/auth/signup${token ? `?inviteToken=${token}` : ''}`)
      .send({ firstName: key, lastName: 'Tester', email: email(key), password, provider: 'local' });
  };

  /**
   * @desc Create an org invitation for `key` (as the org owner) and read its token from the DB.
   * @param {string} key - fixture key
   * @param {string} [role] - invited role
   * @returns {Promise<Object>} the invitation document (with token)
   */
  const invite = async (key, role) => {
    await ownerAgent.post(`/api/organizations/${orgId}/invitations`).send({ email: email(key), ...(role ? { role } : {}) }).expect(200);
    return Invitation.findOne({ email: email(key) });
  };

  /**
   * @desc Assert the user joined the invited org: one ACTIVE membership in it with `role`,
   * current organization = org, and no organization created by them (no personal workspace,
   * so no signup grant).
   * @param {string} key - fixture key
   * @param {string} role - expected role
   * @returns {Promise<Object>} the user (brut)
   */
  const expectJoined = async (key, role) => {
    const user = await UserService.getBrut({ email: email(key) });
    const memberships = await MembershipRepository.list({ userId: user._id });
    expect(memberships).toHaveLength(1);
    expect(String(memberships[0].organizationId._id || memberships[0].organizationId)).toBe(String(orgId));
    expect(memberships[0]).toMatchObject({ role, status: 'active' });
    expect(String(memberships[0].addedBy?._id || memberships[0].addedBy)).toBe(String(owner.id));
    expect(String(user.currentOrganization)).toBe(String(orgId));
    expect(await OrganizationsRepository.list({ createdBy: user._id })).toHaveLength(0);
    return user;
  };

  /**
   * @desc Assert the user got a personal workspace (owner of an org they created), not the invited org.
   * @param {string} key - fixture key
   * @returns {Promise<void>}
   */
  const expectPersonalWorkspace = async (key) => {
    const user = await UserService.getBrut({ email: email(key) });
    const memberships = await MembershipRepository.list({ userId: user._id });
    expect(memberships).toHaveLength(1);
    expect(memberships[0].role).toBe('owner');
    const ownOrgId = String(memberships[0].organizationId._id || memberships[0].organizationId);
    expect(ownOrgId).not.toBe(String(orgId));
    expect(String(user.currentOrganization)).toBe(ownOrgId);
    createdOrgIds.push(ownOrgId);
  };

  beforeAll(async () => {
    const init = await bootstrap();
    app = init.app;
    UserService = (await import(path.resolve('./modules/users/services/users.service.js'))).default;
    MembershipRepository = (await import(path.resolve('./modules/organizations/repositories/organizations.membership.repository.js'))).default;
    OrganizationsRepository = (await import(path.resolve('./modules/organizations/repositories/organizations.repository.js'))).default;
    InvitationsService = (await import(path.resolve('./modules/invitations/services/invitations.service.js'))).default;
    InvitationRepository = (await import(path.resolve('./modules/invitations/repositories/invitations.repository.js'))).default;
    Invitation = mongoose.model('Invitation');

    config.organizations = { ...savedOrganizations, enabled: true, domainMatching: false, emailVerification: { mode: 'strict' } };
    config.sign.up = true;
    config.sign.cap = null;
    config.invitations = { ...savedInvitations, userFacing: false };

    const mailerSpy = jest.spyOn(mails, 'isConfigured').mockReturnValue(false);
    ownerAgent = request.agent(app);
    userKeys.add('owner');
    const res = await ownerAgent
      .post('/api/auth/signup')
      .send({ firstName: 'owner', lastName: 'Tester', email: email('owner'), password, provider: 'local' })
      .expect(200);
    mailerSpy.mockRestore();
    owner = res.body.user;
    org = res.body.organization;
    orgId = org.id || org._id;
    createdOrgIds.push(orgId);
  });

  beforeEach(() => {
    config.sign.up = true;
    config.organizations.emailVerification = { mode: 'strict' };
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  afterAll(async () => {
    jest.restoreAllMocks();
    config.organizations = savedOrganizations;
    config.sign.up = savedUp;
    config.sign.cap = savedCap;
    config.invitations = savedInvitations;
    try {
      await Invitation.deleteMany({ email: { $regex: `-${suffix}@` } });
      for (const id of createdOrgIds) {
        await MembershipRepository.deleteMany({ organizationId: id });
        await OrganizationsRepository.deleteMany({ _id: id });
      }
      for (const key of userKeys) {
        const u = await UserService.getBrut({ email: email(key) });
        if (u) {
          await MembershipRepository.deleteMany({ userId: u._id });
          await OrganizationsRepository.deleteMany({ createdBy: u._id });
          await UserService.remove(u);
        }
      }
    } catch (_) { /* cleanup */ }
  });

  describe('local signup, verification off (no mailer)', () => {
    test('closed signup + org token → joins the org with the invited role, invite accepted', async () => {
      const inv = await invite('closed', 'admin');
      config.sign.up = false;
      const res = await signup('closed', inv.token);
      expect(res.status).toBe(200);
      expect(String(res.body.organization._id || res.body.organization.id)).toBe(String(orgId));
      expect(res.body.joined).toBe(true);
      expect(res.body.user.currentOrganization).toBeDefined();
      const user = await expectJoined('closed', 'admin');
      const after = await Invitation.findById(inv._id);
      expect(after.status).toBe('accepted');
      expect(String(after.acceptedUserId)).toBe(String(user._id));
      expect(user.referredBy ?? null).toBeNull();
    });

    test('open signup + org token (userFacing off) → the token is still claimed and the user joins', async () => {
      const inv = await invite('open', 'member');
      const res = await signup('open', inv.token);
      expect(res.status).toBe(200);
      await expectJoined('open', 'member');
      expect((await Invitation.findById(inv._id)).status).toBe('accepted');
    });

    test('open signup with the invited email but NO token → personal workspace, invite stays pending', async () => {
      const inv = await invite('notoken');
      const res = await signup('notoken');
      expect(res.status).toBe(200);
      expect(res.body.joined).toBe(false);
      await expectPersonalWorkspace('notoken');
      expect((await Invitation.findById(inv._id)).status).toBe('pending');
    });

    test('a claim left in flight on the email (stale, or another request) never joins a no-token signup', async () => {
      const inv = await invite('foreignclaim', 'admin');
      await InvitationRepository.claim(inv.token);
      const res = await signup('foreignclaim');
      expect(res.status).toBe(200);
      await expectPersonalWorkspace('foreignclaim');
      const after = await Invitation.findById(inv._id);
      expect(after.status).toBe('pending');
      expect(after.acceptedUserId ?? null).toBeNull();
    });

    test('provisioning fails after the join → account and membership rolled back, claim released', async () => {
      const inv = await invite('joinfail', 'admin');
      const membersBefore = (await MembershipRepository.list({ organizationId: orgId })).length;
      jest.spyOn(UserService, 'updateById').mockRejectedValueOnce(new Error('boom'));
      const res = await signup('joinfail', inv.token);
      expect(res.status).toBeGreaterThanOrEqual(400);
      expect(await UserService.getBrut({ email: email('joinfail') })).toBeFalsy();
      expect(await MembershipRepository.list({ organizationId: orgId })).toHaveLength(membersBefore);
      const after = await Invitation.findById(inv._id);
      expect(after.status).toBe('pending');
      expect(after.consumingAt ?? null).toBeNull();
    });
  });

  describe('local signup, strict verification + mailer', () => {
    beforeEach(() => {
      jest.spyOn(mails, 'isConfigured').mockReturnValue(true);
      jest.spyOn(mails, 'sendMail').mockResolvedValue({ accepted: ['x'] });
    });

    test('nothing joins at signup (never auto-verified); the join happens at verifyEmail', async () => {
      const inv = await invite('strict', 'admin');
      config.sign.up = false;
      const res = await signup('strict', inv.token);
      expect(res.status).toBe(200);
      expect(res.body.organization).toBeNull();
      expect(res.body.emailVerificationRequired).toBe(true);
      let user = await UserService.getBrut({ email: email('strict') });
      expect(user.emailVerified).toBe(false);
      expect(await MembershipRepository.list({ userId: user._id })).toHaveLength(0);
      expect((await Invitation.findById(inv._id)).status).toBe('accepted');

      await request(app).post(`/api/auth/verify-email/${user.emailVerificationToken}`).expect(200);
      user = await expectJoined('strict', 'admin');
      expect(user.emailVerified).toBe(true);
    });

    test('verification mode off + mailer → joins at signup, still not auto-verified', async () => {
      config.organizations.emailVerification = { mode: 'off' };
      const inv = await invite('modeoff');
      const res = await signup('modeoff', inv.token);
      expect(res.status).toBe(200);
      const user = await expectJoined('modeoff', 'member');
      expect(user.emailVerified).toBe(false);
    });

    test('verification mode off: a member removed after signup does not rejoin at verifyEmail', async () => {
      config.organizations.emailVerification = { mode: 'off' };
      const inv = await invite('removed', 'admin');
      expect((await signup('removed', inv.token)).body.joined).toBe(true);
      let user = await UserService.getBrut({ email: email('removed') });
      const [membership] = await MembershipRepository.list({ userId: user._id });
      await ownerAgent.delete(`/api/organizations/${orgId}/members/${membership._id}`).expect(200);

      user = await UserService.getBrut({ email: email('removed') });
      await request(app).post(`/api/auth/verify-email/${user.emailVerificationToken}`).expect(200);
      const after = await MembershipRepository.list({ userId: user._id });
      expect(after.some((m) => String(m.organizationId?._id || m.organizationId) === String(orgId))).toBe(false);
    });

    describe('a former member', () => {
      /**
       * @desc Sign up through an org invite, verify, and sign in
       * @param {string} key - fixture key
       * @param {string} role - invited role
       * @returns {Promise<{agent: Object, inv: Object, userId: string, membershipId: string}>} joined member context
       */
      const joinAs = async (key, role) => {
        const inv = await invite(key, role);
        expect((await signup(key, inv.token)).status).toBe(200);
        const { emailVerificationToken } = await UserService.getBrut({ email: email(key) });
        await request(app).post(`/api/auth/verify-email/${emailVerificationToken}`).expect(200);
        const user = await expectJoined(key, role);
        const [membership] = await MembershipRepository.list({ userId: user._id });
        const agent = request.agent(app);
        await agent.post('/api/auth/signin').send({ email: email(key), password }).expect(200);
        return { agent, inv, userId: String(user._id), membershipId: String(membership._id) };
      };

      /**
       * @desc Change the account email and verify the new address
       * @param {Object} member - context from joinAs
       * @param {string} key - fixture key of the new address
       * @returns {Promise<void>}
       */
      const changeEmail = async ({ agent, userId }, key) => {
        await agent.put('/api/users').send({ email: email(key), currentPassword: password }).expect(200);
        const { emailVerified, emailVerificationToken } = await UserService.getBrut({ id: userId });
        expect(emailVerified).toBe(false);
        await request(app).post(`/api/auth/verify-email/${emailVerificationToken}`).expect(200);
      };

      /**
       * @desc Assert the user is not a member of the invited org (and track their own workspace)
       * @param {string} userId - the former member
       * @returns {Promise<void>}
       */
      const expectOut = async (userId) => {
        const ids = (await MembershipRepository.list({ userId })).map((m) => String(m.organizationId?._id || m.organizationId));
        expect(ids).not.toContain(String(orgId));
        createdOrgIds.push(...ids);
      };

      test('removed by the owner → stays out after an email change, also back to the first address', async () => {
        const member = await joinAs('former', 'member');
        await ownerAgent.delete(`/api/organizations/${orgId}/members/${member.membershipId}`).expect(200);
        expect((await Invitation.findById(member.inv._id)).status).toBe('revoked');

        await changeEmail(member, 'former-new');
        await expectOut(member.userId);
        await changeEmail(member, 'former');
        await expectOut(member.userId);
      });

      test('left by themselves after a role change → stays out after an email change', async () => {
        const member = await joinAs('leaver', 'owner');
        await ownerAgent.put(`/api/organizations/${orgId}/members/${member.membershipId}`).send({ role: 'member' }).expect(200);
        await member.agent.post(`/api/organizations/${orgId}/leave`).expect(200);
        expect((await Invitation.findById(member.inv._id)).status).toBe('revoked');

        await changeEmail(member, 'leaver-new');
        userKeys.add('leaver-new');
        await expectOut(member.userId);
      });

      test('a removal leaves the invitations of the other members alone', async () => {
        const stays = await joinAs('stays', 'member');
        const goes = await joinAs('goes', 'member');
        await ownerAgent.delete(`/api/organizations/${orgId}/members/${goes.membershipId}`).expect(200);
        expect((await Invitation.findById(stays.inv._id)).status).toBe('accepted');
        expect((await Invitation.findById(goes.inv._id)).status).toBe('revoked');
      });
    });

    test('invite revoked while the signup runs (finalize lands nothing) → signup fails, no account, no membership', async () => {
      config.organizations.emailVerification = { mode: 'off' };
      const inv = await invite('revoking');
      jest.spyOn(InvitationRepository, 'finalize').mockResolvedValue(null);
      const res = await signup('revoking', inv.token);
      expect(res.status).toBe(403);
      expect(await UserService.getBrut({ email: email('revoking') })).toBeFalsy();
      const members = await MembershipRepository.list({ organizationId: orgId });
      expect(members.some((m) => m.userId?.email === email('revoking'))).toBe(false);
    });

    test('org removed between signup and verifyEmail → personal workspace at verification, no crash', async () => {
      const ownerB = await UserService.getBrut({ email: email('owner') });
      const tmpOrg = await OrganizationsRepository.create({ name: 'Temp', slug: `temp-${suffix}`, domain: '', plan: 'free', createdBy: ownerB._id });
      createdOrgIds.push(String(tmpOrg._id));
      await MembershipRepository.create({ userId: ownerB._id, organizationId: tmpOrg._id, role: 'owner', status: 'active' });
      await ownerAgent.post(`/api/organizations/${tmpOrg._id}/invitations`).send({ email: email('orggone') }).expect(200);
      const inv = await Invitation.findOne({ email: email('orggone') });

      const res = await signup('orggone', inv.token);
      expect(res.status).toBe(200);
      await OrganizationsRepository.deleteMany({ _id: tmpOrg._id });
      await MembershipRepository.deleteMany({ organizationId: tmpOrg._id });

      const user = await UserService.getBrut({ email: email('orggone') });
      await request(app).post(`/api/auth/verify-email/${user.emailVerificationToken}`).expect(200);
      await expectPersonalWorkspace('orggone');
    });
  });

  describe('token states (closed signup)', () => {
    beforeEach(() => { config.sign.up = false; });

    test('revoked token → signup refused (404), no account', async () => {
      const inv = await invite('revoked');
      await ownerAgent.delete(`/api/organizations/${orgId}/invitations/${inv._id}`).expect(200);
      const res = await signup('revoked', inv.token);
      expect(res.status).toBe(404);
      expect(await UserService.getBrut({ email: email('revoked') })).toBeFalsy();
    });

    test('expired token → signup refused (404)', async () => {
      const inv = await invite('expired');
      await Invitation.updateOne({ _id: inv._id }, { $set: { expiresAt: new Date(Date.now() - 1000) } });
      const res = await signup('expired', inv.token);
      expect(res.status).toBe(404);
    });

    test('already-claimed token (in flight elsewhere) → signup refused, no account', async () => {
      const inv = await invite('claimed');
      await InvitationRepository.claim(inv.token);
      const res = await signup('claimed', inv.token);
      expect(res.status).toBe(404);
      expect(await UserService.getBrut({ email: email('claimed') })).toBeFalsy();
    });

    test('revoked open signup token → personal workspace (the token simply no longer counts)', async () => {
      config.sign.up = true;
      const inv = await invite('revokedopen');
      await ownerAgent.delete(`/api/organizations/${orgId}/invitations/${inv._id}`).expect(200);
      const res = await signup('revokedopen', inv.token);
      expect(res.status).toBe(200);
      await expectPersonalWorkspace('revokedopen');
    });
  });

  describe('resolver edges', () => {
    test('invite revoked between claim and join → nothing to join', async () => {
      const inv = await invite('midrevoke');
      await InvitationRepository.claim(inv.token);
      const fakeUser = { id: String(new mongoose.Types.ObjectId()), email: email('midrevoke') };
      const ctx = { inviteId: String(inv._id) };
      expect(await InvitationsService.resolveSignupMembership(fakeUser, ctx)).toMatchObject({ role: 'member' });
      await InvitationsService.revokeForOrganization(String(orgId));
      expect(await InvitationsService.resolveSignupMembership(fakeUser, ctx)).toBeNull();
    });

    test('a claimed invite resolves only for the signup that claimed it (its id), never by email alone', async () => {
      const inv = await invite('claimbound');
      await InvitationRepository.claim(inv.token);
      const fakeUser = { id: String(new mongoose.Types.ObjectId()), email: email('claimbound') };
      expect(await InvitationsService.resolveSignupMembership(fakeUser)).toBeNull();
      expect(await InvitationsService.resolveSignupMembership(fakeUser, { inviteId: String(new mongoose.Types.ObjectId()) })).toBeNull();
      expect(await InvitationsService.resolveSignupMembership(fakeUser, { inviteId: String(inv._id) })).toMatchObject({ role: 'member' });
    });

    test('an unclaimed pending invite for the email never resolves', async () => {
      await invite('unclaimed');
      const fakeUser = { id: String(new mongoose.Types.ObjectId()), email: email('unclaimed') };
      expect(await InvitationsService.resolveSignupMembership(fakeUser)).toBeNull();
    });
  });

  describe('OAuth, through the provider strategies', () => {
    const savedOAuth = config.oAuth;
    let profile;

    beforeAll(async () => {
      config.oAuth = {
        ...savedOAuth,
        google: { clientID: 'id', clientSecret: 'secret' },
        apple: { clientID: 'id', teamID: 'team', keyID: 'key', callbackURL: 'https://api.example.com/api/auth/apple/callback', privateKeyLocation: '/dev/null' },
      };
      for (const name of ['google', 'apple']) {
        (await import(path.resolve(`./modules/auth/strategies/auth.${name}.strategy.js`))).default();
      }
      const google = passport._strategy('google');
      google._oauth2.getOAuthAccessToken = (_code, _params, cb) => cb(null, 'access', 'refresh', {});
      google.userProfile = (_token, done) => done(null, {
        name: { givenName: profile.key, familyName: 'OAuth' },
        emails: [{ value: profile.email }],
        _json: { sub: `sjoin-${profile.key}-${suffix}`, email: profile.email, email_verified: true },
      });
      const apple = passport._strategy('apple');
      apple._oauth2.getOAuthAccessToken = (_code, _params, cb) => cb(null, 'access', 'refresh', {
        sub: `sjoin-${profile.key}-${suffix}`, email: profile.email, email_verified: true,
      });
    });

    afterAll(() => {
      passport.unuse('google');
      passport.unuse('apple');
      config.oAuth = savedOAuth;
    });

    /**
     * @desc Sign up through the provider, over the two HTTP routes, in one browser.
     * @param {string} key - fixture key (the provider answers this person's verified email)
     * @param {string} [token] - invite token of the link the person came from
     * @param {string} [strategy] - 'google' or 'apple'
     * @param {string[]} [extraCookies] - cookies the browser adds on the callback
     * @returns {Promise<Object>} supertest response of the callback
     */
    const oauthSignup = async (key, token, strategy = 'google', extraCookies = []) => {
      userKeys.add(key);
      profile = { key, email: email(key) };
      const begin = await request(app).get(`/api/auth/${strategy}${token ? `?inviteToken=${token}` : ''}`).expect(302);
      const kept = begin.headers['set-cookie'].map((c) => c.split(';')[0]).filter((c) => !c.endsWith('='));
      const cookies = [...kept, ...extraCookies];
      const state = new URL(begin.headers.location).searchParams.get('state');
      const res = strategy === 'apple'
        ? await request(app).post('/api/auth/apple/callback').type('form').set('Cookie', cookies).send({ code: 'abc', state, user: JSON.stringify({ name: { firstName: key, lastName: 'OAuth' }, email: email(key) }) })
        : await request(app).get(`/api/auth/google/callback?code=abc&state=${state}`).set('Cookie', cookies);
      expect(res.status).toBe(302);
      expect(res.headers['set-cookie'].some((c) => c.startsWith('TOKEN='))).toBe(true);
      expect(res.headers['set-cookie'].some((c) => c.startsWith('OAUTH_INVITE=;'))).toBe(true);
      return res;
    };

    /**
     * @desc Assert the person has their own workspace and one pending invitation to the org.
     * @param {string} key - fixture key
     * @param {string} role - invited role
     * @returns {Promise<Object>} the pending membership
     */
    const expectOffered = async (key, role) => {
      const user = await UserService.getBrut({ email: email(key) });
      const memberships = await MembershipRepository.list({ userId: user._id });
      expect(memberships).toHaveLength(2);
      const orgOf = (m) => String(m.organizationId._id || m.organizationId);
      const pending = memberships.find((m) => orgOf(m) === String(orgId));
      const own = memberships.find((m) => orgOf(m) !== String(orgId));
      createdOrgIds.push(orgOf(own));
      expect(own).toMatchObject({ role: 'owner', status: 'active' });
      expect(String(user.currentOrganization)).toBe(orgOf(own));
      expect(pending).toMatchObject({ role, status: 'pending', source: 'owner_add' });
      expect(String(pending.addedBy?._id || pending.addedBy)).toBe(String(owner.id));
      return pending;
    };

    test.each(['google', 'apple'])('%s, from the invite link, closed signup → joins the org with the invited role', async (strategy) => {
      const key = `oauthlink${strategy}`;
      const inv = await invite(key, 'admin');
      config.sign.up = false;
      await oauthSignup(key, inv.token, strategy);
      await expectJoined(key, 'admin');
      expect((await Invitation.findById(inv._id)).status).toBe('accepted');
    });

    test('from the invite link, open signup → the user joins', async () => {
      const inv = await invite('oauthopen');
      await oauthSignup('oauthopen', inv.token);
      await expectJoined('oauthopen', 'member');
      expect((await Invitation.findById(inv._id)).status).toBe('accepted');
    });

    test.each([['open', true], ['closed', false]])('without the link, %s signup → own workspace, the invitation waits for the person', async (label, up) => {
      const key = `oauthnolink${label}`;
      const inv = await invite(key, 'admin');
      config.sign.up = up;
      const res = await oauthSignup(key);
      const pending = await expectOffered(key, 'admin');
      expect((await Invitation.findById(inv._id)).status).toBe('revoked');

      const session = res.headers['set-cookie'].find((c) => c.startsWith('TOKEN=')).split(';')[0];
      await request(app).put(`/api/membership-requests/${pending._id}/accept`).set('Cookie', session).expect(200);
      expect((await MembershipRepository.get(pending._id))).toMatchObject({ role: 'admin', status: 'active' });
    });

    test('without the link, invitation withdrawn while the signup runs → nothing pending', async () => {
      const inv = await invite('oauthwithdrawn', 'admin');
      const create = UserService.create;
      jest.spyOn(UserService, 'create').mockImplementationOnce(async (...args) => {
        await InvitationRepository.revoke(inv._id);
        return create(...args);
      });
      await oauthSignup('oauthwithdrawn');
      await expectPersonalWorkspace('oauthwithdrawn');
    });

    test('with the link of another person → no join through it, their invitation is untouched', async () => {
      const other = await invite('oauthother', 'admin');
      const own = await invite('oauthwronglink');
      await oauthSignup('oauthwronglink', other.token);
      await expectOffered('oauthwronglink', 'member');
      expect((await Invitation.findById(other._id)).status).toBe('pending');
      expect((await Invitation.findById(own._id)).status).toBe('revoked');
    });

    test('with a cookie that is not a token → handled like no link', async () => {
      const inv = await invite('oauthodd');
      await oauthSignup('oauthodd', undefined, 'google', [`OAUTH_INVITE=${encodeURIComponent('j:{"$gt":""}')}`]);
      await expectOffered('oauthodd', 'member');
      expect((await Invitation.findById(inv._id)).status).toBe('revoked');
    });

    test('with the link of a revoked invitation → personal workspace, nothing pending', async () => {
      const inv = await invite('oauthrevoked');
      await InvitationRepository.revoke(inv._id);
      await oauthSignup('oauthrevoked', inv.token);
      await expectPersonalWorkspace('oauthrevoked');
    });
  });

  describe('platform (no-org) invite unchanged', () => {
    test('closed signup + platform invite → personal workspace, referredBy = inviter', async () => {
      const platformAdmin = await UserService.getBrut({ email: email('owner') });
      await UserService.update(platformAdmin, { roles: ['user', 'admin'] }, 'admin');
      await ownerAgent.post('/api/auth/signin').send({ email: email('owner'), password }).expect(200);
      await ownerAgent.post('/api/invitations').send({ email: email('platform') }).expect(200);
      const inv = await Invitation.findOne({ email: email('platform') });
      expect(inv.organizationId ?? null).toBeNull();

      config.sign.up = false;
      const res = await signup('platform', inv.token);
      expect(res.status).toBe(200);
      await expectPersonalWorkspace('platform');
      const user = await UserService.getBrut({ email: email('platform') });
      expect(String(user.referredBy)).toBe(String(owner.id));
    });

    test('open signup + platform token, userFacing off → not claimed, stays pending', async () => {
      const inv = await InvitationRepository.create({
        email: email('platformopen'), token: `tok-${suffix}`, expiresAt: new Date(Date.now() + 3600000), invitedBy: owner.id,
      });
      const res = await signup('platformopen', inv.token);
      expect(res.status).toBe(200);
      await expectPersonalWorkspace('platformopen');
      const after = await Invitation.findById(inv._id);
      expect(after.status).toBe('pending');
      expect(after.consumingAt ?? null).toBeNull();
    });
  });
});

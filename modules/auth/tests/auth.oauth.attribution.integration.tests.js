/**
 * Module dependencies.
 */
import jwt from 'jsonwebtoken';
import request from 'supertest';
import path from 'path';
import passport from 'passport';
import { jest, describe, test, expect, beforeAll, beforeEach, afterEach, afterAll } from '@jest/globals';

import { bootstrap } from '../../../lib/app.js';
import config from '../../../config/index.js';
import AnalyticsService from '../../../lib/services/analytics.js';

/**
 * Integration tests — first-touch attribution of an OAuth signup (#4490), over the two real
 * HTTP routes and strategies. Only the calls to the provider's own servers are stubbed.
 */
describe('OAuth signup attribution integration tests:', () => {
  const savedOAuth = config.oAuth;
  const email = 'oauth-attribution@test.com';
  const attribution = { referrer: 'https://news.example.com/post', landingPath: '/connect?client=x', utmSource: 'news' };
  const json = JSON.stringify(attribution);
  let UserService;
  let app;
  let capture;

  /**
   * @desc Remove the test account and its workspace, if any.
   * @returns {Promise<void>}
   */
  const cleanup = async () => {
    const existing = await UserService.getBrut({ email });
    if (!existing) return;
    const OrganizationCrudService = (await import(path.resolve('./modules/organizations/services/organizations.crud.service.js'))).default;
    if (existing.currentOrganization) await OrganizationCrudService.remove({ _id: existing.currentOrganization }).catch(() => {});
    await UserService.remove(existing);
  };

  /**
   * @desc Start at the API, come back from the provider, in one browser.
   * @param {string} strategy - 'google' or 'apple'
   * @param {string} [query] - value of the `attribution` query param
   * @param {string} [cookie] - cookie value the browser sends back instead of the one it got
   * @param {Object|null} [user] - Apple's form field, which it sends on the first authorization only
   * @returns {Promise<{ begin: Object, end: Object }>} the two responses
   */
  const roundTrip = async (strategy, query, cookie, user = { name: { firstName: 'New', lastName: 'OAuth' }, email }) => {
    const begin = await request(app).get(`/api/auth/${strategy}`).query(query === undefined ? {} : { attribution: query }).expect(302);
    let cookies = begin.headers['set-cookie'].map((c) => c.split(';')[0]).filter((c) => !c.endsWith('='));
    if (cookie !== undefined) cookies = [...cookies.filter((c) => !c.startsWith('OAUTH_ATTRIBUTION=')), `OAUTH_ATTRIBUTION=${encodeURIComponent(cookie)}`];
    const state = new URL(begin.headers.location).searchParams.get('state');
    const end = strategy === 'apple'
      ? await request(app).post('/api/auth/apple/callback').type('form').set('Cookie', cookies)
        .send({ code: 'abc', state, ...(user && { user: JSON.stringify(user) }) })
      : await request(app).get('/api/auth/google/callback').query({ code: 'abc', state }).set('Cookie', cookies);
    expect(end.status).toBe(302);
    expect(end.headers.location).toMatch(/\/token$/);
    expect(end.headers['set-cookie'].some((c) => c.startsWith('TOKEN='))).toBe(true);
    expect(end.headers['set-cookie'].some((c) => c.startsWith('OAUTH_ATTRIBUTION=;'))).toBe(true);
    return { begin, end };
  };

  /**
   * @desc The stored attribution of the test account.
   * @returns {Promise<Object|undefined>}
   */
  const stored = async () => (await UserService.getBrut({ email })).toObject().attribution;

  beforeAll(async () => {
    app = (await bootstrap()).app;
    UserService = (await import(path.resolve('./modules/users/services/users.service.js'))).default;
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
      name: { givenName: 'New', familyName: 'OAuth' },
      emails: [{ value: email }],
      _json: { sub: 'oauth-attribution', email, email_verified: true },
    });
    passport._strategy('apple')._oauth2.getOAuthAccessToken = (_code, _params, cb) => cb(null, 'access', 'refresh', jwt.sign({ sub: 'oauth-attribution', email, email_verified: true }, 'any-key'));
    await cleanup();
  });

  beforeEach(() => {
    jest.spyOn(AnalyticsService, 'isConfigured').mockReturnValue(true);
    jest.spyOn(AnalyticsService, 'identify').mockImplementation(() => {});
    capture = jest.spyOn(AnalyticsService, 'capture').mockImplementation(() => {});
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    await cleanup();
  });

  afterAll(() => {
    passport.unuse('google');
    passport.unuse('apple');
    config.oAuth = savedOAuth;
  });

  test.each(['google', 'apple'])('%s: a new account keeps the first page and referrer, and so does the signup event', async (strategy) => {
    const { begin } = await roundTrip(strategy, json);
    expect(begin.headers['set-cookie'].find((c) => c.startsWith('OAUTH_ATTRIBUTION='))).toMatch(/Max-Age=600;.*HttpOnly/);
    expect(begin.headers.location).not.toContain('attribution');
    expect(await stored()).toEqual(attribution);
    const event = capture.mock.calls.map(([e]) => e).find((e) => e.event === 'user_signed_up');
    expect(event.properties).toMatchObject({ referrer: attribution.referrer, landing_path: attribution.landingPath, utm_source: 'news' });
  });

  test.each([['no form field', null], ['a form field without a name', {}]])('apple, unknown account, %s: the account is created with the email of the ID token', async (_label, user) => {
    await roundTrip('apple', json, undefined, user);
    expect(await UserService.getBrut({ email })).toMatchObject({ email, provider: 'apple' });
  });

  test('a later sign-in with the same account does not change it', async () => {
    await roundTrip('google', json);
    await roundTrip('google', JSON.stringify({ landingPath: '/other' }));
    expect(await stored()).toEqual(attribution);
  });

  test.each([
    ['no value', undefined, undefined],
    ['a bad value at the start', '{nope', undefined],
    ['a changed cookie: unknown key', json, '{"landingPath":"/","roles":["admin"]}'],
    ['a changed cookie: object', json, 'j:{"landingPath":"/"}'],
    ['a changed cookie: address of another site', json, '{"landingPath":"//evil.example"}'],
  ])('%s: the account is created without attribution', async (_label, query, cookie) => {
    await roundTrip('google', query, cookie);
    expect(await stored()).toBeUndefined();
  });

  test('analytics not configured: nothing is stored', async () => {
    AnalyticsService.isConfigured.mockReturnValue(false);
    await roundTrip('google', json);
    expect(await stored()).toBeUndefined();
  });
});

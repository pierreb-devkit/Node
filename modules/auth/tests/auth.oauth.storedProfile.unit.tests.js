/**
 * Module dependencies.
 */
import { jest, describe, test, expect, beforeEach } from '@jest/globals';
import jwt from 'jsonwebtoken';

/**
 * What a Google or Apple sign-in hands over to be stored: the profile, never a token.
 */
describe('OAuth strategies: stored profile', () => {
  let verify;
  let checkOAuthUserProfile;

  /**
   * @desc Load a strategy with a fake passport client, and keep its verify callback
   * @param {string} client - passport client package to replace
   * @param {string} file - strategy file, from the tests folder
   * @returns {Promise<void>}
   */
  const loadStrategy = async (client, file) => {
    jest.resetModules();
    checkOAuthUserProfile = jest.fn().mockResolvedValue({ id: 'u1' });
    jest.unstable_mockModule('passport', () => ({ default: { use: jest.fn() } }));
    jest.unstable_mockModule(client, () => ({
      default: class {
        constructor(options, callback) {
          verify = callback;
        }
      },
    }));
    jest.unstable_mockModule('../../../config/index.js', () => ({
      default: {
        api: { protocol: 'http', host: 'localhost', port: '3000', base: 'api' },
        oAuth: {
          google: { clientID: 'id', clientSecret: 'client-value' },
          apple: { clientID: 'id', teamID: 'team', keyID: 'key' },
        },
      },
    }));
    jest.unstable_mockModule('../controllers/auth.controller.js', () => ({ default: { checkOAuthUserProfile } }));
    (await import(file)).default();
  };

  beforeEach(() => {
    verify = undefined;
  });

  test('Google keeps the profile without the tokens', async () => {
    await loadStrategy('passport-google-oauth20', '../strategies/auth.google.strategy.js');
    const cb = jest.fn();
    const profile = {
      name: { givenName: 'Ada', familyName: 'Lovelace' },
      emails: [{ value: 'ada@example.com' }],
      _json: { sub: 'g1', email: 'ada@example.com', email_verified: true },
    };
    await verify({}, 'access-value', 'refresh-value', profile, cb);

    const [stored] = checkOAuthUserProfile.mock.calls[0];
    expect(stored.providerData).toEqual({ sub: 'g1', email: 'ada@example.com', email_verified: true });
    expect(JSON.stringify(stored)).not.toMatch(/access-value|refresh-value/);
    expect(cb).toHaveBeenCalledWith(null, { id: 'u1' }, { created: false });
  });

  describe('Apple', () => {
    const appleProfile = { name: { firstName: 'Ada', lastName: 'Lovelace' }, email: 'ada@example.com' };
    const claims = { sub: 'a1', email: 'ada@example.com', email_verified: 'true' };
    const encode = (payload) => jwt.sign(payload, 'any-key', { noTimestamp: true });

    /**
     * @desc Run the verify callback the way passport-apple does: the ID token still encoded.
     * @param {Object} req - request, with the profile form field on a first sign-in
     * @param {*} idToken - what the client hands over
     * @returns {Promise<{cb: Function, stored: Object|undefined}>}
     */
    const signIn = async (req, idToken) => {
      await loadStrategy('passport-apple', '../strategies/auth.apple.strategy.js');
      const cb = jest.fn();
      await verify(req, 'access-value', 'refresh-value', idToken, {}, cb);
      return { cb, stored: checkOAuthUserProfile.mock.calls[0]?.[0] };
    };

    test('keeps the decoded profile without the tokens', async () => {
      const { cb, stored } = await signIn({ appleProfile }, encode(claims));
      expect(stored).toMatchObject({ firstName: 'Ada', lastName: 'Lovelace', email: 'ada@example.com', emailVerifiedByProvider: true });
      expect(stored.providerData).toEqual({ ...claims, appleProfile, profile: {} });
      expect(JSON.stringify(stored)).not.toMatch(/access-value|refresh-value/);
      expect(cb).toHaveBeenCalledWith(null, { id: 'u1' }, { created: false });
    });

    test('a repeat sign-in, without the form field, keeps the email', async () => {
      const { stored } = await signIn({}, encode(claims));
      expect(stored).toMatchObject({ firstName: '', lastName: '', email: 'ada@example.com' });
    });

    test('the email comes from the ID token, never from the form field', async () => {
      const { stored } = await signIn({ appleProfile: { ...appleProfile, email: 'other@example.com' } }, encode(claims));
      expect(stored.email).toBe('ada@example.com');
      const { stored: hidden } = await signIn({ appleProfile }, encode({ sub: 'a1' }));
      expect(hidden).toMatchObject({ email: null, emailVerifiedByProvider: false });
    });

    test.each([['missing', undefined], ['not a token', 'nope'], ['without a subject', encode({ email: 'ada@example.com' })]])(
      'an ID token %s ends in an error, not a crash',
      async (_label, idToken) => {
        const { cb, stored } = await signIn({ appleProfile }, idToken);
        expect(stored).toBeUndefined();
        expect(cb).toHaveBeenCalledWith(expect.objectContaining({ code: 'VALIDATION_ERROR' }));
      },
    );
  });
});

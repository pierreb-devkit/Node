/**
 * Module dependencies.
 */
import { jest, describe, test, expect, beforeEach } from '@jest/globals';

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

  test('Apple keeps the decoded profile without the tokens', async () => {
    await loadStrategy('passport-apple', '../strategies/auth.apple.strategy.js');
    const cb = jest.fn();
    const appleProfile = { name: { firstName: 'Ada', lastName: 'Lovelace' }, email: 'ada@example.com' };
    await verify({ appleProfile }, 'access-value', 'refresh-value', { sub: 'a1', email_verified: 'true' }, undefined, cb);

    const [stored] = checkOAuthUserProfile.mock.calls[0];
    expect(stored.providerData).toEqual({ sub: 'a1', email_verified: 'true', appleProfile, profile: null });
    expect(JSON.stringify(stored)).not.toMatch(/access-value|refresh-value/);
    expect(cb).toHaveBeenCalledWith(null, { id: 'u1' }, { created: false });
  });
});

/**
 * Module dependencies
 */
import passport from 'passport';
import AppleStrategy from 'passport-apple';
import jwt from 'jsonwebtoken';

import config from '../../../config/index.js';
import AppError from '../../../lib/helpers/AppError.js';
import auth from '../controllers/auth.controller.js';

const callbackURL = `${config.api.protocol}://${config.api.host}${config.api.port ? ':' : ''}${config.api.port ? config.api.port : ''}/${
  config.api.base
}/auth/apple/callback`;

/**
 * @desc Map Apple OAuth callback to user profile and delegate to checkOAuthUserProfile
 * @param {Object} req - Express request (passReqToCallback)
 * @param {string} accessToken - Apple access token (not kept)
 * @param {string} refreshToken - Apple refresh token (not kept)
 * @param {string} idToken - Apple ID token, still encoded: passport-apple hands it over as Apple
 *   sent it. It comes straight from Apple's token endpoint, so it is read, not verified again.
 * @param {Object} profile - Apple profile (may be empty on repeat sign-ins)
 * @param {Function} cb - Passport callback (err, user, info) — `info.created` tells
 *   oauthCallback whether this resolution is a brand-new signup (see auth.controller.js)
 * @returns {Promise<void>}
 */
const prepare = async (req, accessToken, refreshToken, idToken, profile, cb) => {
  try {
    const claims = jwt.decode(idToken);
    if (!claims || typeof claims !== 'object' || !claims.sub) {
      throw new AppError('oAuth, invalid Apple ID token', { status: 422, code: 'VALIDATION_ERROR' });
    }
    // Only the profile is stored: nothing uses the tokens after the sign-in
    const providerData = { ...claims, appleProfile: req.appleProfile, profile: profile || null };
    // Create the user OAuth profile. `req.appleProfile` is a form field the browser posts, on the
    // first sign-in only: fine for a name, never for the email, which decides the account.
    const _profile = {
      firstName: req.appleProfile?.name?.firstName ?? '',
      lastName: req.appleProfile?.name?.lastName ?? '',
      email: claims.email ?? null,
      avatar: null,
      provider: 'apple',
      providerData,
      emailVerifiedByProvider: claims.email_verified === true || claims.email_verified === 'true',
    };
    // Save the user OAuth profile
    const user = await auth.checkOAuthUserProfile(_profile, 'sub', 'apple', req.cookies?.OAUTH_INVITE, req.cookies?.OAUTH_ATTRIBUTION);
    return cb(null, user, { created: !!user._isOAuthSignup });
  } catch (err) {
    return cb(err);
  }
};

export default () => {
  const apple = config.oAuth.apple ? config.oAuth.apple : null;
  // Use google strategy
  if (apple && apple.clientID && apple.teamID && apple.keyID) {
    passport.use(
      new AppleStrategy(
        {
          clientID: apple.clientID,
          teamID: apple.teamID,
          callbackURL: apple.callbackURL ? apple.callbackURL : callbackURL,
          keyID: config.oAuth.apple.keyID,
          privateKeyLocation: apple.privateKeyLocation ? apple.privateKeyLocation : null,
          scope: ['email', 'name'],
          passReqToCallback: true,
        },
        (req, a, r, d, p, cb) => prepare(req, a, r, d, p, cb),
      ),
    );
  }
};

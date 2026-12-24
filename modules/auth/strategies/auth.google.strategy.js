/**
 * Module dependencies
 */
import passport from 'passport';
import GoogleStrategy from 'passport-google-oauth20';

import config from '../../../config/index.js';
import auth from '../controllers/auth.controller.js';

const callbackURL = `${config.api.protocol}://${config.api.host}${config.api.port ? ':' : ''}${config.api.port ? config.api.port : ''}/${
  config.api.base
}/auth/google/callback`;

/**
 * @desc Map Google OAuth callback to user profile and delegate to checkOAuthUserProfile
 * @param {Object} req - Express request (passReqToCallback)
 * @param {string} accessToken - Google access token (not kept)
 * @param {string} refreshToken - Google refresh token (not kept)
 * @param {Object} profile - Google profile object
 * @param {Function} cb - Passport callback (err, user, info) — `info.created` tells
 *   oauthCallback whether this resolution is a brand-new signup (see auth.controller.js)
 * @returns {Promise<void>}
 */
const prepare = async (req, accessToken, refreshToken, profile, cb) => {
  // Only the profile is stored: nothing uses the tokens after the sign-in
  const providerData = profile._json;
  // Create the user OAuth profile
  const _profile = {
    firstName: profile.name.givenName,
    lastName: profile.name.familyName,
    email: profile.emails[0].value,
    avatar: providerData.picture ? providerData.picture : undefined,
    provider: 'google',
    providerData,
    emailVerifiedByProvider: providerData.email_verified === true,
  };
  // Save the user OAuth profile
  try {
    const user = await auth.checkOAuthUserProfile(_profile, 'sub', 'google', req.cookies?.OAUTH_INVITE, req.cookies?.OAUTH_ATTRIBUTION);
    return cb(null, user, { created: !!user._isOAuthSignup });
  } catch (err) {
    return cb(err);
  }
};

/**
 * @desc Export oAuth Strategie
 */
export default () => {
  const google = config.oAuth.google ? config.oAuth.google : null;
  // Use google strategy
  if (google && google.clientID && google.clientSecret) {
    passport.use(
      new GoogleStrategy(
        {
          clientID: google.clientID,
          clientSecret: google.clientSecret,
          callbackURL: google.callbackURL ? google.callbackURL : callbackURL,
          scope: ['profile', 'email'],
          passReqToCallback: true,
        },
        (req, a, r, p, cb) => prepare(req, a, r, p, cb),
      ),
    );
  }
};

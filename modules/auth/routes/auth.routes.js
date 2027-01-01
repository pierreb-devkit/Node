/**
 * Module dependencies
 */
import passport from 'passport';

import limiters from '../../../lib/middlewares/rateLimiter.js';
import model from '../../../lib/middlewares/model.js';
import policy from '../../../lib/middlewares/policy.js';
import UsersSchema from '../../users/models/users.schema.js';
import auth from '../controllers/auth.controller.js';
import authPassword from '../controllers/auth.password.controller.js';

/**
 * Register authentication routes on the Express application.
 * @param {Object} app - Express application instance
 * @returns {void}
 */
export default (app) => {
  const authLimiter = limiters.auth;

  // Auth config — optional JWT: public fields for everyone, org details for authenticated users
  /**
   * @desc Middleware that optionally authenticates via JWT, attaching user if valid but allowing unauthenticated requests.
   * @param {Object} req - Express request object
   * @param {Object} res - Express response object
   * @param {Function} next - Express next middleware function
   * @returns {void}
   */
  const optionalJwt = (req, res, next) => {
    passport.authenticate('jwt', { session: false }, (err, user) => {
      if (user) req.user = user;
      next();
    })(req, res, next);
  };
  app.route('/api/auth/config').get(authLimiter, optionalJwt, auth.getConfig);

  // Setting up the users password api
  app.route('/api/auth/forgot').post(authLimiter, model.isValid(UsersSchema.PasswordForgot), authPassword.forgot);
  app.route('/api/auth/reset/:token').get(authLimiter, authPassword.validateResetToken);
  app.route('/api/auth/reset').post(authLimiter, model.isValid(UsersSchema.PasswordReset), authPassword.reset);

  // Password change for the signed-in user. Owned by auth; the path stays under
  // /api/users and its CASL subject (UserAccount) is registered by the users policy.
  // The limiter runs after the JWT step so that it counts per user, not per IP.
  app
    .route('/api/users/password')
    .post(
      passport.authenticate('jwt', { session: false }),
      policy.isAllowed,
      model.isValid(UsersSchema.PasswordUpdate),
      limiters.passwordChange,
      authPassword.updatePassword,
    );

  // Setting up the users authentication api
  // Validate signup against the restricted, `.strict()` SignupUser schema (NOT the full
  // User schema): for a POST, model.isValid replaces req.body with the FULL parsed
  // output, so any field on the schema is client-writable — using SignupUser limits that
  // write surface to the safe client-settable fields and rejects server-owned keys.
  app.route('/api/auth/signup').post(authLimiter, model.isValid(UsersSchema.SignupUser), auth.signup);
  app.route('/api/auth/signin').post(authLimiter, auth.requireSigninEnabled, auth.signinAuthenticate, auth.signin);
  // Signout: intentionally no JWT middleware — must clear the cookie even if the
  // token is expired/invalid/missing so the client cannot get silently re-logged in.
  app.route('/api/auth/signout').post(authLimiter, auth.signout);

  // Email verification — for the signed-in owner of the account only: the link proves the
  // address, the session proves who chose the password.
  app.route('/api/auth/verify-email/:token').post(
    authLimiter,
    passport.authenticate('jwt', { session: false }),
    auth.verifyEmail,
  );
  app.route('/api/auth/resend-verification').post(
    authLimiter,
    passport.authenticate('jwt', { session: false }),
    auth.resendVerification,
  );

  // Jwt reset token
  app.route('/api/auth/token').get(passport.authenticate('jwt', { session: false }), auth.token);

  // Setting the oauth routes
  app.route('/api/auth/:strategy').get(authLimiter, auth.requireSigninEnabled, auth.oauthCall);
  app.route('/api/auth/:strategy/callback').get(authLimiter, auth.requireSigninEnabled, auth.oauthCallback);
  app.route('/api/auth/:strategy/callback').post(authLimiter, auth.requireSigninEnabled, auth.oauthCallback); // specific for apple call back
};

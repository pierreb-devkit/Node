/**
 * Module dependencies
 */
import passport from 'passport';

import multer from '../../uploads/middlewares/uploads.multer.js';
import model from '../../../lib/middlewares/model.js';
import config from '../../../config/index.js';
import policy from '../../../lib/middlewares/policy.js';
import limiters from '../../../lib/middlewares/rateLimiter.js';
import usersSchema from '../models/users.schema.js';
import users from '../controllers/users.account.controller.js';
import usersImage from '../controllers/users.images.controller.js';
import UserService from '../services/users.service.js';

/**
 * @desc Count an email change in the per-user limit of the password change; other updates are not counted.
 * @param {Object} req - Express request object (signed-in user, validated body)
 * @param {Object} res - Express response object
 * @param {Function} next - Express next middleware function
 * @returns {void}
 */
const limitEmailChange = (req, res, next) =>
  UserService.isEmailChange(req.user.email, req.body.email) ? limiters.passwordChange(req, res, next) : next();

export default (app) => {
  app.route('/api/users/stats').all(policy.isAllowed).get(users.stats);

  // One-click unsubscribe (#4162) — public, token-authorized (RFC 8058), no
  // passport/policy middleware. Its OWN rate-limit profile (`unsubscribe`, see
  // users.development.config.js / production.config.js) — NOT `limiters.auth`:
  // these POSTs come from mail providers' shared egress IPs, so auth's
  // 10/15min-per-IP cap would lock out genuine recipients after a handful of
  // sends from the same provider.
  app.route('/api/users/unsubscribe/:token').post(limiters.unsubscribe, users.unsubscribe);

  app.route('/api/users/me').get(passport.authenticate('jwt', { session: false }), policy.isAllowed, users.me);


  app
    .route('/api/users')
    .all(passport.authenticate('jwt', { session: false }), policy.isAllowed)
    .put(model.isValid(usersSchema.UserUpdate), limitEmailChange, users.update)
    .delete(users.remove);

  app
    .route('/api/users/avatar')
    .all(passport.authenticate('jwt', { session: false }), policy.isAllowed)
    .post(multer.create(config.uploads.avatar), usersImage.updateAvatar)
    .delete(usersImage.removeAvatar);
};

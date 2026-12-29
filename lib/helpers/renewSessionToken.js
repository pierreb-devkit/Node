/**
 * Module dependencies
 */
import jwt from 'jsonwebtoken';

import config from '../../config/index.js';

/**
 * @desc Sign the token that renews the session of the request, with a new end date.
 *   It keeps the date (`iat`) of the session it renews, so a password change that lands
 *   while the request runs still ends it (`AuthService.isSessionCurrent`).
 * @param {Object} req - Express request, authenticated by the `jwt` strategy
 * @param {string} userId - The user id
 * @returns {string} the signed token
 */
const renewSessionToken = (req, userId) =>
  jwt.sign({ userId, iat: req.authInfo.iat, exp: Math.floor(Date.now() / 1000) + Number(config.jwt.expiresIn) }, config.jwt.secret);

export default renewSessionToken;

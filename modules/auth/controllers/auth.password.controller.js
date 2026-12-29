/**
 * Module dependencies
 */
import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';

import AuthService from '../services/auth.service.js';
import SignupService from '../services/auth.signup.service.js';
import UserService from '../../users/services/users.service.js';
import mails from '../../../lib/helpers/mailer/index.js';
import getBaseUrl from '../../../lib/helpers/getBaseUrl.js';
import errors from '../../../lib/helpers/errors.js';
import responses from '../../../lib/helpers/responses.js';
import config from '../../../config/index.js';
import logger from '../../../lib/services/logger.js';
import tokenCookieOptions from '../../../lib/helpers/tokenCookieOptions.js';

/**
 * @desc Endpoint to init password reset mail. Answers first; the token and the
 *   mail follow in the background, and a failure there is logged.
 * @param {Object} req - Express request object
 * @param {Object} res - Express response object
 * @returns {Promise<void>} Resolves once the background work is done.
 */
const forgot = async (req, res) => {
  /**
   * @returns {void} Sends a uniform 200 response regardless of account existence or mail outcome.
   */
  const uniformSuccess = () => responses.success(res, 'If that email exists, a reset link has been sent.')({ status: true });

  // body validated by model.isValid(PasswordForgot)
  const { email } = req.body;

  let user;
  try {
    user = await UserService.getBrut({ email });
  } catch (err) {
    return responses.error(res, undefined, undefined, errors.getMessage(err))(err);
  }

  // Same answer for every email, before any account work starts.
  uniformSuccess();
  if (!user || user.provider !== 'local') return;

  // Local account: save the token and send the reset mail in the background.
  const token = crypto.randomBytes(32).toString('hex');
  const { id } = user;
  try {
    user = await UserService.issueMailToken(id, 'resetPassword', token);
    if (!user) return; // a reset mail just left, its link still works
    const mail = await mails.sendMail({
      template: 'reset-password-email',
      to: user.email,
      subject: 'Password Reset',
      params: {
        displayName: [user.firstName, user.lastName].filter(Boolean).join(' '),
        url: `${getBaseUrl()}/reset?token=${token}`,
      },
    });
    if (!mail?.accepted?.length) throw new Error('mail not accepted');
  } catch (err) {
    logger.error('auth.password.forgot: reset mail failed', { userId: id, message: err?.message, stack: err?.stack });
    await UserService.releaseMailToken(id, 'resetPassword', token);
  }
};

/**
 * @desc Endpoint to validate Reset Token from link
 * @param {Object} req - Express request object
 * @param {Object} res - Express response object
 */
const validateResetToken = async (req, res) => {
  try {
    const user = await UserService.getBrut({ resetPasswordToken: String(req.params.token) });
    if (!user || !user.email) return res.redirect('/api/password/reset/invalid');
    res.redirect(`/api/password/reset/${req.params.token}`);
  } catch (_err) {
    return res.redirect('/api/password/reset/invalid');
  }
};

/**
 * @desc Endpoint to reset password from url with token. The token was mailed to the
 *   account's address, so using it also verifies that address. With `config.sign.in` off the
 *   password changes but no session opens: the reply has no cookie and no user.
 * @param {Object} req - Express request object
 * @param {Object} res - Express response object
 * @returns {Promise<void>} Sends a JSON response, with the updated user and token when sign-in is on.
 */
const reset = async (req, res) => {
  let user;
  // body validated by model.isValid(PasswordReset)
  const { token, newPassword } = req.body;
  // get user by token, update with new password, login again when sign-in is on
  try {
    user = await UserService.getBrut({ resetPasswordToken: token });
    if (!user || !user.email) return responses.error(res, 400, 'Bad Request', 'Password reset token is invalid or has expired.')();
    const checkedPassword = AuthService.checkPassword(newPassword);
    const { emailVerified: wasVerified } = user;
    user = await UserService.consumeResetPasswordToken(user, token, await AuthService.hashPassword(checkedPassword));
    if (!user) return responses.error(res, 400, 'Bad Request', 'Password reset token is invalid or has expired.')();
    if (!wasVerified && await SignupService.provisionVerifiedUser(user)) {
      // Read again: the workspace set-up may have given the user a current organization.
      // Best-effort: the password is already changed and the link used.
      const refreshed = await UserService.get({ id: user.id }).catch((err) => {
        logger.warn('auth.password.reset: user refresh failed', { message: err?.message, stack: err?.stack });
        return null;
      });
      user = refreshed ?? user;
    }
    // send confirmation mail (fire-and-forget)
    mails.sendMail({
      template: 'reset-password-confirm-email',
      to: user.email,
      subject: 'Your password has been changed',
      params: {
        displayName: [user.firstName, user.lastName].filter(Boolean).join(' '),
      },
    }).catch((err) => logger.warn('auth.password.reset: confirmation email failed', { message: err?.message, stack: err?.stack }));
    if (!config.sign.in) return res.status(200).json({ type: 'sucess', message: 'Password changed successfully' });
    return res
      .status(200)
      .cookie('TOKEN', jwt.sign({ userId: user.id }, config.jwt.secret, { expiresIn: config.jwt.expiresIn }), tokenCookieOptions)
      .json({
        user,
        tokenExpiresIn: Date.now() + config.jwt.expiresIn * 1000,
        type: 'sucess',
        message: 'Password changed successfully',
      });
  } catch (err) {
    return responses.error(res, undefined, undefined, errors.getMessage(err))(err);
  }
};

/**
 * Change Password
 */
const updatePassword = async (req, res) => {
  let user;
  let password;
  // body validated by model.isValid(PasswordUpdate)
  // get user, check password, update user, login again
  try {
    user = await UserService.getBrut({ id: req.user.id });
    if (!user || !user.email) return responses.error(res, 400, 'Bad Request', 'User is not found')();
    if (!(await AuthService.comparePassword(req.body.currentPassword, user.password)))
      return responses.error(res, 422, 'Unprocessable Entity', 'Current password is incorrect')();
    if (req.body.newPassword !== req.body.verifyPassword) return responses.error(res, 422, 'Unprocessable Entity', 'Passwords do not match')();
    const checkedPassword = AuthService.checkPassword(req.body.newPassword);
    password = await AuthService.hashPassword(checkedPassword);
    user = await UserService.update(user, { password, passwordChangedAt: new Date() }, 'recover');
    return res
      .status(200)
      .cookie('TOKEN', jwt.sign({ userId: user.id }, config.jwt.secret, { expiresIn: config.jwt.expiresIn }), tokenCookieOptions)
      .json({
        user,
        tokenExpiresIn: Date.now() + config.jwt.expiresIn * 1000,
        type: 'sucess',
        message: 'Password changed successfully',
      });
  } catch (err) {
    responses.error(res, undefined, undefined, errors.getMessage(err))(err);
  }
};

export default {
  forgot,
  validateResetToken,
  reset,
  updatePassword,
};

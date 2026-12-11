/**
 * Module dependencies
 */
import _ from 'lodash';
import generatePassword from 'generate-password';
import zxcvbn from 'zxcvbn';

import config from '../../../config/index.js';
import AppError from '../../../lib/helpers/AppError.js';
import { hashPassword, comparePassword } from '../../../lib/helpers/password.js';
import UserService from '../../users/services/users.service.js';

// Precomputed valid bcrypt hash (cost=10, 60 chars) used as a constant-work
// sentinel on the unknown-user login path. Running a real compare against it
// equalises response timing with the password-mismatch path so the endpoint
// cannot be used as an account-enumeration oracle. Mirrors the forgot-password
// dummy-compare pattern.
const DUMMY_PASSWORD_HASH = '$2b$10$wotSb2xPb8VF8lpBkulk0.e2xvYvDedhjMyuG/7w3GdPl1vdvogY2';

/**
 * @desc Local function to removeSensitive data from user
 * @param {Object} user
 * @return {Object} user
 */
const removeSensitive = (user, conf) => {
  if (!user || typeof user !== 'object') return null;
  const keys = conf || config.whitelists.users.default;
  const plain = typeof user.toJSON === 'function' ? user.toJSON() : user;
  return _.pick(plain, keys);
};

/**
 * @desc Check whether the user account is currently locked and throw if so
 * @param {Object} user - Mongoose user document
 * @returns {Promise<Object>} user with lock state reset when an expired lock is detected
 */
const checkLockout = async (user) => {
  if (user.lockUntil && user.lockUntil > new Date()) {
    const remainingMs = user.lockUntil.getTime() - Date.now();
    const remainingMin = Math.ceil(remainingMs / 60000);
    // Deliberately-authored, user-facing text (issue #4059 review item 4,
    // decided the same way as item 1's two OAuth messages) — carried via
    // `description`, NOT `details.message`, so `signinAuthenticate` reading it
    // is an explicit, intentional bypass of `getDescription`'s production gate,
    // not an oversight: this value is ALWAYS code-authored here (never a caught
    // exception), and a real locked-out user needs to see it in production too.
    // `remainingMs` stays in `details` — structured data, not for direct display.
    throw new AppError('Account is locked. Try again later.', {
      code: 'ACCOUNT_LOCKED',
      status: 423,
      description: `Account is locked. Try again in ${remainingMin} minute(s).`,
      details: { remainingMs },
    });
  }
  // If lock has expired, atomically reset attempts so the user can try again
  if (user.lockUntil && user.lockUntil <= new Date()) {
    await UserService.updateById(user._id, { failedLoginAttempts: 0, lockUntil: null });
    user.failedLoginAttempts = 0;
    user.lockUntil = null;
  }
  return user;
};

/**
 * @desc Record a failed login attempt and lock the account when the threshold is reached.
 * Uses atomic $inc to prevent parallel sign-in attempts from overwriting each other.
 * @param {Object} user - Mongoose user document
 * @returns {Promise<void>} resolves after persisting the updated attempt counter
 */
const recordFailedAttempt = async (user) => {
  const maxAttempts = config.auth?.lockout?.maxAttempts ?? 5;
  const lockMinutes = config.auth?.lockout?.lockDuration ?? 30;
  await UserService.updateById(user._id, { $inc: { failedLoginAttempts: 1 } });
  // Re-read the authoritative attempt count from DB after atomic $inc (getBrut to include lockout fields)
  const updated = await UserService.getBrut({ id: user._id });
  if (updated && updated.failedLoginAttempts >= maxAttempts) {
    await UserService.updateById(user._id, { $set: { lockUntil: new Date(Date.now() + lockMinutes * 60 * 1000) } });
  }
};

/**
 * @desc Record a successful login by atomically resetting failed attempts and stamping lastLoginAt
 * @param {Object} user - Mongoose user document
 * @returns {Promise<void>} resolves after persisting the login timestamp
 */
const recordSuccessfulLogin = async (user) => {
  await UserService.updateById(user._id, {
    failedLoginAttempts: 0,
    lockUntil: null,
    lastLoginAt: new Date(),
  });
};

/**
 * @desc Tell whether a session token matches the user's current password date.
 * `iat` is in whole seconds, so the date is rounded down: the session issued by the
 * password change itself stays valid. A user without a date accepts every valid token.
 * @param {Object} user - User document
 * @param {Object} payload - Verified session token payload
 * @returns {boolean} false when the token predates the user's `passwordChangedAt`
 */
const isSessionCurrent = (user, payload) =>
  !user.passwordChangedAt || payload.iat >= Math.floor(new Date(user.passwordChangedAt).getTime() / 1000);

/**
 * @desc Function to authenticate user
 * @param {String} email
 * @param {String} password
 * @returns {Promise<Object>} sanitized user object on success
 */
const authenticate = async (email, password) => {
  const user = await UserService.getBrut({ email });
  if (!user) {
    // Unknown account — run a dummy compare against the sentinel hash to keep
    // the work (and thus the response timing) indistinguishable from a real
    // password mismatch, then throw the same generic error (anti-enumeration).
    await comparePassword(password, DUMMY_PASSWORD_HASH);
    throw new AppError('invalid user or password.', { status: 401, code: 'UNAUTHORIZED' });
  }

  // Check lockout before attempting password comparison
  await checkLockout(user);

  if (await comparePassword(password, user.password)) {
    await recordSuccessfulLogin(user);
    return removeSensitive(user);
  }

  // Wrong password — record the failure
  await recordFailedAttempt(user);
  throw new AppError('invalid user or password.', { status: 401, code: 'UNAUTHORIZED' });
};

/**
 * @desc Function to check password strength using zxcvbn
 * @param {String} password
 * @return {String} password if it passes
 */
const checkPassword = (password) => {
  const result = zxcvbn(password);
  if (result.score < config.zxcvbn.minimumScore) {
    throw new AppError('Password too weak.', {
      status: 422,
      code: 'SERVICE_ERROR',
      details: result.feedback.suggestions.map((s) => ({ message: s })),
    });
  } else {
    return password;
  }
};

/**
 * @desc Seed : Function to generateRandomPassphrase
 * Generates a random passphrase that passes the zxcvbn test
 * Returns the generated passphrase, or throws if it fails the strength test.
 * NOTE: Passphrases are only tested against the required zxcvbn strength tests, and not the optional tests.
 * @return {string} the generated passphrase
 */
const generateRandomPassphrase = () => {
  let password = '';
  const repeatingCharacters = /(.)\1{2,}/g;
  // iterate until the we have a valid passphrase
  // NOTE: Should rarely iterate more than once, but we need this to ensure no repeating characters are present
  while (password.length < 20 || repeatingCharacters.test(password)) {
    // build the random password
    password = generatePassword.generate({
      length: Math.floor(Math.random() * 20) + 20, // randomize length between 20 and 40 characters
      numbers: true,
      symbols: false,
      uppercase: true,
      excludeSimilarCharacters: true,
    });

    // check if we need to remove any repeating characters
    password = password.replace(repeatingCharacters, '');
  }
  // Send the rejection back if the passphrase fails to pass the strength test
  return checkPassword(password);
};

export default {
  removeSensitive,
  authenticate,
  comparePassword,
  hashPassword,
  checkPassword,
  generateRandomPassphrase,
  checkLockout,
  recordFailedAttempt,
  recordSuccessfulLogin,
  isSessionCurrent,
};

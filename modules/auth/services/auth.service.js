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

// Precomputed valid bcrypt hash (cost=10, 60 chars), compared when there is no stored
// password (no account, or an account that signs in with OAuth only), so that every
// sign-in runs one full compare.
const DUMMY_PASSWORD_HASH = '$2b$10$wotSb2xPb8VF8lpBkulk0.e2xvYvDedhjMyuG/7w3GdPl1vdvogY2';

/**
 * @desc Local function to removeSensitive data from user
 * @param {Object} user
 * @param {string[]} [conf] - fields to keep, the default whitelist when absent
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
 * @returns {Promise<Object>} the same user; the next sign-in attempt restarts the count of an expired lock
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
  return user;
};

/**
 * @desc Count a sign-in attempt before its password is compared. One atomic update counts
 * it and locks the account on the last allowed attempt; a successful login resets both.
 * @param {Object} user - Mongoose user document
 * @returns {Promise<void>} resolves when the attempt may go on
 * @throws {AppError} 423 ACCOUNT_LOCKED when no attempt is left
 */
const countAttempt = async (user) => {
  const maxAttempts = Number(config.auth?.lockout?.maxAttempts ?? 5); // a string when it comes from an env var
  const lockMinutes = config.auth?.lockout?.lockDuration ?? 30;
  const lockUntil = new Date(Date.now() + lockMinutes * 60 * 1000);
  const counted = await UserService.countSigninAttempt(user._id, { maxAttempts, lockUntil });
  // Locked since the user was read, by an attempt that arrived together with this one
  if (!counted) await checkLockout({ lockUntil });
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

  // Check the lock and count the attempt before the password comparison
  if (user) {
    await checkLockout(user);
    await countAttempt(user);
  }

  const matches = await comparePassword(password, user?.password || DUMMY_PASSWORD_HASH);
  // A match only counts against a stored password, never against the dummy hash
  if (user?.password && matches) {
    await recordSuccessfulLogin(user);
    return removeSensitive(user);
  }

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
  recordSuccessfulLogin,
  isSessionCurrent,
};

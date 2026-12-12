/**
 * Module dependencies
 */
import crypto from 'crypto';

import config from '../../../config/index.js';

/**
 * @desc Derive the OAuth `state` value that goes with a cookie nonce
 * @param {string} nonce - random value kept in the browser cookie
 * @returns {string} hex HMAC of the nonce
 */
const deriveState = (nonce) => crypto.createHmac('sha256', config.jwt.secret).update(`oauth-state:${nonce}`).digest('hex');

/**
 * @desc Create the pair used by one OAuth request: the nonce goes in the browser
 *   cookie, the state goes to the provider, which sends it back to the callback
 * @returns {{ nonce: string, state: string }} the pair
 */
export const createOAuthState = () => {
  const nonce = crypto.randomBytes(32).toString('hex');
  return { nonce, state: deriveState(nonce) };
};

/**
 * @desc Check that a returned state goes with the nonce read from the cookie
 * @param {*} nonce - cookie value (undefined when the cookie is missing)
 * @param {*} state - state sent back by the provider
 * @returns {boolean} true when both are present and match
 */
export const isOAuthStateValid = (nonce, state) => {
  if (!nonce || typeof nonce !== 'string' || typeof state !== 'string') return false;
  const expected = Buffer.from(deriveState(nonce));
  const received = Buffer.from(state);
  return expected.length === received.length && crypto.timingSafeEqual(expected, received);
};

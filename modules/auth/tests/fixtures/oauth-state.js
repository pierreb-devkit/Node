// Fixture: the request fields a browser carries back to oauthCallback().
import crypto from 'crypto';

/**
 * Build a matching `state` query param and `OAUTH_STATE` cookie.
 * @param {string} [secret='s'] - `config.jwt.secret` of the suite
 * @returns {{query: {state: string}, cookies: {OAUTH_STATE: string}}} fields to spread into a mock request
 */
export const oauthStateRequest = (secret = 's') => {
  const nonce = 'nonce';
  const state = crypto.createHmac('sha256', secret).update(`oauth-state:${nonce}`).digest('hex');
  return { query: { state }, cookies: { OAUTH_STATE: nonce } };
};

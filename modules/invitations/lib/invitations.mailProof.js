/**
 * Module dependencies
 */
import crypto from 'crypto';

import config from '../../../config/index.js';

/**
 * Mail proof (#4408): the invite EMAIL of an organization invitation links with
 * `inviteToken=<token>.<hmac>`; a copied link carries the `<token>` alone. Only the invited
 * mailbox receives the proof, so presenting it proves the person controls the address. It is
 * computed, never stored, and must never appear in an API response or a log.
 */

/**
 * HMAC domain separation prefix: binds the signature to "this is an invite mail proof", so it
 * can never be confused with any other HMAC signed with the same secret.
 */
const DOMAIN = 'invite-mail-proof:';

/** A SHA-256 hex digest, nothing before or after (`Buffer.from(…, 'hex')` drops a bad tail silently). */
const PROOF_FORMAT = /^[0-9a-f]{64}$/;

/**
 * @desc Compute the proof of one invitation (bound to its id AND its token).
 * @param {Object} invitation - persisted invitation (id + token)
 * @returns {string} hex-encoded HMAC-SHA256
 */
const sign = (invitation) => crypto.createHmac('sha256', config.jwt.secret).update(`${DOMAIN}${invitation.id}:${invitation.token}`).digest('hex');

/**
 * @desc The `inviteToken` value of the invite email: the token plus its proof.
 * @param {Object} invitation - persisted invitation (id + token)
 * @returns {string} `<token>.<hmac>`
 */
const withMailProof = (invitation) => `${invitation.token}.${sign(invitation)}`;

/**
 * @desc The plain token of a presented `inviteToken`, whatever follows it: a missing or bad
 * proof leaves a working invite, only unproven.
 * @param {*} value - raw value from the request (query, body, path, cookie)
 * @returns {string|null} the token, or null when the value carries none
 */
const parseInviteToken = (value) => (typeof value === 'string' && value.split('.', 1)[0]) || null;

/**
 * @desc Whether a presented `inviteToken` carries the mail proof of THIS invitation.
 * Constant-time comparison; any malformed value is simply not a proof (never throws).
 * @param {*} value - raw value from the request
 * @param {Object} invitation - the resolved invitation (id + token)
 * @returns {boolean} true only for `<token>.<hmac>` of this invitation
 */
const hasMailProof = (value, invitation) => {
  const prefix = `${invitation.token}.`;
  if (typeof value !== 'string' || !value.startsWith(prefix)) return false;
  const proof = value.slice(prefix.length);
  return PROOF_FORMAT.test(proof) && crypto.timingSafeEqual(Buffer.from(proof, 'hex'), Buffer.from(sign(invitation), 'hex'));
};

export { withMailProof, parseInviteToken, hasMailProof };

/**
 * Module dependencies
 */
import mongoose from 'mongoose';

/**
 * Stored Invitation fields (see invitations.model.mongoose.js).
 * @typedef {Object} InvitationDoc
 * @property {string} email
 * @property {string} token
 * @property {import('mongoose').Types.ObjectId|null} invitedBy
 * @property {Date} expiresAt
 * @property {Date|null} usedAt
 * @property {Date|null} consumingAt
 * @property {Date|null} acceptedAt
 * @property {import('mongoose').Types.ObjectId|null} acceptedUserId
 * @property {Date|null} revokedAt
 * @property {'pending'|'accepted'|'revoked'} status
 * @property {import('mongoose').Types.ObjectId|null} organizationId - organization target (null = platform invite)
 * @property {'owner'|'admin'|'member'|null} role - role granted in organizationId (null = platform invite)
 */

const Invitation = /** @type {import('mongoose').Model<InvitationDoc>} */ (mongoose.model('Invitation'));

/**
 * @desc Create an invitation document
 * @param {Object} doc - { email, token, expiresAt, invitedBy, organizationId?, role? }
 * @returns {Promise<Object>} created invitation
 */
const create = (doc) => new Invitation(doc).save();

/**
 * @desc Find an invitation by its token (raw read — no validity filter).
 * @param {String} token
 * @returns {Promise<Object|null>}
 */
const findByToken = (token) => Invitation.findOne({ token }).exec();

/**
 * @desc Find the most recent VALID (pending, unconsumed, unexpired, not in-flight)
 * invitation for an email. Excludes rows with `consumingAt` set (a claimed-but-
 * unfinalized invite must NOT read as valid — otherwise the OAuth email-resolved
 * path could re-accept it and bypass single-use, E2). Only `status: 'pending'`
 * invites can open the gate (E8 revoke/accept are excluded).
 * @param {String} email - already-lowercased email
 * @returns {Promise<Object|null>}
 */
const findByEmail = (email) =>
  Invitation.findOne({ email, status: 'pending', usedAt: null, consumingAt: null, expiresAt: { $gt: new Date() } })
    .sort('-createdAt')
    .exec();

/**
 * @desc #3986 — count every PLATFORM invitation ever created by a given inviter, across
 * every status (pending, accepted, revoked, expired). Unlike findByEmail (pending-only,
 * gate-opening), this is the cumulative-volume signal for the maxLifetime cap: a
 * status filter here would let the cap reset by letting invites expire or revoking
 * them, defeating the guard. Organization invites are left out (#4355): they earn no
 * referral reward, so they never count toward the cap (`organizationId: null` also
 * matches older documents without the key).
 * @param {String} invitedBy - the inviter's user id
 * @returns {Promise<Number>}
 */
const countByInvitedBy = (invitedBy) => Invitation.countDocuments({ invitedBy, organizationId: null }).exec();

/**
 * @desc E2 — atomically CLAIM a pending, unclaimed invite by token. Stamps
 * `consumingAt` so a concurrent claim (or the email-resolved path) sees it as
 * in-flight/invalid. Returns the claimed doc, or null when nothing matched
 * (already claimed / used / revoked / accepted / expired) — the replay/double-accept guard.
 * Filter includes `usedAt:null` and `expiresAt:{$gt:now}` so the CAS step is
 * self-contained: even if a concurrent path accepted or the invite expired between
 * the caller's findValid and this claim, the CAS returns null and the caller throws.
 * @param {String} token
 * @returns {Promise<Object|null>} the claimed invite, or null if not claimable
 */
const claim = (token) =>
  Invitation.findOneAndUpdate(
    { token, status: 'pending', consumingAt: null, usedAt: null, expiresAt: { $gt: new Date() } },
    { $set: { consumingAt: new Date() } },
    { returnDocument: 'after' },
  ).exec();

/**
 * @desc E2 — finalize an invite on full signup success: mark accepted + record the
 * user, and burn single-use (usedAt). Guarded on `acceptedAt:null` so finalize is
 * idempotent and cannot accept twice. Works for BOTH paths: the local path that
 * atomically CLAIMED first (consumingAt set — the claim is its replay guard) AND
 * the OAuth path that resolves by email without a claim (consumingAt null). It
 * intentionally does NOT require consumingAt to be set, so the unclaimed OAuth
 * accept still burns the invite. Also clears any consumingAt left by the claim.
 * @param {String} id
 * @param {String} userId - the just-created user's id
 * @returns {Promise<Object|null>} the finalized doc, or null if already accepted/missing
 */
const finalize = (id, userId) =>
  Invitation.findOneAndUpdate(
    { _id: id, acceptedAt: null, status: { $ne: 'revoked' } },
    { $set: { status: 'accepted', acceptedAt: new Date(), acceptedUserId: userId, usedAt: new Date() }, $unset: { consumingAt: 1 } },
    { returnDocument: 'after' },
  ).exec();

/**
 * @desc E2 — release a claimed-but-unfinalized invite so it can be retried
 * (clears `consumingAt`). No-ops on an already-finalized invite (acceptedAt guard).
 * @param {String} id
 * @returns {Promise<Object|null>} the released doc, or null if not releasable
 */
const release = (id) =>
  Invitation.findOneAndUpdate(
    { _id: id, acceptedAt: null },
    { $unset: { consumingAt: 1 } },
    { returnDocument: 'after' },
  ).exec();

/**
 * @desc E2 — lazily sweep stale claims: release any invite whose `consumingAt`
 * is older than `cutoff` and was never finalized (acceptedAt null). Recovers
 * invites orphaned by a crash between claim and finalize so they become reusable.
 * @param {Date} cutoff - claims older than this are released
 * @returns {Promise<Object>} bulk update result
 */
const releaseStaleClaims = (cutoff) =>
  Invitation.updateMany(
    { consumingAt: { $ne: null, $lt: cutoff }, acceptedAt: null },
    { $unset: { consumingAt: 1 } },
  ).exec();

/**
 * @desc List invitations, newest first, token always stripped. Optional filter
 * (#3833): the service passes { invitedBy } for non-admin callers so a user only
 * ever reads the invitations THEY sent (invitee emails are PII); admins list
 * unfiltered. The { invitedBy: 1 } index (#3842) covers the scoped query.
 * @param {Object} [filter] - mongo filter (default {} = all)
 * @returns {Promise<Array>}
 */
const list = (filter = {}) => Invitation.find(filter).select('-token').populate('invitedBy', 'email firstName lastName').sort('-createdAt').exec();

/**
 * @desc List ALL accepted invitations, lean + minimal projection — the referral
 * reconcile cron (#3842) diffs them against the billing grant ledger keys and
 * back-fills misses. Scans all accepted (not just `invitedBy:{$ne:null}`): referee
 * grants exist even when invitedBy is null, so a referrer-only scan would miss
 * referee-only back-fills.
 * `organizationId` rides along so the billing rule source can skip org invites.
 * @returns {Promise<Array<{_id: Object, invitedBy: (Object|null), acceptedUserId: (Object|null), organizationId: (Object|null)}>>}
 */
const findAccepted = () =>
  Invitation.find({ status: 'accepted' }, { invitedBy: 1, acceptedUserId: 1, organizationId: 1 }).lean().exec();

/**
 * @desc Find the accepted invitation consumed by a given user (#3844) — the instant
 * referee grant listener resolves the `referral:<invitationId>:*` idempotency keys
 * from it when `organization.provisioned` fires at email verification. Lean +
 * minimal projection (same shape as findAccepted). One row max in practice: an
 * invite is single-use and burns on accept.
 * @param {String} userId - the accepted (invited) user's id
 * @returns {Promise<{_id: Object, invitedBy: (Object|null), acceptedUserId: Object, organizationId: (Object|null)}|null>}
 */
const findByAcceptedUserId = (userId) =>
  (mongoose.Types.ObjectId.isValid(userId)
    ? Invitation.findOne({ status: 'accepted', acceptedUserId: userId }, { invitedBy: 1, acceptedUserId: 1, organizationId: 1 }).lean().exec()
    : null);

/**
 * @desc The organization invite a signing-up user is joining through (signup join): the
 * org invite this user ACCEPTED (verifyEmail / OAuth — finalize already ran), as long as
 * their address is still the invited one, else the
 * org invite THIS signup claimed (`inviteId`, local signup — finalize runs after
 * provisioning), still in flight and pinned to this email. Matching the claim by id, not
 * by email, keeps a stale or concurrent claim on the same address from joining a signup
 * that never presented the token. Lean, `{ organizationId, role, invitedBy }` only.
 * @param {String} userId - the user being provisioned
 * @param {String} email - the user's (canonical, lowercased) email
 * @param {String} [inviteId] - the invite this signup claimed, if any
 * @returns {Promise<{organizationId: Object, role: (string|null), invitedBy: (Object|null)}|null>}
 */
const findOrganizationJoin = (userId, email, inviteId) => {
  /** @type {Array<Object>} */
  const branches = [];
  if (!email) return Promise.resolve(null);
  if (mongoose.Types.ObjectId.isValid(userId)) branches.push({ status: 'accepted', acceptedUserId: userId });
  if (mongoose.Types.ObjectId.isValid(inviteId)) {
    branches.push({ _id: inviteId, status: 'pending', acceptedAt: null, consumingAt: { $ne: null } });
  }
  if (!branches.length) return Promise.resolve(null);
  return Invitation.findOne(
    { organizationId: { $ne: null }, email, $or: branches },
    { organizationId: 1, role: 1, invitedBy: 1 },
  ).sort('-createdAt').lean().exec();
};

/**
 * @desc Get one invitation by id
 * @param {String} id
 * @returns {Promise<Object|null>}
 */
const get = (id) => (mongoose.Types.ObjectId.isValid(id) ? Invitation.findById(id).exec() : null);

/**
 * @desc E8 — soft-delete (revoke) an invitation by id: set status:'revoked' +
 * revokedAt instead of deleting, so invitedBy/acceptedUserId survive for the
 * referral phase. A revoked invite never re-opens the gate (findValid filters
 * on status:'pending').
 *
 * Guarded on status:'pending': an ACCEPTED invite must never flip to 'revoked'
 * — it would silently drop out of the accepted set findAccepted() scans for
 * referral attribution. Returns null when the row exists but is no longer
 * pending; the controller maps that to 409.
 *
 * Benign race (revoke-mid-claim): a signup can claim/finalize between the
 * controller's param-load and this CAS — the filter then matches nothing and
 * we return null (→ 409) instead of corrupting the just-accepted invite. The
 * inverse interleaving (revoke lands first, mid-claim) is also safe: finalize
 * is guarded on status:{$ne:'revoked'}, so the in-flight accept no-ops with a
 * logged warning and the invite stays revoked.
 * @param {String} id
 * @returns {Promise<Object|null>} the revoked doc, or null when missing / not pending
 */
const revoke = (id) =>
  Invitation.findOneAndUpdate(
    { _id: id, status: 'pending' },
    { $set: { status: 'revoked', revokedAt: new Date() } },
    { returnDocument: 'after' },
  ).exec();

/**
 * @desc Set a new end date on a PENDING invitation (resend of an expired one). Guarded on
 * status like revoke(): an accepted or revoked invitation is never brought back.
 * @param {String} id
 * @param {Date} expiresAt
 * @returns {Promise<Object|null>} the renewed doc, or null when missing / not pending
 */
const renew = (id, expiresAt) =>
  Invitation.findOneAndUpdate({ _id: id, status: 'pending' }, { $set: { expiresAt } }, { returnDocument: 'after' }).exec();

/**
 * @desc Revoke every PENDING invitation of an organization (org removal). Same soft
 * revoke as revoke(): accepted rows are untouched. An invalid id is a no-op — a
 * null/undefined organizationId would otherwise match every platform invite.
 * @param {String} organizationId
 * @returns {Promise<Object>|null} bulk update result, or null for an invalid id
 */
const revokeByOrganization = (organizationId) =>
  (mongoose.Types.ObjectId.isValid(organizationId)
    ? Invitation.updateMany(
      { organizationId, status: 'pending' },
      { $set: { status: 'revoked', revokedAt: new Date() } },
    ).exec()
    : null);

/**
 * @desc Revoke the ACCEPTED organization invitation a member joined through, so it no longer
 * resolves as a signup join (findOrganizationJoin) once that member is out. Unlike revoke(),
 * it targets accepted rows on purpose: an organization invite earns no referral reward, so
 * leaving the accepted set loses no attribution. An invalid id is a no-op.
 * @param {String} organizationId
 * @param {String} userId - the member being removed
 * @returns {Promise<Object>|null} bulk update result, or null for an invalid id
 */
const revokeAcceptedForMember = (organizationId, userId) =>
  (mongoose.Types.ObjectId.isValid(organizationId) && mongoose.Types.ObjectId.isValid(userId)
    ? Invitation.updateMany(
      { organizationId, acceptedUserId: userId, status: 'accepted' },
      { $set: { status: 'revoked', revokedAt: new Date() } },
    ).exec()
    : null);

/**
 * @desc Erase a removed user from the invitations (user-removal cleanup): the address on the
 * rows sent to them (matched by address or by the account that accepted), and their id on the
 * rows they sent. A pending row addressed to them is revoked, so its link is dead. Rows are
 * kept, never deleted: every row a person sent counts toward their lifetime limit, so
 * deleting an invitee's row would give the inviter a free slot. Caller validates both values.
 * @param {String} userId - the removed user's id
 * @param {String|null} email - the removed user's address, lowercased and trimmed; null when there
 *   is none or it was never verified: rows are then matched by account only, never by an address nobody proved
 * @returns {Promise<void>}
 */
const anonymizeUser = async (userId, email) => {
  if (email) {
    await Invitation.updateMany({ email, status: 'pending' }, { $set: { status: 'revoked', revokedAt: new Date(), email: '' } }).exec();
    // Never a pending row here: one created in between must not lose the address it is tied to.
    await Invitation.updateMany({ email, status: { $ne: 'pending' } }, { $set: { email: '' } }).exec();
  }
  await Invitation.updateMany({ acceptedUserId: userId }, { $set: { email: '' } }).exec();
  await Invitation.updateMany({ invitedBy: userId }, { $set: { invitedBy: null } }).exec();
};

export default { create, findByToken, findByEmail, countByInvitedBy, claim, finalize, release, releaseStaleClaims, list, findAccepted, findByAcceptedUserId, findOrganizationJoin, get, revoke, renew, revokeByOrganization, revokeAcceptedForMember, anonymizeUser };

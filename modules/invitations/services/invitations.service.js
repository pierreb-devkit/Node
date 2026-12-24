/**
 * Module dependencies
 */
import crypto from 'crypto';

import InvitationRepository from '../repositories/invitations.repository.js';
import { DEFAULT_INVITE_EXPIRES_IN_DAYS, STALE_CLAIM_MINUTES } from '../lib/invitations.constants.js';
import UserService from '../../users/services/users.service.js';
import OrganizationsCrudService from '../../organizations/services/organizations.crud.service.js';
import MembershipService from '../../organizations/services/organizations.membership.service.js';
import { MEMBERSHIP_ROLES } from '../../organizations/lib/organizations.constants.js';
import invitationEvents from '../lib/invitations.events.js';
import { withMailProof, parseInviteToken, hasMailProof } from '../lib/invitations.mailProof.js';
import config from '../../../config/index.js';
import mails from '../../../lib/helpers/mailer/index.js';
import getBaseUrl from '../../../lib/helpers/getBaseUrl.js';
import logger from '../../../lib/services/logger.js';
import AppError from '../../../lib/helpers/AppError.js';
import { isObjectId } from '../../../lib/helpers/zod.js';
import isGlobalAdmin from '../../../lib/helpers/isGlobalAdmin.js';
import AnalyticsService from '../../../lib/services/analytics.js';

/**
 * @desc The organization an invitation targets (null for a platform invite or a removed org).
 * @param {Object} invitation - invitation document
 * @returns {Promise<Object|null>} the organization, or null
 */
const targetOrganization = (invitation) =>
  (invitation.organizationId ? OrganizationsCrudService.get(invitation.organizationId) : Promise.resolve(null));

/**
 * @desc The signup page URL of an invitation, the one format of the emailed and the copied link.
 * @param {String} inviteToken - the token, with its mail proof for an organization invite email only
 * @returns {String} the signup URL
 */
const signupUrl = (inviteToken) => `${getBaseUrl()}/signup?inviteToken=${inviteToken}`;

/**
 * @desc Build the invite email payload for an invitation. Shared by create()
 * (fire-and-forget) and resend() (awaited) so the template, subject and link format
 * can never drift between the two send sites. A platform invite gets `signup-invite`;
 * an organization invite (organization given) gets `org-invite`, naming the org and
 * the inviter. Both link to `/signup?inviteToken=…`; the organization one adds the mail
 * proof to the token (#4408), which is what lets the invitee skip the second email check.
 * This payload goes to the mailer ONLY: never return or log it.
 * @param {Object} invitation - persisted invitation (email + token)
 * @param {Object} [target] - organization invite context
 * @param {Object} [target.organization] - the target organization (name read)
 * @param {Object} [target.inviter] - the user sending the email (name read)
 * @returns {Object} sendMail arguments
 */
const inviteMailPayload = (invitation, { organization, inviter } = {}) => {
  const appName = mails.getBrand().name;
  if (!organization) {
    return {
      template: 'signup-invite',
      to: invitation.email,
      subject: `You're invited to ${appName}`,
      params: { url: signupUrl(invitation.token) },
    };
  }
  const inviterName = [inviter?.firstName, inviter?.lastName].filter(Boolean).join(' ');
  return {
    template: 'org-invite',
    to: invitation.email,
    subject: `You're invited to join ${organization.name} on ${appName}`,
    params: { url: signupUrl(withMailProof(invitation)), orgName: organization.name, inviterName },
  };
};

/**
 * @desc The end date of an invitation created or renewed now.
 * @returns {Date}
 */
const newExpiry = () => {
  const days = config.sign?.inviteExpiresInDays || DEFAULT_INVITE_EXPIRES_IN_DAYS;
  return new Date(Date.now() + days * 24 * 3600000);
};

/**
 * @desc Whether the end date of an invitation has passed.
 * @param {Object} invite - invitation document
 * @returns {Boolean}
 */
const isExpired = (invite) => !!invite.expiresAt && invite.expiresAt.getTime() <= Date.now();

/**
 * @desc Create an invitation for an email, generate a single-use token, persist,
 * and (best-effort) email the signup link. Token/expiry are server-controlled.
 *
 * E9: rejects (422) when a user with this email already exists — an existing user
 * should be added to the org directly, not re-invited through the signup gate.
 *
 * With `target.organization`, the invite is an ORGANIZATION invite: it stores
 * `organizationId` + `role` (default member) and sends the `org-invite` email. Every
 * guard above/below applies unchanged (one live invite per email platform-wide, E9,
 * self-invite) except `maxLifetime`, which caps platform invites only (#4355). The caller (org route) owns the rights + role ceiling.
 * @param {String} email - invitee email (any case)
 * @param {Object} invitedBy - the user creating the invite
 * @param {Object} [target] - organization target (omit for a platform invite)
 * @param {Object} [target.organization] - the organization the invitee will join
 * @param {String} [target.role] - role granted on join (default member)
 * @returns {Promise<Object>} created invitation
 * @throws {AppError} 409 when a pending invitation already exists for the email; 422 when the invitee email is the inviter's own, a user already exists for this email, or the inviter has reached `config.invitations.maxLifetime` (if set, platform invites only)
 */
const create = async (email, invitedBy, { organization, role } = {}) => {
  const normalizedEmail = String(email).toLowerCase().trim();
  // #3833: explicit self-invite guard. The inviter's own email is by definition a
  // registered email, so E9 below would also reject it — but with a misleading
  // "already registered" message. Failing fast here makes the intent explicit.
  // Alias/variant self-emails (a SEPARATE account on a second personal address) are
  // NOT covered here or anywhere: the grant-side floor (billing expectedGrantKeys
  // skips invitedBy === acceptedUserId) only suppresses same-account pairs. Accepted
  // residual risk — sock-puppet prevention is out of #3833's scope (fraud review /
  // email-normalization dedup territory, revisit before any paid-rewards launch).
  const inviterEmail = typeof invitedBy?.email === 'string' ? invitedBy.email.toLowerCase().trim() : null;
  if (inviterEmail && inviterEmail === normalizedEmail) {
    throw new AppError('You cannot invite yourself', {
      status: 422,
      code: 'VALIDATION_ERROR',
      details: { message: 'You cannot invite yourself.' },
    });
  }
  // #3986: config-gated lifetime cap per inviter. Absent/null = disabled (stack default,
  // mirrors billing.referral) — no behavior change until a downstream consumer opts in
  // with a number. DB-backed, not a rate window: counts every PLATFORM invitation ever
  // created by this inviter (any status), so the cap cannot be reset by letting invites expire or
  // revoking them. Bounds cumulative volume — the exposure that matters when
  // billing.referral rewards are enabled (credit farming via fake referrer/referee
  // pairs) — as a complement to rateLimit.invitationsCreate (bounds burst rate only).
  // Best-effort, same accepted shape as the outstanding-pending-invite guard below (no
  // atomic counter): two racing creates at count === maxLifetime-1 can both pass the
  // check and both land, admitting the cap by a document or two. Acceptable for an
  // admin/owner surface already bounded by rateLimit.invitationsCreate — turning this
  // into a hard ceiling needs an atomically-incremented counter (a schema change), out
  // of this fix's scope. #4355: an organization invite earns no referral reward, so it
  // is neither capped nor counted (team admins never hit the referral cap).
  const inviterId = invitedBy?.id || invitedBy?._id || null;
  const maxLifetime = config.invitations?.maxLifetime;
  if (typeof maxLifetime === 'number' && inviterId && !organization) {
    const lifetimeCount = await InvitationRepository.countByInvitedBy(inviterId);
    if (lifetimeCount >= maxLifetime) {
      throw new AppError('You have reached the maximum number of invitations you can send', {
        status: 422,
        code: 'VALIDATION_ERROR',
        details: { message: 'You have reached the maximum number of invitations you can send.' },
      });
    }
  }
  // E9: an already-registered email must not be invited — they are already a user.
  const existing = await UserService.findByEmail(normalizedEmail);
  if (existing) {
    throw new AppError('user already exists — this email is already registered', {
      status: 422,
      code: 'VALIDATION_ERROR',
      details: { message: 'A user with this email already exists.' },
    });
  }
  // One LIVE invite per email. findByEmail is already pending-only
  // (status:'pending', unused, unclaimed, unexpired), so an expired, revoked
  // or accepted prior invite never blocks a re-invite — only a genuinely
  // outstanding one does. Best-effort guard (no partial unique index on
  // email+status): two racing creates can still both land; acceptable for an
  // admin/owner surface, and any one resolved token still single-uses.
  const outstanding = await InvitationRepository.findByEmail(normalizedEmail);
  if (outstanding) {
    throw new AppError('A pending invitation already exists for this email', {
      status: 409,
      code: 'CONFLICT',
      details: { message: 'A pending invitation already exists for this email.' },
    });
  }
  const token = crypto.randomBytes(20).toString('hex');
  const invitation = await InvitationRepository.create({
    email: normalizedEmail,
    token,
    expiresAt: newExpiry(),
    invitedBy: inviterId,
    organizationId: organization ? organization._id || organization.id : null,
    role: organization ? role || MEMBERSHIP_ROLES.MEMBER : null,
  });
  if (mails.isConfigured()) {
    mails
      .sendMail(inviteMailPayload(invitation, { organization, inviter: invitedBy }))
      .catch((err) => logger.warn('invitations: email failed', { message: err?.message }));
  }
  return invitation;
};

/**
 * @desc E2 — lazily release stale claims (consumingAt older than STALE_CLAIM_MINUTES,
 * never finalized). Called at boot and before any validity read so a crash between
 * claim and finalize cannot permanently burn an invite. Best-effort: a sweep error
 * is logged, never thrown (it must not break a signup/read).
 * @returns {Promise<void>}
 */
const sweepStaleClaims = async () => {
  try {
    const cutoff = new Date(Date.now() - STALE_CLAIM_MINUTES * 60 * 1000);
    await InvitationRepository.releaseStaleClaims(cutoff);
  } catch (err) {
    logger.warn('invitations: stale-claim sweep failed', { message: err?.message });
  }
};

/**
 * @desc Predicate — is this invitation document currently valid (gate-opening)?
 * A valid invite is `pending`, unconsumed, unexpired, and NOT mid-claim
 * (consumingAt null unless already accepted). Shared by token + email resolution.
 * @param {Object|null} invite
 * @returns {Boolean}
 */
const isUsable = (invite) => {
  if (!invite) return false;
  if (invite.status && invite.status !== 'pending') return false; // E8: revoked/accepted never re-open
  if (invite.usedAt) return false;
  // E2: a claimed-but-unfinalized invite must NOT read as valid (else the OAuth
  // email-resolved path or a concurrent token path could re-accept it → bypass).
  if (invite.consumingAt && !invite.acceptedAt) return false;
  if (isExpired(invite)) return false;
  return true;
};

/**
 * @desc Resolve a valid (pending, unused, unexpired, not in-flight) invitation by
 * token. When `email` is supplied, the invite's pinned email must match
 * (case-insensitive). Lazily sweeps stale claims first so a crashed prior signup
 * cannot leave the invite permanently unusable (E2 recovery).
 * @param {String} inviteToken - as presented: the token, with or without its mail proof
 * @param {String} [email]
 * @returns {Promise<Object|null>}
 */
const findValid = async (inviteToken, email) => {
  // The value comes from the request (query, body, cookie): only a string holds a token.
  const token = parseInviteToken(inviteToken);
  if (!token) return null;
  await sweepStaleClaims();
  const invite = await InvitationRepository.findByToken(token);
  if (!isUsable(invite)) return null;
  if (email && invite.email && invite.email.toLowerCase() !== String(email).toLowerCase()) return null;
  return invite;
};

/**
 * @desc E2 — resolve a valid pending invite by email (no token), applying the SAME
 * validity rules as findValid (incl. the consumingAt exclusion). Used by the OAuth
 * path when the person did not come from an invite link. A claimed-but-unfinalized invite is invisible
 * here too — the bypass guard. Lazily sweeps stale claims first.
 * @param {String} email - the (provider-verified) email
 * @returns {Promise<Object|null>} the valid pending invite for this email, or null
 */
const findValidByEmail = async (email) => {
  if (!email) return null;
  await sweepStaleClaims();
  // The repository query already filters status:'pending' + consumingAt:null +
  // usedAt:null + unexpired, but re-check via isUsable for a single source of truth.
  const invite = await InvitationRepository.findByEmail(String(email).toLowerCase().trim());
  return isUsable(invite) ? invite : null;
};

/**
 * @desc Signup eligibility resolver — reproduces the exact local-signup invite gate.
 * Resolves a valid invite for `token` (email-pinned) and enforces the "an invite
 * bound to an email must not be honored when the signup supplies no email to match"
 * rule (E5). Returns the resolved invite or null when no invite opens the gate.
 *
 * NOTE: this RESOLVES; it does NOT claim or throw. The eligibility hook composes the
 * throw decision (closed signup AND no invite ⇒ block) in auth; the atomic CLAIM
 * (the replay guard) happens in `claim()` once auth decides to proceed.
 * @param {Object} args
 * @param {String} [args.token] - invite token from the signup request (query/body)
 * @param {String} [args.email] - email supplied on the signup request body
 * @returns {Promise<Object|null>} the valid, email-matched invite, or null
 */
const assertInvited = async ({ token, email } = {}) => {
  if (!token) return null;
  const invite = await findValid(token, email);
  // An invite is bound to its email; never honor it for a signup that supplies no
  // email to match. findValid stays lenient on a falsy email because the public
  // verify endpoint reuses it, so enforce the pin here (E5 — owned by this module).
  if (invite && invite.email && !email) return null;
  return invite;
};

/**
 * @desc OAuth signup eligibility resolver — resolves a valid pending invite by the
 * provider-verified email (the person did not come from an invite link). Delegates to
 * findValidByEmail so it inherits the consumingAt exclusion (E2 bypass guard); the
 * OAuth gate decision (whether to honor it) stays in auth.controller.
 * @param {Object} args
 * @param {String} [args.email] - the provider-verified email
 * @returns {Promise<Object|null>} the pending invite for this email, or null
 */
const assertInvitedByEmail = async ({ email } = {}) => findValidByEmail(email);

/**
 * @desc E2 — atomically CLAIM the invite that opened the gate, BEFORE the user is
 * created. Stamps `consumingAt` so a replay / concurrent accept / email-resolved
 * path sees it as in-flight (invalid). Throws 422 when the invite is no longer
 * claimable (already claimed/used/revoked) — the replay / double-accept guard.
 * @param {String} inviteToken - the value whose invite was resolved by assertInvited (the
 *   token, with or without its mail proof)
 * @returns {Promise<Object>} the claimed invite document
 * @throws {AppError} 422 when the invite cannot be claimed
 */
const claim = async (inviteToken) => {
  const token = parseInviteToken(inviteToken);
  const claimed = token ? await InvitationRepository.claim(token) : null;
  if (!claimed) {
    throw new AppError('invitation is no longer valid', {
      status: 422,
      code: 'VALIDATION_ERROR',
      details: { message: 'This invitation has already been used or is no longer valid.' },
    });
  }
  return claimed;
};

/**
 * @desc Whether the presented value proves the person opened the invite EMAIL (#4408), hence
 * controls the invited address. Organization invites only: a platform invite email carries no
 * proof, and its token is known to the inviter. The caller must also have CLAIMED the invite.
 * @param {Object} invite - the resolved invite
 * @param {String} inviteToken - the value presented by the signup
 * @returns {Boolean}
 */
const provesEmail = (invite, inviteToken) => Boolean(invite.organizationId) && hasMailProof(inviteToken, invite);

/**
 * @desc E2 — finalize a claimed invite on FULL signup success: mark accepted, record
 * the user, burn single-use. Checks the repository return (a null means the invite
 * was not in a finalizable state — surfaced as a warning, never silently ignored).
 * @param {String} id - the claimed invite id
 * @param {String} userId - the just-created user's id
 * @returns {Promise<Object|null>} the finalized invite, or null
 */
const finalize = async (id, userId) => {
  const result = await InvitationRepository.finalize(id, userId);
  if (!result) {
    logger.warn('invitations: finalize found no in-flight claim to accept', { id: String(id) });
  }
  return result;
};

/**
 * @desc P8a — the shared ACCEPT seam, invoked by the eligibility closure on FULL
 * signup success for BOTH paths (local two-phase token AND OAuth-by-email). It:
 *   1. finalizes the invite (status:'accepted', acceptedAt, acceptedUserId:userId,
 *      usedAt — burns single-use; already idempotent on acceptedAt:null in the repo),
 *   2. stamps `referredBy = invite.invitedBy` on the just-created user, SERVER-SIDE,
 *      via UserService.updateById (raw update — bypasses the client whitelist + Zod,
 *      so this is the ONLY way the field is ever written; never from a client body).
 *      invitations already depends on users (the E9 guard), so this keeps auth import-free.
 *   3. captures an `invitation_redeemed` analytics event (#3945, best-effort, never
 *      breaks accept),
 *   4. emits `invitation.accepted` so optional consumers (the billing #3842 credit-grant)
 *      can react fire-and-forget.
 *
 * Referral substrate — NO credit-grant logic here; this only wires the field + event
 * (the config-gated grant listener lives in billing.init.js, #3842).
 *
 * `invitedBy` may be null (admin-created invite with no inviter). We DECIDE to ALWAYS
 * emit on accept (the canonical "an invite was consumed" signal) with `invitedBy:null`
 * in that case, but to SKIP the referredBy write when there is no inviter (leaving the
 * user's `referredBy` at its `default:null` — writing null is a redundant no-op).
 *
 * An ORGANIZATION invite (`organizationId` set) is not a referral: referredBy is never
 * stamped, and the event carries `organizationId` + `role` so consumers can tell (billing
 * skips it; the org join reads it).
 *
 * If finalize() returns null (duplicate-accept / revoked / missing invite), the method
 * returns null immediately — no referral side-effects fire for non-finalized invites.
 *
 * Both side-effects are best-effort: a referredBy-write failure or a listener throw must
 * NOT roll back an already-burned invite or break the signup response (the invite is
 * finalized first; the referral wiring is downstream of account creation). Errors are
 * logged. The emit is wrapped because a synchronous listener throw would otherwise
 * propagate out of `emit` into the signup flow.
 *
 * @param {Object} invite - the resolved invite doc (has id, invitedBy, email)
 * @param {String} userId - the just-created user's id
 * @returns {Promise<Object|null>} the finalized invite doc, or null if nothing to finalize
 */
const accept = async (invite, userId) => {
  const result = await finalize(invite.id, userId);
  // Guard: only wire referral side-effects when the invite was actually finalized.
  // finalize() returns null on duplicate-accept / revoked / missing — we must not
  // emit a consumed-invite signal or stamp referredBy for an invite that did not land.
  if (!result) {
    return null;
  }
  const invitedBy = invite.invitedBy || null;
  const organizationId = invite.organizationId || null;
  // Stamp the referral link server-side (skip the redundant null write). An org invite
  // is a teammate joining, not a referral: it never stamps referredBy.
  if (invitedBy && !organizationId) {
    try {
      await UserService.updateById(userId, { referredBy: invitedBy });
    } catch (err) {
      // Best-effort: the invite is already accepted; a referredBy write failure must
      // not break signup. Surface it as a warning for follow-up (referral attribution
      // would be lost for this user, but the account is valid).
      logger.warn('invitations: failed to set referredBy on accepted signup', {
        invitationId: String(invite.id),
        userId: String(userId),
        invitedBy: String(invitedBy),
        message: err?.message,
      });
    }
  }
  // Analytics — fire-and-forget, never break accept (#3945). Mirrors the try/catch
  // convention already used around AnalyticsService calls elsewhere (auth.controller,
  // billing.init) even though the service's own capture() never throws — belt+suspenders.
  try {
    AnalyticsService.capture({
      distinctId: String(userId),
      event: 'invitation_redeemed',
      properties: {
        invitationId: String(invite.id),
        invitedBy: invitedBy ? String(invitedBy) : null,
      },
    });
  } catch (_) { /* analytics must never break accept */ }
  // Always emit on accept (invitedBy may be null) so the event is the single canonical
  // "invite consumed" signal. Guard the emit so a synchronous listener throw cannot
  // escape into the signup flow (an emitted 'error' would crash without the init listener).
  try {
    invitationEvents.emit('invitation.accepted', {
      invitationId: invite.id,
      email: invite.email,
      invitedBy,
      acceptedUserId: userId,
      organizationId,
      role: invite.role || null,
    });
  } catch (err) {
    logger.warn('invitations: invitation.accepted listener threw', { message: err?.message });
  }
  return result;
};

/**
 * @desc Turn an organization invite into a pending membership of the person's new account,
 * which they accept or decline like any existing account (organizations `addMember`). The
 * revoke comes first and is atomic: an invite the owner withdrew meanwhile gives nothing.
 * If the membership then fails, the owner adds the account by email.
 * @param {Object} invite - the resolved organization invite
 * @param {String} userId - the just-created user's id
 * @returns {Promise<Object|null>} the revoked invite, or null when it was no longer pending
 */
const offerMembership = async (invite, userId) => {
  const revoked = await InvitationRepository.revoke(invite.id);
  if (revoked) await MembershipService.addMember(invite.organizationId, userId, invite.role, invite.invitedBy);
  return revoked;
};

/**
 * @desc E2 — release a claimed-but-unfinalized invite (on any pre-response signup
 * failure) so it can be retried. Checks the repository return.
 * @param {String} id - the claimed invite id
 * @returns {Promise<Object|null>} the released invite, or null
 */
const release = async (id) => {
  const result = await InvitationRepository.release(id);
  if (!result) {
    logger.warn('invitations: release found no claim to clear', { id: String(id) });
  }
  return result;
};

/**
 * @desc List invitations, role-keyed (#3833): platform admins read the global
 * list; any other caller reads only the invitations THEY sent (scoped on
 * invitedBy — invitee emails are PII, an unscoped list would leak them
 * platform-wide). The admin check mirrors invitations.policy.js. CASL still only
 * routes admins to this today; the scoping ships FIRST so the referral phase can
 * widen the Invitation abilities without touching this seam again. A caller with
 * no resolvable id gets [] — never the { invitedBy: null } admin-created rows.
 * A non-admin's list is their Referrals list: organization invites they sent are not
 * referrals, so only `organizationId: null` rows are returned.
 * @param {Object} user - the authenticated caller (req.user)
 * @returns {Promise<Array>}
 */
const list = (user) => {
  // Defence-in-depth seam: this role check is a deliberate MIRROR of invitations.policy.js,
  // not the authorization itself (CASL is). It is what keeps a non-admin scoped to their own
  // rows once the referral phase widens the Invitation abilities — any such widening MUST be
  // reviewed against this seam so the unscoped branch is never reachable by a regular user.
  if (isGlobalAdmin(user)) return InvitationRepository.list();
  const userId = user?.id || user?._id;
  if (!userId) return Promise.resolve([]);
  return InvitationRepository.list({ invitedBy: userId, organizationId: null });
};

/**
 * @desc An organization's PENDING, unexpired invitations (any owner/admin of the org sees
 * all of them, not only the ones they sent). An expired invite can no longer be accepted,
 * so it is left out here, once, for every client. Token stripped by the repository list.
 * @param {String} organizationId
 * @returns {Promise<Array>}
 */
const listForOrganization = (organizationId) =>
  InvitationRepository.list({ organizationId, status: 'pending', expiresAt: { $gt: new Date() } });

/**
 * @desc Revoke every pending invitation of a removed organization (org-removal hook).
 * @param {String} organizationId
 * @returns {Promise<Object|null>} bulk update result, or null for an invalid id
 */
const revokeForOrganization = (organizationId) => InvitationRepository.revokeByOrganization(organizationId);

/**
 * @desc Revoke the invitation a member joined an organization through (member-removal hook):
 * once out, the person returns only by being added again.
 * @param {String} organizationId
 * @param {String} userId - the member being removed
 * @returns {Promise<Object|null>} bulk update result, or null for an invalid id
 */
const revokeForMember = (organizationId, userId) => InvitationRepository.revokeAcceptedForMember(organizationId, userId);

/**
 * @desc Erase a removed user from the invitations (user-removal hook): their address where
 * they were invited, their id where they invited. Rows stay, for the inviter's lifetime limit.
 * An address never verified may belong to somebody else: invitations sent to it are left alone,
 * else anyone could cancel them by opening then deleting an account with that address.
 * @param {String} userId - the removed user
 * @param {String} email - their address, read before the deletion
 * @param {Boolean} emailVerified - whether they proved it is theirs
 * @returns {Promise<void>}
 * @throws {AppError} on an invalid id or an empty address: nothing is changed
 */
const anonymizeUser = async (userId, email, emailVerified) => {
  const address = typeof email === 'string' ? email.toLowerCase().trim() : '';
  if (!isObjectId(userId) || !address) {
    throw new AppError('Invitation: invalid user id or email for removal cleanup', { code: 'SERVICE_ERROR' });
  }
  await InvitationRepository.anonymizeUser(String(userId), emailVerified === true ? address : null);
};

/**
 * @desc Public verify (`GET /api/invitations/verify/:token`): whether the token is a
 * valid invite, its pinned email, and — for an organization invite — the org's NAME only
 * (`organization: { name }`, else null). A removed org reads as null.
 * @param {String} token - as presented: the token, with or without its mail proof
 * @returns {Promise<{valid: boolean, email: (string|null), organization: ({name: string}|null)}>}
 */
const verify = async (token) => {
  const invite = await findValid(token);
  if (!invite) return { valid: false, email: null, organization: null };
  const organization = await targetOrganization(invite);
  return { valid: true, email: invite.email, organization: organization ? { name: organization.name } : null };
};

/**
 * @desc Get one invitation by id
 * @param {String} id
 * @returns {Promise<Object|null>}
 */
const get = (id) => InvitationRepository.get(id);

/**
 * @desc Public read for other modules (billing referral): every accepted invitation,
 * lean, `{ _id, invitedBy, acceptedUserId }` only.
 * @returns {Promise<Array<Object>>}
 */
const findAccepted = () => InvitationRepository.findAccepted();

/**
 * @desc Public read for other modules (billing referral): the accepted invitation a
 * user consumed, lean, `{ _id, invitedBy, acceptedUserId }` only.
 * @param {String} userId - the accepted (invited) user's id
 * @returns {Promise<Object|null>}
 */
const findByAcceptedUserId = (userId) => InvitationRepository.findByAcceptedUserId(userId);

/**
 * @desc Signup membership resolver (registered with organizations at boot): the
 * organization a signing-up user joins through an org invite — accepted by this user, or
 * the invite this very signup claimed (`ctx.inviteId`, local signup, finalize still to
 * come) — or null. Whether the org still exists is the
 * organizations module's check.
 * @param {Object} user - the user being provisioned (id/_id, email)
 * @param {Object} [ctx={}] - signup context; `inviteId` = the invite this signup claimed
 * @returns {Promise<{organizationId: Object, role: (string|null), invitedBy: (Object|null)}|null>}
 */
const resolveSignupMembership = (user, ctx = {}) => {
  const userId = user?.id || user?._id;
  const email = typeof user?.email === 'string' ? user.email.toLowerCase().trim() : null;
  // The repository projects exactly `{ organizationId, role, invitedBy }` (lean), or null.
  const inviteId = ctx?.inviteId != null ? String(ctx.inviteId) : null;
  return InvitationRepository.findOrganizationJoin(userId ? String(userId) : null, email, inviteId);
};

/**
 * @desc E8 — soft-delete (revoke) an invitation by id (status:'revoked' + revokedAt,
 * NOT a hard delete), preserving invitedBy/acceptedUserId for the referral phase.
 * @param {String} id
 * @returns {Promise<Object|null>} the revoked invitation, or null when not pending
 */
const revoke = (id) => InvitationRepository.revoke(id);

/**
 * @desc Re-send the invitation email for a still-PENDING invitation, with the
 * EXISTING token — never regenerated, so a previously emailed or copied link
 * stays valid. An EXPIRED one first gets the end date a new invitation would (#4498),
 * unless a newer live invitation exists for the email. Unlike create()'s best-effort
 * send, the email here IS the operation: sendMail is awaited and a transport failure
 * surfaces as an error.
 * An organization invite is re-sent with the `org-invite` email, naming the caller as
 * the inviter (whichever owner/admin resends it).
 * @param {String} id - invitation id
 * @param {Object} [inviter] - the user re-sending the email
 * @returns {Promise<Object>} the invitation, with its new end date when it had expired
 * @throws {AppError} 404 unknown id, 409 not pending or replaced by a newer live invitation, 422 mailer unconfigured
 */
const resend = async (id, inviter) => {
  let invitation = await InvitationRepository.get(id);
  if (!invitation) {
    throw new AppError('No invitation with that identifier has been found', {
      status: 404,
      code: 'NOT_FOUND',
      details: { message: 'No invitation with that identifier has been found.' },
    });
  }
  const notPending = () => new AppError('Only pending invitations can be resent', {
    status: 409,
    code: 'CONFLICT',
    details: { message: 'Only pending invitations can be resent.' },
  });
  if (invitation.status !== 'pending') throw notPending();
  if (!mails.isConfigured()) {
    throw new AppError('mailer is not configured', {
      status: 422,
      code: 'VALIDATION_ERROR',
      details: { message: 'Email sending is not configured on this server.' },
    });
  }
  if (isExpired(invitation)) {
    // create() lets an expired invite be replaced: renewing it then would leave two live ones.
    if (await InvitationRepository.findByEmail(invitation.email)) {
      throw new AppError('A pending invitation already exists for this email', {
        status: 409,
        code: 'CONFLICT',
        details: { message: 'A pending invitation already exists for this email.' },
      });
    }
    invitation = await InvitationRepository.renew(id, newExpiry());
    if (!invitation) throw notPending();
  }
  const organization = await targetOrganization(invitation);
  await mails.sendMail(inviteMailPayload(invitation, { organization, inviter }));
  return invitation;
};

/**
 * @desc The signup link of an invitation, for an owner/admin to copy (#4408). It carries the
 * token ALONE, never the mail proof: whoever holds a copied link has not shown that they own
 * the invited address, so their signup keeps the email check.
 * @param {String} id - invitation id
 * @returns {Promise<String>} the signup URL
 * @throws {AppError} 409 when the invitation is not pending, has expired or is being used by a signup
 */
const link = async (id) => {
  await sweepStaleClaims();
  const invitation = await InvitationRepository.get(id);
  if (!isUsable(invitation)) {
    throw new AppError('Only pending invitations have a link', {
      status: 409,
      code: 'CONFLICT',
      details: { message: 'Only pending invitations have a link.' },
    });
  }
  return signupUrl(invitation.token);
};

export default {
  create,
  findValid,
  findValidByEmail,
  assertInvited,
  assertInvitedByEmail,
  claim,
  provesEmail,
  finalize,
  accept,
  offerMembership,
  release,
  sweepStaleClaims,
  list,
  listForOrganization,
  revokeForOrganization,
  revokeForMember,
  anonymizeUser,
  verify,
  get,
  revoke,
  resend,
  link,
  findAccepted,
  findByAcceptedUserId,
  resolveSignupMembership,
};

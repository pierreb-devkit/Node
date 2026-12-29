/**
 * Module dependencies
 */
import crypto from 'crypto';
import passport from 'passport';
import jwt from 'jsonwebtoken';

import UserService from '../../users/services/users.service.js';
import Eligibility from '../services/auth.eligibility.js';
import { computeSignupCapacity } from '../services/auth.signupCapacity.js';
import { createOAuthState, isOAuthStateValid } from '../services/auth.oauthState.js';
import { parseOAuthAttribution } from '../services/auth.oauthAttribution.js';
import SignupService, { attributionEventProperties, isMailerConfigured, sendVerificationEmail } from '../services/auth.signup.service.js';
import config from '../../../config/index.js';
import model from '../../../lib/middlewares/model.js';
import responses from '../../../lib/helpers/responses.js';
import configHelper from '../../../lib/helpers/config.js';
import errors from '../../../lib/helpers/errors.js';
import AppError from '../../../lib/helpers/AppError.js';
import UsersSchema from '../../users/models/users.schema.js';
import policy from '../../../lib/middlewares/policy.js';
import serializeAbilities from '../../../lib/helpers/abilities.js';
import AuthOrganizationService from '../../organizations/services/organizations.service.js';
import OrganizationCrudService from '../../organizations/services/organizations.crud.service.js';
import MembershipService from '../../organizations/services/organizations.membership.service.js';
import AnalyticsService from '../../../lib/services/analytics.js';
import logger from '../../../lib/services/logger.js';
import getBaseUrl from '../../../lib/helpers/getBaseUrl.js';
import renewSessionToken from '../../../lib/helpers/renewSessionToken.js';
import tokenCookieOptions from '../../../lib/helpers/tokenCookieOptions.js';

/**
 * @desc Endpoint to ask the service to create a user. Business logic lives in
 * auth.signup.service.js — this handler only invokes it and shapes the HTTP
 * response (token + cookie + JSON body) or maps a thrown error to a status.
 * @param {Object} req - Express request object
 * @param {Object} res - Express response object
 * @returns {Promise<Object|undefined>} on the success path, the Express
 *   response object (chained from res.json()); on the SIGNUP_DISABLED gate
 *   path, the plain result object returned by responses.error() ({type,
 *   message, code, status, errorCode, description} — not `res` itself);
 *   undefined on the generic error fallback, which has no explicit return
 *   (the error response is still sent as a side effect either way)
 */
const signup = async (req, res) => {
  try {
    const { user, orgResult } = await SignupService.signup(req);

    const token = jwt.sign({ userId: user.id }, config.jwt.secret, {
      expiresIn: config.jwt.expiresIn,
    });

    // If the org set currentOrganization, reflect it on the returned user
    // (but NOT for pendingJoin — user has no active membership yet)
    if (orgResult.organization && !orgResult.pendingJoin) {
      user.currentOrganization = orgResult.organization._id || orgResult.organization.id;
    }

    return res
      .status(200)
      .cookie('TOKEN', token, tokenCookieOptions)
      .json({
        user,
        tokenExpiresIn: Date.now() + config.jwt.expiresIn * 1000,
        organization: orgResult.organization || null,
        joined: orgResult.joined || false,
        pendingJoin: orgResult.pendingJoin || false,
        abilities: orgResult.abilities || [],
        organizationSetupRequired: orgResult.organizationSetupRequired || false,
        emailVerificationRequired: orgResult.emailVerificationRequired || false,
        suggestedJoin: orgResult.suggestedJoin || null,
        type: 'success',
        message: 'Sign up',
      });
  } catch (err) {
    // The capacity/eligibility gate (auth.signup.service.js) signals via this code
    // so the ORIGINAL 404 response is reproduced byte-for-byte — status, title,
    // description, and no `err` argument to responses.error (matches the inline
    // call this replaced) — instead of falling through to the generic error mapping
    // below. Every distinct error status this flow can produce keeps its own
    // status/title/message; none are collapsed into a shared helper.
    if (err?.code === 'SIGNUP_DISABLED') {
      return responses.error(res, 404, 'Signup error', 'Registration is currently deactivated')();
    }
    if (err?.code === 'INVITE_REVOKED') {
      return responses.error(res, 403, 'Signup error', 'This invitation is no longer valid')();
    }
    responses.error(res, undefined, undefined, errors.getMessage(err))(err);
  }
};

/**
 * @desc Middleware shared by every sign-in route (local and OAuth): lets the request
 * through only when `config.sign.in` is on. Signin answers a 404 JSON; the OAuth routes
 * are browser navigations, so they go to the front `/token` error page instead.
 * @param {Object} req - Express request object
 * @param {Object} res - Express response object
 * @param {Function} next - Express next middleware function
 * @returns {void} Calls next when sign-in is on, answers the request otherwise
 */
const requireSigninEnabled = (req, res, next) => {
  if (config.sign.in) return next();
  const description = 'Login is currently deactivated';
  if (req.params.strategy) return oauthErrorRedirect(res, { code: 'SIGNIN_DISABLED', description }, 'Signin error');
  return responses.error(res, 404, 'Signin error', description)();
};

/**
 * @desc Middleware that runs passport local authentication and intercepts account-locked errors
 * @param {Object} req - Express request object
 * @param {Object} res - Express response object
 * @param {Function} next - Express next middleware function
 * @returns {void} Calls next on success or sends a 423/401/500 response on failure
 */
const signinAuthenticate = (req, res, next) => {
  passport.authenticate('local', { session: false }, (err, user, info) => {
    if (err && err.code === 'ACCOUNT_LOCKED') {
      // Deliberate bypass of `getDescription`'s production gate (issue #4059
      // review item 4), NOT an oversight: `auth.service.js#checkLockout` — the
      // ONLY producer of this code — always sets `description` to a
      // code-authored, user-facing string (never a caught exception's text),
      // same class of value as item 1's two OAuth messages. A real locked-out
      // user needs this message in production, so it is read explicitly here
      // rather than left to flow through the gated `details.message` path.
      return responses.error(res, 423, 'Account locked', err.description || 'Account is locked. Try again later.')(err);
    }
    if (err) {
      return responses.error(res, 500, 'Internal Server Error', errors.getMessage(err))(err);
    }
    if (!user) {
      return responses.error(res, 401, 'Unauthorized', info?.message || 'Unauthorized')();
    }
    req.user = user;
    return next();
  })(req, res, next);
};

/**
 * @desc Endpoint to ask the service to connect a user
 * @param {Object} req - Express request object
 * @param {Object} res - Express response object
 */
const signin = async (req, res) => {
  const user = req.user;

  // Auto-set currentOrganization if missing but active memberships exist
  await OrganizationCrudService.autoSetCurrentOrganization(user);

  // Load active membership for current organization to build abilities
  let membership = null;
  if (user.currentOrganization) {
    membership = await MembershipService.findByUserAndOrganization(
      user._id || user.id,
      user.currentOrganization._id || user.currentOrganization,
    );
  }

  // Analytics — fire-and-forget, never break signin flow
  try {
    AnalyticsService.identify(String(user.id || user._id), {
      email: user.email,
      firstName: user.firstName,
      lastName: user.lastName,
      lastLoginAt: user.lastLoginAt,
    });
    AnalyticsService.capture({ distinctId: String(user.id || user._id), event: 'user_signed_in' });
  } catch (_) { /* analytics must not break auth */ }

  const token = jwt.sign({ userId: user.id }, config.jwt.secret, {
    expiresIn: config.jwt.expiresIn,
  });
  const ability = await policy.defineAbilityFor(user, membership);
  const abilities = serializeAbilities(ability);

  // If user has no org, check for pending join requests
  let pendingRequests = [];
  if (!user.currentOrganization && config.organizations?.enabled) {
    pendingRequests = await MembershipService.listPendingByUser(user._id || user.id);
  }

  return res
    .status(200)
    .cookie('TOKEN', token, tokenCookieOptions)
    .json({
      user,
      tokenExpiresIn: Date.now() + config.jwt.expiresIn * 1000,
      abilities,
      pendingRequests: pendingRequests.length > 0 ? pendingRequests : undefined,
      type: 'success',
      message: 'Sign in',
    });
};

/**
 * @desc Endpoint to get a new token if old is ok
 * @param {Object} req - Express request object
 * @param {Object} res - Express response object
 * TODO: escape deprecated
 */
/**
 * @desc Strip OAuth tokens from an additionalProvidersData map before serializing to client.
 * The Google and Apple strategies do not store them; a provider added by a project may.
 * @param {Object|undefined} apd - raw additionalProvidersData
 * @returns {Object|undefined} sanitized map with accessToken/refreshToken removed per provider
 */
const sanitizeAdditionalProvidersData = (apd) => {
  if (!apd || typeof apd !== 'object') return undefined;
  const sanitized = {};
  for (const [prov, data] of Object.entries(apd)) {
    if (data && typeof data === 'object') {
      // eslint-disable-next-line no-unused-vars
      const { accessToken, refreshToken, ...safe } = data;
      sanitized[prov] = safe;
    }
  }
  return Object.keys(sanitized).length > 0 ? sanitized : undefined;
};

const token = async (req, res) => {
  let user = null;
  if (req.user) {
    // Auto-set currentOrganization if missing but active memberships exist
    await OrganizationCrudService.autoSetCurrentOrganization(req.user);

    user = {
      id: req.user.id,
      provider: req.user.provider,
      roles: req.user.roles,
      avatar: req.user.avatar,
      email: req.user.email,
      lastName: req.user.lastName,
      firstName: req.user.firstName,
      additionalProvidersData: sanitizeAdditionalProvidersData(req.user.additionalProvidersData),
      emailVerified: req.user.emailVerified,
      currentOrganization: req.user.currentOrganization,
      lastLoginAt: req.user.lastLoginAt,
      complementary: req.user.complementary,
      // #4162 — self-editable, so (like complementary) always reflected back;
      // undefined for a user who never touched it (absent = every kind on).
      // Follow-up to #4168, which added this to the `me()` projection but
      // missed this one — the Vue auth store replaces its user wholesale from
      // this response on every reload, so a stale default silently reverted it.
      emailPreferences: req.user.emailPreferences,
    };
  }

  // Load active membership for current organization to build abilities
  let membership = null;
  if (req.user && req.user.currentOrganization) {
    membership = await MembershipService.findByUserAndOrganization(
      req.user._id || req.user.id,
      req.user.currentOrganization._id || req.user.currentOrganization,
    );
  }

  const token = renewSessionToken(req, user.id);
  const ability = await policy.defineAbilityFor(req.user, membership);
  const abilities = serializeAbilities(ability);

  // If user has no org, include pending join requests
  let pendingRequests;
  if (req.user && !req.user.currentOrganization && config.organizations?.enabled) {
    const requests = await MembershipService.listPendingByUser(req.user._id || req.user.id);
    if (requests.length > 0) pendingRequests = requests;
  }

  return res
    .status(200)
    .cookie('TOKEN', token, tokenCookieOptions)
    .json({ user, tokenExpiresIn: Date.now() + config.jwt.expiresIn * 1000, abilities, pendingRequests });
};

/**
 * Known OAuth providers — used to validate the `provider` argument and `key` argument
 * before constructing dynamic query paths, preventing prototype-pollution-style injections.
 */
const ALLOWED_PROVIDERS = new Set(['google', 'apple']);
const ALLOWED_PROVIDER_KEYS = new Set(['sub', 'id', 'email']);

/**
 * @desc Check whether `:strategy` (from `req.params.strategy`) is both an allowlisted
 * provider AND actually registered with passport at boot time. A provider in
 * ALLOWED_PROVIDERS is only registered (modules/auth/strategies/auth.{provider}.strategy.js)
 * when its config carries valid credentials — otherwise passport never sees it.
 * Guards the `/api/auth/:strategy` and `/api/auth/:strategy/callback` routes so an
 * unknown or disabled strategy name is rejected with a clean 404 before it can reach
 * passport.authenticate(), which otherwise throws synchronously ("Unknown
 * authentication strategy") for an unregistered name.
 * `passport._strategy` is documented `@api private` in passport's own source, but it
 * is the single source of truth for "is this strategy registered" — asking config
 * directly would mean duplicating each provider's own credential-presence check here
 * and risking drift from modules/auth/strategies/auth.*.strategy.js over time.
 * @param {string} strategy - strategy name from req.params.strategy
 * @returns {boolean} true when strategy is both allowlisted and registered with passport
 */
const isEnabledOAuthProvider = (strategy) => ALLOWED_PROVIDERS.has(strategy) && Boolean(passport._strategy(strategy));

/**
 * @desc Options of the `OAUTH_STATE` cookie. Not `tokenCookieOptions`: the browser comes
 * back from the provider's site, where a `strict` cookie is not sent. Google returns
 * with a GET redirect (`lax`); Apple returns with a form POST, which needs `none`, and
 * browsers accept `none` only together with `secure`.
 * @param {string} strategy - OAuth strategy name (req.params.strategy)
 * @returns {{ httpOnly: boolean, secure: boolean, sameSite: string }} cookie options
 */
const oauthStateCookieOptions = (strategy) =>
  strategy === 'apple' ? { httpOnly: true, secure: true, sameSite: 'none' } : { httpOnly: true, secure: config.cookie.secure, sameSite: 'lax' };

/**
 * @desc Endpoint for oautCall
 * @param {Object} req - Express request object
 * @param {Object} res - Express response object
 * @param {Function} next - Express next middleware function
 */
const oauthCall = (req, res, next) => {
  const strategy = req.params.strategy;
  if (!isEnabledOAuthProvider(strategy)) {
    return next(new AppError('oAuth, unsupported provider', { status: 404, code: 'OAUTH_PROVIDER_NOT_FOUND' }));
  }
  const { nonce, state } = createOAuthState();
  const cookieOptions = oauthStateCookieOptions(strategy);
  res.cookie('OAUTH_STATE', nonce, { ...cookieOptions, maxAge: 10 * 60 * 1000 });
  // A person who comes from an invite link keeps its token through the provider's site.
  // Always set or cleared, so an abandoned attempt never leaves its token to the next one.
  const inviteToken = req.query?.inviteToken;
  if (typeof inviteToken === 'string' && /^[\w.-]{1,256}$/.test(inviteToken)) {
    res.cookie('OAUTH_INVITE', inviteToken, { ...cookieOptions, maxAge: 10 * 60 * 1000 });
  } else {
    res.clearCookie('OAUTH_INVITE', cookieOptions);
  }
  // Same for the first page and referrer of the visit, kept for a new account.
  const attribution = parseOAuthAttribution(req.query?.attribution);
  if (attribution) {
    res.cookie('OAUTH_ATTRIBUTION', JSON.stringify(attribution), { ...cookieOptions, maxAge: 10 * 60 * 1000 });
  } else {
    res.clearCookie('OAUTH_ATTRIBUTION', cookieOptions);
  }
  // session: false — stateless JWT stack, no express-session middleware is mounted.
  return passport.authenticate(strategy, { session: false, state })(req, res, next);
};

/**
 * @desc Resolve or create a user from an OAuth profile. Lookup order:
 *   1. Primary identity (provider + providerData[key])
 *   2. Linked identity (additionalProvidersData[provider][key])
 *   3. Link-on-verified-email (provider-verified email matches an existing local user)
 *   4. Create new user
 * @param {Object} profil - OAuth user profile object
 * @param {string} key - Provider key to lookup providerData (must be in ALLOWED_PROVIDER_KEYS)
 * @param {string} provider - OAuth provider name (must be in ALLOWED_PROVIDERS)
 * @param {string} [inviteToken] - token of the invite link the person came from, if any
 * @param {string} [rawAttribution] - first-touch attribution as the browser sent it back (JSON), if any
 * @returns {Promise<Object>} sanitized user document (existing, linked, or newly created)
 */
const checkOAuthUserProfile = async (profil, key, provider, inviteToken, rawAttribution) => {
  // Guard: validate provider and key against allowlists before using as dynamic object keys
  if (!ALLOWED_PROVIDERS.has(provider)) {
    throw new AppError('oAuth, unsupported provider', { status: 422, code: 'VALIDATION_ERROR', details: { provider } });
  }
  if (!ALLOWED_PROVIDER_KEYS.has(key)) {
    throw new AppError('oAuth, unsupported provider key', { status: 422, code: 'VALIDATION_ERROR', details: { key } });
  }
  // 1. Primary identity: match on (provider, providerData[key]) — OAuth-first users
  try {
    const query = {};
    query[`providerData.${key}`] = profil.providerData[key];
    query.provider = provider;
    const search = await UserService.search(query);
    if (search.length === 1) return search[0];
  } catch (err) {
    // Curated, not forwarded wholesale (issue #4059): only `message` — a short,
    // human-readable reason — crosses into `details`. `err` here is whatever the
    // DB driver/service threw and may carry stack traces, connection metadata or
    // other internal fields nobody chose to publish; `message` alone is genuinely
    // useful for logs/non-prod debugging and stays safe once `getDescription`
    // gates `details.message` to non-production (same issue).
    throw new AppError('oAuth, find user failed', { code: 'SERVICE_ERROR', details: { message: err?.message } });
  }
  // 2. Linked identity: match on additionalProvidersData[provider][key] — locals already linked
  try {
    const query = {};
    query[`additionalProvidersData.${provider}.${key}`] = profil.providerData[key];
    const search = await UserService.search(query);
    if (search.length === 1) return search[0];
  } catch (err) {
    // Curated (issue #4059) — see the identical comment on branch 1 above.
    throw new AppError('oAuth, find linked user failed', { code: 'SERVICE_ERROR', details: { message: err?.message } });
  }
  // 3. Link on verified email: if a local user exists with the same email AND is
  //    already emailVerified locally AND the OAuth provider vouches for the email,
  //    attach providerData under additionalProvidersData.{provider} without
  //    overwriting user.provider (keeps password reset + local login intact).
  //    Atomic findOneAndUpdate (filter includes emailVerified: true) avoids TOCTOU
  //    races and prevents an unverified-squatter local account from being annexed
  //    by a later OAuth signin (issue #3504). If a matching email exists but is
  //    not locally verified, we reject with VALIDATION_ERROR rather than fall
  //    through to branch 4 (which would later fail on the unique-email index).
  //    Without a mailer, local signup and email change set emailVerified: true
  //    for any typed email, so the local flag proves nothing: never link by
  //    email then, and treat any existing local account as unverified.
  if (profil.email && profil.emailVerifiedByProvider) {
    try {
      const canLinkByEmail = isMailerConfigured();
      const linked = canLinkByEmail ? await UserService.linkProviderByEmail(profil.email, provider, profil.providerData) : null;
      if (linked) return linked;
      // Link returned null → either no local user with this email, or the local
      // user exists but is not emailVerified. Disambiguate so we can reject the
      // squatter case explicitly instead of falling through to branch 4 (which
      // would later fail on the unique-email index with a less actionable error).
      const existing = await UserService.findByEmail(profil.email);
      if (existing && (!canLinkByEmail || !existing.emailVerified)) {
        // Deliberately-authored, user-facing text (issue #4059 review item 1) —
        // passed via `description`, NOT smuggled through `details.message`, so it
        // is never subject to `getDescription`'s production gate (mirrors how
        // local signup passes its own authored copy as an explicit argument to
        // `responses.error`, see `signup` above). `oauthErrorRedirect` reads
        // `err.description` with the same precedence. Without a mailer the
        // account is not "pending": use neutral text, it may have no password.
        throw new AppError(canLinkByEmail ? 'oAuth, cannot link to unverified local account' : 'oAuth, cannot link by email without a mailer', {
          status: 422,
          code: 'VALIDATION_ERROR',
          description: canLinkByEmail
            ? 'A pending account with this email is not verified. Verify the original signup first or contact support.'
            : 'An account with this email already exists. Sign in the way you first signed up.',
        });
      }
      // If `existing` is emailVerified here, a rare race between the atomic
      // findOneAndUpdate and this findByEmail let verification complete in
      // between. Falling through is safe: branch 4 will fail on the unique
      // email index, the OAuth client will see the error, and a retry will
      // hit the now-linkable state via branch 3.
    } catch (err) {
      if (err instanceof AppError) throw err;
      // Curated (issue #4059) — see the identical comment on branch 1 above.
      throw new AppError('oAuth, link to existing user failed', { code: 'SERVICE_ERROR', details: { message: err?.message } });
    }
  }
  // 4. No match → create new user
  try {
    // Same two gates as local signup. The invite is matched on the provider's verified
    // email, with or without the token of an invite link.
    // E4: cap via computeSignupCapacity (single source of truth shared with getConfig
    // and the local signup path) — a BLANK cap ('') means UNCAPPED, not 0. The old
    // inline Number('')→0 hard-rejected every OAuth signup while getConfig advertised
    // the deployment as open. Same accepted small-beta TOCTOU overshoot as local signup.
    const { cap: oauthCap, remaining: oauthRemaining } = await computeSignupCapacity(config.sign?.cap, UserService.count);
    const capReached = oauthCap != null && oauthCap > 0 && oauthRemaining <= 0;
    // Only honor an OAuth invite when the provider verified the email — otherwise a
    // provider returning an arbitrary unverified email could open the gate on an
    // invite meant for someone else.
    const hasVerifiedProviderEmail = !!(profil.email && profil.emailVerifiedByProvider);
    // Eligibility via the generic hook (auth never imports invitation code). The invite is
    // the one of the link the person came from, else the one sent to the provider-verified
    // email — the checker honors either only when emailVerifiedByProvider.
    // `signupOpen` tells the checker an invite is not required: on open signup it only
    // honors an invite that must be consumed anyway (an organization invite, which
    // carries the org join) and leaves a platform invite untouched (never burned).
    // The checker returns `{ invite, finalize, release }` (opaque to auth); no synthetic req carrier.
    const oauthEligibility = await Eligibility.assertSignupEligible({
      email: profil.email,
      oauth: { emailVerifiedByProvider: hasVerifiedProviderEmail, inviteToken },
      signupOpen: !!config.sign.up,
    });
    const oauthInvite = oauthEligibility?.invite || null;
    if (capReached || (!config.sign.up && !oauthInvite)) {
      // Mirror the local signup endpoint's error shape so clients see the same
      // `message`/`description` regardless of signup method (see `signup` above).
      // Deliberately-authored text via `description` (issue #4059 review item 1)
      // — NOT `details.message` — so it reaches the client in every environment,
      // same as local signup's explicit `responses.error(...)` argument.
      throw new AppError('Signup error', {
        status: 404,
        code: 'VALIDATION_ERROR',
        description: 'Registration is currently deactivated',
      });
    }
    const user = {
      firstName: profil.firstName,
      lastName: profil.lastName,
      email: profil.email,
      avatar: profil.avatar || '',
      provider,
      providerData: profil.providerData || null,
      emailVerified: !!profil.emailVerifiedByProvider,
    };
    // Same gate as local signup: nothing reads it back without analytics.
    const attribution = parseOAuthAttribution(rawAttribution);
    if (attribution && AnalyticsService.isConfigured()) user.attribution = attribution;
    const result = model.getResultFromZod(user, UsersSchema.User);
    // check error
    const error = model.checkError(result);
    if (error) throw new AppError('Schema validation error', { status: 422, code: 'VALIDATION_ERROR', details: { message: error } });
    // else return req.body with the data after Zod validation
    if (oauthInvite) result.value.email = oauthInvite.email;
    const createdUser = await UserService.create(result.value);

    // Analytics — fire-and-forget, never break auth. Mirrors the local signup
    // event (#4002/#4003), first-touch attribution included. This MUST only
    // fire on THIS branch (new account) — never on branches 1-3 above, which
    // resolve to an existing/linked user and are not a signup.
    try {
      AnalyticsService.identify(String(createdUser.id), {
        email: createdUser.email,
        firstName: createdUser.firstName,
        lastName: createdUser.lastName,
        provider: createdUser.provider,
      });
      AnalyticsService.capture({
        distinctId: String(createdUser.id),
        event: 'user_signed_up',
        properties: {
          email: createdUser.email,
          plan: createdUser.plan,
          createdAt: createdUser.createdAt,
          provider: createdUser.provider,
          // #3983: "invited" = an invite was resolved. OAuth never claims one (the
          // checker's `claimed` is always false here); it is finalized below, as a
          // join or as a pending membership the person accepts later.
          invited: Boolean(oauthInvite),
          invitationId: oauthInvite ? String(oauthInvite.id) : null,
          invitedBy: oauthInvite?.invitedBy ? String(oauthInvite.invitedBy) : null,
          ...attributionEventProperties(user.attribution),
        },
      });
    } catch (_) { /* analytics must not break auth */ }

    // E2: FINALIZE through the returned closure (invitations owns it; auth stays
    // import-free). OAuth never CLAIMS the invite, so there is no consumingAt to
    // release on failure here — finalize closes it (single-use): accepted, or turned
    // into a pending membership when the person did not come from its link. The
    // finalize filter (acceptedAt:null) + the unique-email index are the single-use
    // backstop against two concurrent OAuth signups for the same invited email.
    // finalize itself is best-effort (see catch below).
    if (oauthInvite) {
      try {
        await oauthEligibility?.finalize?.(createdUser._id || createdUser.id);
      } catch (finalizeErr) {
        // Best-effort: the account exists and the response is about to succeed —
        // a finalize DB hiccup must not convert a created account into an error.
        // OAuth never claims, so there is nothing to release: the organization can
        // add the account by email.
        logger.warn('[oauth] invite finalize failed post-create', {
          userId: String(createdUser._id || createdUser.id),
          err: finalizeErr?.message,
          stack: finalizeErr?.stack,
        });
      }
    }
    // Marks THIS resolution as a brand-new account (branch 4 only — never set
    // on branches 1-3, which resolve to an existing/linked user). Non-enumerable
    // so it never leaks into a JSON response or a DB write; the OAuth strategy
    // wrappers (google.js/apple.js) read it to decide whether to report
    // `created: true` to passport's verify callback (issue #4115 follow-up —
    // org provisioning must fire only for a genuine new signup, see oauthCallback).
    Object.defineProperty(createdUser, '_isOAuthSignup', { value: true, enumerable: false, configurable: true });
    return createdUser;
  } catch (err) {
    if (err instanceof AppError) throw err;
    // Curated (issue #4059) — see the identical comment on branch 1 above. This
    // is the catch-all for branch 4 (capacity/eligibility/Zod/create), so `err`
    // may be almost anything non-AppError; `message` alone, same as every other
    // branch here, keeps the curation uniform across the whole function.
    throw new AppError('oAuth', { code: 'CONTROLLER_ERROR', details: { message: err?.message } });
  }
};

/**
 * @desc Build a redirect URL carrying the canonical `responses.error` error envelope
 * and push the browser to `/token?...`. The payload mirrors the shape returned by
 * `lib/helpers/responses.js` so the Vue client can parse OAuth failures the same
 * way as any other API error.
 *
 * @param {Object} res - Express response object
 * @param {Object|null} err - AppError (or plain Error) raised by passport / strategy; may be null
 * @param {string} fallbackTitle - Human-readable title used when `err?.message` is missing
 * @returns {void} triggers a 302 redirect to `${baseUrl}/token?...`
 */
const oauthErrorRedirect = (res, err, fallbackTitle) => {
  // Production-gate the title too (issue #4059 review item 2): an AppError's
  // `.message` is a developer-authored label set by a throw site IN THIS
  // codebase (e.g. "oAuth, find user failed") — never raw/dynamic text — so it
  // stays ungated in every environment, same as before. A non-AppError (a bare
  // Error / passport-oauth2's InternalOAuthError / any future producer) carries
  // a message this codebase never authored; in production that falls back to
  // `fallbackTitle` instead. Today's real producers (passport-oauth2,
  // passport-google-oauth20, passport-apple) all wrap the underlying failure
  // and keep `.message` a static label, so this was not a live leak — but
  // nothing enforced it, and the claim that this function is gated "the same
  // way" as `getDescription` was true only for `details.message`, not `title`;
  // this closes that gap for a future non-AppError with a dynamic message.
  const title = configHelper.isProd() && !(err instanceof AppError) ? fallbackTitle : (err?.message || fallbackTitle);
  // This redirect never goes through `responses.error`/`getDescription` — it
  // builds its own envelope by hand — so `details.message` needs the SAME
  // production gate `getDescription` applies to its own `details`-derived text
  // (issue #4059): outside production, the full text a curated `details: {
  // message }` may carry (see the four `checkOAuthUserProfile` catch sites
  // above) is shown as before; in production it is never safe to read
  // sight-unseen, so it resolves to ''. An explicit `err.description`
  // (deliberately-authored copy a throw site chooses on purpose — issue #4059
  // review item 1, e.g. the two OAuth messages below) is NEVER gated, same
  // precedence as `getDescription`'s own `err?.description` check, and wins
  // over the gated details-derived text; `details.message` below then falls
  // back to `title`, never blank.
  const descriptionFromDetails = !configHelper.isProd() && typeof err?.details?.message === 'string' ? err.details.message : '';
  const description = typeof err?.description === 'string' && err.description ? err.description : descriptionFromDetails;
  // OAuth callback failures are surfaced as a 302 redirect (not a JSON 422), so
  // there is no live HTTP status — we embed 422 to match the canonical shape of
  // a Zod / AppError validation failure elsewhere in the API.
  const payload = {
    type: 'error',
    message: title,
    code: 422,
    status: 422,
    errorCode: err?.code || 'OAUTH_ERROR',
    description,
    // Legacy shape — the current Vue `token.view.vue` parser reads `details.message`.
    // Remove this field once all downstream Vue deploys have adopted the canonical
    // `responses.error` parser (tracked in Vue issue #4021).
    details: { message: description || title },
  };
  // Build the redirect URL via the `URL` constructor so the origin + path stay
  // server-controlled (`getBaseUrl()` resolves from `config.cors.origin`). User
  // input only flows into the query string, fully encoded by `URLSearchParams`,
  // so this is not an open-redirect sink.
  const target = new URL('/token', getBaseUrl());
  target.searchParams.set('message', title);
  target.searchParams.set('error', JSON.stringify(payload));
  res.redirect(302, target.toString());
};

/**
 * Provider error codes that mean the user cancelled or refused the consent
 * screen — an expected outcome, logged at `warn` rather than `error`.
 * `access_denied` is the standard OAuth 2.0 code; `user_cancelled_authorize`
 * is Apple's cancel code.
 */
const OAUTH_CONSENT_CANCEL_CODES = new Set(['access_denied', 'user_cancelled_authorize']);

/**
 * @desc Log an OAuth callback failure with a consistent shape. Shared by every
 * failure branch in `oauthCallback` (passport error, no user, and the outer
 * catch-all) so the three sites can't drift on what gets logged. The strategy
 * and the cause live in the message itself so error trackers group failures
 * per provider and per cause. A cancelled or refused consent (no user returned,
 * or a cancel code from the provider) is expected and logged at `warn`; any
 * other failure stays at `error`. Never logs a token, an auth code or a profile.
 * @param {string} strategy - OAuth strategy name (req.params.strategy)
 * @param {Object|null} errArg - the error to log (null for the !user case)
 * @returns {void}
 */
const logOAuthCallbackFailure = (strategy, errArg) => {
  if (!errArg) {
    logger.warn(`OAuth callback failed (${strategy}): no user returned`, { strategy });
    return;
  }
  // `code` can come straight from the provider redirect (`?error=…`): keep it short
  // and plain in the message. The raw value stays in props.
  const code = String(errArg.code || errArg.name || 'UNKNOWN')
    .slice(0, 64)
    .replace(/[^\w.-]/g, '_');
  // Only an authorization-step cancel is expected; a TokenError carrying the same code is a real exchange failure.
  const isConsentCancel = errArg.name === 'AuthorizationError' && OAUTH_CONSENT_CANCEL_CODES.has(errArg.code);
  const level = isConsentCancel ? 'warn' : 'error';
  logger[level](`OAuth callback failed (${strategy}): ${code}`, {
    err: { message: errArg.message, code: errArg.code, stack: errArg.stack },
    strategy,
  });
};

/**
 * @desc Endpoint for oautCallCallBack
 * @param {Object} req - Express request object
 * @param {Object} res - Express response object
 * @param {Function} next - Express next middleware function
 */
const oauthCallback = async (req, res, next) => {
  const strategy = req.params.strategy;
  if (!isEnabledOAuthProvider(strategy)) {
    return next(new AppError('oAuth, unsupported provider', { status: 404, code: 'OAUTH_PROVIDER_NOT_FOUND' }));
  }
  // The state set by oauthCall comes back in the query (Google) or the form body (Apple).
  if (!isOAuthStateValid(req.cookies?.OAUTH_STATE, req.query?.state ?? req.body?.state)) {
    logger.warn(`OAuth callback failed (${strategy}): OAUTH_STATE_INVALID`, { strategy });
    return oauthErrorRedirect(
      res,
      { code: 'OAUTH_STATE_INVALID', description: 'This sign-in request has expired. Please try again.' },
      'oAuth error',
    );
  }
  res.clearCookie('OAUTH_STATE', oauthStateCookieOptions(strategy));
  res.clearCookie('OAUTH_INVITE', oauthStateCookieOptions(strategy));
  res.clearCookie('OAUTH_ATTRIBUTION', oauthStateCookieOptions(strategy));
  // Apple posts its errors in the form body, where the strategy does not look for them.
  if (typeof req.body?.error === 'string') {
    const err = { name: 'AuthorizationError', code: req.body.error };
    logOAuthCallbackFailure(strategy, err);
    return oauthErrorRedirect(res, err, 'oAuth error');
  }
  // The identity is always derived server-side from the provider's response via
  // passport.authenticate(). The part that was previously unsafe was trusting a
  // client-asserted identity from the request body (email, key, value) with no
  // provider-token verification — a caller who knows a victim's identifier could
  // have minted that victim's session. That branch is now removed entirely.
  // No `{ session: false }` here: passport.authenticate()'s callback form (a
  // function as the 2nd/3rd arg) never calls req.logIn() itself — session
  // establishment is entirely the caller's responsibility below (JWT + cookie,
  // no express-session) — so the `session` option has nothing to act on.
  // The callback below is async (org provisioning needs to `await`), but
  // passport.authenticate() invokes it fire-and-forget — it never awaits or
  // otherwise observes the promise this callback returns. Without the outer
  // try/catch, any throw past the org-provisioning branch (which owns its own
  // best-effort catch) would become an unhandled rejection instead of the
  // client-facing error redirect every other failure in this callback gets.
  return passport.authenticate(strategy, async (err, user, info) => {
    try {
      if (err) {
        logOAuthCallbackFailure(strategy, err);
        return oauthErrorRedirect(res, err, 'oAuth error');
      }
      if (!user) {
        logOAuthCallbackFailure(strategy, null);
        return oauthErrorRedirect(res, null, 'Could not define user in oAuth');
      }
      // Org provisioning parity with local signup/verifyEmail (issue #4115): a
      // brand-new OAuth signup never went through either path, so it never
      // provisioned a workspace and the user landed on the org-required page.
      // Gated on `info.created` (set by checkOAuthUserProfile's create branch,
      // relayed through the strategy's verify callback — passport-oauth2 forwards
      // this `info` object all the way to this custom-callback's 3rd argument)
      // rather than "no currentOrganization": an EXISTING user who currently has
      // no org (removed from their org, org deleted, a pending join request —
      // local signin already treats this as valid and never provisions) must not
      // be silently handed a fresh workspace on every OAuth login. Only a genuine
      // new signup provisions; every other resolution (existing/linked user, with
      // or without a current org) is a no-op, zero extra queries or events. Best-
      // effort, same pattern as `verifyEmail` above (#3762/#3765): a provisioning
      // failure must never break the redirect.
      if (info?.created) {
        try {
          await AuthOrganizationService.handleSignupOrganization(user);
        } catch (orgErr) {
          logger.warn('[auth.oauthCallback] org provisioning failed (non-fatal)', {
            userId: user.id,
            error: orgErr?.message,
          });
        }
      }
      const token = jwt.sign({ userId: user.id }, config.jwt.secret, {
        expiresIn: config.jwt.expiresIn,
      });
      res.cookie('TOKEN', token, tokenCookieOptions);
      return res.redirect(302, `${getBaseUrl()}/token`);
    } catch (callbackErr) {
      logOAuthCallbackFailure(strategy, callbackErr);
      // If a throw happens after the success redirect already started writing
      // (e.g. a future statement added between res.cookie and res.redirect),
      // headers may already be sent — a second oauthErrorRedirect() would either
      // throw again (ERR_HTTP_HEADERS_SENT, re-creating the exact unhandled-
      // rejection risk the outer try/catch exists to prevent) or send garbage
      // after the real response. Log only in that case; the client already got
      // its redirect.
      if (res.headersSent) return;
      return oauthErrorRedirect(res, callbackErr, 'oAuth error');
    }
  })(req, res, next);
};

/**
 * @desc Endpoint to clear the JWT TOKEN cookie on the client.
 * No JWT middleware is required — signout must work even when the token is
 * expired, invalid, or missing. clearCookie options mirror tokenCookieOptions
 * because browsers only delete cookies whose secure/sameSite/path attributes
 * match the Set-Cookie used at login.
 * @param {Object} req - Express request object
 * @param {Object} res - Express response object
 * @returns {void} Sends a 200 JSON response and clears the TOKEN cookie
 */
const signout = (req, res) => {
  res.clearCookie('TOKEN', tokenCookieOptions);
  return res.status(200).json({ type: 'success', message: 'Signed out' });
};

/**
 * @desc Endpoint to expose public auth configuration (sign flags and organizations settings)
 * @param {Object} req - Express request object
 * @param {Object} res - Express response object
 * @returns {Promise<void>} Sends the public auth configuration in the HTTP response
 */
const getConfig = async (req, res) => {
  try {
    const { cap, remaining } = await computeSignupCapacity(config.sign?.cap, UserService.count);
    const data = {
      sign: {
        in: !!config.sign.in,
        up: !!config.sign.up,
        cap, // null = uncapped; numeric = hard ceiling on total accounts (invited included)
        remaining, // null = uncapped; else max(0, cap - totalAccounts)
      },
      oAuth: {
        google: !!config.oAuth?.google?.clientID,
        apple: !!config.oAuth?.apple?.clientID,
      },
      organizations: {
        enabled: !!config.organizations?.enabled,
        domainMatching: !!config.organizations?.domainMatching,
      },
      mail: {
        configured: isMailerConfigured(),
      },
      app: {
        version: (() => {
          const v = config.app?.version;
          if (v && !String(v).startsWith('DEVKIT_NODE_')) return v;
          return config.package?.version || 'dev';
        })(),
      },
      // #3981: same top-level, unauthenticated pattern as `sign` above — the invitations
      // module's own README (point 3) documents that its Vue Referrals tab already reads
      // `sign.up` from this same endpoint to decide whether the open-signup deployment
      // can still convert referrals; `userFacing` is the second half of that gate. Expose
      // ONLY this boolean — nothing else from `config.invitations` (rate-limit tuning,
      // etc.) is public API surface.
      invitations: {
        userFacing: !!config.invitations?.userFacing,
      },
      // Lets a front hide its audit views when audit is off (`audit.activated: false` forces it false).
      audit: {
        enabled: !!config.audit?.enabled,
      },
    };

    // Authenticated users get extended org config and billing config
    if (req.user) {
      data.organizations = {
        ...data.organizations,
        roles: config.organizations?.roles || [],
        roleDescriptions: config.organizations?.roleDescriptions || {},
      };
      data.billing = {
        enabled: !!config.billing?.enabled,
        meterMode: !!config.billing?.meterMode,
        equivalences: config.billing?.equivalences ?? null,
      };
    }

    responses.success(res, 'Auth config')(data);
  } catch (err) {
    responses.error(res, undefined, undefined, errors.getMessage(err))(err);
  }
};

/**
 * @desc Endpoint to verify a user email address using a token
 * @param {Object} req - Express request object (req.params.token)
 * @param {Object} res - Express response object
 * @returns {Promise<void>} Sends JSON response indicating verification success or failure
 */
const verifyEmail = async (req, res) => {
  try {
    // Atomic read+write (#4151): a separate getBrut() read then update() write let two
    // concurrent requests for the same token both pass the read check and both
    // provision a workspace. consumeEmailVerificationToken does both in one
    // findOneAndUpdate — only the first concurrent caller can match the still-unexpired
    // token; the second gets null and falls into the same 400 as an invalid token.
    const user = await UserService.consumeEmailVerificationToken(req.params.token);
    if (!user) {
      return responses.error(res, 400, 'Bad Request', 'Email verification token is invalid or has expired.')();
    }

    // Post-verification org setup — provision org/grant if not yet done (best-effort).
    // handleSignupOrganization is idempotent: if the org already exists it converges
    // without double-crediting. Failure must never block email verification success.
    // Verification mode 'off': the signup already ran the invite join, so a member
    // removed since then must not rejoin by clicking the verification link.
    const verificationOff = (config.organizations?.emailVerification?.mode ?? 'strict') === 'off';
    try {
      await AuthOrganizationService.handleSignupOrganization(user, verificationOff ? { join: false } : {});
    } catch (orgErr) {
      logger.warn('[auth.verifyEmail] org/grant provisioning failed (non-fatal)', {
        userId: user.id,
        error: orgErr?.message,
      });
    }

    return responses.success(res, 'Email verified successfully')({ emailVerified: true });
  } catch (err) {
    responses.error(res, undefined, undefined, errors.getMessage(err))(err);
  }
};

/**
 * @desc Endpoint to resend the verification email for the authenticated user
 * @param {Object} req - Express request object (req.user must be set)
 * @param {Object} res - Express response object
 * @returns {Promise<void>} Sends JSON response confirming the email was resent or an error
 */
const resendVerification = async (req, res) => {
  const verificationToken = crypto.randomBytes(20).toString('hex');
  try {
    const user = await UserService.getBrut({ id: req.user.id });
    if (!user || !user.email) return responses.error(res, 400, 'Bad Request', 'User not found')();
    if (user.emailVerified) return responses.error(res, 400, 'Bad Request', 'Email is already verified')();
    if (!isMailerConfigured()) return responses.error(res, 400, 'Bad Request', 'Mail service is not configured')();

    const issued = await UserService.issueMailToken(user.id, 'emailVerification', verificationToken);
    if (!issued) return responses.success(res, 'A verification email was sent a moment ago')({ status: true });
    const mail = await sendVerificationEmail(issued, verificationToken);
    const acceptedCount = Array.isArray(mail?.accepted) ? mail.accepted.length : 0;
    if (!acceptedCount) {
      await UserService.releaseMailToken(user.id, 'emailVerification', verificationToken);
      return responses.error(res, 400, 'Bad Request', 'Failure sending email')();
    }
    return responses.success(res, 'Verification email sent')({ status: true });
  } catch (err) {
    // #3966 hardening: sendVerificationEmail (mailer.sendMail) now propagates a
    // transport failure instead of swallowing it — the raw SMTP/provider error
    // string must not leak to the client. Log the real error server-side with
    // context (this catch is resend-email-scoped: an unexpected failure here is
    // effectively always the mail send); respond with a stable generic message.
    logger.error('[auth.resendVerification] failed', {
      userId: req.user?.id,
      message: err?.message,
      stack: err?.stack,
    });
    await UserService.releaseMailToken(req.user?.id, 'emailVerification', verificationToken);
    responses.error(res, 500, undefined, 'Failed to send the email, please try again.')(err);
  }
};

export default {
  signup,
  requireSigninEnabled,
  signinAuthenticate,
  signin,
  signout,
  token,
  oauthCall,
  oauthCallback,
  checkOAuthUserProfile,
  getConfig,
  verifyEmail,
  resendVerification,
};

# Migrations

Breaking changes and upgrade notes for downstream projects.

---

## Joining an organization: the verified address counts (2026-12-29, #4532)

- An organization invitation used at sign-up joins the organization only when the address the person verifies is the invited one. After a change of address before the verification, the account gets its own workspace instead.
- Approving a join request answers 409 while the person's address is not verified (it may have changed since the request). The request stays pending: it can be approved once the address is verified, or rejected at any time.
- Invitations already sent keep working: same links, same end dates. Members do not change.
- No new stored field and no migration. An app without a mailer does not change.

### Action for downstream

- None for the stack web app: it shows the message.

---

## Session renewal and user updates around a password change (2026-12-29, #4529)

- `GET /api/auth/token` and `POST /api/organizations/:organizationId/switch` renew the session with a new end date and keep the date (`iat`) of the session they renew. Existing sessions keep working.
- `UserService.update(user, body, option)` writes only the fields of `body` that the option allows. Before, it wrote the whole `user` it was given. An `email` equal to the one of `user` is not written. It throws a 409 when the password changed since `user` was read, when a `recover` edit verifies an address that changed since, or when the account is gone.
- The `jwt` strategy gives `{ iat }` as `req.authInfo`.

### Action for downstream

- Search the project for `UserService.update(`: code that set other fields on `user` before the call must pass them in `body` (if the option allows them) or use `UserService.updateById`.
- A project with its own copy of the `jwt` strategy passes `{ iat: jwtPayload.iat }` as the third argument of `done`, else the two routes above answer 500.
- A project route that renews a session signs it with `lib/helpers/renewSessionToken.js`.
- A unit test that calls these two controllers with a hand-made request adds `authInfo: { iat }`.

---

## Organization invitations: the address must be verified to accept (2026-12-29, #4528)

- `PUT /api/membership-requests/:membershipId/accept` answers 403 while the account's email address is not verified, as a join request does. The invitation stays pending and can be accepted once the address is verified. An app without a mailer does not change.
- When the app sends mail and an account changes an address it never verified, its pending invitations are withdrawn. The organization can invite the new address.
- Declining an invitation, and joining from an invitation link at sign-up, do not change.

### Action for downstream

- None for the stack web app: it shows the message. A project with its own accept page tells the person to verify the address first.

---

## Breaking: the email verification link needs the account's session (2026-12-29, #4526)

- `POST /api/auth/verify-email/:token` answers **401** without a session, and **400** when the token belongs to another account. Before, the token alone was enough.
- `POST /api/auth/reset` now also marks the address as verified, and sets up the workspace (or the invited organization) when it was not verified yet: the reply's `user` then carries the `currentOrganization`. In that case the linked Google and Apple sign-ins are removed; signing in with one links it again when its address is the account's. A reset link works once, also for requests sent together.
- The 400 `description` is now `This link is invalid, has expired, or belongs to another account.`
- `UserService.consumeEmailVerificationToken(token, userId)` takes the user id. No new field, no config, no data migration.

### Action for downstream

- Ship the web update first, or together (pierreb-devkit/Vue#5075): its page asks for the sign-in, then verifies. An older page shows « Verification failed » to a person who is not signed in.
- Any other client that calls this route sends the session cookie.
- A test that posts a verification token signs in as that account first.

---

## Google and Apple sign-in: only the profile is kept (2026-12-24, #4504)

- A Google or Apple sign-in no longer stores `accessToken` and `refreshToken` in `providerData` or `additionalProvidersData`. The stack never used them. The rest of the profile does not change, and nobody has to sign in again.
- **Migration `users-drop-provider-tokens`, run at the next start:** it removes these two keys from the Google and Apple profiles of existing accounts. Another provider's profile is not touched. **It cannot be undone.** It can run twice, and logs a count only.

### Action for downstream

- Before the update, search the project for `accessToken` and `refreshToken`, and check each hit that reads `providerData` or `additionalProvidersData`, destructuring included. Code that calls a provider's API needs its own store first.
- A project with its own copy of the strategies, or an older `strategies/local/` folder, removes the two lines there too, else new accounts keep the tokens.
- Sign in with Apple: Apple expects an app to revoke the sign-in when an account is deleted, and that call needs a token ([TN3194](https://developer.apple.com/documentation/technotes/tn3194-handling-account-deletions-and-revoking-tokens-for-sign-in-with-apple)). The stack never made it. Without a token, tell the person to remove the access in their Apple account settings.
- With a rolling update, an old instance can still store tokens for a few minutes after the migration. The migration does not run a second time by itself: call its `up()` from a script once the old instance is stopped, if that matters to you.

---

## Breaking: the only owner of an organization with members cannot delete their account (2026-12-24, #4502)

- `DELETE /api/users` and `DELETE /api/admin/users/:userId` now answer **409** `ORGANIZATION_NEEDS_NEW_OWNER` when the person is the only owner of an organization that has another active member. Nothing is deleted. Before, the organization was removed under its members.
- The `description` can be shown as is: `"<organization name>" still has other members. Remove them before you delete this account.`
- No change for an owner alone in the organization, for an organization with a second owner, or for a pending request.
- With `organizations.enabled: false`, a normal signup has its own hidden organization with one member, so nothing changes. Teams created before the switch was turned off, or by invitation, are still concerned.

### Action for downstream

- A client that deletes accounts shows the `description`, like for `ORGANIZATION_HAS_LIVE_SUBSCRIPTION`.
- The person must have a way out: a page to remove the members (`DELETE /api/organizations/:organizationId/members/:memberId`), or to name another owner (`PUT` on the same route, `{ "role": "owner" }`).
- A script or test that calls `UserService.remove` on such an owner removes the other memberships, or the organization, first.

---

## Account deletion cleans avatars and invitations, and tells the modules (2026-12-24, #4502)

- Deleting an account now also deletes the person's avatar files, erases their address from the invitations they received (a pending one is revoked) and clears `invitedBy` on the invitations they sent. Rows are kept. An erased row has `email: ''`. When the address was never verified, only the rows linked to the account are erased.
- New hook `onUserRemoved(fn)` in `modules/organizations/lib/organizations.removal.registry.js`, payload `{ userId, email, emailVerified, organizationIds }`: see `modules/organizations/README.md` § User removal hook.
- `UserService.remove(user, { rollback: true })` undoes a failed signup without running the handlers.
- No new field, no config, no migration. Accounts deleted before the update are not cleaned.

### Action for downstream

- A module that keeps personal data by user registers an `onUserRemoved` handler in its own `*.init.js`.
- A test that mocks the registry file and loads `uploads.init.js` or `invitations.init.js` adds `onUserRemoved` to its mock; one that loads the real `users.service.js` adds `runUserRemovedHandlers`.

---

## First-touch attribution on an OAuth signup (2026-12-24, #4490)

- `GET /api/auth/:strategy` accepts `?attribution=` (JSON, same shape as the email signup): it waits in a 10-minute httpOnly `OAUTH_ATTRIBUTION` cookie and is stored on a new account only, when analytics is configured. `user_signed_up` then carries the same properties as an email signup. A missing or bad value is ignored. No stored shape change, no migration.
- The request log shows `attribution=REDACTED`.

### Action for downstream

1. Run `/update-stack` on both stacks, and deploy Node before Vue: an older Node ignores the param but writes it in its request log.
2. A custom OAuth strategy passes `req.cookies?.OAUTH_ATTRIBUTION` as the fifth argument of `checkOAuthUserProfile`.

---

## Security: Node 26.15.1 is the minimum (2026-12-24, #4500)

Every earlier Node 26 has a critical flaw in `JSON.parse()` ([CVE-2026-143945](https://nodejs.org/en/blog/vulnerability/december-2026-json-parse-vulnerability)): a malformed JSON body, sent without an account, can crash the server and in some setups run code on it. A `try` / `catch` does not help. Node 22 and 24 are not affected.

`.nvmrc` is now `26.15.1`, the Dockerfile pins that image by digest, and `engines.node` is `>=26.15.1`: with `engine-strict=true`, `npm ci` refuses an older version.

### Action for downstream

- Rebuild and redeploy the image, then check `node --version` in the running container.
- **`.nvmrc` must hold the full version, `26.15.1`.** A bare `26` can resolve to an older version already on the CI runner.
- Update every other image, CI pin and long-running script that uses Node 26.
- A CI that installs this repository next to a client needs 26.15.1 too.
- The digest does not move by itself: the next Node update changes `.nvmrc` and the Dockerfile together.

---

## Resending an expired invitation renews it (2026-12-24, #4498)

- Resending an expired pending invitation (platform and organization routes) now gives it a new end date, `config.sign.inviteExpiresInDays` from now. Its link works again; the token does not change. Before, the email carried a dead link.
- Two new refusals, for an expired invitation only: 409 when a newer invitation is pending for the same email, and 403 when an organization admin resends an invitation with an admin or owner role (only an owner can create one).
- No new field, no config, no migration.

### Action for downstream

- None. A project that wraps the invitations repository adds `renew(id, expiresAt)`.

---

## zod 4.6: some object keys are now required (2026-12-24, #4494)

The lock file moves `cross-spawn`, `body-parser`, `ip-address` and `zod` to versions without known security alerts. With zod 4.6, an object key typed `z.unknown()`, `z.any()`, `z.custom()`, `z.coerce.string()` or `z.coerce.boolean()` must be present, `z.unknown().nullable()` included. A missing key was accepted with zod 4.3. The stack schemas are not affected.

### Action for downstream

- Search the project schemas for these types used as an object key. Where the key may be missing, add `.optional()`. For a `z.coerce.boolean()` flag, use `.default(false)` to keep the old value.
- A default written as `z.preprocess(fn, X.optional())` no longer runs for a missing key: use `.default()`.

---

## Copy an invite link, and join in one step from the invite email (2026-12-23, #4408)

- New route `POST /api/organizations/:organizationId/invitations/:invitationId/link` (owner / admin): the signup link of a pending invite.
- The invite email of an organization now carries `inviteToken=<token>.<proof>`: a signup through it is verified and joins at once. Invites already sent keep working, with the email check. No stored shape change.

### Action for downstream

- Ship the client change (Devkit Vue #4964) before or with this one: it keeps the link out of analytics.
- After a rollback, the previous version does not read links emailed by this one: resend the pending invites.

---

## Module files load in a fixed order (2026-12-17)

Inside one folder, glob 14 returned files from Z to A and glob 15 returns them from A to Z. `getGlobbedPaths` (`lib/helpers/config.js`) now sorts the paths from Z to A itself, so models, routes, policies, guides and `*.init.js` files load in the same order as with glob 14. One exception: with two modules named like `billing` and `billing-x`, `billing` now loads first.

### Action for downstream

- Take this change with glob 15, or before it. With glob 15 alone, two init files of one module that listen to the same event run in the other order, with no error at start-up.
- Code of the project that calls `glob` itself and needs an order must sort the result.

---

## TypeScript 7, and `ts-jest` is gone (2026-12-17)

- `npm run typecheck` runs TypeScript 7. In a JSDoc comment, lowercase `{object}` is now strict: `{object} cfg` then `cfg.db` is an error. `{Object}` still means "any object", so the stack comments use it everywhere.
- `ts-jest` refuses TypeScript 7. The stack has no `.ts` file, so Jest runs the code as it is.
- No runtime change. The comments also pass with TypeScript 5.9.

### Action for downstream

1. In one commit: set `typescript` to `7.0.2` and remove `ts-jest` in `package.json`, and take `scripts/typecheck.js` and `jest.config.js`. A project that edited `jest.config.js` removes `preset: 'ts-jest/presets/default-esm'` and the `ts-jest` key under `globals`, and adds `transform: {}`.
2. Run `npm run typecheck`. In the project's own modules, write `{Object}` instead of `{object}` where an error shows up.
3. A project with its own `.ts` files adds a Jest transform for them.

---

## release and commit tools need Node 26.13.1 or later (2026-12-17)

`semantic-release` 26, `@semantic-release/changelog` 8 and `commitizen` 6 declare Node 26.13 or later (26.13.1 for commitizen). `.nvmrc` stays `26`: run `nvm install 26` to get a recent one. With `engine-strict=true`, `npm ci` fails on an older Node 26. A downstream project bumps `semantic-release` first or in the same commit as the changelog plugin: it needs the core package semantic-release installs. Configuration and release output are the same; the changelog now writes « references » instead of « closes » for an issue a commit only mentions.

---

## posthog-node 6: `captureException` takes an object (2026-12-17)

- `lib/services/analytics.js` calls `client.captureException(err, { distinctId, properties })`, the posthog-node 6 form. `AnalyticsService.captureException(err, ctx)` is unchanged.
- Events are sent to `/i/v1/analytics/events` instead of `/batch/`.

### Action for downstream

1. Bump `posthog-node` to `^6.7.0` in `package.json` in the same commit as this `analytics.js`.
2. A test that mocks the PostHog client and reads `captureException(err, distinctId, properties)` reads the object instead.
3. A reverse proxy in front of PostHog that only lets `/batch/` through also lets the new path through.

---

## helmet 9 refuses the old HSTS value (2026-12-17)

- helmet 9 checks its options at start-up: an HSTS `maxAge` above 100 years throws, and the app does not start.
- `lib/services/express.js` used to pass milliseconds (`15778476000`). It passes seconds (`15778476`) since #4462. The other security headers are unchanged.

### Action for downstream

1. Bump `helmet` to `~9.0.0` in `package.json` only together with, or after, the `lib/services/express.js` of this update. helmet 9 with the old file does not start.
2. A project that sets its own helmet options checks that `maxAge` is in seconds.

---

## A password reset opens no session when sign-in is off (2026-12-17)

- With `config.sign.in: false`, `POST /api/auth/reset` changes the password and answers 200 with `type` and `message` only: no `TOKEN` cookie, no `user`, no `tokenExpiresIn`. A password change by a signed-in user is unchanged.
- `sign.in: true` (the default): no change.

### Action for downstream

1. A client that reads `user` or `tokenExpiresIn` from this reply accepts a reply without them. Devkit Vue already does.

---

## An email change asks for the current password (2026-12-16)

- `PUT /api/users` with a new `email` needs `currentPassword` in the body. Missing or wrong, it answers 422 `Current password is incorrect` and saves nothing, the other fields of the request included.
- An account with no password (OAuth only) cannot change its email on this route.
- An email change counts in the `rateLimit.passwordChange` limit, shared with `POST /api/users/password`. Other updates are not counted.
- An update with no `email`, or with the same one (case ignored), and the admin route `PUT /api/admin/users/:userId` are unchanged. No stored shape change, no migration.

### Action for downstream

1. A client that sends a new `email` to `PUT /api/users` asks for the current password and sends it as `currentPassword`. Devkit Vue shows the email read-only: no change there.
2. Tests that change an email on this route add `currentPassword`.

---

## The member lookup answers the email only (2026-12-16)

- `GET /api/organizations/:organizationId/members/search` answers `{ email }` for a match: `id` is gone. No match still answers `null`.
- `POST /api/organizations/:organizationId/members` is unchanged: `email`, or `userId` for a client that already knows it.

### Action for downstream

1. The deployed Vue project must add members by `email` first (Devkit Vue of 2026-12-12 or later): release it, then run `/update-stack` on the Node project.
2. Any other client that reads `id` from the lookup sends the `email` to the add route instead.

---

## OAuth sign-up joins an organization only through the invite link (2026-12-15)

- `GET /api/auth/:strategy` accepts `?inviteToken=`: the token waits in a 10-minute `OAUTH_INVITE` cookie, and a person whose provider verifies the invited email joins the organization at once, as before.
- Without that token, an organization invite found by email no longer joins by itself: the person gets their own workspace and a pending `owner_add` membership to accept or decline; the invite becomes `revoked`. Platform invites are unchanged.
- The Google strategy now uses `passReqToCallback`, as Apple already did. No stored shape change, no migration.

### Action for downstream

1. Run `/update-stack` on both stacks. With an older Vue, a person who comes from the link and picks Google or Apple gets the pending membership instead of joining at once.
2. A custom OAuth strategy passes `req.cookies?.OAUTH_INVITE` as the fourth argument of `checkOAuthUserProfile` to keep the one-step join.

---

## Members are added by email, a pending row shows the email (2026-12-12)

- `POST /api/organizations/:organizationId/members` accepts `email` as well as `userId` (`email` wins when both are sent; an unknown email answers 404).
- `GET /api/organizations/:organizationId/members/search` answers `{ id, email }`: `displayName` is gone. `id` stays for now; clients should move to adding by `email`.
- A pending `owner_add` row (members list, add and role-update responses) carries `userId: { _id, email }` only, and the list search matches it by email only. The full profile shows once the person accepts.
- Both member routes above now use the `api` rate-limit profile. No stored shape change, no migration.

### Action for downstream

1. Run `/update-stack` on the Vue project first (it works with both API versions), then on the Node project.
2. A client that reads `displayName` from the lookup, or a name on a pending row, shows the email instead.
3. A project whose `rateLimit.api` cap is very low should check that it leaves room for adding a team.

---

## Password change has its own rate limit (2026-12-12)

- `POST /api/users/password` uses the new `rateLimit.passwordChange` profile: 10 valid requests per signed-in user per 30 minutes, then 429. It is separate from `auth.lockout`, so it never changes whether the user can sign in. The profile is in the auth base config and applies in every environment. No stored shape change, no migration.

### Action for downstream

1. Run `/update-stack` to pull the change.
2. A project that wants other numbers overrides `rateLimit.passwordChange` in its own config.
3. A test that sends more than 10 password changes for one user raises `rateLimit.passwordChange.max` in its test config.

---

## Users carry the date of their last password change (2026-12-11)

- New optional user field `passwordChangedAt`, set by the server when a password is reset or changed. A session token issued before that date is no longer accepted. A user without the date sees no change, so no migration and nobody is signed out at deploy.

### Action for downstream

1. Run `/update-stack` to pull the change.
2. A project that verifies the session token itself, outside the `jwt` passport strategy, calls `AuthService.isSessionCurrent(user, payload)` there too.

## The same account mail is not sent twice in a row (2026-12-12)

- `POST /api/auth/forgot` and `POST /api/auth/resend-verification` send no new mail, and keep the current link, when the previous mail of that kind left less than 5 minutes ago. Both still answer 200. A mail that failed does not count.
- The send time is read from `resetPasswordExpires` / `emailVerificationExpires` minus their lifetime (1 hour / 24 hours). No new field, no config, no migration.
- Changing the account email, when a mailer is configured, resets the pending account-mail links.

### Action for downstream

1. Run `/update-stack` to pull the change.
2. A project that writes those two expiry fields itself keeps the same lifetimes.
3. A test that mocks `users.service.js` and covers these mails adds `issueMailToken` and `releaseMailToken` to its mock.

---

## Forgot password answers first, then sends the mail (2026-12-12)

- `POST /api/auth/forgot` answers right after it looks the account up; saving the token and sending the mail follow in the background. The 200 body is unchanged. A failed save is now logged (`auth.password.forgot: reset mail failed`) instead of answered as an error, like a failed mail already was. No stored shape change, no migration.

### Action for downstream

1. Run `/update-stack` to pull the change.
2. A test that calls `/api/auth/forgot` then reads `resetPasswordToken` from the database must wait for it to be saved (see `getUserWithResetToken` in `modules/auth/tests/auth.integration.tests.js`).

---

## The image route caps the size of the images it decodes (2026-12-11)

- `GET /api/uploads/images/:imageName` answers 422 for a stored image larger than `config.uploads.sharp.limitInputPixels` (width x height, default 25 000 000).
- The same route no longer enlarges an image: a requested size larger than the stored image returns it at its own width. No stored shape change, no migration.

### Action for downstream

1. Run `/update-stack` to pull the change.
2. A project that stores larger images on purpose sets `uploads.sharp.limitInputPixels` in its own config.
3. A page that relied on the route to enlarge small images sizes them in CSS.

---

## The OAuth flow keeps its `state` in a short-lived cookie (2026-12-12)

- `GET /api/auth/:strategy` sets an httpOnly `OAUTH_STATE` cookie (10 minutes) and sends the matching `state` to the provider. The callback checks that both match, then clears the cookie. No session store, no stored shape change, no new config: the value is signed with `jwt.secret`.
- The cookie is `SameSite=Lax` for Google and `SameSite=None; Secure` for Apple, which returns with a form POST. `cookie.sameSite` does not apply to it.
- When they do not match, the callback redirects to the front `/token` page with `errorCode: 'OAUTH_STATE_INVALID'`. A sign-in started before the deploy and finished after it gets this page once.

### Action for downstream

1. Run `/update-stack` to pull the change.
2. Start the flow with a browser navigation to `/api/auth/:strategy`, on exactly the same host as the provider's `callbackURL`: the cookie is bound to the host that started the flow (`localhost` and `127.0.0.1` are two hosts).
3. A test that calls `oauthCallback` directly sends a matching state: see `modules/auth/tests/fixtures/oauth-state.js`.

---

## `sign.in` is read once for every sign-in route (2026-12-12)

- `config.sign.in: false` applies to every sign-in route, local and OAuth (`/api/auth/:strategy` and its callback). The OAuth routes redirect to the front `/token` page with `errorCode: 'SIGNIN_DISABLED'`. `POST /api/auth/signin` keeps the same 404 answer.
- OAuth does not know in advance whether an account exists, so with `sign.in: false` creating an account through Google or Apple is off too, for an invited user as well. Local signup (with or without an invitation), password change and sessions already open work as before. Password reset: see the 2026-12-17 entry.
- `sign.in: true` (the default): no change.

### Action for downstream

1. Run `/update-stack` to pull the change.
2. A project with its own sign-in route adds `auth.requireSigninEnabled` before the handler. A direct call to the `signin` controller no longer reads the switch itself.

---

## A removed member's invitation no longer joins the organization (2026-12-11)

- Removing a member, or a member leaving, now revokes the organization invitation that member joined through. An invitation joins once; coming back takes a new add.
- New organizations seam: `onBeforeMemberRemoved(fn)` in `modules/organizations/lib/organizations.removal.registry.js`, run by `MembershipService.remove` and `leave`. A handler that throws keeps the member.
- Migration `20261211120000-invitation-revoke-former-members` does the same for members who left before this change: accepted organization invitations of a user with no active membership in that organization become `revoked`. An invitee who signed up but has not verified their email when it runs gets a personal workspace instead; an owner adds them. No stored shape change.

### Action for downstream

1. Run `/update-stack` to pull the change; the migration runs with the deploy.
2. A test that mocks `organizations.removal.registry.js` and loads the invitations init or the membership service must add `onBeforeMemberRemoved` / `runBeforeMemberRemovedHandlers` to its mock.

---

## Sign-up: the server sets the account provider (2026-12-12)

- `POST /api/auth/signup` always creates the account with `provider: 'local'`. A `provider` sent in the body is ignored (no error). OAuth sign-ups and seeded users keep their own provider. No stored shape change, no migration.

### Action for downstream

1. Run `/update-stack` to pull the change.
2. A project that extends `SignupUserBase`: it no longer declares `provider`, and it is strict. `SignupUser` drops the field before validation; a custom schema does the same if its clients still send it.
3. A test that needs an account with another provider creates it with `UserService.create`, not through the sign-up route.

---

## Sign-in counts an attempt in one database update (2026-12-12)

- `AuthService.authenticate()` counts the attempt and sets the lock in one update, before it compares the password. A successful sign-in resets both, as before. Responses, limits and stored fields are unchanged: no config change, no migration.
- Attempts in progress count towards `auth.lockout.maxAttempts`; beyond it the answer is 423.
- `AuthService.checkLockout(user)` only checks the lock. It no longer writes when the lock has expired: the next sign-in attempt restarts the count.
- `AuthService.recordFailedAttempt()` is removed.

### Action for downstream

1. Run `/update-stack` to pull the change.
2. Code that calls `AuthService.recordFailedAttempt(user)` calls `UserService.countSigninAttempt(id, { maxAttempts, lockUntil })` before it compares the password, and `AuthService.recordSuccessfulLogin(user)` after a match.
3. A test that mocks `UserService` and calls `AuthService.authenticate()` adds `countSigninAttempt` to its mock.

---

## Failed sign-in throws code UNAUTHORIZED instead of SERVICE_ERROR (2026-12-03)

- `modules/auth/services/auth.service.js` `authenticate()`: an unknown email and a wrong password now both throw `AppError` with `code: 'UNAUTHORIZED'` (was `SERVICE_ERROR`). Message, status 401 and the timing-equalising dummy compare are unchanged.
- `modules/auth/strategies/auth.local.strategy.js` maps the new code to a plain auth failure. The `/api/auth/signin` response is unchanged: 401, `errorCode: 'UNAUTHORIZED'`, the same body for both cases.

### Action for downstream

1. Run `/update-stack` to pull the change.
2. Code that calls `AuthService.authenticate()` directly and checks `err.code === 'SERVICE_ERROR'` for bad credentials must check `'UNAUTHORIZED'` instead. Other `SERVICE_ERROR` uses are unchanged.

---

## Client errors (4xx) answer a real errorCode instead of SERVER_ERROR (2026-12-03)

- `lib/helpers/responses.js` `error()`: when the error carries no domain code (no string `code`, or the `AppError` default `SERVER_ERROR`), a 4xx now answers a code derived from its status: 400 `BAD_REQUEST`, 401 `UNAUTHORIZED`, 403 `FORBIDDEN`, 404 `NOT_FOUND`, 405 `METHOD_NOT_ALLOWED`, 409 `CONFLICT`, 422 `VALIDATION_ERROR`, 429 `TOO_MANY_REQUESTS`, any other 4xx `CLIENT_ERROR`.
- A domain code set by the throw site (e.g. `INVITE_REVOKED`) still wins. 5xx keeps `SERVER_ERROR`. HTTP status and message are unchanged; no stored shape change, no migration.

### Action for downstream

1. Run `/update-stack` to pull the change.
2. API clients (front-end, CLI, docs) that matched `errorCode === 'SERVER_ERROR'` on a 4xx response must read the new codes above (or the HTTP status).
3. Tests asserting `errorCode: 'SERVER_ERROR'` on a 4xx response move to the derived code.

---

## Tests and compose files run MongoDB 8.0 (2026-12-03)

- CI (`CI.yml`, `release.yml`) and `docker-compose.test.yml` run `mongo:8.0` (was `mongo:7`). `docker-compose.yml` is pinned to `mongo:8.0` (was `mongo:latest`). `docker-compose-production.yml` moves from `mongo:3.2` to `mongo:8.0`. The driver (mongoose 9 / mongodb 7.x) already supports 8.0. No code change, no data migration.

### Action for downstream

1. Run `/update-stack` to pull the change.
2. A local dev volume created by a newer `mongo:latest` (8.2+) will not start on 8.0 (no downgrade): recreate the volume.
3. Anyone running `docker-compose-production.yml` on an existing data volume: mongod upgrades one major version at a time, so a 3.2 volume cannot start on 8.0 directly. Treat the file as a fresh-install image, or upgrade the data stepwise first.

---

## Rate-limit stores closed with the app and after each test file (2026-12-01)

- Every limiter from `lib/middlewares/rateLimiter.js` now tracks its store; `closeLimiters()` shuts them down (clears the MemoryStore cleanup interval). `lib/app.js` `shutdown()` calls it.
- A new jest `setupFilesAfterEnv` (`scripts/jest.setupAfterEnv.js`) closes them after every test file, so test files that start the app and never close it no longer stay in memory for the rest of the run. No stored shape change, no migration.

### Action for downstream

1. Run `/update-stack` to pull the change.
2. A project with its own jest config keeps `setupFilesAfterEnv: ['./scripts/jest.setupAfterEnv.js']` (add it next to any setup file of its own).
3. A project that calls `rateLimit()` from `express-rate-limit` directly should use `createLimiter(opts)` from `lib/middlewares/rateLimiter.js` instead, so its store is closed the same way.

---

## Jest worker databases are named by the run pid and all dropped at the end (2026-12-01)

- Worker test databases are now named `_p<runPid>_w<n>`, where the run pid is exported by `scripts/jest.globalSetup.js` as `DEVKIT_TEST_RUN_PID`. `scripts/jest.globalTeardown.js` drops every database of the run, so worker databases no longer pile up (pierreb-devkit/Node#4367).
- Two runs on different hosts sharing one mongod could pick the same pid and collide on a database name.

### Action for downstream

1. Run `/update-stack` to pull the change.
2. A project with its own `globalSetup` must set `process.env.DEVKIT_TEST_RUN_PID = String(process.pid)` too, or its worker databases keep leaking.

---

## Team invites outside the referral invite limits (2026-11-25)

- `invitations.maxLifetime` now counts and caps **platform** invites only. An organization invite (`POST /api/organizations/:organizationId/invitations`) is never capped and no longer counts toward an inviter's total. No stored shape change, no migration: the count filters on the existing `organizationId: null`.
- Organization invite create + resend now use their own rate-limit profile `rateLimit.organizationInvitationsCreate` (same shape and defaults as `invitationsCreate`, 20 per 15 min in production), so team invites no longer consume the platform `invitationsCreate` bucket.

### Action for downstream

1. Run `/update-stack` to pull the change.
2. A project that tuned `rateLimit.invitationsCreate` in its own config should set `rateLimit.organizationInvitationsCreate` too, or the org routes run on the stack defaults.

---

## Signup grant once per user, not once per organization (2026-11-25)

- The plan `signupGrant` is now credited once per user: only the first organization a user creates (`createdBy`) gets it. A second or later organization of the same user starts at 0. The proof is an existing `signup_grant` ledger entry on another organization of that creator; no stored shape change, no migration.
- Organizations that already received the grant keep it (no clawback). A legacy organization without `createdBy` is granted as before.

### Action for downstream

1. Run `/update-stack` to pull the change.
2. A project that lets one user create several organizations, or a test that expects a grant on every organization a user creates, should expect a 0 balance on the 2nd and later ones.

---

## `loadMembership` moved to the organizations middleware (2026-11-25)

- `loadMembership` now lives in `modules/organizations/middlewares/organizations.middleware.js` (default export, next to `resolveOrganization`); the organizations controller no longer exports it. Behaviour unchanged.
- `GET /api/organizations/:organizationId/invitations` no longer returns expired pending invites (`expiresAt` in the past).

### Action for downstream

1. Run `/update-stack` to pull the change.
2. A project route or test that uses `organizations.controller.js`'s `loadMembership` (import or `jest.unstable_mockModule`) should take it from the middleware instead. A test that mocks `organizations.middleware.js` and mounts the organizations or invitations routes must now also provide `loadMembership` in that mock.

---

## Signing up through an organization invite joins the organization (2026-11-25)

- A signup through an org invite (`organizationId` set) now joins that organization as an ACTIVE member with the invited role: no personal workspace, no `organization.created` (so no signup grant), `currentOrganization` = the org. Same for local signup, `verifyEmail` and the OAuth callback. With strict verification + a mailer the join happens at `verifyEmail`.
- An org invite token is now always claimed at signup, also on open signup with `invitations.userFacing: false`. OAuth on open signup now honors an org invite matched by provider-verified email (a platform invite is still left untouched there).
- New organizations seam: `registerSignupMembershipResolver(fn)` in `modules/organizations/lib/organizations.signup.registry.js`, asked by `handleSignupOrganization`. No stored shape change, no migration.

### Action for downstream

1. Run `/update-stack` to pull the change.
2. A project that patched `handleSignupOrganization` or reacts to `organization.created` at signup should check the org-invite path: it now converges on the joined org instead of creating one.

---

## Invitations can target an organization (2026-11-25)

- `Invitation` gains `organizationId` (ObjectId, default `null`) and `role` (`owner`/`admin`/`member`, default `null`) plus the index `{ organizationId: 1, status: 1 }`. `null`/`null` = a platform invite, unchanged.
- New routes for an org owner/admin (or platform admin): `GET|POST /api/organizations/:organizationId/invitations`, `DELETE …/invitations/:invitationId`, `POST …/invitations/:invitationId/resend`. New shared email template `config/templates/org-invite.html`.
- `GET /api/invitations/verify/:token` now also returns `organization` (`{ name }` for an org invite, else `null`).
- `invitation.accepted` now also carries `organizationId` and `role`. An org invite never sets `referredBy` and earns no referral reward (`expectedGrantKeys` drops it; `grantForInvitation` returns `skipped: 'organization_invite'`). A non-admin `GET /api/invitations` (the Referrals list) returns only `organizationId: null` rows.
- Removing an organization revokes its pending invitations.

### Action for downstream

1. Run `/update-stack` to pull the change.
2. Run the migrations (`modules/invitations/migrations/20261125120000-invitation-org-target.js`): it backfills `organizationId: null` + `role: null` on existing invitations and builds the index. Idempotent.
3. A project listener on `invitation.accepted` that rewards referrals must skip a payload with `organizationId` set (the stack's billing listener already does).
4. A project that edited `config/templates/` should check it has no own `org-invite.html` (the name is now a shared Devkit template).

---

## ⚠️ Image links read only guest-readable upload kinds (2026-11-24)

- `GET /api/uploads/images/:imageName` no longer serves every upload to anyone holding the link. A guest reads an upload only when its kind sets `guestRead: true` in `config.uploads.<kind>`; absent means false. The stack sets it on `avatar` only (module base config, every env).
- Login is now optional on that route: a valid `TOKEN` cookie also lets the user read private kinds: a user with a current organization membership reads uploads whose `metadata.organizationId` is that organization; a user without one reads uploads whose `metadata.user` is them. Private kinds shown to an organization must carry its id. A missing, bad or expired cookie answers as a guest (never 401); a stale current organization reads as no membership (never 403/404).
- Uploads whose `metadata.kind` is empty, or matches no `guestRead` kind, are now private on that route.
- The stack has no banner kind: a project with banners (or any image shown to people who are not logged in) sets `guestRead: true` on that kind itself.

### Action for downstream

1. Run `/update-stack` to pull the change.
2. Set `guestRead: true` on every upload kind meant to be public (e.g. banners, public logos) in the module config.
3. Check every page that shows a private kind through `<img src="/api/uploads/images/...">`: the browser sends the `TOKEN` cookie only when the API is same-site with the page, otherwise those images now answer 403.

---

## Jest aborts on a non-test database (2026-11-23)

- Running jest with a non-test DB now fails instead of running: `scripts/jest.globalSetup.js` throws when the resolved database name does not contain `test`, so no suite runs (before, only the drop was skipped and suites could wipe that database). `globalTeardown` keeps warning and skipping. Run tests through the npm `test*` scripts (`cross-env NODE_ENV=test`).

### Action for downstream

1. Run `/update-stack` to pull the change. Nothing else, unless a test config points at a database whose name lacks `test`: rename it.

---

## Organization removal refused while a paid subscription is live (2026-11-19)

- Removing an organization whose paid subscription is still `active`, `trialing` or `past_due` now answers **409** with `errorCode: ORGANIZATION_HAS_LIVE_SUBSCRIPTION` and the description `Cancel the subscription of "<organization name>" before removing it.` Nothing is deleted and nothing is cancelled at the provider. A free organization (no provider subscription), a canceled subscription and a subscription already set to end (at period end, `cancelAtPeriodEnd`, or at a set date, `cancelAt`, as a customer-portal cancel writes) are not affected.
- The same rule covers every removal path: `DELETE /api/organizations/:id` (owner or platform admin) and account deletion (`DELETE /api/users`, `DELETE /api/admin/users/:userId`), which removes the organizations the user solely owns. The account deletion checks all of them first and deletes nothing if one is refused.
- New in the organization-removal registry: `onBeforeOrganizationRemoved(fn)` registers a guard run before anything is deleted; a guard refuses by throwing (an `AppError` with a 4xx status). `OrganizationsService.assertRemovable(organization)` runs the guards without deleting. Billing registers its guard in `billing.init.js`, so with billing switched off removal is never refused. See `modules/organizations/README.md`.

### Action for downstream

1. Run `/update-stack` to pull the change.
2. Clients that delete an organization or an account: show the 409 description and point the user to cancel the subscription first.

---

## ⚠️ API errors answer with their real HTTP status (2026-11-19)

Controller errors no longer always answer 422. When the caller passes no status, `responses.error` takes it from the error, in this order: `err.status`, then `err.statusCode`, then 422 for a duplicate key, a Mongoose validation / cast error or a Zod error, then a numeric `err.code` (never on a Mongo error: its `code` is a driver code), then **500** (it was 422).

What a downstream must do:

- Give every `AppError` or plain `Error` you throw for a client mistake an explicit status (`new AppError('Not found', { status: 404, code: ... })`). Without one it now answers 500: a plain `Error` caught by the template catch answers 500.
- Update your controllers' catch to the template shape (`modules/tasks/controllers/tasks.controller.js`):

  ```js
  } catch (err) {
    responses.error(res, undefined, undefined, errors.getMessage(err))(err);
  }
  ```

  Drop any hand-rolled `err.status ?? 500` + title ternary in ordinary controller catches: `responses.error` picks the status and its title. Keep the explicit `err.status ?? 500` in catches that wrap a Stripe call (billing): a raw Stripe error carries Stripe's own `statusCode` (401 = our API key), which must not become the client-facing status. Keep an explicit `responses.error(res, 422, ...)` for a real validation failure you detect yourself.
- Update tests that assert 422 for errors that are now 403, 404, 409 or 500.

---

## Module activation: boot test and migrations follow `activated` (2026-11-19)

- The module activation boot test (`lib/helpers/tests/config.activationBoot.integration.tests.js`) now covers only the modules outside `CORE_MODULES` whose config declares an `activated` key. Declaring it is the module's promise that it can be switched off. A module that never declares it is never switched off, so it is always on and out of the test.
- A module that wants to be switchable declares `activated` in its config, under a key equal to its folder name (e.g. `my-module: { activated: true }` in `modules/my-module/config/my-module.development.config.js`). The stack `public` module now declares it.
- Migrations of a module switched off with `activated: false` are skipped at boot. A skipped migration is not recorded, so it runs at the next boot where the module is on (migrations must stay idempotent). It then runs after newer migrations of other modules, out of date order: a migration must not depend on another module's migration.

### Action for downstream

1. Run `/update-stack` to pull the change.
2. Remove any skip of `config.activationBoot.integration.tests.js` added for always-on project modules.
3. A project module meant to be switchable: declare `activated: true` in its config so the boot test checks it switches off cleanly. A module that is always on (for example one other project modules depend on): remove its `activated` key, including an `activated: true` added on the advice of the older entry below, or it stays in the boot test and fails it.
4. A project whose always-on modules need a stack optional module (for example `billing`) cannot run without it, so the boot test fails for that module. Skip that one case by test name where your project runs the integration tests, for example `npm run test:integration:coverage -- --testNamePattern='^(?!.*boots with billing activated:false)'` in your CI workflow. This is a small change to a stack file: keep it on each stack update.
   There is no setting for this on purpose (#4398). Do not set `activated: false` on that module instead: it switches the module off in the running app, and the test still checks it.

---

## Organization removal cleans billing and uploads (2026-11-19)

Removing an organization now also cleans its billing and uploads data. Before, it stayed behind under the removed organization id.

- **Billing records are kept, anonymized** (`modules/billing/STRIPE_SETUP.md` §4): the subscription and the extras balance (ledger included: packs, grants, referral entries) keep every field, but their organization reference is replaced with one fresh tombstone id per removal, shared by both. Usage documents are deleted.
- **Uploads are deleted**: the organization's uploads, files included.
- The org-removal hook is the documented extension point: a module that owns organization-scoped data registers `onOrganizationRemoved(fn)` (`modules/organizations/lib/organizations.removal.registry.js`) in its own `*.init.js`. Payload: `{ organizationId, organization }`. See `modules/organizations/README.md`.
- **Action for downstream:** a project module with org-scoped data registers its cleanup the same way. Remove any cleanup patched into `organizations.crud.service.js` or a stack module.
- The stack does not call Stripe on removal. A live paid subscription refuses the removal instead (409 `ORGANIZATION_HAS_LIVE_SUBSCRIPTION`, entry above).
- New service methods: `BillingService.cleanupOrganizationData(orgId)`, `UploadsService.removeByOrganization(orgId)`.
- Ownership rule written in `CLAUDE.md` (§ Stack vs downstream ownership); `/update-stack` step 3ter now **warns** on a downstream file inside a stack folder without the project name, and on a file the stack deleted.

---

## ⚠️ Module boundaries, shared helpers and file names (2026-11-19)

Modules now read each other through services, never through another module's repository.

- New public reads: `OrganizationsService.exists(orgId)` and `setPlan(orgId, plan)`; `MembershipService.resolveMembership(user, orgId)` (platform admin = synthetic owner), `listActiveByRoles(orgId, roles)`, `findFirstActiveByUser(userId)`; `InvitationsService.findAccepted()` and `findByAcceptedUserId(userId)`; `BillingService.getEffectivePlan(orgId)`, `getSubscriptionStatus(orgId)`, `getExtrasBalance(orgId)`.
- `BillingExtraBalanceRepository.debit(orgId, amount, refId, { organizationExists })`: the org check is now an injected predicate. Without it only a subscription for the org proves it exists. Call it through `BillingExtraService`.
- `effectivePlanOf(subscription)` (billing statuses) is the one effective-plan rule. `requirePlan` now sees an active subscription with no `plan` as `free`.
- `POST /api/users/password` is unchanged on the wire but is now mounted by the `auth` module.

Moved out of `lib/` and `config/`:

| Old | New |
| --- | --- |
| `lib/services/gridfs.js` | `modules/uploads/repositories/uploads.gridfs.repository.js` |
| `lib/services/multer.js` | `modules/uploads/middlewares/uploads.multer.js` |
| `config/defaults/billing.pricing.constants.js` | `modules/billing/lib/billing.pricing.constants.js` (wired by `billing.development.config.js`, no longer in `config/defaults/development.config.js`) |

New shared helpers: `lib/helpers/slug.js` (`slugify`, `uniqueSlug(base, exists, first)`), `lib/helpers/tokenCookieOptions.js`, and in `lib/helpers/zod.js` `objectIdRegex`, `isObjectId`, `objectId(message)`, `pageQuery({ firstPage, sizeKey, defaultSize, maxSize })`. Local `escapeRegex` copies are replaced by lodash `_.escapeRegExp`.

Renamed files (one rule: every module file starts with its module name, module helpers live in `lib/`, never `helpers/` or `utils/`):

| Old | New |
| --- | --- |
| `modules/auth/strategies/local/{local,jwt,google,apple}.js` | `modules/auth/strategies/auth.{local,jwt,google,apple}.strategy.js` |
| `modules/auth/strategies/clerk/index.js` | `modules/auth/strategies/auth.clerk.strategy.js` |
| `modules/billing/lib/constants.js` | `modules/billing/lib/billing.statuses.js` |
| `modules/billing/lib/events.js` | `modules/billing/lib/billing.events.js` |
| `modules/billing/lib/stripe.js` | `modules/billing/lib/billing.stripe.js` |
| `modules/core/models/migration.model.mongoose.js` | `modules/core/models/core.migration.model.mongoose.js` |
| `modules/core/repositories/migration.repository.js` | `modules/core/repositories/core.migration.repository.js` |
| `modules/invitations/lib/{constants,events}.js` | `modules/invitations/lib/invitations.{constants,events}.js` |
| `modules/organizations/lib/{constants,events}.js` | `modules/organizations/lib/organizations.{constants,events}.js` |
| `modules/organizations/lib/orgRemoval.registry.js` | `modules/organizations/lib/organizations.removal.registry.js` |
| `modules/organizations/helpers/organizations.slug.js` | `modules/organizations/lib/organizations.slug.js` |
| `modules/public/helpers/public.docs.tree.js` | `modules/public/lib/public.docs.tree.js` |
| `modules/users/utils/{unsubscribeToken,emailSequencesCron,referralCode,sanitizeUser}.js` | `modules/users/lib/users.{unsubscribeToken,emailSequencesCron,referralCode,sanitizeUser}.js` |

Migration files are not renamed.

### Action for downstream

1. Run `/update-stack` to pull the change.
2. Grep your project modules and tests for every old path above (imports and `jest.unstable_mockModule` strings) and switch to the new path.
3. A project module that imports another module's repository: call the service method listed above instead. Tests that mocked `organizations.repository.js` for billing code now mock `organizations.crud.service.js`.
4. A direct `BillingExtraBalanceRepository.debit` caller: pass `{ organizationExists }` or go through `BillingExtraService`.
5. A project config that set `billing.pricing` keeps working; one that imported the pricing constants from `config/defaults/` imports the new path.

---

## ⚠️ Expired shims and dead code removed (2026-11-19)

Routes and response fields:

- `/api/auth/invitations*` (the old alias) is gone. Use `/api/invitations*`.
- `GET /api/users/terms` is gone. The stored `terms` field stays and `GET /api/users/me` still returns it.
- The sign-up response no longer has `suggestedOrganization` (it was always `null`). Use `suggestedJoin`.
- `GET /api/auth/config` no longer returns `organizations.autoCreate`.

Config keys removed (nothing read them): `organizations.autoCreate`, `csrf` (the whole block), `app.googleAnalyticsTrackingID`, `secure.caBundle`, `users.blacklists`.

Security headers: `lusca` is removed and helmet owns the headers. Responses now carry `X-XSS-Protection: 0` (was `1; mode=block`) and no `P3P` header.

Stack API removed (no callers):

- Files: `modules/tasks/services/tasks.data.service.js`, `modules/uploads/services/uploads.data.service.js`, `lib/services/analytics.featureFlags.js` (use `isFeatureEnabled` / `getFeatureFlag` and their `*ForRequest` forms in `lib/services/analytics.js`), `lib/helpers/files.js` (use `readFile(path, 'utf8')` from `fs/promises`).
- Repositories: `TasksRepository.push`, `UsersRepository.push` and `updateMany`, `UploadsRepository.list`, `update`, `deleteMany` and `purge` (use `purgeUnreferenced`), `AuditRepository.deleteMany`, `SubscriptionRepository.list`, `get` and `remove`, `BillingUsageRepository.reset`, `BillingExtraBalanceRepository.findLedgerByOrg`.
- Services: `UploadsService.update`, `BillingUsageService.reset`, `MembershipService.create` (use `MembershipRepository.create`), `OrganizationsCrudService.removeById`, `BillingPlanService.getSignupGrant` (read `signupGrant` from `getActivePlan`).
- Zod schemas: `SubscriptionUpdate`, `ProcessedStripeEventCreate`, `ExtraBalanceCreditPack`, `ExtraBalanceDebit`.
- Policy files that export only the old `invokeRolesPolicies()` are no longer loaded. Export `<module>Abilities` instead.

Renamed defaults:

- Default JWT secret is now `DevkitSecretKeyExampleToChangeAbsolutely`. The old default is still refused outside development.
- **Default production DB name is now `DevkitNode`.** A production deploy that never set `db.uri` (`DEVKIT_NODE_db_uri`) silently connects to a new, empty database after this update. Set `db.uri` explicitly before you deploy.

### Action for downstream

1. Run `/update-stack` to pull the change.
2. Grep your project for the removed names above (routes, config keys, methods, schemas, `suggestedOrganization`, `autoCreate`) and move each caller to the replacement listed.
3. If a client sets the `csrf` config or relies on `X-XSS-Protection: 1` or `P3P`, drop that dependency.
4. If you run with `NODE_ENV=production` and no DB override, set `db.uri` (or `DEVKIT_NODE_db_uri`) to keep your current database name.
5. Nothing to do otherwise.

---

## ⚠️ Module activation is honest (2026-11-19)

- `organizations`, `invitations` and `uploads` can no longer be switched off: always-on `auth` and `users` import them, so `activated: false` already crashed the boot. They are now core modules and their `activated` keys are gone.
- `activated: false` now forces `enabled: false` on that module, so a switched-off module is reported off everywhere (`GET /api/auth/config`, the readiness checks).
- `billing` has an `activated` key. Switched off, its readiness row says "Billing is switched off" and the boot no longer probes Stripe.
- `GET /api/auth/config` now returns `audit: { enabled }`, so a front can hide its audit views when audit is off.
- A boot test now switches off each remaining optional module (`audit`, `billing`, `tasks`, `public`) and boots the app.

### Action for downstream

1. Run `/update-stack` to pull the change.
2. Remove any `organizations.activated`, `invitations.activated` or `uploads.activated` override (config file or `DEVKIT_NODE_*_activated` env var) — it is now ignored. To hide organizations, keep using `organizations.enabled: false` (B2C mode).
3. If a project module reads `config.{module}.enabled` for a module it switches off, expect `false` now, even if its config says `enabled: true`.
4. Nothing to do otherwise.

---

## ⚠️ Project environments now default to secure cookies and one trusted proxy hop (2026-11-18)

Under `NODE_ENV={project}` (any env other than `development`, `test`, `production` where `isProd()` is true), the loader now takes exactly two values from `production.config.js`, before your project config:

- `cookie.secure`: `false` → `true` — the session cookie is only sent over HTTPS.
- `trust.proxy`: `false` → `1` — one reverse proxy hop is trusted when resolving the client address.

Your project config, per-module project overrides and `DEVKIT_NODE_*` env vars still win. `development`, `test` and `production` are unchanged. **Rate limits are unchanged**: a project env keeps the development limit values.

### Action for downstream

- **Served over plain `http://`** (local run, e2e): set `DEVKIT_NODE_cookie_secure=false` (or `cookie.secure: false` in that setup), or the browser drops the session cookie.
- **Behind more than one proxy**: set `trust.proxy` to the hop count in your project config. A value of `true` trusts every hop and lets clients choose their own address — prefer a hop count.
- **Production limit profile**: opt-in — copy the `rateLimit` profiles you want from `production.config.js` into your project config. Behind an ingress that hides client addresses, every visitor shares one address and per-IP limits apply to everyone at once; keep the defaults until the real client address reaches the app.
- **Deployed behind HTTPS and one proxy hop**: nothing to do.

---

## home: page names are plain names only (2026-11-18)

`GET /api/home/pages/:name` now answers **404** unless `:name` is made of letters, digits, `_` and `-` only, and the page is always read from `config/markdown/`.

### Action for downstream

- **Nothing to do if your files in `config/markdown/` are named like `terms.md` or `legal-notice.md`.**
- **A page whose file name has a dot, a space or another character**: rename the file (for example `privacy.policy.md` → `privacy-policy.md`) and update the client links to it.

---

## users: `avatar` is set only by the avatar upload route (2026-11-18)

`avatar` is now set only through the avatar upload route: `POST /api/users/avatar` sets it, and `DELETE /api/users/avatar` clears it. `PUT /api/users` and `POST /api/auth/signup` both ignore an `avatar` sent in the body (no error, the value is dropped): the `UserUpdate` schema omits it, and the `SignupUser` schema strips it before its strict check, so a new local account starts with the default (empty) avatar. OAuth signups are unchanged: their avatar is built server-side from the provider profile.

Both avatar handlers now delete the previous file only when that upload belongs to the user (`metadata.user`); a file owned by someone else is left in place while the user's `avatar` field is still updated. This also applies to an older upload stored without an owner: it is no longer removed when the avatar changes or is cleared (the field still updates). Clean such files up separately if you need to.

### Action for downstream

- **Nothing to do if you use the stack's avatar routes.** The Vue stack already does.
- **`SignupUser` is now a preprocessed schema** (a ZodPipe): `.shape`, `.extend`, `.pick` and `.omit` are gone. Use the exported `SignupUserBase` (the strict inner object) to extend it.
- **Your own client or tests that set `avatar` through `PUT /api/users` or the signup body**: use `POST /api/users/avatar` instead.

---

## auth: an OAuth sign-in links to an existing local account by email only when a mailer is configured (2026-11-18)

`checkOAuthUserProfile` attaches a provider identity to an existing local account with the same email only when `mailer.isConfigured()` is true. Without a mailer, local signup and email change mark any email as verified, so that flag is not trusted: an OAuth sign-in whose email matches an existing account (local, or created through another provider) is refused with `VALIDATION_ERROR` (internal message "oAuth, cannot link by email without a mailer"), and the user sees "An account with this email already exists. Sign in the way you first signed up." A sign-in whose email matches no account still creates one, and an identity already linked still signs in.

### Action for downstream

- **Mailer configured**: nothing to do.
- **No mailer and OAuth on**: users keep signing in the way they first signed up; configure a mailer if they must be able to add Google or Apple sign-in by email.
- **Your own tests that link an OAuth sign-in to a local account by email**: make `mailer.isConfigured()` return `true` in them.
- **Ran without a mailer, then added one**: the check reads the mailer state at sign-in time, so accounts created while no mailer was configured keep their automatic `emailVerified: true` and become linkable by email as soon as a mailer is added. Review the accounts created in that period, or ask them to verify their email again, before relying on OAuth email linking.

---

## validation: PATCH bodies and every write route are checked against a schema (2026-11-18)

#4299: `validation.supportedMethods` is now `['post', 'put', 'patch']`, and a PATCH body keeps only the keys the client sent (same as PUT), so Zod defaults never overwrite stored data. New Zod schemas run through `model.isValid` on:

- `PUT /api/admin/users/:userId` — `UserAdminUpdate`, the `config.whitelists.users.updateAdmin` fields that `User` declares. Unknown keys are stripped; names stay free-form (trimmed, max 50), so a stored name outside the self-update rule can still be saved with a role change; a role outside `config.whitelists.users.roles` → **422** `Schema validation error`, or an empty `roles: []` (it reuses `User.roles` `.min(1)`) → **422** `Schema validation error`.
- `POST /api/auth/forgot` (`PasswordForgot`), `POST /api/auth/reset` (`PasswordReset`), `POST /api/users/password` (`PasswordUpdate`). A missing or blank field now answers **422** `Schema validation error` instead of **400** `Bad Request` (reset, password) or **422** `Unprocessable Entity` (forgot). Wrong current password, mismatched passwords and a weak password keep their previous answers.
- `GET /api/organizations/:organizationId/members` parses `page` (0-based), `perPage` and `search` with `MembershipListQuery`; an invalid value → **400** `Invalid query parameters`.

The `User` model's `roles` now carries `enum: config.whitelists.users.roles`, so saving a role outside the whitelist fails. Membership role/status, ledger kind, grant source and invitation status enums now read `MEMBERSHIP_ROLES`, `MEMBERSHIP_STATUSES`, `LEDGER_KINDS`, `GRANT_SOURCES` and `INVITATION_STATUSES`. A 422 from `model.isValid` no longer echoes `password`, `newPassword`, `currentPassword`, `verifyPassword` or `token` from the rejected body.

### Action for downstream

- **You override `validation.supportedMethods`**: add `'patch'`, the array replaces the stack's.
- **Your PATCH routes using `model.isValid`**: their schema is now enforced, and defaults are no longer injected for absent keys.
- **You added fields to `updateAdmin`**: declare them on the `User` Zod schema too, or the admin update strips them.
- **You store roles outside `config.whitelists.users.roles`**: add them to the whitelist before updating, or saves of those users fail.
- **Your clients or tests matched the old 400 / `Bad Request` on reset or change-password**: expect 422 `Schema validation error`.
- **Your tests mock `organizations/lib/constants.js`, `billing/lib/billing.constants.js` or `invitations/lib/constants.js` with a partial factory and load a model**: add the new named exports to the mock.

---

## scripts: project hooks for lint, test and typecheck (2026-11-18)

#4301: a downstream can now add its own checks without editing stack files, so `package.json` scripts and `tsconfig.check.json` stop conflicting on each stack update.

- `lint:project` runs at the end of `npm run lint`, locally and in CI (the unit job's Lint step runs `npm run lint`).
- `test:project` runs at the end of `npm test`, locally. In CI it runs as its own step on the unit job, after the unit tests (CI runs the `test:*:coverage` scripts, not `npm test`).
- `npm run typecheck` runs `tsc -p tsconfig.check.json` (stack files, unchanged), then `tsc -p` on every `tsconfig.check.<project>.json` at the repo root, locally and in CI (the unit job's Typecheck step runs `npm run typecheck`).

Nothing changes for a downstream that defines none of these: the hooks are skipped.

### Action for downstream

- **Extra lint or test steps you added to `lint` / `test`**: move them to your own `lint:project` / `test:project` scripts, then restore `lint` and `test` to the stack's version.
- **Your own modules in `tsconfig.check.json`'s `include`**: restore the stack's file and create `tsconfig.check.<project>.json` instead:

  ```json
  {
    "extends": "./tsconfig.check.json",
    "include": ["modules/<your-module>"]
  }
  ```

  `include` replaces the stack's list, so this file starts from your folders only; files they import from the stack may still be checked too. Add one module folder at a time, fixing its type errors before adding the next.

---

## billing: only organization owners and admins can pay — checkout, extras checkout, Stripe portal (2026-11-16)

#4290: `billingAbilities` now grants `create` on `BillingCheckout`, `BillingPortal` and `BillingExtrasCheckout` only to a membership whose `role` is `owner` or `admin`. A plain `member` gets **403** on `POST /api/billing/checkout`, `POST /api/billing/portal` and `POST /api/billing/extras/checkout`, and those three rules disappear from the abilities sent to the client (signin, signup, token refresh, organization switch). Members keep `read` on `BillingSubscription`, `BillingUsage`, `BillingExtrasBalance` and `BillingExtrasLedger`. Platform admins are unchanged.

### Action for downstream

- **Nothing to do if your billing policy is the stack's.** A solo user is the owner of their own organization and keeps every right.
- **Your own code or tests that start a checkout or open the portal as a `member`**: run them as an owner or admin instead.
- **Vue**: ship the matching Vue stack update in the same batch — the organization billing tab now needs `create BillingPortal` and the pricing page hides checkout from members.

---

## Node 26 required: `.nvmrc` 26, `FROM node:26-slim`, `engines.node` `>=26.0.0` (2026-11-09)

#4263: the stack now declares and builds on Node 26. `.npmrc` carries `engine-strict=true`, so **`npm ci` fails with `EBADENGINE` on Node 24** (or any Node below 26) as soon as this change is merged. `engines.npm` stays `>=11.0.0`. CI needs no change of its own: `actions/setup-node` reads `.nvmrc` via `node-version-file`.

### Action for downstream

- **Be on Node 26 everywhere before updating**: locally, in your images, and in CI.
- **A self-hosted runner image that cannot start Node 26**: fix that image first, then update.
- **If you pinned `setup-node` to 24 as a workaround**: go back to `node-version-file: .nvmrc` after updating.
- **Reusing a `node_modules` installed on Node 24**: reinstall (`npm ci`) after switching, so any native addon built against the Node 24 ABI is rebuilt. The stack's own (`bcrypt`, `sharp`) use Node-API and are not tied to it. Any native addon you added must support Node 26.

---

## errorTracker: 4xx no longer captured; exceptions carry request context (2026-10-30)

#4241: the Express error middleware (`setupExpressErrorHandler`) now captures only server errors (`err.status || 500` >= 500) — expected 4xx outcomes disappear from PostHog Error Tracking. Each captured exception carries `method`, `endpoint` (route pattern, or the path with secret segments redacted) and `statusCode`, the same names as the `api_request` event. An error with an empty message is captured as an `Error` named `<METHOD> <endpoint> <status>`.

No action needed. A dashboard or alert that relied on 4xx exceptions should read `api_request` events instead (`analytics.posthog.autoCapture: true`).

---

## mailer: the 15 shared `config/templates/*.html` mails are now body fragments on the default layout (2026-10-04)

#4133: `billing-*`, `org-*`, `referral-reward-earned`, `reset-password-*`, `signup-invite`, `verify-email` and `welcome` are no longer full HTML documents — each is now a body fragment rendered inside the default layout (`_layout/layout.html` + its header/footer/button partials, #4132/#4166), the same mechanism #4164–#4171 already added for a downstream's own templates.

- Each template's old hardcoded sign-off ("The `{{appName}}` Team." / "... Support Team.") is gone — replaced by `brand.signature`, which has **no fallback**: unset, none of the 15 sign off any more.
- Each template's old inline "Please do not reply…" footer is gone, replaced by the shared footer's standardized contact line, which now reaches all 15 (5 of them — the 4 `org-*` mails and `referral-reward-earned` — never rendered a contact line before).
- The 6 CTA templates render their button via `{{> button url=url label="..."}}` instead of a copy-pasted table.
- `appName`/`appContact` no longer come from a caller-passed param — both are now resolved from the brand (#4177). `appContact` is gone from every body (10 of the 15 used to render it inline, now 0 do; it's footer-only, `brand.contact`). `appName` still renders inline in 14 of the 15 bodies (now brand-sourced, `brand.name`, and also used by the header partial); `reset-password-confirm-email` is the one template with none left — its only use was the removed sign-off. Each template's own `<title>` is gone too — 4 of them (`org-member-added`, `referral-reward-earned`, `signup-invite`, `welcome`) had a non-empty one (the other 11 were empty); the layout now has a single `<title>`, always the mail's `subject`.
- Unchanged otherwise: every remaining variable each template renders, its CTA `url`, its "Button not working?" fallback link, and the three mail-specific caveat sentences (reset-password-email, signup-invite, verify-email).

### Action for downstream

Set `config.mailer.brand.signature` (and `brand.logoUrl`/`brand.primaryColor`/etc., #4165) if you want these mails to keep a sign-off or look branded — nothing renders by default. No other action needed: a downstream's own full-document template (source starting with `<!doctype`/`<html>`) is unaffected, it still bypasses the layout entirely.

**If a downstream already edited one of these 15 shared templates in place** (your copy of `config/templates/<name>.html` no longer matches upstream): move your edited copy to `config/templates/<project>/<name>.html`, add one `config.mailer.templates` entry pointing `<name>` at it (`{ templates: { '<name>': 'config/templates/<project>/<name>.html' } }`), then restore the shared file to upstream's version — explicitly (`git checkout devkit-node/master -- config/templates/<name>.html`) before your next `/update-stack`, or let that run's own ISO merge do it (`config/templates/*.html` is ISO-merge scope, same as `modules/`/`lib/`) — in that order, override first, so the ISO merge's overwrite never touches the only copy of your edits. Until that restore happens, your moved copy is still a full HTML document, so it keeps rendering unwrapped (the legacy-full-document path) the whole time — nothing breaks mid-migration, and converting it to a fragment on the shared layout afterward is optional.

---

## mailer: downstream-only templates need no migration; expect every shared mail's rendered shape to change (2026-10-04)

#4134, rounding out the #4133 body-fragment migration above:

- **A template that only ever existed in your project** — added via a `config.mailer.templates` entry, or resolved through the flat `config/templates/<key>.html` fallback — needs no migration at all. Devkit's ISO merge only overwrites a filename it ships, and none of the 15 converted mails are new filenames a downstream could collide with.
- **Expect the rendered HTML of every shared mail to look different**, even with no config change on your side: each now renders inside the shared layout's own `<head>`/outer table and brand-driven header/footer instead of its old standalone markup. A visual or snapshot diff on a shared mail is the expected result of #4133 above, not a regression.

See `lib/helpers/mailer/README.md` for the full customization guide (brand, layout/partials, templates, and the namespace rule).

---

## skills: thin service re-export, zero-logic unit-test exception, `create-module` `crud-only` option (2026-10-03)

`.claude/skills/{naming,feature,create-module,verify}/SKILL.md` updated — no runtime code changed:

- A service whose every function is a 1:1 forward to its repository (no branching, no shaping, no `AppError`) may now be `export default Repository;` (only when the repository's exports are exactly the service's intended API) instead of a per-function wrapper. The layer boundary stays — controllers still import the service, never the repository.
- A file with zero logic (such a re-export service) needs no standalone unit test — the integration test covers it. Coverage thresholds are unchanged.
- `/create-module` gained a `crud-only` option: skips the bulk data service and the OpenAPI yaml (the org isolation test stays) for a module that doesn't need them.
- `/feature`: fix the root cause once in the shared function, not a guard per caller.

### Action for downstream

None required. These are new, opt-in allowances for future work — no existing module is changed, no behavior differs until a project chooses the thin-service pattern or `crud-only` on a new module.

---

## `users`/mailer: unsubscribe link split, API-origin links, legacy templates stop depending on `_layout` (2026-10-03)

Epic-audit follow-up on #4160/#4127, four related fixes:

- **`sendProductMail`'s `List-Unsubscribe` header and token URL now use the API's own PUBLIC origin** (`config.domain` — the stack's one documented public domain, via the new `lib/helpers/getApiBaseUrl.js`; same domain-to-origin rule as `lib/services/express.js#computeOpenApiServerUrl`), not `getBaseUrl()` (`config.cors.origin`, the frontend origin) and not `config.api.{protocol,host,port}` (the server's own BIND settings — e.g. `0.0.0.0` behind a reverse proxy, used ONLY as a fallback when `config.domain` is empty). `POST /api/users/unsubscribe/:token` is an API route — building it from the frontend origin, or from the bind settings, 404s/dead-ends whenever those don't match the API's real public origin, which a real deployment's usually don't. RFC 8058 requires HTTPS for this one-click flow: the `List-Unsubscribe`/`List-Unsubscribe-Post` headers are added ONLY when the resolved URL is `https://` — an `http://` `config.domain` or an `http` `config.api.protocol` fallback silently omits BOTH headers from that send (no error, no log) rather than ship a non-compliant one-click link. `params.unsubscribeUrl` itself is still always set, HTTPS or not.
- **A second, distinct param**: `params.emailSettingsUrl` — the frontend account page (`getBaseUrl()` + new `config.users.emailSettingsPath`, default `/users/profile`) where a signed-in user manages every `emailPreferences` kind. `undefined` (and the footer link omitted) when `getBaseUrl()` (`config.cors.origin`) is empty — a bare relative path would otherwise land in the mail. `params.unsubscribeUrl` (the token URL) is kept for backward compat on any template already rendering it directly.
- **The default footer partial** (`config/templates/_layout/footer.html`) now renders an "Email settings" link when `emailSettingsUrl` is present. The layout/partials render context only receives an explicit allow-list of link params (`emailSettingsUrl`, `unsubscribeUrl`) on top of `body`/`brand`/`subject` — not the caller's whole `params` object.
- **A legacy full-document template** (one whose source starts with `<!doctype`/`<html>`) is now detected and compiled BEFORE the layout/partials are read at all, on its own pristine handlebars instance — it never depends on `_layout/*.html` existing or being readable, and can no longer use `{{> partial}}` (none of the 15 shipped legacy templates do today; a downstream one that does will now throw instead of silently resolving depending on render order).

### Action for downstream

**Set `config.domain` to your real public domain** (e.g. `acme.com`, or the full `https://api.acme.com` if your API isn't at the `api.` subdomain convention) — it must resolve to the API's actual public HTTPS origin. Without it, the unsubscribe link falls back to `config.api.{protocol,host,port}`, which are bind settings, not necessarily reachable from outside (a `0.0.0.0` bind host would land literally in the mail), AND an `http` scheme there (or an `http://` `config.domain`) means the `List-Unsubscribe` one-click headers are silently skipped for that send (RFC 8058 requires HTTPS). `config.users.emailSettingsPath` defaults to the Devkit Vue "Account Profile" route — override it if your project moved that page; also set `config.cors.origin` or the footer's "Email settings" link is omitted entirely. A legacy full-document template using `{{> partial}}` (uncommon — check your own `config/templates/*.html`) needs its markup inlined; it will now throw instead of rendering.

---

## `users`: config-declared email sequences cron (2026-10-03)

New cron script `modules/users/crons/users.emailSequences.js` and new, fully optional `config.users.emailSequences` (default `{}` ⇒ no-op). A downstream project declares a timed series (e.g. day-7/day-21 onboarding) in config; the daily cron walks `UserRepository.findPage` per step and calls the existing `UserService.sendProductMail` (#4162) for every verified, non-opted-out user whose account age in UTC calendar days matches that step. See `modules/users/crons/README.md` for the config shape and the Kubernetes CronJob example (#4163).

### Action for downstream

None required — `emailSequences` defaults to `{}`, so the cron is a no-op until a project declares a sequence and schedules the script as a CronJob.

---

## `users`: email preferences, product mail, one-click unsubscribe (2026-10-03)

New, fully optional `emailPreferences` sub-object on `User` (`onboarding`/`news`, both default `true`) plus two new `UserService` functions — `sendProductMail(user, { kind, template, subject, params, from, replyTo })` and `announce({ kind, template, subject, params, from, replyTo })` — for sending a product email (an onboarding series, an announcement) that respects a per-user, per-kind opt-out. Both skip silently (no error) for an unverified or opted-out user. Transactional email (`mailer.sendMail` call sites, password reset, email verification, invitations) is unaffected (#4162).

A new public route, `POST /api/users/unsubscribe/:token`, lets a mail client's one-click unsubscribe (RFC 8058) turn a kind off with no login — `sendProductMail`/`announce` already attach the matching `List-Unsubscribe`/`List-Unsubscribe-Post` headers. The token is a stateless HMAC (userId + kind + the stack's existing `config.jwt.secret`), not stored anywhere, so it carries no expiry and no new collection.

### Action for downstream

None required — the field is optional (absent reads as "every kind on", no migration/backfill needed) and no existing call site changed shape. Opt in by calling `sendProductMail`/`announce` from your own cron/admin code with your own templates.

---

## `test`/`test:unit` raise the heap ceiling to 8192 MB (2026-09-27)

`--experimental-vm-modules` leaks ESM module registries between suites (upstream jest issue, present on jest 30); a large suite can hit Node's default ~4 GB old-space ceiling and OOM (not a test failure — the same suite passes clean at 8192). `NODE_OPTIONS` on every non-coverage test script (`test`, `test:unit`, `test:integration`, `test:e2e`, `test:all`, `test:watch`) now includes `--max-old-space-size=8192`; `:coverage` variants keep their own flags (#3948).

**Action required:** `package.json` is project-owned (`--ours`, not part of the ISO merge) — if your suite is large enough to OOM under `--runInBand`, add the same flag to your project's `test`/`test:unit` scripts.

---

## Removed unused APIs: `authorize()`, `requireFeatureFlag`, billing refund service (2026-09-26)

Three APIs documented in earlier entries below had zero non-test callers in this repo. Removed as dead code (#3998).

### What was removed, and the replacement

- **`lib/helpers/authorize.js`** (`authorize(action, subject)`, introduced in "Decentralized Policy Subject Resolution" below) — never adopted; every route in this repo still uses `policy.isAllowed` (`lib/middlewares/policy.js`) for CASL route guards. **Replacement:** `policy.isAllowed`, but only where `isAllowed`'s HTTP-method-derived action (`get`/`head`/`options`→`read`, `post`→`create`, `put`/`patch`→`update`, `delete`→`delete`) matches the action `authorize()` named — `authorize()` took an explicit action and ran *after* `isAllowed` as a second, stricter check. A route needing a different action keeps an inline check after `isAllowed`: `(req, res, next) => (req.ability.can(action, subject) ? next() : responses.error(res, 403, 'Unauthorized', 'User is not authorized')())` — `isAllowed` still attaches `req.ability`. **Retracts that entry's deprecation notice** — `policy.isAllowed` was never actually superseded and remains the supported route guard. Register the subject your `authorize()` call named: export a `*SubjectRegistration` function from the module's policy file and call `registerDocumentSubject(reqProperty, subjectType)` for routes that load a document onto `req`, or `registerPathSubject(routeMatch, subjectType)` for collection routes — `discoverPolicies()` invokes these at startup but does not infer a mapping on its own, so an unregistered route falls through to a 403. Path registration is first-match-wins (`deriveSubjectType` iterates `pathSubjectRegistry` in registration order): a `registerPathSubject` for a route an earlier entry already matches never fires.
- **`lib/middlewares/analytics.requireFeatureFlag.js`** (`requireFeatureFlag(flagName)`, introduced in "PostHog Analytics" below) — never wired into a route. The rest of the analytics module (`lib/services/analytics.js`, the auto-capture middleware `lib/middlewares/analytics.js`, `lib/services/analytics.featureFlags.js`) is untouched. **Replacement:** none built in — call `lib/services/analytics.featureFlags.js` from your own route middleware if you need this gate. `isEnabled()` returns `false` both when the flag is off and when analytics isn't configured — to keep the old fail-open behaviour (never blocking a project that isn't wired to PostHog), don't deny solely on `false`: also call `getVariant()` and allow the request through when it returns `undefined`.
- **`modules/billing/services/billing.refund.service.js`** (`refundCharge()`) — dead since an earlier simplification inlined the same call into the admin controller; this file just outlived that change. **Replacement:** `stripe.refunds.create(...)` is already called directly in `modules/billing/controllers/billing.admin.controller.js` (`adminRefundCharge`) — migrate any direct import to that call (see the idempotency note below) rather than the removed service. The removed `refundCharge()` derived its own idempotency key from the charge and amount (`refund_${chargeId}_${amount ?? 'full'}`); pass an equivalent `{ idempotencyKey }` to `stripe.refunds.create(...)` or a retry can double-refund.

### Action for downstream

Grep for `helpers/authorize`, `analytics.requireFeatureFlag`, and `billing.refund.service` (or `refundCharge`) — if any import exists in your project code (not just the mirrored stack files), migrate it to the replacement above before running `/update-stack`.

---

## `responses.error`: optional title, derived from `http.STATUS_CODES` (2026-09-26)

`lib/helpers/responses.js#error`'s `message` (title) param is now **optional**. Omitted, it is derived from Node's built-in `node:http` `STATUS_CODES` map for the RESOLVED status (e.g. `409` → `'Conflict'`), instead of requiring the caller to hand-write one.

Why: the common call shape pairs a **dynamic** status with a **hardcoded** title (`responses.error(res, err.status || 422, 'Unprocessable Entity', ...)`), so whenever `err.status` differs from the hardcoded status the client-facing `message` contradicts `status`/`code` in the same envelope (a 409 conflict labelled "Unprocessable Entity"). The title is a pure function of the status — there is nothing project-specific about it — so fixing the derivation once here lets every downstream project drop its local `status → title` ternary at its own pace.

### What changed (this repo)

- **`lib/helpers/responses.js#error`** — `message` is now optional. Resolution order: explicit `message` (unchanged) → `STATUS_CODES[status]` for the already-resolved status → `'Something went wrong.'` for a valid-but-nonstandard code (e.g. `499`, which has no `STATUS_CODES` entry). The previous `error.message` fallback (used only when the title was omitted) is replaced by the STATUS_CODES lookup.
- **New test** `lib/helpers/tests/responses.errorTitle.unit.tests.js` — regression guard asserting 400/403/404/409/422/503 all derive the matching `STATUS_CODES` title when the title is omitted.
- **Deliberately NOT changed**: `getDescription`'s handling of `details`/`description` is untouched. Preferring an `AppError`'s `details.message` as the title is call-site specific and stays out of this stack default (see issue #4009's "Deliberately NOT proposed").

### Action required for downstream projects (`/update-stack`)

- **Explicit-title call sites (`responses.error(res, status, 'Title', description)`) are untouched** — this is the shape every call site in this repo uses today, so it is backward compatible here.
- **This IS a behavior change for a call site that already omits the title** (`responses.error(res, status)(err)`, 2 args): `message` used to fall back to the raw `error.message`; it now derives from `STATUS_CODES[status]` instead. Grep downstream for that 2-arg shape — if found, either accept the new (more correct) status-matched title, or pass the title explicitly to keep the old text.

---

## Organizations: welcome email now sent after signup provisioning (2026-09-25)

Every successful signup that provisions a workspace — organizations enabled or
disabled — now fires a fire-and-forget `welcome` email to the new user. Never
sent on the A4 convergence path (existing membership) and never on the manual
"create another org" flow, so it fires exactly once per real new workspace.
Gated on `mailer.isConfigured()`: a disabled mailer, a synchronous throw, or a
rejected send can never break or delay the signup / OAuth redirect response.

**What you will see:** every new signup receives a welcome email once the
mailer is configured. To opt out, set `organizations.welcomeEmail.enabled:
false` in the project config (default `true`, fail-open — read with `?? true`
so an absent key never silently disables it). To customize the copy, don't
edit `config/templates/welcome.html` in place — it's a Devkit-owned shared
template (#4133) and `/update-stack`'s ISO merge will overwrite it. Add a
`config.mailer.templates` entry instead (`{ templates: { welcome:
'config/templates/<project>/welcome.html' } }`) pointing at your own copy,
seeded from the shared one (`{{displayName}}`, `{{appName}}`, `{{url}}`, and
an optional `{{#if orgName}}` block, omitted in B2C mode — `appContact` is no
longer a body variable, it's the brand-driven footer's contact line, #4133).
No schema change, no migration to run.

## Billing: public plans listing now requires a plan tag (2026-09-25)

`GET /api/billing/plans` no longer falls back to a Stripe product's raw id when
`metadata.planId` is missing. Any active Stripe product without that metadata key —
a one-time pack, a recurring product sold outside the plans catalogue via a Payment
Link, or anything else active in the Stripe account — disappears from the listing
instead of showing up as a plan with a null price. Subscription/webhook plan
resolution is unchanged: such a product still works as a normal purchase, it just no
longer appears in `GET /api/billing/plans`.

**What you will see:** any Stripe product you want listed as a plan needs
`metadata.planId` set. `createCheckout` validates the requested `priceId` against the
same listing, so self-serve checkout also accepts only prices of tagged plans. An
untagged catalogue logs a `[billing.plans]` warning and lists no plans. No schema
change, no migration to run.

## Billing: weekly reset now repays overflow debt (2026-09-24)

In `meterMode`, units consumed past the weekly quota are debited from extras, which
may go negative. That debt was never cleared by the weekly reset, so on a plan with a
weekly quota it cut **every** later week by the same amount — and locked the org out
for good once the debt reached the quota.

`resetWeek` now settles it once per week, for weeks with a quota > 0, from the target
week's **remaining** quota: `settle = min(meterQuota − meterUsed, overflowDebt)`. The week
doc is read first (or inserted at `meterUsed = 0`) — the cron anchors on the current time,
so the week is often already partly used. What does not fit stays as debt for the next
reset. Extras are credited `settle` through an `adjustment` ledger entry with refId
`settle:<weekKey>` (idempotent — applies at most once, across pods and retries), and the
credit actually stored is charged to the week with one guarded update (`$inc meterUsed`,
key `settle:<weekKey>` added to `consumedAttributionKeys`). A retry or a concurrent reset
completes a half-done settlement and never charges it twice. If the credit call fails,
the failure is logged and the week is charged only if the credit was actually stored (a
credit that committed before the call threw is charged from the stored amount) — otherwise
the debt survives for the next reset. `resetWeek` also clamps its `periodStart` to
`max(periodStart, now)`, like the cron anchor: a renewal webhook carrying a past period
start now targets the current week instead of archiving it.
Refund debt and pack-expiry shortfall (the part of a refund or a pack expiry that took
the balance below zero, net of later pack purchases) are never settled from quota — only a
new pack repays them. Known limitation, unchanged by this change: the expiry sweep removes
a pack's full amount even when part of it was already consumed. Plans with `meterQuota = 0`
are unchanged.

**What you will see:** after a reset, an indebted org's current week shows `meterUsed`
raised by the settled units (up to the quota; concurrent usage recorded between the headroom read and the charge can still push it past) and a `settle:<weekKey>` adjustment in
its ledger; the settleable overflow debt shrinks by up to the week's remaining headroom at each reset
(possibly zero when the week is used up) instead of staying flat. No schema change,
no migration to run. If a downstream report sums `adjustment` entries as goodwill
credits, exclude refIds starting with `settle:`.

## Billing meter now honours `ratios.default` as the per-key fallback (2026-09-24)

`unitsFromCosts` used a hardcoded `1` for any cost key absent from a plan's `ratios`
map, ignoring the documented `default` key. It now checks `ratios.default` first.
Behaviour changes only for a plan whose `ratios.default` is a number other than `1` —
see [#4025](https://github.com/pierreb-devkit/Node/issues/4025).

**Action:** if a plan sets `ratios.default` to a value other than `1`, bump its
`planDefinitions[].version` (or `meter.ratioVersion` when the plan relies on that fallback) when taking this change — ratios are treated as immutable
per `(planId, version)`, so the new billing must not reuse the old version string.

## `engines.node` floor raised to `>=24.15.0`, `engines.npm` now required (2026-09-04)

`package.json` declared `"node": ">=22.0.0"`, but the committed `package-lock.json`
had been written by npm 11 (bundled with Node 24) and stopped being installable by
npm 10 (bundled with Node 22, the still-declared floor) as soon as
`@semantic-release/git` picked up a `@commitlint/read` requirement that npm 10
resolves as two nested duplicates and npm 11 hoists away. `npm ci` on a clean clone
under any declared-supported Node 22.x now failed with a confusing
`Missing: conventional-commits-filter@6.0.1 from lock file` error instead of an
engines mismatch — see [#4053](https://github.com/pierreb-devkit/Node/issues/4053).

Two direct devDependencies (`@semantic-release/git@11`, `@semantic-release/changelog@7`)
declare `engines.node: "^22.22.2 || >=24.15"`, which is what fixes the new floor at
`24.15.0` rather than `24.0.0` — every Node 24.x release bundles an npm 11.x, but only
`>=24.15` satisfies these two packages' own engines check under `engine-strict`.

**Action required:**

- Node 22 and Node 23 are no longer supported. Upgrade the runtime to **Node
  `>=24.15.0`** before running `npm ci`/`npm install` against this stack.
- npm must be **`>=11.0.0`** (bundled by any Node 24.15+ install) — npm 10 is
  rejected by `engine-strict=true` in `.npmrc` before it touches the dependency
  tree, with an `EBADENGINE` error naming the required vs. actual versions.
- If you use `nvm`, `.nvmrc` (`24`) picks the right major automatically; CI
  (`actions/setup-node`) reads the same file via `node-version-file`.

## js-yaml upgraded to v5 — no default export, and `load()` now uses CORE_SCHEMA (2026-08-31)

`js-yaml` moves from `^4.3.2` to `^5`. Three things change for downstream projects.
All behaviours below were checked by executing `js-yaml@5.4.1`, not read from its docs.

**1. There is no ESM default export any more.** `import YAML from 'js-yaml'` throws
`SyntaxError: The requested module 'js-yaml' does not provide an export named 'default'`
at module-load time — which breaks application boot, not just tests. The stack's own
call sites now use a namespace import (`import * as YAML from 'js-yaml'`), which keeps
`YAML.load(...)` call sites unchanged.

**2. `load()` defaults to `CORE_SCHEMA` (YAML 1.2) instead of the old YAML 1.1 default.**
Merge keys, implicit timestamps, `!!binary`, `!!omap`, `!!pairs` and `!!set` are no longer
in the default schema. Two of these fail quietly, so read carefully:

| Input | v4 default | v5 `CORE_SCHEMA` |
|---|---|---|
| `<<: *anchor` | merged into the mapping | **silently kept as a literal `"<<"` key** — no error |
| `d: 2024-01-01` | `Date` object | string `"2024-01-01"` |
| `!!set`, `!!binary`, `!!omap`, `!!pairs` | loaded | throws `unknown … tag` |

The merge-key row is the dangerous one: nothing fails, you just get a spec with a `<<`
key in it. Grep for it; do not expect CI or boot to catch it.

**3. `load()` throws on a document with no content.** Empty, whitespace-only,
**comment-only** and BOM-only input all raise `expected a document, but the input is
empty`, where v4 returned `undefined`. A file containing only `---` still returns `null`.

**Action required:**

- Grep your project for `from 'js-yaml'` and switch any default import to
  `import * as yaml from 'js-yaml'` (or named: `import { load } from 'js-yaml'`).
- Grep your own OpenAPI/config YAML for `<<:`, `!!` tags and unquoted `YYYY-MM-DD`
  values, and fix each per the table above.
- Check every globbed spec/config directory for files that are empty or contain only
  comments. This is the one change that is a hard crash rather than a value change.
- If any YAML file you load can legitimately be content-free, do not pre-test the string
  (`raw.trim()` is truthy for a comment-only file, so it does not cover this). Let `load()`
  run and discriminate on the error, which keeps real parse errors propagating:

  ```js
  let doc = null;
  try {
    doc = load(raw);
  } catch (err) {
    if (err?.reason !== 'expected a document, but the input is empty') throw err;
  }
  ```

**On `YAML11_SCHEMA` — it is not a drop-in for v4.** `DEFAULT_SCHEMA` was removed; the
nearest analogue is `YAML11_SCHEMA`, but passing it is a last resort, not an equivalence.
It restores merge keys and the `!!` tags, and also brings back YAML 1.1 scalar rules that
v4's default did **not** apply:

| Input | v4 default | v5 `YAML11_SCHEMA` |
|---|---|---|
| `v: 12:30` | `"12:30"` | `750` (sexagesimal) |
| `old: 014` | `14` | `12` (legacy octal) |
| `o: 0o14` | `12` | `"0o14"` (string) |
| `y: 2` | key `"y"` | key `true` — and a document with both `y:` and `yes:` now throws `duplicated mapping key` |

`!!set` under `YAML11_SCHEMA` also yields a native `Set`, which serialises to `{}` through
`res.json` — worth knowing if a loaded document is served as JSON.

The stack's own specs use none of the dropped YAML 1.1 features, so no stack-side parsing
behaviour changed. `lib/services/express.js` handles the content-free case with the
snippet above, so an empty or comment-only OpenAPI spec stays a skipped-with-warning file
rather than a boot failure.

---

## Unmatched routes return the same content-negotiated 404 on every HTTP verb (2026-08-03, closes gap from #3975)

An earlier change (#3975) replaced the implicit 200 previously returned for any unmatched **GET** with a content-negotiated 404 (JSON `{ error: 'not_found' }` for API paths/JSON-accepting clients, minimal HTML otherwise) — but the catch-all was registered with `app.get` only. Unmatched POST/PUT/PATCH/DELETE were unaffected by that change and already 404'd via Express's own default finalhandler, just as unstructured HTML (`Cannot POST /...`) rather than the negotiated shape. The catch-all is now registered with `app.all`, so every unmatched verb gets the same negotiated 404 body/content-type as GET. `OPTIONS` is unaffected: the `cors` middleware answers preflight requests before this route is ever reached.

**Action required:** this only changes the response *shape* for non-GET verbs (still a 404, now content-negotiated); the status-code flip from implicit 200 to 404 only ever applied to GET, and only ever needed action there (per #3975: any readiness/health check must target a real, declared route, e.g. `GET /api/health`, not an undeclared path). If any tooling parses the *body* of a 404 on a non-GET verb expecting HTML, it now gets the negotiated JSON/HTML shape instead.

---

## Migration runner: claim-with-status — interrupted runs resume instead of being skipped forever (2026-07-28)

Fixes a data-integrity gap in `lib/services/migrations.js`: the runner previously claimed a migration as executed (an insert into the `migrations` collection) BEFORE calling its `up()`. A hard process kill mid-`up()` (OOM, SIGKILL, pod eviction) left that claim in place with no completion signal — on the next boot the migration was treated as already done and permanently skipped, even though `up()` never finished (found reviewing #3990's backfill: an interrupted `updateMany` could strand a subset of documents; the runner semantics were the generic root cause).

### ⚠️ New house rule: migrations MUST be idempotent

Every migration's `up()` MUST be safe to re-run from scratch — this was already the de facto style in this repo (every existing migration backfills/creates conditionally, e.g. skip-if-already-set, skip-if-index-already-exact-spec), but it is now a **hard requirement**, not a convention: the boot-time stale-claim resume below re-runs a migration whenever a `'running'` claim is found stuck past the grace window, with no way to know how far the interrupted run got. A non-idempotent `up()` would corrupt data on resume.

### What changed (this repo)

- **`modules/core/models/migration.model.mongoose.js`** — the Migration schema gains `status: 'running' | 'done'` (no default), `startedAt`, `finishedAt`, and forensic context `pid` / `host` (captured at claim time).
- **`modules/core/repositories/migration.repository.js`** — new `claim(name, {pid, host})` (inserts `status:'running'`), `markDone(name)` (atomic `$set: {status:'done', finishedAt}`), `listRunning()`, `findByName(name)`. `listExecuted()` now projects `status` too. `create(name)` (used by `recordMigration`) is unchanged — it never sets `status`, which is correct: see back-compat below.
- **`lib/services/migrations.js`**:
  - `claimMigration` now calls `repository.claim(...)` instead of a bare insert — the claim record is `status:'running'` from the moment it's written.
  - On `up()` success, `runMigration` calls the new `markMigrationDone(name)` to atomically flip the claim to `status:'done'`. **The thrown-error path is unchanged** — `up()` throwing still unclaims (deletes) the record so the next boot retries, exactly as before.
  - **New `resolveStaleClaims(cfg)`**, called by `run()` BEFORE the files/executed comparison. Scans every `status:'running'` claim:
    - **Age < `config.migrations.staleRunningGraceMs`** (default **10 minutes**): presumed a genuinely concurrent runner (another instance mid-deploy) — WAITS, polling the live record every ~1s until it flips to `'done'` or disappears (unclaimed elsewhere on failure). The unique claim index already serializes any brand-new claim against this one; this wait only covers an already-existing claim.
    - **Age ≥ grace window**: presumed crash residue from a hard kill. Logs a loud `WARN` naming the migration, deletes the stale claim, and lets the normal claim/run loop in `run()` re-claim and re-execute it — safe because of the idempotence requirement above.
  - **New config knob** `config.migrations.staleRunningGraceMs` (`config/defaults/development.config.js`, default `10 * 60 * 1000`).
  - `getExecutedMigrations()` now filters `listExecuted()` by status: only `status:'done'` OR **no `status` field at all** count as "already done" and are skipped. `status:'running'` is never treated as done — it is exclusively `resolveStaleClaims`'s concern.

### Back-compat (critical — read before deploying)

An existing claim record predating this change has **no `status` field**. It is **always** treated as `'done'` — it completed under the old semantics (a bare insert WAS the completion signal), and there is no way to distinguish it from a genuinely-finished migration after the fact. This is explicit and unconditional in `getExecutedMigrations()`: `status == null || status === 'done'`. Getting this wrong in either direction is bad — reinterpreting a legacy record as anything else would re-run migration history on every already-deployed database.

### Action required for downstream projects (`/update-stack`)

1. All changes are devkit-owned stack files → arrive via `/update-stack` (`--theirs`). No data migration — the new `status`/`startedAt`/`finishedAt`/`pid`/`host` fields are additive; existing `migrations` collection rows are untouched (and correctly treated as done, see back-compat above).
2. **No action needed for the default 10-minute grace window** unless a project has a migration whose `up()` is expected to legitimately run longer than that under normal (non-crashed) conditions — override `config.migrations.staleRunningGraceMs` in `config/defaults/{project}.config.js` if so.
3. **Confirm every project-owned migration (`modules/{name}/migrations/*.js` outside the stack) is idempotent** — re-runnable after a partial application. This was already best practice; it is now enforced by the resume behavior above.
4. No env var changes, no breaking API/contract change.

---

## Billing usage weekKey-index partial-filter fix (2026-07-28)

Fixes a silent write-loss bug: the meter-mode `(organizationId, weekKey)` unique index on `billingusages` declared `sparse: true` on a COMPOUND index. MongoDB's sparse-exclusion rule for a compound index only skips a document when it is missing **ALL** indexed fields — since `organizationId` is always present (on legacy AND meter-mode documents alike), sparse never excluded anything: every legacy (weekKey-less) document was indexed too, with `weekKey` treated as `null`. A second legacy document for the **same organization** — regardless of month — then collided on `{organizationId, weekKey: null}` and was rejected as a duplicate key; `BillingUsageRepository.increment`'s duplicate-key retry filter (`{organizationId, month}`) matched nothing for the new month, so the write silently resolved to `null` with **no error surfaced**. Net effect: under `meterMode: false` (the default), a downstream consumer's legacy usage counters could only ever be recorded for the **first** month an organization was active — every subsequent month's write was lost.

### What changed (this repo)

- **`modules/billing/models/billing.usage.model.mongoose.js`** — the `(organizationId, weekKey)` index now declares `partialFilterExpression: { weekKey: { $exists: true } }` instead of `sparse: true`, and an **explicit distinct name** `organizationId_1_weekKey_1_partial` (was the default `organizationId_1_weekKey_1`). The distinct name is required, not cosmetic: the old `sparse: true` spec is valid MongoDB syntax and is already LIVE on every deployed database (unlike #3990's invalid spec, which never built anywhere) — reusing the same default name would make autoIndex (which now runs BEFORE migrations and surfaces build failures loudly, #3990) reject with `IndexOptionsConflict` on every boot until an operator manually dropped the old index, a self-inflicted boot-crash loop. The distinct name lets the new index build ALONGSIDE the still-live old one with no conflict (mirrors `modules/users/migrations/20260610120000-users-email-ci-unique-index.js`'s coexistence technique).
- **New migration `modules/billing/migrations/20260728120000-fix-usage-weekkey-index-partial.js`** — the authoritative creator (new index) + old-index dropper on already-deployed databases: **(a)** duplicate pre-check on the meter shape (`weekKey` present, grouped by `organizationId`+`weekKey`, count>1), abort loud on any pre-existing duplicate; **(b)** create the new partial index first (idempotent — skipped if already exact-spec), so there is never a window without a uniqueness guard on meter-mode documents; **(c)** drop the old sparse index (and any other divergent same-key index). Skip-window fast path when the new index is already exact-spec and the old one is already gone (steady-state no-op). A duplicate-key error on the final `createIndex` call (a concurrent race landing a duplicate between the pre-check and the create) is caught and converted into the same actionable abort as the pre-check, never a bare driver error. Idempotent on re-run.
- **`modules/billing/services/billing.usage.service.js`** — `increment()` now logs `logger.error` with full context (`organizationId`, `month`, `key`, `amount`) whenever the repository's duplicate-key retry matches nothing (an anomaly that should not occur post-fix, but is no longer silently invisible if it ever does — silent-catch convention: a swallowed write failure must never be invisible). Does not throw — no caller (in this repo or any downstream consumer, since `increment` is public API) ever treated a non-null return as guaranteed, and throwing would be a breaking behavior change for a generic stack module.

### Pre-deploy duplicate-data audit (downstreams using meter-mode billing usage)

Run this against your production `billingusages` collection **before** deploying this change. Any result means the migration will abort boot until you remediate (delete/merge the offending rows) — better to catch it ahead of time:

```js
db.billingusages.aggregate([
  { $match: { weekKey: { $exists: true } } },
  { $group: { _id: { organizationId: '$organizationId', weekKey: '$weekKey' }, count: { $sum: 1 }, ids: { $push: '$_id' } } },
  { $match: { count: { $gt: 1 } } },
]);
```

In practice this should always return empty — the old `sparse: true` index already enforced uniqueness correctly for documents that DO have `weekKey` set (sparse behaves as intended when the field is present); this audit is a defensive pre-check, not a known-affected case. Downstreams running exclusively in legacy (non-meter) mode will also always get an empty result (no document ever has `weekKey` set).

### Action required for downstream projects (`/update-stack`)

1. All changes are devkit-owned stack files → arrive via `/update-stack` (`--theirs`).
2. Run the duplicate-data audit above against prod before deploying — expected empty, but confirm.
3. No manual index action needed: the migration creates the new index and drops the old one automatically at boot, with no window where meter-mode documents lack a uniqueness guard.
4. If your downstream project runs `meterMode: false` (the default) and has been live for more than one month per organization, expect this migration to un-block legacy usage tracking that was previously silently stuck at month one — verify your usage dashboards after deploying.

---

## Boot awaits index builds; billing usage month-index partial-filter fix (2026-07-27)

Fixes a silent index-creation failure: the legacy `(organizationId, month)` unique index on `billingusages` declared `partialFilterExpression: { weekKey: { $exists: false } }`, which MongoDB does not support (only `$eq`, `$exists: true`, `$gt`, `$gte`, `$lt`, `$lte`, `$type`, and top-level `$and` are allowed inside a partial filter). Mongoose autoIndex reported the creation failure on the model's unlistened `'index'` event, so the index **never existed on any deployed database** — the uniqueness guard ran on application code alone (a racy upsert). While fixing it, boot itself was hardened: it no longer treats `mongoose.connect()` resolving as "ready" (autoIndex builds run in the background).

### What changed (this repo)

- **`lib/services/mongoose.js`** — new `awaitIndexBuilds()`, called by `lib/app.js#startMongoose()` right after `connect()` and BEFORE `migrations.run()`. It awaits every registered model's `Model#init()` (mongoose already triggers this once on model compile; this just awaits the in-flight promise) and now SURFACES a rejection instead of it being swallowed on the unlistened `'index'` event — **this applies to every module**, not just billing: any schema that declares an unsupported/invalid index will now fail loudly at boot (or time out — see the config knob below) instead of silently never building.
- **New config knob `db.awaitIndexBuilds`** (`config/defaults/development.config.js`, inherited by all envs) — bounds the wait so a big-collection index build can't stall readiness stack-wide on a rolling deploy: default `{ timeoutMs: 60000 }`. On timeout, boot **continues** in a degraded (pre-fix) state — the build keeps going in the background and a loud warning names the still-building model(s); an eventual build failure is still logged after the fact. Set to `false` to skip the wait entirely (restores the pre-#3990 fire-and-forget behavior).
- **`modules/billing/models/billing.usage.model.mongoose.js`** — the index now filters on a new `legacyPeriod: Boolean` discriminator (`partialFilterExpression: { legacyPeriod: { $exists: true } }`) instead of the unsupported `weekKey` negative check. `legacyPeriod` is set only by the legacy (non-meter) write path (`BillingUsageRepository.increment`'s `$setOnInsert`) — meter-mode documents never carry it.
- **New migration `modules/billing/migrations/20260727120000-fix-usage-month-index-partial-filter.js`** — the authoritative index creator on already-deployed databases. Ordering is deliberately boot-ordering-safe (boot now awaits index builds BEFORE migrations run, so the partial index above may already be LIVE AND EMPTY by the time this migration executes): **(a)** duplicate pre-check FIRST via a plain query (`weekKey: { $exists: false }`, not an index filter — zero writes), abort loud on any pre-existing duplicate `(organizationId, month)` pair; then, only if the index isn't already the exact target shape with nothing left to backfill (fast-path skip, the steady-state case): **(b)** drop the index if present (boot-built-empty or divergent); **(c)** backfill `legacyPeriod: true` onto legacy documents; **(d)** recreate the index — a duplicate-key error here (a still-serving old instance racing a write into the (b)-(d) window on a rolling deploy) is caught and re-thrown as the same actionable abort as (a), never a bare driver error. Idempotent on re-run.

### Pre-deploy duplicate-data audit (downstreams using legacy/non-meter billing usage)

Run this against your production `billingusages` collection **before** deploying this change. Any result means the migration will abort boot until you remediate (delete/merge the offending rows) — better to catch it ahead of time:

```js
db.billingusages.aggregate([
  { $match: { weekKey: { $exists: false } } },
  { $group: { _id: { organizationId: '$organizationId', month: '$month' }, count: { $sum: 1 }, ids: { $push: '$_id' } } },
  { $match: { count: { $gt: 1 } } },
]);
```

Downstreams running exclusively in meter mode (every `billingusages` document has `weekKey` set) will always get an empty result — this only applies to legacy (non-meter) usage tracking.

### Action required for downstream projects (`/update-stack`)

1. All changes are devkit-owned stack files → arrive via `/update-stack` (`--theirs`).
2. **Run the duplicate-data audit above against prod before deploying.** If it returns any group, resolve the duplicates first — otherwise the migration aborts boot on next deploy (loud error naming the offending doc ids, zero writes performed).
3. No action needed on the `db.awaitIndexBuilds` knob — default (`{ timeoutMs: 60000 }`) is safe for normal collection sizes. Only override it (in `config/defaults/{project}.config.js`) if you have an unusually large collection with a slow index build and want a longer/shorter timeout, or `false` to opt back into fire-and-forget autoIndex.
4. Because index-build failures now surface loudly stack-wide (not just for billing), watch the first post-deploy boot log for any `Index builds still in flight` warning or a boot failure — it means some model's schema declares an index MongoDB rejects, previously silent.
5. Migrations run at boot before `listen()`; the index swap + `legacyPeriod` backfill land automatically once the duplicate-data audit passes.
6. **Rolling deploys only:** the very first successful run of this migration on a given database briefly drops the index while backfilling (old, still-serving instances writing into that window can trip a duplicate-key abort — self-healing, retried on next boot). For a strict no-window guarantee, run this specific deploy during a maintenance window or scale to a single instance first. Every later boot (including every other instance in the same rolling deploy once the database has converged) skips the window entirely.

---

## Config: `docs.excludeModules` — doc-only module exclusion (2026-06-29)

New opt-in `config.docs.excludeModules` (default `[]` → **no behavior change**). It drops a module's `doc/*.yml` (OpenAPI) + `doc/guides/*.md` (guide tree) from the public spec (`/api/spec.json`) and guide tree (`/api/public/docs`), **independent of module runtime activation** — so it works even for **core** modules (`core`/`auth`/`users`/`home`), which `filterByActivation` never filters.

Why: a module's `activated` flag gates both its routes/models **and** its doc contribution, and core modules bypass that filter entirely. So a core module's sample docs/guides were always served, with no opt-out. A project whose own guides reuse the sample slugs (e.g. `welcome`/`quickstart`, shipped by `home`) collided on duplicate slugs and could only fix it by deleting stack files — which conflicts with keeping stack files byte-identical and recurs on every sync.

### What changed (this repo)

- **New config knob** `config.docs.excludeModules: []` (`config/defaults/development.config.js`, in the existing `docs:` block).
- **New helper** `filterByDocExclusion(files, config)` (`lib/helpers/config.js`, next to `filterByActivation`) — drops doc files of listed modules, **no `CORE_MODULES` bypass**; missing/empty/non-array list = no-op.
- **`config/index.js`** — second filter pass applies `filterByDocExclusion` to the `openapi` + `guides` file keys only, after the activation filter. Runtime file keys (routes/models/policies/...) are unaffected.

### Action required for downstream projects (`/update-stack`)

- All changes are devkit-owned stack files → arrive via `/update-stack`. Default `[]`: **no action = no behavior change** (sample guides remain a working tutorial).
- A project that keeps a module runtime-active but does **not** want its sample docs/guides in the public spec/tree (e.g. it ships its own guides under the same slugs) sets it in `config/defaults/{project}.config.js`:

  ```js
  docs: { excludeModules: ['home'] }
  ```

  Non-core demo modules can instead be dropped wholesale via `config.{module}.activated = false` (existing mechanism); `excludeModules` is for modules that must stay active.

---

## Config rename: `swagger` → `openapi` (2026-06-16)

The mis-named `config.swagger` namespace is renamed to `config.openapi`: it gates the OpenAPI JSON spec served at `/api/spec.json`, and there is no Swagger-UI (the Redoc UI was decommissioned earlier). Pure rename, no behavior change.

### What changed (this repo)

- `config.swagger` → `config.openapi` (defaults in `config/defaults/development.config.js` + `production.config.js`).
- `config.swagger.publicInProd` → `config.openapi.public` (the `InProd` suffix is dropped — the flag means "serve the spec publicly"; still secure-by-default `public: false`).
- `config.files.swagger` glob key → `config.files.openapi` (`lib/helpers/config.js` + the `fileKeys` filter list in `config/index.js`).
- The gate in `lib/services/express.js` (`initApiSpec`) reads the new keys; internal log prefixes `[swagger]` → `[openapi]`.

### Action required for downstream projects (`/update-stack`)

- Rename the `swagger` block to `openapi` in `config/defaults/{project}.config.js` and rename `publicInProd` → `public` if set. No other action — the glob key + gate are devkit-owned stack files that arrive via `/update-stack`.

---

## Referral grant — config-gated `invitation.accepted` listener in billing (2026-06-12)

Standard referral reward (#3842, the real tracker behind the old in-code `TODO(#5)` refs). The `invitation.accepted` no-op seam in `billing.init.js` is now the **config-gated grant listener**: on every accepted invite it idempotently credits meter units to the **referrer**'s and **referee**'s organizations on the `BillingExtraBalance` ledger (`kind:'topup'`, `source:'referral'`, keys `referral:<invitationId>:referrer|referee`, expiry like pack credits).

### What changed (this repo)

- **New config knob** (`modules/billing/config/billing.development.config.js`) — stack default **OFF**, zero behavior change for existing deployments:

  ```js
  billing: { referral: { enabled: false, referrerUnits: 0, refereeUnits: 0, expiryDays: 365 } }
  ```

- **`billing.init.js`** — the P8a no-op listener is replaced by the grant impl (async, self-guarded: a grant failure is logged, never escapes as an unhandledRejection). Skips the referrer grant when `invitedBy` is null or `invitedBy === acceptedUserId` (cheap self-referral floor; the full guard is #3833).
- **New service** `modules/billing/services/billing.referral.service.js` — maps user-scoped referral actors onto the org-scoped ledger (actor's `currentOrganization`, active-membership fallback; an actor without an org yet — e.g. mailer-configured signups before email verification — is left to the cron).
- **`creditGrant`** (`billing.extraBalance.repository.js`) now accepts `{ refId, expiresAt }` options (explicit idempotency key + expiry); backward compatible — signup grant unchanged. `source` enums (Mongoose + Zod) gain `'referral'`. New `findExistingRefIds` helper.
- **New reconcile cron** `modules/billing/crons/billing.referralReconcile.js` (house cron pattern: jitter + distributed lock `billing.referralReconcile` 10 min TTL; gates on `billing.referral.enabled`, NOT `meterMode`): scans ALL `invitations { status:'accepted' }` vs the grant ledger keys and back-fills misses idempotently. The listener is latency; the cron is truth.
- **New index** `invitations.invitedBy` (schema-declared, built by Mongoose autoIndex at boot) — the reconcile + future referral lists query it.

### Action required for downstream projects (`/update-project`)

1. All changes are devkit-owned stack files → arrive via `/update-stack` (`--theirs`). Default OFF: **no action = no behavior change**.
2. **To enable referral rewards**, flip the knob in `config/defaults/{project}.config.js` (NEVER edit `billing.init.js`):

   ```js
   billing: { referral: { enabled: true, referrerUnits: 1000, refereeUnits: 500 } } // example values
   ```

   ⚠️ Merging is safe everywhere (default OFF); do NOT enable until pierreb-devkit/Node#3833 lands — only the cheap self-referral floor ships here.
3. When enabling, add a k8s CronJob manifest for `billing.referralReconcile.js` in the infra repo (mirror the existing billing cron manifests; recommended daily `0 4 * * *`). Also confirm `billing.extrasExpiration.js` runs — referral credits expire through the same sweep. Note: the first reconcile run retro-grants every previously accepted invitation — if unwanted, pre-seed the `referral:<id>:*` ledger keys before enabling.
4. The `invitations.invitedBy` index is created automatically at boot (autoIndex, small collection — no manual migration needed).

---

## org.addMember + membership consent split (2026-06-10)

Phase 5a of the invitations↔org decouple epic (#3813). Replaces the deleted org email-invite with a **consent-safe add-member flow**: an owner/admin adds an *existing* user, creating a **PENDING `owner_add`** membership that the **invited user** must accept — the owner can NEVER approve it (consent invariant).

### What changed (this repo)

- **Membership model** (`organizations.membership.model.mongoose.js`) — new `source` enum field `{ 'join_request', 'owner_add' }` **with NO default** + a `pre('validate')` hook that throws if a PENDING row has no `source` (a forgotten source must fail loudly, never silently become an owner-approvable join request). New optional `addedBy` (ObjectId, audit-only).
- **Constants** — new `PENDING_SOURCES = { JOIN_REQUEST:'join_request', OWNER_ADD:'owner_add' }`.
- **Service** (`organizations.membership.service.js`) — `addMember(orgId, userId, role, addedBy)` creates a PENDING owner_add (status set EXPLICITLY — the schema defaults status to `'active'`); rejects if ANY membership already exists for (user, org); last-owner-safe. `acceptMembership(id, userId)` flips PENDING→ACTIVE **only** for a `source:'owner_add'` membership whose `userId` is the caller (sets `currentOrganization` if unset). `createJoinRequest`'s single-pending-global rule is now **source-scoped to join_request** (a pending owner_add no longer blocks a join request, and vice-versa). New `listPendingOwnerAddsByUser`.
- **Approval surface scoped to join_request** — `listPending`, `listPendingByUser`, and the `requestByID` approve/reject gate now match `source:'join_request'` (with an E17 `source $exists:false` legacy fallback) so an owner_add is **invisible** to the owner-approval surface. The auth-payload `pendingRequests` is unchanged in shape — still the user's own join requests.
- **Routes** — `POST /api/organizations/:organizationId/members` (owner/admin; CASL `create Membership`) adds a member; `GET /api/organizations/:organizationId/members/search?email=` (owner/admin) looks up a user by **exact email** (GDPR: no fuzzy directory enumeration); `GET /api/membership-requests/mine/pending` lists the user's pending owner_add invitations; `PUT /api/membership-requests/:membershipId/accept` lets the **invited user** accept (auth-only; consent gate in the service, no org-CASL).
- **Migration** `modules/organizations/migrations/20260610140000-backfill-membership-source.js`: sets `source:'join_request'` on all existing PENDING memberships (they were all join requests pre-change). Idempotent (filter requires `source` absent). Raw collection driver (house style).

### Action required for downstream projects (`/update-project`)

1. Module/model/migration changes are devkit-owned → arrive via `/update-stack` (`--theirs`).
2. **Migration ORDERING (E17 — critical):** the backfill `20260610140000` MUST run BEFORE the source-filtering code deploys, so no pre-existing join request is hidden from the approval list. The migration runs at boot before `listen()`; downstream rollouts must sequence it before the code deploy. The service/controller carry a temporary `source $exists:false` fallback so legacy rows stay visible even if the code lands first; that fallback is removed in a follow-up once every environment's backfill is confirmed.
3. No platform-invitation (`sign.cap` / `?inviteToken=`) behavior changes. Vue add-member UI + pending-invitation list land in Vue #4281.

---

## Remove organization email-invite feature (2026-06-10)

Phase 4 of the invitations↔org decouple epic (#3812). The organization's **own** email-invite flow is **deleted** — distinct from the platform `invitations` module (single-use signup-token gate), which is unchanged. This is the owner-invites-an-email-to-join-their-org flow that lived on the membership doc as `status:'invited'` + `inviteToken` / `invitedEmail` / `inviteExpiresAt`. The 2-step "invite to platform, then add the resulting user as a member" flow replaces it (`org.addMember` lands in a later phase / #3813).

### What changed (this repo)

- **Routes removed** (now 404): `POST /api/organizations/:organizationId/invites`, `GET /api/invites/:token`, `POST /api/invites/:token/accept`. Org **join-requests** (`/requests`, `/requests/:id/approve`, `/requests/:id/reject`, `/membership-requests/mine`) and member CRUD are **unchanged**.
- **Service/controller** (`organizations.membership.service.js`, `organizations.membershipRequest.{controller,routes}.js`) — `invite` / `acceptInvite` / `getInvite` deleted.
- **Membership model** (`organizations.membership.model.mongoose.js`) — dropped the `inviteToken` / `invitedEmail` / `inviteExpiresAt` fields, removed `'invited'` (and the never-written `'rejected'`) from the `status` enum, and removed the sparse `inviteToken_1` index. The partial-unique `(userId, organizationId)`, the `organizationId`, and the `(organizationId, status)` indexes are kept.
- **Constants** — `MEMBERSHIP_STATUSES` now `{ ACTIVE, PENDING }` (`INVITED` and the dead `REJECTED` removed; `rejectRequest` hard-deletes the doc, so `rejected` was never written).
- **Template** `config/templates/org-invite.html` deleted.
- **Migration** `modules/organizations/migrations/20260610130000-drop-org-invited-memberships.js`: deletes leftover `status:'invited'` memberships (often `userId:null` orphans), unsets the removed invite fields on any survivor, and drops the `inviteToken_1` index (idempotent; absent index swallowed).

### Action required for downstream projects (`/update-project`)

1. The module/model/migration changes are devkit-owned → arrive via `/update-stack` (`--theirs`).
2. The migration runs at boot before `listen()` and removes any leftover org `invited` memberships + drops the index automatically. (downstream deployments may carry a few such legacy rows — removed automatically.)
3. No platform-invitation (`sign.cap` / `?inviteToken=` signup gate) behavior changes. Any downstream UI calling the removed `/invites` org routes must migrate to the add-member flow (#3813 / Vue #4280).

---

## Invitations hardening: case-insensitive unique email index + two-phase invite claim (2026-06-10)

Phase 3 of the invitations↔org decouple epic (#3811). Two downstream-relevant changes.

### What changed (this repo)

- **`users.email` is now lowercased + case-insensitively unique.** Inline `unique:true` removed; `lowercase:true` added; an explicit collation index `{ email:1 }, { unique:true, name:'email_ci_unique', collation:{ locale:'en', strength:2 } }` declared on the schema. Email inputs normalized to lowercase in `findByEmail` / get-by-email / `linkProviderByEmail` / `remove`. New migration **`modules/users/migrations/20260610120000-users-email-ci-unique-index.js`**: pre-checks for case-variant duplicate emails and **ABORTS boot if any exist** (no auto-merge), then creates the collation index FIRST and drops the legacy `email_1` (never a window without a unique index). `lib/helpers/errors.js` `getUniqueMessage` now derives the field from `err.keyPattern` (index-name-agnostic) so the collation index still yields a friendly "Email already exists." message.
- **Invitation `consumingAt` two-phase claim** (new optional field on the `invitations` collection): the signup gate now atomically claims an invite before user creation and finalizes/releases after, with a lazy stale-claim sweep (15 min, no scheduler). Pure additive schema change — no data migration needed.

### Action required for downstream projects (`/update-project`)

1. The model/repository/migration changes are devkit-owned → arrive via `/update-stack` (`--theirs`).
2. **🔴 Before the first boot that carries the new schema, pre-check prod for case-variant duplicate emails** (`db.users.aggregate([{$group:{_id:{$toLower:'$email'},n:{$sum:1}}},{$match:{n:{$gt:1}}}])`). If any exist, resolve them BEFORE deploy — otherwise the migration aborts boot. Mixed-case **singles** need no action: the migration now lowercases them in place (post-dup-check, pre-index) so binary lookups keep finding those accounts. (each downstream runs this pre-check before its own rollout.)
3. Migrations run at boot before `listen()`; the index swap + the `consumingAt` field land automatically once the dupe pre-check passes.
4. No client/contract change; existing 200/422 signup assertions pass unchanged.

---

## @casl/ability v6 → v7 (2026-05-22)

`@casl/ability` upgraded from `^6.8.1` to `^7.0.0`.

### What changed (this repo)

- **`lib/middlewares/policy.js`** — v7 renames `PureAbility` to `Ability` and **drops its default conditions matcher**, so the `Ability` export no longer does MongoDB-style condition matching out of the box (`createMongoAbility` is the replacement for the old behavior). `defineAbilityFor()` now builds via `createMongoAbility`:

  ```js
  // before (v6)
  const { AbilityBuilder, Ability } = await import('@casl/ability');
  const { can, cannot, build } = new AbilityBuilder(Ability);
  // after (v7)
  const { AbilityBuilder, createMongoAbility } = await import('@casl/ability');
  const { can, cannot, build } = new AbilityBuilder(createMongoAbility);
  ```

  Without this, conditions like `can('manage', 'Organization', { _id })` stop matching → authorization silently denies → endpoints return 403/422.
- **JSDoc type refs** `import('@casl/ability').Ability` → `MongoAbility` (`lib/middlewares/policy.js`, `lib/helpers/abilities.js`).
- **`package.json`** — `@casl/ability` `^6.8.1` → `^7.0.0`.

### Downstream action required

The `policy.js` fix is a devkit-owned file → it arrives via `/update-stack` (`--theirs`). The **dependency bump does not auto-propagate** (`package.json` is `--ours`):

1. Bump `@casl/ability` to `^7.0.0` in `package.json` and reinstall.
2. After `/update-stack`, verify `lib/middlewares/policy.js` (~line 95) reads `new AbilityBuilder(createMongoAbility)`.
3. **Module policy files need no change** — they use `can`/`cannot` closures, never the `Ability` class.
4. The serialized rules format is **unchanged** (`createMongoAbility` keeps the MongoQuery rule shape), so Node→client rule packing stays compatible.
5. Run unit + integration + e2e to confirm authorization paths still pass.

---

## Sentry removed — PostHog Error Tracking is now sole source (2026-05-10)

The `@sentry/node` integration shipped in 2026-03-26 (still documented below as **PostHog Analytics (2026-03-26)** + the now-removed Sentry monitoring section) is dropped. Error capture moves entirely to PostHog Error Tracking via `posthog.capture('$exception', ...)`.

### What changed

- **Deleted** : `lib/services/sentry.js` + its unit tests + the `@sentry/node` dependency.
- **`lib/services/errorTracker.js`** simplified to PostHog-only path. The `captureExceptionPostHogOnly` fan-out helper is removed (collapsed into `captureException` since there is no longer a double-reporting risk from a parallel Sentry Express handler).
- **`lib/app.js`** — Sentry init/shutdown calls removed from bootstrap and shutdown paths.
- **`config/defaults/{development,production,test}.config.js`** — `sentry: { ... }` blocks deleted.
- **`config/defaults/development.config.js` + `production.config.js`** — `posthog.errorTracking` default flipped from `false` → `true`. Error capture is now enabled by default whenever `posthog.apiKey` is set.
- **`modules/home/services/home.service.js`** `getReadinessStatus()` — the `monitoring` row (Sentry presence) is replaced by an `errorTracking` row that gates on `posthog.apiKey && posthog.errorTracking === true`.
- **NEW `lib/middlewares/posthog-context.middleware.js`** — parses the `User-Agent` header, attaches `req.posthogContext = { source: 'cli'|'web', cli_version? }` for CLI-source attribution. Wired in `lib/services/express.js` after CORS / before routes.
- **`lib/services/analytics.js`** `capture()` accepts an optional `req` param. When provided, `req.posthogContext` is merged into event defaults so that CLI-originated requests carry `source` + `cli_version` automatically. Backward-compatible: callers that omit `req` see no behaviour change.

### Action required for downstream projects (`/update-project`)

1. **Drop env vars** `SENTRY_DSN` + any `SENTRY_*` references from `.env`, K8s manifests (`clusters/*/apps/*-node.yaml`), `.env.example`, deploy scripts, and CI secrets — they are no longer read.
2. **Drop `@sentry/*` deps** from project `package.json` if pinned downstream. Run `npm install` to regen lockfile.
3. **Remove project `config/defaults/*.config.js` overrides** of the `sentry: { ... }` block — they were either referencing the now-removed config path (no-op merge) or overriding fields that no longer exist.
4. **Confirm `posthog.errorTracking`** : if downstream config explicitly sets `posthog.errorTracking: false` to suppress capture, that override still wins via deepmerge. To opt into error tracking, set it to `true` (or rely on the new default if you remove the override).
5. **Optional — wire `req` into existing `capture()` callers** : if you want CLI-source attribution on existing events, change `capture({ distinctId, event, properties })` → `capture({ distinctId, event, properties, req })`. Without this opt-in, events still capture correctly but lack the `source`/`cli_version` properties.

### Why

Cf `infra/docs/superpowers/plans/2026-05-10-posthog-observability-followups.md` (decision matrix). PostHog Error Tracking is GA, free tier covers 100k exceptions/mo, and the single-tracker setup eliminates dual-config drift + cross-tool funnel friction.

---

## Test DB isolation: per-pid Mongo database default + globalTeardown (2026-04-24)

Default test database is now `mongodb://127.0.0.1:27017/NodeTest_${process.pid}` instead of the shared `NodeTest`. Concurrent jest invocations (e.g. multiple agent worktrees running `npm run test:coverage` in parallel) get isolated databases, eliminating the 401 / 404 / 422 / `MongoPoolClosedError` flake patterns seen in parallel runs.

### What changed

- `config/defaults/test.config.js` — `db.uri` is now computed at module load with `process.pid` suffix.
- `scripts/jest.globalTeardown.js` — new file; drops the resolved per-pid DB after the suite finishes so local Mongo doesn't accumulate orphan `NodeTest_<pid>` databases. Reuses the same NODE_ENV + `/test/i` guards as `globalSetup`.
- `jest.config.js` — registers the new `globalTeardown`.
- New regression tests: `scripts/tests/jest.globalTeardown.unit.tests.js` and `scripts/tests/testConfig.perPid.unit.tests.js`.

### Why `NodeTest_` (not just `Test_<pid>`)

The `NodeTest_` prefix preserves the `/test/i` DB-name guard in `scripts/jest.globalSetup.js` (#3476) — the guard refuses to drop any DB whose name does not contain `test`. Keeping the literal substring keeps the belt-and-suspenders intact.

### CI is unaffected

CI workflows (`.github/workflows/CI.yml` and downstream copies) set `DEVKIT_NODE_db_uri` explicitly, which lands in Layer 4 of `config/index.js` and overrides this default. Per-pid never applies on CI runs.

### Action for downstream

1. `/update-stack` pulls the change.
2. No env var changes required — your CI workflow's `DEVKIT_NODE_db_uri` keeps working.
3. If a downstream README / docs / make target references the literal `NodeTest` DB name (e.g. a manual `mongo NodeTest --eval ...` command), update it to point at the new default or invoke `mongosh` against the resolved URI from `config.db.uri`.
4. No Mongo data migration — test DBs are dropped on every run by design.

### Non-breaking

- CI is unchanged (env var override wins, see above).
- All test scripts (`npm run test`, `test:integration`, `test:coverage`, etc.) keep working with no flag changes.
- `docker-compose.test.yml` still ships an explicit `DEVKIT_NODE_db_uri` override (`mongodb://mongo:27017/NodeTest`) so containerised runs stay deterministic.

### Downstream propagation note (#3518)

When this lands in your project via `/update-stack`, the new `parallel-smoke` CI job ships a default `SMOKE_TEST_PATTERN` of `organizations.integration|tasks.integration` — which only matches in the upstream Devkit. **You MUST override `SMOKE_TEST_PATTERN`** in your CI `parallel-smoke` job (set it under the job's `env:` in `.github/workflows/CI.yml`) to match your project's integration test paths.

Each downstream Node project that consumes this stack must set the override:

| Project | Suggested `SMOKE_TEST_PATTERN` |
|---|---|
| `<project>_node` | project-specific integration globs (e.g. `foo.integration\|bar.integration`) |

(The exact globs are illustrative — replace with whatever integration files actually exist in your repo. The point is: pick at least two real integration suites so the parallel-smoke job exercises the per-pid DB isolation rather than passing on zero matches.)

Without an override, the smoke would historically have silently passed with 0 tests run, defeating the regression gate. As of #3518 the orchestrator passes `--passWithNoTests=false` to jest, so a 0-match pattern now exits non-zero and fails the smoke loudly — but the actionable fix is still to point the pattern at real integration paths in your repo.

The orchestrator also enforces a global timeout (`SMOKE_GLOBAL_TIMEOUT_MS`, default `2 × SMOKE_TIMEOUT_MS + 30s`) on top of the per-child timer, so a child whose `exit` event is dropped (rare ARC edge) no longer hangs the job until the 15-min CI cap.

---

## Auth OAuth redirect: canonical `responses.error` envelope on failure (2026-04-24)

The `GET /api/auth/oauth/:strategy/callback` redirect now carries a JSON-encoded error payload mirroring the canonical `lib/helpers/responses.js` shape, so the Vue client can surface OAuth failures with the same parser it uses for every other API error.

### What changed

- New private helper `oauthErrorRedirect(res, err, fallbackTitle)` in `modules/auth/controllers/auth.controller.js` — builds the redirect URL and stamps a canonical error envelope into the `error` query param (`URLSearchParams` ensures proper encoding).
- Both failure branches of `oauthCallback` (passport error, `!user`) now delegate to the helper instead of hand-rolling query strings with hardcoded titles.
- The `message` query now reflects the real `AppError.message` (e.g. `Signup error`) instead of the hardcoded `Unprocessable Entity` / `Could not define user in oAuth`.
- `logger.error(...)` calls are preserved — observability unchanged.

### Contract

Redirect URL is `${getBaseUrl()}/token?message=<title>&error=<json>` where `<json>` is a stringified envelope:

```json
{
  "type": "error",
  "message": "<err.message || fallbackTitle>",
  "code": 422,
  "status": 422,
  "errorCode": "<err.code || 'OAUTH_ERROR'>",
  "description": "<err.details.message || ''>",
  "details": { "message": "<err.details.message || title>" }
}
```

`code` and `status` are fixed at `422` (Unprocessable Entity) — OAuth callback failures surface via 302 redirect (not a JSON 4xx) so there is no live HTTP status; `422` matches the canonical shape of Zod / AppError validation failures elsewhere in the API.

### Why `details.message` is still shipped

Current downstream `token.view.vue` parsers read `error.details.message` rather than the canonical `error.description` / `error.message`. Shipping the canonical envelope AND the legacy `details.message` field lets Node deploy ahead of Vue without regressing the user-visible error toast during rollout.

Once every downstream Vue deploy has adopted the canonical parser (tracked in Vue issue #4021), the `details` field will be removed from the payload. A follow-up Node PR will ship that cleanup.

### Non-breaking

- Successful OAuth redirect (`${baseUrl}/token` + `TOKEN` cookie) is unchanged.
- The `message` query still exists — only its value changed (from hardcoded constants to the actual error title).
- The `error` query used to be a URL-encoded plain string; it is now URL-encoded JSON. Downstream clients that tried `JSON.parse` on the old payload were already throwing — the fix aligns them with the canonical parser path.

### Action for downstream

1. `/update-stack` pulls the change.
2. No env var changes.
3. No Mongo migration.
4. Vue consumers that currently read `error.details.message` keep working; new consumers should read `error.message` / `error.description` / `error.errorCode` per the canonical envelope.

---

## Organizations: global admin bypass extended to updateRole + `isGlobalAdmin` helper (2026-04-24)

Completes the platform-admin bypass started in #3509, and centralizes the repeated `Array.isArray(req.user?.roles) && req.user.roles.includes('admin')` check into a shared helper.

### What changed

- New helper `lib/helpers/isGlobalAdmin.js` — single source of truth for the global admin check used by moderation guards.
- `modules/organizations/controllers/organizations.membership.controller.js` — `updateRole` now admits global admins who are not members of the target org (required to transfer ownership during moderation). `remove` now uses the shared helper.
- `modules/organizations/controllers/organizations.controller.js` — `remove` now uses the shared helper (no behavior change).

### Why

`updateRole` had exactly the same buggy pattern that `remove` used to have before #3509: `if (!req.membership || req.membership.role !== OWNER)` rejected global admins with `req.membership === undefined` when they were not a member of the target org. The inline comment even said "Belt-and-suspenders: only owners (CASL blocks admins via no 'update Membership')" — the intent never anticipated platform admins. Same class of bug, same fix shape.

While at it, the duplicated `isGlobalAdmin` expression across three call-sites was extracted into a helper. Policies (`organizations.policy.js`, `users.policy.js`, etc.) still inline the check for now — migrating them is out of scope here (wider refactor, different test surface).

### Non-breaking

- No contract changes for regular users / owners / non-global admins.
- New capability: a user with `roles: ['admin']` can `PUT /api/organizations/:orgId/memberships/:memberId` without needing a membership on the target org.
- Belt-and-suspenders guard is preserved: the handler still blocks non-owner, non-admin org roles regardless of CASL.

### Action for downstream

1. `/update-stack` pulls the change.
2. No env var changes.
3. No Mongo migration.

---

## Auth signout endpoint (2026-04-23)

New `POST /api/auth/signout` endpoint that clears the httpOnly `TOKEN` cookie on the client.

### Why

Before: signout was purely client-side — the Vue client dropped its in-memory user state but the httpOnly `TOKEN` cookie remained in the browser. On the next page load the cookie was replayed to `/api/auth/token`, the user was silently re-logged in, and the signout button was effectively a no-op.

Now: the route calls `res.clearCookie('TOKEN', { httpOnly, secure, sameSite })` with options mirroring `tokenCookieOptions`. Browsers only delete cookies whose `secure`/`sameSite`/`path`/`domain` attributes match the original `Set-Cookie`, so the options must match exactly.

### Contract

- `POST /api/auth/signout` → `200 { type: 'success', message: 'Signed out' }`
- `Set-Cookie: TOKEN=; Max-Age=0; HttpOnly; …` (expired cookie — browser discards it)
- No JWT middleware: signout works even if the token is expired, invalid, or missing
- Rate-limited via the standard `authLimiter`

### Non-breaking

Additive endpoint. No existing contract changes. Downstream projects can adopt it at their own pace:

- Vue: call `POST /api/auth/signout` from the signout action, then clear the Vuex/Pinia user state
- No env var changes
- No Mongo migration

### Action for downstream

1. Run `/update-stack` to pull the endpoint.
2. (Vue side, separately) wire the signout action to call `POST /api/auth/signout` before resetting client state.

---

## OAuth account linking + Express 5 callback fix (2026-04-23)

Two related auth fixes that ship together.

### 1. Express 5 GET callback no longer crashes

Enabling Google OAuth on a downstream project used to crash on first signin with `Cannot read properties of undefined (reading 'strategy')`. Root cause: Express 5 leaves `req.body` as `undefined` on GET requests (Express 4 initialized it to `{}`).

- `modules/auth/controllers/auth.controller.js` — `oauthCallback` optional-chains `req.body` access
- Apple OAuth (POST `form_post`) was never affected — no change to behavior

### 2. Account linking by verified email

Before: a local signup at `user@x.com` followed by a Google signin with the same email crashed on Mongo's unique-email index (E11000) — user locked out.

Now: `checkOAuthUserProfile` follows a 4-step lookup:

1. `(provider, providerData[key])` — primary identity (OAuth-first users)
2. `additionalProvidersData[provider][key]` — linked users on subsequent signins
3. `email` match **with provider-verified email** → atomic link (`UserService.linkProviderByEmail`)
4. No match → create new user with `emailVerified` reflecting provider verification

Linking attaches the OAuth `providerData` under `user.additionalProvidersData[provider]` and **does not overwrite `user.provider`** — so password reset (gated on `provider === 'local'`) and local login keep working for linked users.

### Security gates

- Provider + key allowlists (`ALLOWED_PROVIDERS = {google, apple}`, `ALLOWED_PROVIDER_KEYS = {id, sub, email}`) validate the dynamic query path before Mongo.
- `emailVerifiedByProvider: true` required before linking — prevents takeover via a future OIDC provider that returns `email_verified: false` for someone else's address.
- `/token` response sanitizes `accessToken` / `refreshToken` out of `additionalProvidersData` before serialization.

### Action for downstream

1. Run `/update-stack` to pull both fixes in one go.
2. Env vars to set in prod K8s for Google (per project that wants OAuth enabled):
   - `DEVKIT_NODE_oAuth_google_clientID`
   - `DEVKIT_NODE_oAuth_google_clientSecret`
   - `DEVKIT_NODE_oAuth_google_callbackURL` — e.g. `https://api.{project}.{tld}/api/auth/google/callback`
3. Register the callback URL in Google Cloud Console (OAuth 2.0 client, Web type). For Apple: same pattern on `decodedIdToken.email_verified`.
4. `/api/auth/config` returns `oAuth.google: true` once the clientID is set — the Vue signin/signup buttons activate automatically via `serverConfig.oAuth.google`.

### Schema note

`additionalProvidersData` already existed in the Mongoose user schema and is now exposed in the Zod user schema too. No Mongo migration needed — existing users have an empty field.

---

## Analytics: request-aware feature-flag helpers (2026-04-23)

`analytics` service gains two sugar helpers that extract the PostHog `distinctId` from an Express request, so routes no longer need to repeat `req.user?.id ?? req.sessionID ?? 'anonymous'` (and can never forget the anonymous fallback):

```js
import analytics from '../../../lib/services/analytics.js';

// Route handler / middleware
const flag = await analytics.getFeatureFlagForRequest('checkout-v2', req);
if (await analytics.isFeatureEnabledForRequest('billing-portal', req)) { ... }
```

Resolution chain: `req.user?.id` → `req.sessionID` → `'anonymous'`. Defensive fallback: `req == null` also resolves to `'anonymous'`.

### Non-breaking

- The existing `getFeatureFlag(flag, distinctId, options)` / `isFeatureEnabled(flag, distinctId, options)` remain public for cron, worker, and scheduled-job callers that have no `req`.
- Higher-level `FeatureFlagsService` (`analytics.featureFlags.js`) is unchanged.

### Action for downstream

Optional — pull via `/update-stack`. Existing route code keeps working. New routes should prefer the `*ForRequest` variants to avoid the repeated distinctId boilerplate.

---

## Redoc replaces Scalar for /api/docs (2026-04-13)

The `/api/docs` UI is now served by [redoc-express](https://www.npmjs.com/package/redoc-express) instead of `@scalar/express-api-reference`. Redoc renders the same OpenAPI spec (`/api/spec.json`) with a cleaner three-panel layout better suited to a consumer-facing API reference (no try-it-out panel — the API is API-key-gated and meant for programmatic use).

### What changed

- `package.json` — `@scalar/express-api-reference` removed, `redoc-express` added
- `lib/services/express.js` — `initSwagger` mounts `redoc({ title, specUrl: '/api/spec.json', redocOptions: { hideDownloadButton, hideSchemaTitles, expandResponses } })` instead of the Scalar middleware. Spec assembly, guides loader, YAML merge, and `/api/spec.json` handler are unchanged.
- `lib/helpers/guides.js` — comments updated (Scalar → Redoc); behavior unchanged.
- `modules/core/tests/core.integration.tests.js` — `describe('Redoc API reference', …)` rename; assertions (HTML content-type, valid OpenAPI spec) unchanged.

### Action for downstream

1. Run `/update-stack` to pull the change — no project-side YAML, config, or CSP tweaks required.
2. Visual check: hit `/api/docs` and confirm the new Redoc UI renders the merged spec (guides sidebar + endpoint reference).

---

## Rate limiter keys by userId + trust proxy (2026-04-08)

Rate-limit middleware now keys authenticated requests by `user._id` (with `req.ip` fallback) instead of always using IP. Production config enables `trust.proxy: 1` so `req.ip` reflects the real client IP behind a single reverse proxy (Traefik, Nginx).

### What changed

- `lib/middlewares/rateLimiter.js` — default `keyGenerator` uses `req.user._id.toString() || req.ip`; custom profile `keyGenerator` is respected via `??`
- `config/defaults/production.config.js` — adds `trust.proxy: 1` (single hop)

### Action for downstream

1. Run `/update-stack` to pull the change
2. If your production setup has multiple proxy layers, override `trust.proxy` with the correct hop count or subnet in your project config

---

## Tasks stats endpoint requires JWT + org scope (2026-04-08)

`GET /api/tasks/stats` now requires authentication and organization context, consistent with all other task endpoints.

### What changed

- `modules/tasks/routes/tasks.routes.js` — added JWT + `resolveOrganization` + `isAllowed` middleware
- `modules/tasks/controllers/tasks.controller.js` — passes `req.organization` to service, uses try/catch
- `modules/tasks/services/tasks.service.js` — `stats()` accepts organization and filters by `organizationId`
- `modules/tasks/repositories/tasks.repository.js` — `stats()` uses `countDocuments(filter)` instead of `estimatedDocumentCount()`

### Action for downstream
1. Any unauthenticated call to `/api/tasks/stats` will now return `401`
2. Authenticated calls return the count scoped to the user's current organization
3. Run `/update-stack` to pull the change

---

## Remove dead scripts — ci/ssl, crons, db/dump (2026-04-07)

Dead scripts and dev-local data removed from the stack. Downstream projects may have local copies or npm scripts referencing these.

### What was removed

- `scripts/ci/generate-ssl-certs.sh` — HTTPS never active in default configs
- `scripts/crons/purgeUploads.js` — not wired to any cron or npm script
- `scripts/db/mongodump.sh` — dev-local only, not used in CI
- `scripts/db/mongorestore.sh` — dev-local only, not used in CI
- `scripts/db/dump/` — MongoDB fixture data (WaosNodeDev)
- npm scripts removed: `seed:mongodump`, `seed:mongorestore`, `generate:sllCerts` (note: this was a typo of `sslCerts` — remove whichever key your project has)

### Action for downstream

1. Delete any local override of the removed scripts if you copied them
2. Remove from your `package.json` any scripts referencing `seed:mongodump`, `seed:mongorestore`, `generate:sllCerts`
3. If you used `scripts/db/dump/` as dev fixtures, move them outside the repo and add to `.gitignore`
4. Run `/update-stack` to pull the change

---

## Audit route→type map is now config-driven (2026-04-07)

The hardcoded `route→type` map in `audit.middleware.js` has been removed. Each module now declares its own mapping via `audit.routeTypeMap` in its module config.

### Rationale

The previous hardcoded map forced optional modules (tasks, billing) to appear in core audit middleware — a violation of module isolation. Moving the map to config means each module owns its audit-type mapping, reducing coupling and keeping cross-module dependencies explicit. New modules can add their own mapping without modifying core code.

### What changed

- `modules/audit/middlewares/audit.middleware.js` — `deriveTargetType` reads `config.audit.routeTypeMap` instead of a hardcoded object
- `modules/audit/config/audit.development.config.js` — added empty `routeTypeMap: {}` base
- `modules/auth/config/auth.development.config.js` — added `audit.routeTypeMap: { auth: 'User' }`
- `modules/users/config/users.development.config.js` — added `audit.routeTypeMap: { users: 'User' }`
- `modules/billing/config/billing.development.config.js` — added `audit.routeTypeMap: { billing: 'Organization' }`
- `modules/organizations/config/organizations.development.config.js` — added `audit.routeTypeMap: { organizations: 'Organization' }`
- `modules/tasks/config/tasks.development.config.js` — added `audit.routeTypeMap: { tasks: 'Task' }`

### Action for downstream

1. Run `/update-stack` to pull the change
2. If your project has custom modules that need audit-type labelling, add `audit.routeTypeMap` to the module's development config:

```js
// modules/payments/config/payments.development.config.js
const config = {
  audit: {
    routeTypeMap: {
      payments: 'Payment',
    },
  },
  // ... rest of module config
};
export default config;
```

3. If no `routeTypeMap` entry exists for a route segment, the segment is capitalised as a fallback (same behaviour as before for unknown segments)

---

## Remove GDPR data export/deletion routes (2026-04-07)

The stack no longer provides generic GDPR data export and bulk deletion endpoints.
These are downstream product concerns and should be implemented per-project.

### What was removed

- `GET /api/users/data` — export all user data
- `DELETE /api/users/data` — delete user and all associated data
- `GET /api/users/data/mail` — email user data export
- `modules/users/controllers/users.data.controller.js`
- `modules/users/services/users.data.service.js`
- `config/templates/data-privacy-email.html`

### Action for downstream

1. If your project exposes these endpoints, move the logic into a project-level module
2. Remove any frontend calls to `/api/users/data`, `/api/users/data/mail`
3. Run `/update-stack` to pull the change

---

## Per-module project config overrides (2026-04-07)

The config loader now supports per-module project config files in addition to the existing global `config/defaults/{project}.config.js`.

### What changed

- `config/index.js` — Layer 3.5 added: auto-discovers and merges `modules/*/config/*.{project}.config.js` for non-standard `NODE_ENV` values (i.e. downstream project names)
- Per-module project overrides: create `modules/{name}/config/{name}.{project}.config.js` in your downstream project (see README for pattern and examples)

### Load order (updated)

| Layer | Source |
|-------|--------|
| 1 | `modules/*/config/*.development.config.js` |
| 2 | `config/defaults/development.config.js` |
| 3 | `config/defaults/{project}.config.js` |
| 3.5 | `modules/*/config/*.{project}.config.js` ← new |
| 4 | `DEVKIT_NODE_*` env vars |

### Action for downstream

1. Run `/update-stack` to pull the change
2. No breaking change — existing configs are unaffected
3. To add per-module project overrides, create `modules/{name}/config/{name}.{yourproject}.config.js`

---

## OpenAPI Module Documentation (2026-04-04)

Modules can now ship their own OpenAPI YAML in `modules/{name}/doc/{name}.yml`. These files are auto-discovered via the `modules/*/doc/*.yml` glob, merged into the base spec from `modules/core/doc/index.yml`, and served at `/api/spec.json` (+ Scalar UI at `/api/docs`).

### What changed

- `modules/core/doc/index.yml` — added shared component schemas (`SuccessResponse`, `ErrorResponse`) and reusable responses (`Unauthorized`, `Forbidden`, `NotFound`, `UnprocessableEntity`)
- `modules/tasks/doc/tasks.yml` — reference OpenAPI doc for the tasks module (all CRUD + stats endpoints)

### Action for downstream

1. Run `/update-stack` to pull the change
2. No breaking change — existing modules without a `doc/` folder are unaffected
3. To document a custom module, create `modules/{name}/doc/{name}.yml` with paths, schemas, and tags

---

## Scalar replaces swagger-ui-express (2026-04-04)

`swagger-ui-express` has been removed. The API documentation UI is now powered by [Scalar](https://scalar.com/) via `@scalar/express-api-reference`.

### What changed

- `initSwagger()` in `lib/services/express.js` no longer writes `./public/swagger.yml` to disk
- New endpoint `GET /api/spec.json` serves the merged OpenAPI spec as JSON
- `/api/docs` now serves the Scalar UI instead of Swagger UI
- Removed unused swagger config options: `swaggerUrl`, `explore`
- Removed dependency: `swagger-ui-express`
- Added dependency: `@scalar/express-api-reference`

### Action for downstream

1. Run `/update-stack` to pull the change
2. Remove any references to `./public/swagger.yml` — it is no longer generated
3. If you customized swagger options (e.g. `swaggerUrl`, `explore`), remove them — they are no longer used
4. The `/api/docs` and `/api/spec.json` routes are available as before

---

## Module Activation Config (2026-04-05)

Per-module `activated: true/false` config flag. When `activated: false`, the module's routes, policies, models, and swagger YAML are excluded from the app entirely.

### What changed

- New `filterByActivation(files, config)` in `lib/helpers/config.js` — filters all globbed file arrays by module activation status
- `config/index.js` applies filtering after config merge to: routes, policies, models, swagger YAML, preRoutes, configs
- Core modules (`core`, `auth`, `users`, `home`) are always active regardless of flag — since 2026-11-19 `organizations`, `invitations` and `uploads` are core too (see "Module activation is honest" above)
- New module config files with `activated: true` default: `audit`, `tasks` (and `billing` since 2026-11-19)

### Action for downstream

1. Run `/update-stack` to pull the change
2. No breaking change — all modules default to `activated: true` (backward compatible)
3. To deactivate a module, set `DEVKIT_NODE_{moduleName}_activated=false` in env vars or override in config:
   ```js
   // config/defaults/development.config.js
   tasks: { activated: false }
   ```
4. If you have custom modules, add `activated: true` in their config file to be explicit (superseded 2026-11-19: declare it only on a module that can really be switched off)

---

## Decentralized Policy Subject Resolution (2026-04-03)

Subject resolution in `lib/middlewares/policy.js` is now registry-based instead of hardcoded. Each module's policy file exports a `*SubjectRegistration()` function that registers its own document-level and path-level subjects during `discoverPolicies()`.

### What changed

- `resolveSubject()` iterates `documentSubjectRegistry` instead of hardcoded if/else chain
- `deriveSubjectType()` iterates `pathSubjectRegistry` instead of hardcoded if/else chain
- New exports: `registerDocumentSubject`, `registerPathSubject`
- New helper: `lib/helpers/authorize.js` — simple middleware for route-level CASL checks
- Each module policy file now exports a `*SubjectRegistration({ registerDocumentSubject, registerPathSubject })` function

### Action for downstream

1. Run `/update-stack` to pull the change
2. If you have custom modules with policy files, add a `*SubjectRegistration()` export following the pattern in any existing module (e.g. `modules/tasks/policies/tasks.policy.js`)
3. `policy.isAllowed` continues to work unchanged — no route file modifications needed
4. Optional: use `authorize(action, subject)` from `lib/helpers/authorize.js` for simple route guards

> **Deprecation notice**: `policy.isAllowed` is supported for this release cycle only. New routes should use `authorize(action, subject)` from `lib/helpers/authorize.js`. Custom modules using `policy.isAllowed` should migrate to `authorize()` before the next major version. The legacy middleware will be removed once all built-in module routes have been migrated.

> **Retracted (2026-09-26):** `lib/helpers/authorize.js` was removed and `policy.isAllowed` remains the supported route guard — see "Removed unused APIs" at the top of this file.

---

## Audit GDPR Flags (2026-03-26)

New config flags to control IP and User-Agent capture in audit logs for GDPR compliance.

### Configuration

Add to your audit config (e.g. `modules/audit/config/audit.development.config.js`):

```js
audit: {
  captureIp: true,          // set false to stop storing client IP addresses
  captureUserAgent: true,   // set false to stop storing User-Agent strings
}
```

Both default to `true` (backward compatible). When set to `false`, the audit log stores an empty string instead of the real value.

### Action for downstream

1. Run `/update-stack` to pull the change
2. Optionally set `captureIp: false` and/or `captureUserAgent: false` in your audit config for GDPR compliance
3. No DB migration needed — existing entries are unaffected

---

## Logging & Monitoring (2026-03-26)

Structured logging, audit trail, Sentry error capture, and enriched health check.

### New module

`modules/audit/` — auto-discovered, no manual registration needed.

### New dependencies

- `@sentry/node` — error tracking (no-op when unconfigured)

### Configuration

Add to your env-specific config or override via `DEVKIT_NODE_*` env vars:

```js
// Audit log (modules/audit/config/audit.development.config.js)
audit: {
  enabled: true,                    // set false to disable audit logging
  ttlDays: 90,                      // auto-purge after N days (MongoDB TTL index)
}

// Sentry (config/defaults/development.config.js)
sentry: {
  dsn: '',                          // Sentry DSN — empty = disabled
  environment: 'development',
  enabled: false,
}

// Logging (config/defaults/development.config.js)
log: {
  json: false,                      // true = structured JSON output (recommended for prod)
  level: 'info',                    // Winston log level
}
```

All features are no-op when not configured — safe to deploy without Sentry or audit.

### What's included

| Feature | File | Notes |
|---------|------|-------|
| Winston JSON logging | `lib/services/logger.js` | Structured JSON when `log.json: true`, configurable level |
| X-Request-ID | `lib/middlewares/requestId.js` | UUID per request, `req.id` + response header |
| Sentry SDK | `lib/services/sentry.js` | Error capture, no-op when DSN empty |
| AuditLog model | `audit.model.mongoose.js` | TTL index, auto-purge via `audit.ttlDays` |
| Audit middleware | `audit.middleware.js` | Auto-captures POST/PUT/DELETE mutations (same pattern as analytics) |
| Audit API | `GET /api/audit` | Admin-only, paginated, filterable by action/userId/orgId |
| Audit policy | `audit.policy.js` | CASL: admin read-only |
| Health endpoint | `GET /api/health` | Public: `{ status }`, Admin (JWT): `{ status, db, uptime, version, memory }` |

### New MongoDB collection

| Collection | Model | Purpose | TTL |
|------------|-------|---------|-----|
| `auditlogs` | `AuditLog` | Action audit trail (who did what when) | Configurable via `audit.ttlDays` |

### Action for downstream

1. Run `/update-stack` to pull the new modules
2. Set env vars if needed: `DEVKIT_NODE_sentry__dsn`, `DEVKIT_NODE_audit__ttlDays`
3. No DB migration needed — collection and TTL index auto-created on first write

---

## PostHog Analytics (2026-03-26)

Server-side analytics, user/org identification, API auto-capture, and feature flags via PostHog.

### New module

`modules/analytics/` — auto-discovered, no manual registration needed.

### Configuration

Uncomment and set in your env-specific config (e.g. `modules/analytics/config/analytics.development.config.js`):

```js
posthog: {
  apiKey: process.env.DEVKIT_NODE_posthog_apiKey ?? '',
  host: process.env.DEVKIT_NODE_posthog_host ?? 'https://us.i.posthog.com',
}
```

All features are no-op when `apiKey` is empty — safe to deploy without PostHog.

### What's included

| Feature | File | Notes |
|---------|------|-------|
| Analytics service | `analytics.service.js` | `track()`, `identify()`, `groupIdentify()` |
| Auto-capture middleware | `analytics.middleware.js` | Captures `api_request` on all routes (except health/public) |
| Feature flags service | `analytics.featureFlags.service.js` | `isEnabled()` (safe default `false` when not configured), `getVariant()` (`undefined` when not configured) |
| ~~`requireFeatureFlag` middleware~~ | ~~`analytics.requireFeatureFlag.js`~~ | Removed 2026-09-26 (never wired) — see "Removed unused APIs" at the top of this file |
| Billing integration | `analytics.init.js` | Listens to `plan.changed` event → `groupIdentify` |

### Action for downstream

1. Run `/update-stack` to pull the new module
2. Set env vars: `DEVKIT_NODE_posthog_apiKey`, `DEVKIT_NODE_posthog_host`
3. No DB migration needed — all data stored in PostHog

---

## Organizations & CASL v2 (2026-03-13)

This guide is for downstream projects migrating to the new organizations + CASL document-level authorization system introduced on the `feature/signup-org-flow` branch.

---

### Breaking Changes

#### Authorization: CASL policies

- **Route-level rules replaced by document-level abilities.** Policy files no longer call `policy.registerRules()` with route paths. Instead, each policy file exports named functions (`<module>Abilities` and optionally `<module>GuestAbilities`) that receive `(user, membership, { can, cannot })` and define CASL conditions on subject types (e.g. `'Task'`, `'Upload'`).
- **`policy.isOwner` middleware removed.** Ownership is now enforced automatically via CASL conditions (e.g. `{ user: String(user._id) }`). Remove all `policy.isOwner` calls from routes and all `req.isOwner` assignments from controllers/param middleware.
- **`policy.registerRules()` removed.** Replaced by `policy.registerAbilities()` (called automatically by `policy.discoverPolicies()`).
- **Policy auto-discovery.** `initModulesServerPolicies()` in `lib/services/express.js` now calls `policy.discoverPolicies(policyPaths)` instead of looping over `invokeRolesPolicies()`.

#### Auth responses

- **Signup response** now includes `organization`, `abilities` (array of CASL rules), and `organizationSetupRequired` fields.
- **JWT payload** remains `{ userId }` (unchanged), but the user's organization context is resolved server-side via `user.currentOrganization`.

#### Models

- **User model**: new `currentOrganization` field (`ObjectId` ref to `Organization`).
- **Task model**: new `organizationId` field (`ObjectId` ref to `Organization`).
- **Upload model**: new `metadata.organizationId` field (`ObjectId` ref to `Organization`).
- **Task schema** (Zod): new optional `organizationId` field.
- **User schema** (Zod): new optional `currentOrganization` field; added to `whitelists.users.default` and `whitelists.users.update`.

#### New MongoDB collections

| Collection     | Mongoose model | Purpose                                    |
| -------------- | -------------- | ------------------------------------------ |
| `organizations`| `Organization` | Multi-tenant organization records          |
| `memberships`  | `Membership`   | User-to-organization membership + role     |
| `migrations`   | `Migration`    | Tracks executed migration scripts          |

#### New dependencies

None for Node (CASL `@casl/ability` was already installed). No new npm packages required.

#### Configuration

- New `organizations` section in `modules/auth/config/auth.development.config.js` with keys `enabled`, `autoCreate`, and `domainMatching`.

#### New API endpoints

| Method   | Path                                                | Auth     | Description                      |
| -------- | --------------------------------------------------- | -------- | -------------------------------- |
| `GET`    | `/api/organizations`                                | JWT      | List user's organizations        |
| `POST`   | `/api/organizations`                                | JWT      | Create a new organization        |
| `GET`    | `/api/organizations/:organizationId`                | JWT      | Get organization details         |
| `PUT`    | `/api/organizations/:organizationId`                | JWT      | Update organization              |
| `DELETE` | `/api/organizations/:organizationId`                | JWT      | Delete organization              |
| `GET`    | `/api/admin/organizations`                          | JWT+Admin| Platform admin: list all orgs    |
| `GET`    | `/api/admin/organizations/:organizationId`          | JWT+Admin| Platform admin: get org          |
| `DELETE` | `/api/admin/organizations/:organizationId`          | JWT+Admin| Platform admin: delete org       |
| `GET`    | `/api/organizations/:organizationId/members`        | JWT      | List members                     |
| `PUT`    | `/api/organizations/:organizationId/members/:memberId` | JWT   | Update member role               |
| `DELETE` | `/api/organizations/:organizationId/members/:memberId` | JWT   | Remove member                    |
| `POST`   | `/api/organizations/:organizationId/requests`       | JWT      | Request to join                  |
| `PUT`    | `/api/organizations/:organizationId/requests/:membershipRequestId/approve` | JWT | Approve join request   |
| `PUT`    | `/api/organizations/:organizationId/requests/:membershipRequestId/reject`  | JWT | Reject join request    |

---

### Prerequisites

- MongoDB accessible and writable (the migration script creates documents at boot).
- Current stack version on `master` (before migration) — your downstream project should be up to date with the latest `master` before merging the feature branch.

---

### Step-by-step Migration

#### Step 1: Migration System

Three new files power the automatic migration system:

| File | Purpose |
| ---- | ------- |
| `lib/services/migrations.js` | Discovers `modules/*/migrations/*.js` files, checks the `migrations` collection, runs pending `up()` functions in filename order |
| `modules/core/models/migration.model.mongoose.js` | Mongoose model for tracking executed migrations (`name`, `executedAt`) |
| `lib/app.js` | Calls `migrations.run()` after MongoDB connects, before Express starts |

The migration runner is integrated into the bootstrap sequence in `lib/app.js`:

```js
db = await startMongoose();
await migrations.run();      // <-- new line
app = await startExpress();
```

Migration files live in `modules/<name>/migrations/` and are named with a date prefix for ordering (e.g. `20260310120000-organizations-init.js`). Each file exports an `up()` function.

#### Step 2: CASL Refactor

##### Policy middleware (`lib/middlewares/policy.js`)

**Before (master):**
```js
// Global rules registry — route-path based
const rulesRegistry = [];
const registerRules = (rules) => rulesRegistry.push(...rules);

const defineAbilityFor = async (user) => {
  const roles = user ? user.roles : ['guest'];
  for (const rule of rulesRegistry) {
    if (rule.roles.some((r) => roles.includes(r))) {
      can(rule.actions, rule.subject); // subject = route path like '/api/tasks'
    }
  }
  return build();
};

const isAllowed = async (req, res, next) => {
  const ability = await defineAbilityFor(req.user);
  if (ability.can(action, req.route.path)) return next(); // checks route path
  // ...
};

const isOwner = (req, res, next) => {
  if (req.user && req.isOwner && String(req.isOwner) === String(req.user._id)) return next();
  // ...
};

export default { registerRules, isAllowed, isOwner };
```

**After (feature branch):**
```js
// Abilities registry — document/subject-type based
const abilitiesRegistry = [];

const registerAbilities = (entry) => {
  abilitiesRegistry.push(entry);
};

const defineAbilityFor = async (user, membership) => {
  for (const entry of abilitiesRegistry) {
    if (user && entry.abilities) {
      entry.abilities(user, membership || null, { can, cannot });
    } else if (!user && entry.guestAbilities) {
      entry.guestAbilities({ can, cannot });
    }
  }
  return build();
};

const isAllowed = async (req, res, next) => {
  const ability = await defineAbilityFor(req.user, req.membership || null);
  const subjectInfo = resolveSubject(req); // checks req.task, req.upload, etc.
  if (subjectInfo) {
    // Document-level check with CASL subject()
    if (ability.can(action, subject(subjectInfo.subjectType, subjectInfo.document))) return next();
  } else {
    // Collection-level check — derive subject type from route path
    const subjectType = deriveSubjectType(req.route.path);
    if (subjectType && ability.can(action, subjectType)) return next();
  }
  // ...
};

// isOwner is REMOVED — no longer exported
export default { registerAbilities, defineAbilityFor, isAllowed, discoverPolicies, deriveSubjectType };
```

Key additions in the new policy middleware:
- `normalizeForCasl(doc)` — converts Mongoose documents to plain objects with string IDs for CASL condition matching.
- `resolveSubject(req)` — maps `req.task`, `req.upload`, `req.model`, `req.membershipDoc`, `req.organization` to CASL subject types.
- `deriveSubjectType(routePath)` — maps route path prefixes to subject type strings for collection-level checks.
- `discoverPolicies(policyPaths)` — auto-discovers and registers ability builder functions from policy files.

##### Policy auto-discovery (`lib/services/express.js`)

**Before:**
```js
const initModulesServerPolicies = async () => {
  for (const policyPath of config.files.policies) {
    const policy = await import(path.resolve(policyPath));
    policy.default.invokeRolesPolicies();
  }
};
```

**After:**
```js
const initModulesServerPolicies = async () => {
  const policyMod = await import('../middlewares/policy.js');
  await policyMod.default.discoverPolicies(config.files.policies);
};
```

##### Module policies — before/after

**Tasks policy (`modules/tasks/policies/tasks.policy.js`)**

Before:
```js
import policy from '../../../lib/middlewares/policy.js';

const invokeRolesPolicies = () => {
  policy.registerRules([
    { roles: ['user'], actions: 'manage', subject: '/api/tasks' },
    { roles: ['user'], actions: 'manage', subject: '/api/tasks/:taskId' },
    { roles: ['guest'], actions: ['read'], subject: '/api/tasks/stats' },
    { roles: ['guest'], actions: ['read'], subject: '/api/tasks' },
  ]);
};
export default { invokeRolesPolicies };
```

After:
```js
export function taskAbilities(user, membership, { can }) {
  if (user.roles.includes('admin')) { can('manage', 'all'); return; }
  if (membership) {
    const organizationId = String(membership.organizationId);
    can('create', 'Task', { organizationId });
    can('read', 'Task', { organizationId });
    can('update', 'Task', { organizationId, user: String(user._id) });
    can('delete', 'Task', { organizationId, user: String(user._id) });
  } else {
    can('read', 'Task');
    can('create', 'Task');
    can('update', 'Task', { user: String(user._id) });
    can('delete', 'Task', { user: String(user._id) });
  }
}

export function taskGuestAbilities({ can }) {
  can('read', 'Task');
}
```

**Uploads policy (`modules/uploads/policies/uploads.policy.js`)**

Before:
```js
const invokeRolesPolicies = () => {
  policy.registerRules([
    { roles: ['user', 'admin'], actions: ['read', 'delete'], subject: '/api/uploads/:uploadName' },
    { roles: ['guest', 'user', 'admin'], actions: ['read'], subject: '/api/uploads/images/:imageName' },
  ]);
};
export default { invokeRolesPolicies };
```

After:
```js
export function uploadAbilities(user, membership, { can }) {
  if (user.roles.includes('admin')) { can('manage', 'all'); return; }
  can('read', 'Upload');
  can('delete', 'Upload', { 'metadata.user': String(user._id) });
}

export function uploadGuestAbilities({ can }) {
  can('read', 'Upload');
}
```

**Home policy (`modules/home/policies/home.policy.js`)**

Before:
```js
const invokeRolesPolicies = () => {
  policy.registerRules([
    { roles: ['guest'], actions: ['read'], subject: '/api/home/releases' },
    { roles: ['guest'], actions: ['read'], subject: '/api/home/changelogs' },
    { roles: ['guest'], actions: ['read'], subject: '/api/home/team' },
    { roles: ['guest'], actions: ['read'], subject: '/api/home/pages/:name' },
  ]);
};
export default { invokeRolesPolicies };
```

After:
```js
export function homeAbilities(user, membership, { can }) {
  can('read', 'Home');
}

export function homeGuestAbilities({ can }) {
  can('read', 'Home');
}
```

**Users account policy (`modules/users/policies/users.account.policy.js`)** — new file, replaces the user-related rules that were previously in a single users policy.

```js
export function userAccountAbilities(user, membership, { can }) {
  if (user.roles.includes('admin')) { can('manage', 'all'); return; }
  can('read', 'UserAccount');
  can('create', 'UserAccount');
  can('update', 'UserAccount');
  can('delete', 'UserAccount');
  can('update', 'UserSelf');
  can('delete', 'UserSelf');
}

export function userAccountGuestAbilities({ can }) {
  can('read', 'UserAccount');
}
```

**Users admin policy (`modules/users/policies/users.admin.policy.js`)** — new file.

```js
export function userAdminAbilities(user, membership, { can }) {
  if (user.roles.includes('admin')) {
    can('manage', 'UserAdmin');
    can('read', 'UserSelf');
  }
}
```

##### Remove `isOwner` from routes

In routes that previously used `policy.isOwner`, remove those calls. Ownership is now enforced by CASL conditions in `policy.isAllowed`.

**Tasks routes — before:**
```js
app.route('/api/tasks/:taskId')
  .all(passport.authenticate('jwt', { session: false }), policy.isAllowed)
  .get(tasks.get)
  .put(model.isValid(tasksSchema.TaskUpdate), policy.isOwner, tasks.update)
  .delete(policy.isOwner, tasks.remove);
```

**Tasks routes — after:**
```js
app.route('/api/tasks/:taskId')
  .all(passport.authenticate('jwt', { session: false }), organization.resolveOrganization, policy.isAllowed)
  .get(tasks.get)
  .put(model.isValid(tasksSchema.TaskUpdate), tasks.update)
  .delete(tasks.remove);
```

Note: `organization.resolveOrganization` is added to org-scoped routes (tasks). The `policy.isOwner` calls are gone.

##### Remove `req.isOwner` from controllers

If your downstream project sets `req.isOwner` in any param middleware (e.g. `taskByID`), remove those assignments. They are no longer used.

##### Platform admin: `can('manage', 'all')`

Every policy's `abilities` function should start with:
```js
if (user.roles.includes('admin')) {
  can('manage', 'all');
  return;
}
```

This gives platform admins full access to everything, matching the old behavior where admins had `manage` on all routes.

#### Step 3: Organizations Module

The organizations module follows the standard Devkit module structure:

```
modules/organizations/
  controllers/
    organizations.controller.js          # CRUD + adminList + organizationByID param middleware
    organizations.membership.controller.js  # list, updateRole, remove + memberByID
  helpers/
    slug.js                              # slugify() + generateOrganizationSlug()
  migrations/
    20260310120000-organizations-init.js  # Creates default orgs for existing users, backfills tasks
  models/
    organizations.model.mongoose.js      # Organization Mongoose model (name, slug, domain, plan, createdBy)
    organizations.schema.js              # Zod validation schema
    organizations.membership.model.mongoose.js  # Membership Mongoose model (userId, organizationId, role)
    organizations.membership.schema.js   # Zod validation (MembershipUpdate)
  policies/
    organizations.policy.js              # CASL abilities for Organization + Membership subjects
  repositories/
    organizations.repository.js          # Data access for organizations
    organizations.membership.repository.js  # Data access for memberships
  routes/
    organizations.routes.js              # Organization CRUD + admin routes
    organizations.membership.routes.js   # Member management routes (nested under org)
  services/
    organizations.service.js             # Business logic for organizations
    organizations.membership.service.js  # Business logic for memberships
  tests/
    organizations.integration.tests.js
    organizations.membership.integration.tests.js
    organizations.migration.integration.tests.js
    organizations.migration.unit.tests.js
```

**Membership roles:**
- `owner` — full control over the organization and its members
- `admin` — can update the organization and manage members, but cannot delete the organization
- `member` — read-only access to the organization and its member list

#### Step 4: Org-scoped Middleware

##### New middleware: `lib/middlewares/organization.js`

The `resolveOrganization` middleware:
1. Reads the organization ID from `req.params.organizationId` or `req.user.currentOrganization`.
2. Loads the `Organization` document onto `req.organization`.
3. Loads the user's `Membership` document onto `req.membership`.
4. Platform admins (`roles: ['admin']`) bypass the membership check and receive a synthetic owner-level membership.
5. If no organization context is present, the middleware passes through silently (backward compatibility).

##### Add `organizationId` to existing models

**Task model** (`modules/tasks/models/tasks.model.mongoose.js`):
```js
organizationId: {
  type: Schema.ObjectId,
  ref: 'Organization',
},
```

**Upload model** (`modules/uploads/models/uploads.model.mongoose.js`) — inside `metadata`:
```js
metadata: {
  // ... existing fields
  organizationId: {
    type: Schema.ObjectId,
    ref: 'Organization',
  },
}
```

**Task Zod schema** (`modules/tasks/models/tasks.schema.js`):
```js
organizationId: z.string().trim().optional(),
```

##### Add `currentOrganization` to User model

**User model** (`modules/users/models/user.model.mongoose.js`):
```js
currentOrganization: {
  type: Schema.ObjectId,
  ref: 'Organization',
},
```

**User Zod schema** (`modules/users/models/user.schema.js`):
```js
currentOrganization: z.string().trim().optional(),
```

Also update `modules/auth/config/auth.development.config.js` to add `currentOrganization` to `whitelists.users.default` and `whitelists.users.update`.

##### Update task controllers and services

- `TasksService.list(organization)` — accepts optional organization, filters by `organizationId` when present.
- `TasksService.create(body, user, organization)` — sets `organizationId` on the task when an organization is provided.
- `tasks.controller.js` — passes `req.organization` to service calls.

##### Wire organization middleware into routes

Add `organization.resolveOrganization` to routes that need org context:

```js
import organization from '../../../lib/middlewares/organization.js';

// In task routes:
app.route('/api/tasks')
  .post(passport.authenticate('jwt', { session: false }), organization.resolveOrganization, policy.isAllowed, ...);

app.route('/api/tasks/:taskId')
  .all(passport.authenticate('jwt', { session: false }), organization.resolveOrganization, policy.isAllowed);
```

#### Step 5: Auth Updates

##### Signup flow with org creation

`modules/auth/controllers/auth.controller.js` now calls `AuthOrganizationService.handleSignupOrganization(user)` after creating the user. The response includes:

```json
{
  "user": { ... },
  "tokenExpiresIn": 1234567890,
  "organization": { "name": "...", "slug": "...", ... },
  "abilities": [ { "action": "read", "subject": "Task", ... }, ... ],
  "organizationSetupRequired": false,
  "type": "sucess",
  "message": "Sign up"
}
```

##### Auth organization service (`modules/auth/services/auth.organization.service.js`)

Handles four scenarios based on config:

| `organizations.enabled` | `autoCreate` | `domainMatching` | Behavior |
| ----------------------- | ------------ | ---------------- | -------- |
| `false`                 | -            | -                | Creates a silent default org named "{firstName}'s organization" |
| `true`                  | `false`      | -                | Returns null; user sets up org manually (`organizationSetupRequired: true`) |
| `true`                  | `true`       | `true`           | Joins existing org with matching email domain, or creates new domain-based org |
| `true`                  | `true`       | `false`          | Always creates a personal org |

##### Abilities in responses

The signup response includes `abilities` — an array of CASL rule objects that the frontend can use to build its own CASL ability instance for UI permission checks.

#### Step 6: Configuration

##### `organizations` config block

Added to `modules/auth/config/auth.development.config.js`:

```js
organizations: {
  enabled: false,     // when false, a silent default org is created for the user (B2C mode)
  autoCreate: true,   // when true, org is created/joined automatically at signup
  domainMatching: true, // when true, new users join existing orgs with matching email domain
},
```

Override via environment variables:
```bash
DEVKIT_NODE_organizations_enabled=true
DEVKIT_NODE_organizations_autoCreate=true
DEVKIT_NODE_organizations_domainMatching=false
```

##### User whitelists

`currentOrganization` is added to both `whitelists.users.default` and `whitelists.users.update` arrays so it can be read and updated via the API.

#### Step 7: Run Migration

The migration script runs automatically at boot (in `lib/app.js`, after MongoDB connects). No manual step is needed.

**What the `20260310120000-organizations-init.js` migration does:**

1. Finds all users who do not yet have a membership.
2. For each user, creates a personal organization (`"{firstName}'s organization"`) with a unique slug, and an `owner` membership.
3. Backfills `organizationId` on all tasks that are missing one, using the task owner's owner membership to determine the org.

**The migration is idempotent:** users who already have a membership are skipped, tasks with an existing `organizationId` are not touched. It is safe to run multiple times.

**Tracking:** Executed migrations are recorded in the `migrations` collection. The runner checks this collection before each run and skips already-executed scripts.

---

### Security Checklist

- [ ] Every route has a CASL policy (check `policy.isAllowed` is in every route chain)
- [ ] No route bypasses CASL (no unprotected endpoints)
- [ ] 403 tested for unauthorized access on every endpoint
- [ ] Ownership verified via CASL conditions (not `isOwner` middleware)
- [ ] Org isolation: no cross-org data leak (tasks filtered by `organizationId`)
- [ ] Platform admin access verified (`can('manage', 'all')`)
- [ ] Migration script is idempotent (safe to run repeatedly)
- [ ] `isOwner` middleware fully removed from all routes and controllers
- [ ] `req.isOwner` assignments removed from all param middleware

---

### Configuration Options

| Key | Type | Default | Description |
| --- | ---- | ------- | ----------- |
| `organizations.enabled` | `boolean` | `false` | `true` = B2B mode (explicit orgs), `false` = B2C mode (silent default org per user) |
| `organizations.autoCreate` | `boolean` | `true` | When enabled, automatically create/join an org at signup |
| `organizations.domainMatching` | `boolean` | `true` | When enabled + autoCreate, match new users to existing orgs by email domain |

---

### Rollback Plan

If you need to revert after merging:

1. **Git revert**: `git revert <merge-commit>` to undo the merge.
2. **Database cleanup** (optional, only if the migration has run):
   - The `organizations`, `memberships`, and `migrations` collections can be dropped if no production data depends on them.
   - The `organizationId` field on tasks and `currentOrganization` on users can be left in place (Mongoose ignores unknown fields) or removed via a manual migration script.
3. **Restore old policies**: The git revert will restore the old `invokeRolesPolicies` pattern and `isOwner` middleware.
4. **Restart the application**: The old boot sequence (without `migrations.run()`) will be restored.

> **Warning:** If users have already created organizations or memberships in production, dropping those collections will lose that data. Plan accordingly.

---

## Config file naming convention (2026-03-13)

All config files now follow the `module.env.kind.js` naming convention consistently.

### What changed

- **Global defaults renamed**: `config.{env}.js` → `{env}.config.js` (e.g. `development.config.js`)
- **Module defaults renamed**: `config.{module}.js` → `{module}.development.config.js` (e.g. `auth.development.config.js`)
- **Init files renamed**: `{module}.config.js` → `{module}.init.js` (e.g. `auth.init.js`) to avoid collision with config suffix
- **Loader updated**: `config/index.js` globs `modules/*/config/*.development.config.js` for defaults
- **Assets glob updated**: `config/assets.js` globs `modules/*/config/*.init.js` for module init files
- **Template renamed**: `config/defaults/myproject.config.js`

### Naming convention

| File type | Pattern | Example |
|-----------|---------|---------|
| Global default | `{env}.config.js` | `development.config.js` |
| Global override | `{env}.config.js` | `production.config.js` |
| Module default | `{module}.development.config.js` | `auth.development.config.js` |
| Module env override | `{module}.{env}.config.js` | `uploads.test.config.js` |
| Downstream project | `{project}.config.js` | `myproject.config.js` |
| Module init (Express) | `{module}.init.js` | `auth.init.js` |

### Placement strategy: semantic ownership

Config belongs to the module that **semantically owns** the data, even if other modules read it. Global keeps only pure infrastructure (db, cors, api, log, mailer, etc.). This enables autonomous, pluggable modules.

| Key | Owner | Why |
|-----|-------|-----|
| `jwt`, `sign`, `oAuth`, `zxcvbn`, `rateLimit` | `auth` | Auth defines how users authenticate |
| `whitelists`, `blacklists` | `users` | Users defines its own field visibility |
| `uploads`, `sharp` | `uploads` | Uploads defines its own processing rules |
| `organizations`, `roles`, `roleDescriptions`, `publicDomains` | `organizations` | Orgs defines its own structure |
| `repos` | `home` | Home defines its own data sources |
| `app`, `openapi`, `api`, `db`, `log`, `cors`, `cookie`, `mailer`, `seedDB` | global | Pure infrastructure, no module owns them |

### File layout

```text
config/defaults/
  development.config.js          ← infra only (app, openapi, api, db, log, csrf, cors, cookie, mailer, seedDB)
  production.config.js           ← production overrides (standalone)
  test.config.js                 ← test overrides (standalone)
  myproject.config.js            ← template for downstream projects

modules/auth/config/
  auth.init.js                   ← passport init (loaded by assets glob)
  auth.development.config.js     ← sign, jwt, oAuth, zxcvbn, rateLimit

modules/users/config/
  users.development.config.js    ← whitelists, blacklists

modules/uploads/config/
  uploads.development.config.js  ← uploads, sharp

modules/organizations/config/
  organizations.development.config.js ← organizations, roles, roleDescriptions, publicDomains

modules/home/config/
  home.development.config.js     ← repos
```

### Merge order (priority ascending)

1. Module defaults — `modules/*/config/*.development.config.js`
2. Global defaults — `config/defaults/development.config.js`
3. Global env overrides — `config/defaults/${NODE_ENV}.config.js` (if NODE_ENV ≠ development)
4. `DEVKIT_NODE_*` environment variables

### Custom environments

Create `NODE_ENV=staging` by adding any of:
- `config/defaults/staging.config.js` (global overrides)

### Downstream project config files

Files must be named `{projectname}.config.js`. A template is provided at `config/defaults/myproject.config.js`.

### Steps for downstream projects

1. Rename global config files: `config.{env}.js` → `{env}.config.js`
2. Rename module config files: `config.{module}.js` → `{module}.development.config.js`
3. Rename init files: `{module}.config.js` → `{module}.init.js`
4. Rename project config files: `config.{project}.js` → `{project}.config.js`
5. Run `npm run lint && npm test` to confirm everything works.

---

## Configuration split by module (2026-03-07)

The monolithic `config/defaults/development.js` has been split into per-module config files.

See "Config file naming convention (2026-03-13)" above for the current naming standard.

---

## `acl` → `@casl/ability` (2026-02-20)

`acl@0.4.11` (unmaintained since 2018) has been replaced by `@casl/ability`.

### What changed

- `lib/middlewares/policy.js` no longer exports `Acl`.
- Policy files now call `policy.registerRules([...])` instead of `policy.Acl.allow([...])`.
- `isAllowed` and `isOwner` middleware signatures are **unchanged** — routes do not need to be updated.

### HTTP method → CASL action mapping

| HTTP method     | CASL action |
|-----------------|-------------|
| `GET`           | `read`      |
| `POST`          | `create`    |
| `PUT` / `PATCH` | `update`    |
| `DELETE`        | `delete`    |
| `*` (all)       | `manage`    |

### Migration example

**Before (`acl`):**

```js
import policy from '../../../lib/middlewares/policy.js';

const invokeRolesPolicies = () => {
  policy.Acl.allow([
    {
      roles: ['user'],
      allows: [
        { resources: '/api/tasks', permissions: '*' },
        { resources: '/api/tasks/:taskId', permissions: '*' },
      ],
    },
    {
      roles: ['guest'],
      allows: [
        { resources: '/api/tasks/stats', permissions: ['get'] },
        { resources: '/api/tasks', permissions: ['get'] },
        { resources: '/api/tasks/:taskId', permissions: ['get'] },
      ],
    },
  ]);
};

export default { invokeRolesPolicies };
```

**After (`@casl/ability`):**

```js
import policy from '../../../lib/middlewares/policy.js';

const invokeRolesPolicies = () => {
  policy.registerRules([
    { roles: ['user'],  actions: 'manage',   subject: '/api/tasks' },
    { roles: ['user'],  actions: 'manage',   subject: '/api/tasks/:taskId' },
    { roles: ['guest'], actions: ['read'],   subject: '/api/tasks/stats' },
    { roles: ['guest'], actions: ['read'],   subject: '/api/tasks' },
    { roles: ['guest'], actions: ['read'],   subject: '/api/tasks/:taskId' },
  ]);
};

export default { invokeRolesPolicies };
```

### `defineAbilityFor` is now async

`policy.defineAbilityFor(user)` returns a `Promise<Ability>` (lazy-loads `@casl/ability` on first call). Express `isAllowed` middleware is `async` and works unchanged. If you test `defineAbilityFor` directly, `await` it:

```js
// Unit test
const ability = await policy.defineAbilityFor(null);
expect(ability.can('read', '/api/tasks')).toBe(true);
```

> **Jest note**: `policy.js` must be a static top-level import in the test file (not only reached via dynamic `import()`). This pre-loads the module in Jest's VM registry before policy files are dynamically imported in `beforeAll`.
> ```js
> import policy from '../../../lib/middlewares/policy.js'; // required at top level
> ```

### Steps for downstream projects

1. `npm remove acl && npm install @casl/ability`
2. Update every `modules/*/policies/*.policy.js` following the pattern above.
3. Remove any direct use of `policy.Acl` (it is no longer exported).
4. If you have unit tests that call `defineAbilityFor`, add `import policy from '...policy.js'` as a top-level static import and `await` the call.
5. Run `npm run lint && npm test` — all existing 403/200 assertions should pass unchanged.

---

## `@hapi/joi` → `zod@3` + `body-parser` / `swig` removed (2026-02-21)

`@hapi/joi` (abandoned), `body-parser` (built into Express 4.16+), `swig` and `consolidate` (template engine, unused in API-only mode) have been removed.

### What changed

- `lib/helpers/joi.js` deleted → `lib/helpers/zod.js` (zxcvbn `superRefine` helper).
- `lib/middlewares/model.js`: `getResultFromJoi(body, schema, options)` → `getResultFromZod(body, schema)` (no options arg).
- `model.isValid(schema)` middleware interface is **unchanged** — routes do not need updating.
- `config.joi` renamed to `config.validation`; `validationOptions` key removed (Zod handles stripping and defaults internally).
- PUT routes should use a `.partial()` schema (`TaskUpdate`, `UserUpdate`) for partial updates.

### Migration example

**Before (`@hapi/joi`):**

```js
import Joi from '@hapi/joi';

const TaskSchema = Joi.object().keys({
  title: Joi.string().trim().default('').required(),
  description: Joi.string().allow('').default('').required(),
});

export default { Task: TaskSchema };
```

**After (`zod@3`):**

```js
import { z } from 'zod';

const Task = z.object({
  title: z.string().trim().min(1),
  description: z.string().default(''),
}).strip();

const TaskUpdate = Task.partial();

export default { Task, TaskUpdate };
```

### Unit tests

Replace `schema.Task.validate(data, options)` with `schema.Task.safeParse(data)`. The result shape changes:

| | Joi | Zod |
|---|---|---|
| Success | `{ value: T, error: undefined }` | `{ success: true, data: T }` |
| Failure | `{ value: T, error: ValidationError }` | `{ success: false, error: ZodError }` |

Assertions like `expect(result.error).toBeFalsy()` / `.toBeDefined()` work unchanged. To verify field stripping, check `result.data?.unknownField` (not `result.unknownField`).

### Steps for downstream projects

1. `npm remove @hapi/joi body-parser swig consolidate && npm install zod@3`
2. Rewrite `modules/*/models/*.schema.js` using the Zod pattern above.
3. If you call `model.getResultFromJoi(body, schema, options)` directly, replace with `model.getResultFromZod(body, schema)`.
4. Rename `config.joi` → `config.validation` in all `config/defaults/*.js`; remove `validationOptions`.
5. Update unit tests from `.validate()` to `.safeParse()`.
6. Run `npm run lint && npm test` — all existing 422/200 assertions should pass unchanged.

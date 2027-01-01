# Organizations Module

Organizations, memberships and the current-organization switch.

## Bringing people in

- **An existing account** — `POST /api/organizations/:organizationId/members` (`addMember`):
  an owner/admin adds the user, by `email` (or `userId`), as a PENDING `owner_add` membership
  the user accepts, once their address is verified when the app sends mail. Until then the organization sees that person by email only in the lookup
  (`GET …/members/search`), by id and email only in the add response and the members list.
  Both the lookup and the add use the `api` rate-limit profile.
  When the app sends mail, an account that changes an address it never verified loses its pending invitations.
- **An email with no account** — the `invitations` module owns it:
  `POST /api/organizations/:organizationId/invitations` sends a signup invite that carries the
  organization and role (see `modules/invitations/README.md` § Organization invites). There is
  no membership row without a user: the invite lives on the `Invitation`, never on a membership.
  The dependency is one way — invitations imports organizations, never the reverse.
  Signing up through that invite joins the organization: `handleSignupOrganization` asks the
  resolvers registered with `registerSignupMembershipResolver` (`lib/organizations.signup.registry.js`)
  just before its A4 guard; a resolved, still-existing organization gets an ACTIVE membership
  (resolved role, `addedBy`) and becomes the current one — no personal workspace, no signup
  grant. No resolver registered (invitations off) = today's behaviour.

Both use the same rights: owner/admin of the organization or a platform admin
(`canManageMembers`), and the same role ceiling — default `member`, only an owner or a
platform admin may grant `admin`/`owner` (`canGrantRole`), in `lib/organizations.rights.js`.

## Organization removal — the cleanup hook

Removing an organization (`OrganizationsService.remove`, `organizations.crud.service.js`) first runs the before-removal guards (see below), then tears down what organizations owns — memberships, each affected user's `currentOrganization`, the organization document — then fires the org-removal hook so every other module cleans its own organization-scoped data.

The hook is the **one extension point** for this, for stack and downstream modules alike. A module never edits `organizations.crud.service.js` to add its cleanup.

```js
// modules/<your-module>/<your-module>.init.js
import { onOrganizationRemoved } from '../organizations/lib/organizations.removal.registry.js';

export default async () => {
  onOrganizationRemoved(async ({ organizationId, organization }) => {
    const { default: MyService } = await import('./services/my.service.js');
    await MyService.deleteByOrganization(organizationId);
  });
};
```

- **Register in your module's own `*.init.js`.** Init files are auto-discovered and run at boot; a deactivated module's init never runs, so its handler is never registered.
- **Payload:** `{ organizationId, organization }` — the id and the removed document (already deleted from the database).
- **Scope:** touch only rows that belong to that organization. Validate the id before writing, so a missing id can never widen the filter. Records that must be retained (billing) are anonymized, not deleted.
- **Errors:** handlers run one after the other and are isolated — a handler that throws never stops the next one. Throw on failure rather than swallowing it: every failure is logged with the organization id for manual reconciliation. The removal itself never fails because of a handler, since it already happened.
- **No new state, no job:** a handler cleans what exists at removal time.

Registered by the stack today:

| Module | Cleanup |
| --- | --- |
| `tasks` | deletes the organization's tasks |
| `billing` | keeps the subscription and the extras balance (ledger included: packs, grants, referral entries) anonymized: the organization reference is replaced with one fresh tombstone id per removal, nothing else changes (`modules/billing/STRIPE_SETUP.md` §4). Deletes the usage documents. |
| `invitations` | revokes the organization's pending invitations |
| `uploads` | deletes the organization's uploads (`metadata.organizationId`, stored as an ObjectId or a string), files and chunks |

The stack does not call the payment provider on removal. A live paid subscription is never left charging: the billing guard below refuses the removal until the subscription is cancelled.

## Member removal hook

`onBeforeMemberRemoved(fn)` (same registry file, registered the same way) runs when an owner/admin removes a member or a member leaves, just before the membership row is deleted. Payload: `{ organizationId, userId }` (strings). A handler that throws keeps the member, so the removal can be retried whole. Registered today: `invitations` revokes the invitation the member joined through.

## User removal hook

`onUserRemoved(fn)` (same registry file, registered the same way) runs once an account is deleted (`DELETE /api/users`, `DELETE /api/admin/users/:userId`, `UserService.remove`). Use it to delete or anonymize what still names that person.

- **Payload:** `{ userId, email, emailVerified, organizationIds }`. `userId` is a string. `email` is the account's address, lowercased, read before the deletion (`''` when there was none). `emailVerified` is `true` only when the person proved the address is theirs (without a mailer, a local signup is trusted and counts as verified): check it before changing a row found by address alone, since anyone can open an account with somebody else's address. `organizationIds` lists, as strings, the organizations the person was an active member of and that still exist: those removed with the account are left out (`onOrganizationRemoved` ran for them), pending requests too.
- **Errors:** isolated and logged with the user id, like the organization handlers. The deletion never fails because of a handler. Never put the address in an error message: it would reach the logs.
- **Scope:** refuse an invalid `userId` before writing, and never match by an empty or unverified `email`, so a missing value can never widen the filter.
- **Not run** when a failed signup is undone (`UserService.remove(user, { rollback: true })`): the invitation sent to that address must stay usable for the next try.

Registered by the stack today:

| Module | Cleanup |
| --- | --- |
| `uploads` | deletes the user's avatar files; files of another kind are kept |
| `invitations` | erases the address on the invitations the person received (a pending one is revoked) and the inviter on those they sent. Rows are kept: they count toward the inviter's lifetime limit. With an address never verified, only the rows linked to the account are erased. |

## Organization removal — the guard hook

A module can refuse a removal with `onBeforeOrganizationRemoved(fn)`, registered the same way in its own `*.init.js`. Guards run **before anything is deleted**, one after the other.

```js
// modules/<your-module>/<your-module>.init.js
import { onBeforeOrganizationRemoved } from '../organizations/lib/organizations.removal.registry.js';

export default async () => {
  onBeforeOrganizationRemoved(async ({ organizationId, organization }) => {
    const { default: MyService } = await import('./services/my.service.js');
    await MyService.assertRemovable(organizationId, organization); // throws to refuse
  });
};
```

- **Refuse by throwing** an `AppError` with a 4xx status and a stable `code`; the first guard that throws stops the removal and its error reaches the client unchanged. Resolving lets the removal go on.
- **Payload:** `{ organizationId, organization }` — the organization is still in the database.
- **Every removal path** runs the guards: `DELETE /api/organizations/:id`, and account deletion (`DELETE /api/users`, `DELETE /api/admin/users/:userId`), which checks every organization the user solely owns before deleting anything. `OrganizationsService.assertRemovable(organization)` runs the guards without deleting.
- **An organization is never removed under its members by an account deletion.** Before the guards, deleting the account of its only owner (self or admin) answers **409** `ORGANIZATION_NEEDS_NEW_OWNER` while another member is active. The person removes the members, then deletes the account. A client may also name another owner first (`PUT /api/organizations/:organizationId/members/:memberId` with `{ "role": "owner" }`). Deleting the organization itself works too, except when it is the person's last one (422). Pending requests do not count, and `DELETE /api/organizations/:id` is not concerned.

Registered by the stack today:

| Module | Guard |
| --- | --- |
| `billing` | refuses with **409** `ORGANIZATION_HAS_LIVE_SUBSCRIPTION` while the organization's paid subscription is `active`, `trialing` or `past_due` — description `Cancel the subscription of "<organization name>" before removing it.` A free organization, a canceled subscription, or one already set to end (`cancelAtPeriodEnd`, or a `cancelAt` date as a customer-portal cancel writes) is not refused. |

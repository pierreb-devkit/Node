import { jest } from '@jest/globals';

/**
 * Init unit tests — verify the module plugs into auth at boot:
 *   (a) calling init() once registers exactly one signup-eligibility checker
 *       (init() is intentionally not idempotent — each call appends a checker —
 *       so it must be called exactly once at startup, which this asserts),
 *   (b) it wires an 'error' listener on the invitation events emitter (crash guard),
 *   (c) the registered checker resolves the invite, atomically CLAIMS it (local),
 *       and RETURNS `{ invite, finalize, release }` (the return-value seam — no
 *       stashing) for the local-signup and OAuth paths, honoring E13/E5/E7/E2,
 *   (d) init() runs the boot-time stale-claim sweep (E2 crash recovery).
 *
 * The auth eligibility registry is the REAL module (the integration surface under
 * test); the invitations service is mocked so no DB is touched.
 */

const mockService = {
  assertInvited: jest.fn(),
  assertInvitedByEmail: jest.fn(),
  claim: jest.fn(),
  provesEmail: jest.fn(),
  finalize: jest.fn(),
  accept: jest.fn(),
  offerMembership: jest.fn(),
  release: jest.fn(),
  sweepStaleClaims: jest.fn(),
  revokeForOrganization: jest.fn(),
  revokeForMember: jest.fn(),
  anonymizeUser: jest.fn(),
  resolveSignupMembership: jest.fn(),
};
const mockLogger = { error: jest.fn(), warn: jest.fn(), info: jest.fn() };

jest.unstable_mockModule('../services/invitations.service.js', () => ({ default: mockService }));
jest.unstable_mockModule('../../../lib/services/logger.js', () => ({ default: mockLogger }));

const Eligibility = (await import('../../auth/services/auth.eligibility.js')).default;
const invitationEvents = (await import('../lib/invitations.events.js')).default;
const init = (await import('../invitations.init.js')).default;
const RemovalRegistry = (await import('../../organizations/lib/organizations.removal.registry.js')).default;
const SignupRegistry = (await import('../../organizations/lib/organizations.signup.registry.js')).default;

beforeEach(async () => {
  jest.clearAllMocks();
  Eligibility._reset();
  invitationEvents.removeAllListeners('error');
  mockService.sweepStaleClaims.mockResolvedValue(undefined);
  mockService.claim.mockResolvedValue({ id: 'claimed' });
  mockService.assertInvited.mockResolvedValue(null);
  await init();
});

afterEach(() => {
  invitationEvents.removeAllListeners('error');
});

describe('invitations.init', () => {
  test('(a) one init() registers exactly one checker', async () => {
    mockService.assertInvited.mockResolvedValue({ id: 'i1', email: 'a@b.co' });
    const req = { query: { inviteToken: 'tok' }, body: { email: 'a@b.co' } };
    await Eligibility.assertSignupEligible({ email: 'a@b.co', body: req.body, req });
    expect(mockService.assertInvited).toHaveBeenCalledTimes(1);
  });

  test('(b) wires an error listener on the events emitter (no unhandled crash)', () => {
    expect(invitationEvents.listenerCount('error')).toBe(1);
    const err = new Error('boom');
    expect(() => invitationEvents.emit('error', err)).not.toThrow();
    expect(mockLogger.error).toHaveBeenCalledWith('[invitationEvents] uncaught error', { err });
  });

  test('(d) init() runs the boot-time stale-claim sweep (E2 crash recovery)', () => {
    // beforeEach called init() once; the boot sweep must have fired exactly once.
    expect(mockService.sweepStaleClaims).toHaveBeenCalledTimes(1);
  });

  test('(c) closed signup: reads ?inviteToken= (E13), CLAIMS (E2), returns { invite, finalize, release }', async () => {
    const invite = { id: 'i7', email: 'a@b.co' };
    mockService.assertInvited.mockResolvedValue(invite);
    const req = { query: { inviteToken: 'tok' }, body: { email: 'a@b.co' } };
    const result = await Eligibility.assertSignupEligible({ email: 'a@b.co', body: req.body, req, signupOpen: false });
    expect(mockService.assertInvited).toHaveBeenCalledWith({ token: 'tok', email: 'a@b.co' });
    // E2: the resolved invite was atomically claimed by token before returning.
    expect(mockService.claim).toHaveBeenCalledWith('tok');
    expect(result.invite).toBe(invite);
    // returned finalize/release closures bind exactly this invite. P8a: the `finalize`
    // closure routes through accept(invite, userId) (finalize + referral wiring); the
    // closure name is unchanged so auth relays it verbatim. accept receives the WHOLE
    // invite (needs invitedBy/email for referredBy + the event payload), not just the id.
    await result.finalize('u9');
    expect(mockService.accept).toHaveBeenCalledWith(invite, 'u9');
    expect(mockService.finalize).not.toHaveBeenCalled();
    await result.release();
    expect(mockService.release).toHaveBeenCalledWith('i7');
  });

  test('(c) OPEN signup: a presented token is RESOLVED but NOT claimed (preserves P2 gating, E2)', async () => {
    const invite = { id: 'i8', email: 'a@b.co' };
    mockService.assertInvited.mockResolvedValue(invite);
    const req = { query: { inviteToken: 'tok' }, body: { email: 'a@b.co' } };
    const result = await Eligibility.assertSignupEligible({ email: 'a@b.co', body: req.body, req, signupOpen: true });
    expect(mockService.assertInvited).toHaveBeenCalledWith({ token: 'tok', email: 'a@b.co' });
    // Open signup: the invite is presented but not required — it must NOT be claimed
    // (else it would be locked mid-claim, since auth never finalizes on open signup).
    expect(mockService.claim).not.toHaveBeenCalled();
    expect(result.invite).toBe(invite);
  });

  test('(c) local signup: a lost claim race (E2 replay) propagates the 422 throw, blocks signup', async () => {
    mockService.assertInvited.mockResolvedValue({ id: 'i7', email: 'a@b.co' });
    mockService.claim.mockRejectedValue(Object.assign(new Error('gone'), { status: 422, code: 'VALIDATION_ERROR' }));
    const req = { query: { inviteToken: 'tok' }, body: { email: 'a@b.co' } };
    await expect(Eligibility.assertSignupEligible({ email: 'a@b.co', body: req.body, req })).rejects.toMatchObject({ status: 422 });
  });

  test('(c) local signup: no resolved invite ⇒ no claim, no result relayed', async () => {
    mockService.assertInvited.mockResolvedValue(null);
    const req = { query: {}, body: { email: 'a@b.co', inviteToken: 'btok' } };
    const result = await Eligibility.assertSignupEligible({ email: 'a@b.co', body: req.body, req });
    expect(mockService.assertInvited).toHaveBeenCalledWith({ token: 'btok', email: 'a@b.co' });
    expect(mockService.claim).not.toHaveBeenCalled();
    expect(result).toBeNull();
  });

  test('(c) OAuth: resolves by email only when provider verified it (E7), NO claim, returns { invite, finalize, release }', async () => {
    const invite = { id: 'o1', email: 'v@b.co' };
    mockService.assertInvitedByEmail.mockResolvedValue(invite);
    const result = await Eligibility.assertSignupEligible({ email: 'v@b.co', oauth: { emailVerifiedByProvider: true } });
    expect(mockService.assertInvitedByEmail).toHaveBeenCalledWith({ email: 'v@b.co' });
    // OAuth never claims an invite.
    expect(mockService.claim).not.toHaveBeenCalled();
    expect(result.invite).toBe(invite);
    // P8a: the OAuth path's finalize closure also routes through accept — so an
    // OAuth-invited user gets referredBy set + invitation.accepted emitted too.
    await result.finalize('u2');
    expect(mockService.accept).toHaveBeenCalledWith(invite, 'u2');
  });

  test('(c) OAuth: an organization invite joins at once through its link, else waits for the person', async () => {
    const invite = { id: 'o2', email: 'v@b.co', organizationId: 'org1' };
    const oauth = { emailVerifiedByProvider: true, inviteToken: 'tok' };

    mockService.assertInvited.mockResolvedValueOnce(invite);
    const linked = await Eligibility.assertSignupEligible({ email: 'v@b.co', oauth, signupOpen: true });
    expect(mockService.assertInvited).toHaveBeenCalledWith({ token: 'tok', email: 'v@b.co' });
    expect(mockService.assertInvitedByEmail).not.toHaveBeenCalled();
    await linked.finalize('u3');
    expect(mockService.accept).toHaveBeenCalledWith(invite, 'u3');
    expect(mockService.offerMembership).not.toHaveBeenCalled();

    // The token does not resolve for this email: the invite is found by email alone.
    mockService.accept.mockClear();
    mockService.assertInvited.mockResolvedValueOnce(null);
    mockService.assertInvitedByEmail.mockResolvedValueOnce(invite);
    const byEmail = await Eligibility.assertSignupEligible({ email: 'v@b.co', oauth, signupOpen: true });
    await byEmail.finalize('u4');
    expect(mockService.offerMembership).toHaveBeenCalledWith(invite, 'u4');
    expect(mockService.accept).not.toHaveBeenCalled();
  });

  test('(c) OAuth: does NOT resolve an invite when the provider email is unverified (E7)', async () => {
    const result = await Eligibility.assertSignupEligible({ email: 'v@b.co', oauth: { emailVerifiedByProvider: false, inviteToken: 'tok' } });
    expect(mockService.assertInvited).not.toHaveBeenCalled();
    expect(mockService.assertInvitedByEmail).not.toHaveBeenCalled();
    expect(result).toBeNull();
  });

  test('(c) returns null (no result) when ctx carries no carrier on the local path (defensive)', async () => {
    const result = await Eligibility.assertSignupEligible({ email: 'a@b.co' });
    expect(result).toBeNull();
    expect(mockService.assertInvited).not.toHaveBeenCalled();
    expect(mockService.assertInvitedByEmail).not.toHaveBeenCalled();
  });
});

describe('invitations.init — organization removal', () => {
  test('registers an org-removal handler that revokes the org pending invitations', async () => {
    RemovalRegistry._reset();
    await init();
    mockService.revokeForOrganization.mockResolvedValue({ modifiedCount: 1 });
    await RemovalRegistry.runOrganizationRemovedHandlers({ organizationId: 'org1', organization: { _id: 'org1' } });
    expect(mockService.revokeForOrganization).toHaveBeenCalledTimes(1);
    expect(mockService.revokeForOrganization).toHaveBeenCalledWith('org1');
    RemovalRegistry._reset();
  });
});

describe('invitations.init — member removal', () => {
  test('registers a handler that revokes the invitation the member joined through', async () => {
    RemovalRegistry._reset();
    await init();
    mockService.revokeForMember.mockResolvedValue({ modifiedCount: 1 });
    await RemovalRegistry.runBeforeMemberRemovedHandlers({ organizationId: 'org1', userId: 'u1' });
    expect(mockService.revokeForMember).toHaveBeenCalledTimes(1);
    expect(mockService.revokeForMember).toHaveBeenCalledWith('org1', 'u1');
    RemovalRegistry._reset();
  });
});

describe('invitations.init — user removal', () => {
  test('registers a handler that erases the user from the invitations', async () => {
    RemovalRegistry._reset();
    await init();
    await RemovalRegistry.runUserRemovedHandlers({ userId: 'u1', email: 'gone@test.com', emailVerified: true, organizationIds: [] });
    expect(mockService.anonymizeUser).toHaveBeenCalledTimes(1);
    expect(mockService.anonymizeUser).toHaveBeenCalledWith('u1', 'gone@test.com', true);
    RemovalRegistry._reset();
  });
});

describe('invitations.init — signup join', () => {
  test('registers the signup membership resolver with organizations', async () => {
    SignupRegistry._reset();
    await init();
    const target = { organizationId: 'org1', role: 'admin', invitedBy: 'u0' };
    mockService.resolveSignupMembership.mockResolvedValue(target);
    await expect(SignupRegistry.resolveSignupMembership({ id: 'u1', email: 'a@b.co' }, { inviteId: 'i1' })).resolves.toEqual(target);
    expect(mockService.resolveSignupMembership).toHaveBeenCalledWith({ id: 'u1', email: 'a@b.co' }, { inviteId: 'i1' });
    SignupRegistry._reset();
  });

  test('OPEN signup: an ORGANIZATION invite token is CLAIMED even with userFacing off', async () => {
    const invite = { id: 'i9', email: 'a@b.co', organizationId: 'org1' };
    mockService.assertInvited.mockResolvedValue(invite);
    const req = { query: { inviteToken: 'tok' }, body: { email: 'a@b.co' } };
    const result = await Eligibility.assertSignupEligible({ email: 'a@b.co', body: req.body, req, signupOpen: true });
    expect(mockService.claim).toHaveBeenCalledWith('tok');
    expect(result.claimed).toBe(true);
    expect(result.invite).toBe(invite);
  });

  test.each([[true, true], [true, false], [false, true], [false, false]])('emailProven follows the mail proof once claimed (open signup: %s, proof: %s)', async (signupOpen, proven) => {
    const invite = { id: 'i9', email: 'a@b.co', organizationId: 'org1' };
    mockService.assertInvited.mockResolvedValue(invite);
    mockService.provesEmail.mockReturnValue(proven);
    const req = { query: { inviteToken: 'tok.proof' }, body: { email: 'a@b.co' } };
    const result = await Eligibility.assertSignupEligible({ email: 'a@b.co', body: req.body, req, signupOpen });
    expect(mockService.provesEmail).toHaveBeenCalledWith(invite, 'tok.proof');
    expect(result).toMatchObject({ claimed: true, emailProven: proven });
  });

  test('OAuth never relays emailProven (the provider verifies the email)', async () => {
    mockService.assertInvited.mockResolvedValue({ id: 'i9', email: 'v@b.co', organizationId: 'org1' });
    mockService.provesEmail.mockReturnValue(true);
    const result = await Eligibility.assertSignupEligible({ email: 'v@b.co', oauth: { emailVerifiedByProvider: true, inviteToken: 'tok.proof' }, signupOpen: true });
    expect(result.emailProven).toBe(false);
  });

  test('OPEN signup: a lost claim race on an org invite downgrades to unclaimed (never blocks open signup)', async () => {
    mockService.provesEmail.mockReturnValue(true);
    mockService.assertInvited.mockResolvedValue({ id: 'i9', email: 'a@b.co', organizationId: 'org1' });
    mockService.claim.mockRejectedValue(Object.assign(new Error('gone'), { status: 422 }));
    const req = { query: { inviteToken: 'tok' }, body: { email: 'a@b.co' } };
    const result = await Eligibility.assertSignupEligible({ email: 'a@b.co', body: req.body, req, signupOpen: true });
    expect(result.claimed).toBe(false);
    // A lost race proves nothing, even with a valid mail proof (#4408).
    expect(result.emailProven).toBe(false);
  });

  test('OAuth on OPEN signup: an organization invite resolves, a platform invite does not (never burned)', async () => {
    mockService.assertInvitedByEmail.mockResolvedValue({ id: 'i3', email: 'v@b.co', organizationId: 'org1' });
    const orgResult = await Eligibility.assertSignupEligible({ email: 'v@b.co', oauth: { emailVerifiedByProvider: true }, signupOpen: true });
    expect(orgResult.invite.id).toBe('i3');
    mockService.assertInvitedByEmail.mockResolvedValue({ id: 'i4', email: 'v@b.co', organizationId: null });
    const platformResult = await Eligibility.assertSignupEligible({ email: 'v@b.co', oauth: { emailVerifiedByProvider: true }, signupOpen: true });
    expect(platformResult).toBeNull();
  });
});

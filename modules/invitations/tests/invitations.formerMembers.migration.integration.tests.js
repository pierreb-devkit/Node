/**
 * Module dependencies.
 */
import mongoose from 'mongoose';

import { beforeAll, afterAll, describe, test, expect } from '@jest/globals';
import { bootstrap } from '../../../lib/app.js';
import mongooseService from '../../../lib/services/mongoose.js';

import { up, down } from '../migrations/20261211120000-invitation-revoke-former-members.js';

/**
 * Migration `20261211120000-invitation-revoke-former-members`.
 *
 * An accepted organization invitation of a user with no active membership in that
 * organization is revoked, unless they still wait for their first email verification. Verified through the RAW collection driver.
 */
describe('Migration invitation-revoke-former-members:', () => {
  let db;
  const id = () => new mongoose.Types.ObjectId();
  const orgId = id();
  const former = id();
  const member = id();
  const unverified = id();
  const moved = id();
  const requester = id();
  const rows = { former: id(), member: id(), unverified: id(), moved: id(), requester: id(), platform: id(), pending: id() };
  const membershipId = id();
  const requestId = id();

  /**
   * @desc Build a raw accepted invitation
   * @param {string} key - row key
   * @param {Object} fields - fields to override
   * @returns {Object} invitation document
   */
  const invitation = (key, fields) => ({
    _id: rows[key], email: `${key}-fmig@example.com`, token: `fmig-${rows[key]}`, status: 'accepted', organizationId: orgId, expiresAt: new Date(), ...fields,
  });

  /**
   * @desc Read the status of a fixture invitation
   * @param {string} key - row key
   * @returns {Promise<string>} invitation status
   */
  const status = async (key) => (await db.collection('invitations').findOne({ _id: rows[key] })).status;

  beforeAll(async () => {
    await bootstrap();
    ({ db } = mongoose.connection);
    await db.collection('users').insertMany([
      { _id: former, email: `former-${former}@example.com`, emailVerified: true },
      { _id: member, email: `member-${member}@example.com`, emailVerified: true },
      { _id: unverified, email: 'unverified-fmig@example.com', emailVerified: false },
      { _id: moved, email: `moved-${moved}@example.com`, emailVerified: false },
      { _id: requester, email: `requester-${requester}@example.com`, emailVerified: true },
    ]);
    await db.collection('memberships').insertMany([
      { _id: membershipId, organizationId: orgId, userId: member, status: 'active', role: 'member' },
      { _id: requestId, organizationId: orgId, userId: requester, status: 'pending', source: 'join_request', role: 'member' },
    ]);
    await db.collection('invitations').insertMany([
      invitation('former', { acceptedUserId: former }),
      invitation('member', { acceptedUserId: member }),
      invitation('unverified', { acceptedUserId: unverified }),
      invitation('moved', { acceptedUserId: moved }),
      invitation('requester', { acceptedUserId: requester }),
      invitation('platform', { acceptedUserId: former, organizationId: null }),
      invitation('pending', { acceptedUserId: null, status: 'pending' }),
    ]);
    await up();
  });

  afterAll(async () => {
    try {
      await db.collection('invitations').deleteMany({ _id: { $in: Object.values(rows) } });
      await db.collection('memberships').deleteMany({ _id: { $in: [membershipId, requestId] } });
      await db.collection('users').deleteMany({ _id: { $in: [former, member, unverified, moved, requester] } });
    } catch (_) { /* cleanup */ }
    await mongooseService.disconnect();
  });

  test('revokes the invitation of a verified user who is no longer a member', async () => {
    const doc = await db.collection('invitations').findOne({ _id: rows.former });
    expect(doc.status).toBe('revoked');
    expect(doc.revokedAt).toBeInstanceOf(Date);
  });

  test.each(['moved', 'requester'])('revokes the %s invitation (no active membership)', async (key) => {
    expect(await status(key)).toBe('revoked');
  });

  test.each(['member', 'unverified', 'platform'])('keeps the accepted %s invitation', async (key) => {
    expect(await status(key)).toBe('accepted');
  });

  test('keeps a pending invitation', async () => {
    expect(await status('pending')).toBe('pending');
  });

  test('is idempotent', async () => {
    const { revokedAt } = await db.collection('invitations').findOne({ _id: rows.former });
    await up();
    expect((await db.collection('invitations').findOne({ _id: rows.former })).revokedAt).toEqual(revokedAt);
  });

  test('down leaves the revoked invitation as it is', async () => {
    await down();
    expect(await status('former')).toBe('revoked');
  });

  test.each([
    ['organization', 'nope', String(former)],
    ['user', String(orgId), undefined],
  ])('the repository ignores an invalid %s id', async (_name, organizationId, userId) => {
    const { default: InvitationRepository } = await import('../repositories/invitations.repository.js');
    expect(InvitationRepository.revokeAcceptedForMember(organizationId, userId)).toBeNull();
    expect(await status('member')).toBe('accepted');
  });
});

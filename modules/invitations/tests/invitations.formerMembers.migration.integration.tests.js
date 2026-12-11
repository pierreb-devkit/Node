/**
 * Module dependencies.
 */
import mongoose from 'mongoose';

import { beforeAll, afterAll, describe, test, expect } from '@jest/globals';
import { bootstrap } from '../../../lib/app.js';
import mongooseService from '../../../lib/services/mongoose.js';

import { up } from '../migrations/20261211120000-invitation-revoke-former-members.js';

/**
 * Migration `20261211120000-invitation-revoke-former-members`.
 *
 * Only an accepted organization invitation of a verified user with no membership row in
 * that organization is revoked. Verified through the RAW collection driver.
 */
describe('Migration invitation-revoke-former-members:', () => {
  let db;
  const id = () => new mongoose.Types.ObjectId();
  const orgId = id();
  const former = id();
  const member = id();
  const unverified = id();
  const rows = { former: id(), member: id(), unverified: id(), platform: id(), pending: id() };
  const membershipId = id();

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
      { _id: unverified, email: `unverified-${unverified}@example.com`, emailVerified: false },
    ]);
    await db.collection('memberships').insertOne({ _id: membershipId, organizationId: orgId, userId: member, status: 'active', role: 'member' });
    await db.collection('invitations').insertMany([
      invitation('former', { acceptedUserId: former }),
      invitation('member', { acceptedUserId: member }),
      invitation('unverified', { acceptedUserId: unverified }),
      invitation('platform', { acceptedUserId: former, organizationId: null }),
      invitation('pending', { acceptedUserId: null, status: 'pending' }),
    ]);
    await up();
  });

  afterAll(async () => {
    try {
      await db.collection('invitations').deleteMany({ _id: { $in: Object.values(rows) } });
      await db.collection('memberships').deleteOne({ _id: membershipId });
      await db.collection('users').deleteMany({ _id: { $in: [former, member, unverified] } });
    } catch (_) { /* cleanup */ }
    await mongooseService.disconnect();
  });

  test('revokes the invitation of a verified user who is no longer a member', async () => {
    const doc = await db.collection('invitations').findOne({ _id: rows.former });
    expect(doc.status).toBe('revoked');
    expect(doc.revokedAt).toBeInstanceOf(Date);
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
});

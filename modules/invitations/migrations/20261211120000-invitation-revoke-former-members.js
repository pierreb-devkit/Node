/**
 * Module dependencies
 */
import mongoose from 'mongoose';

/**
 * Migration: revoke the accepted organization invitations of people who are no longer
 * members of that organization.
 *
 * An accepted organization invite resolves as a signup join. Removing a member now revokes
 * it (invitations.init.js); this does the same for members who left before that change.
 * One case is kept: an unverified user still on the invited address may be waiting for
 * their first email verification, which is when the join happens.
 *
 * Raw collection driver (house migration style — independent of model registration).
 * Idempotent: a revoked row no longer matches.
 * @returns {Promise<void>} Resolves when the invitations are revoked.
 */
export async function up() {
  const { db } = mongoose.connection;
  const invitations = db.collection('invitations');
  const cursor = invitations.find(
    { status: 'accepted', organizationId: { $ne: null }, acceptedUserId: { $ne: null } },
    { projection: { email: 1, organizationId: 1, acceptedUserId: 1 } },
  );

  let revoked = 0;
  for await (const { _id, email, organizationId, acceptedUserId } of cursor) {
    const membership = await db.collection('memberships').findOne({ organizationId, userId: acceptedUserId, status: 'active' }, { projection: { _id: 1 } });
    if (membership) continue;
    const user = await db.collection('users').findOne({ _id: acceptedUserId }, { projection: { email: 1, emailVerified: 1 } });
    if (!user) continue;
    if (!user.emailVerified && user.email?.toLowerCase() === email) continue; // first verification still to come
    const result = await invitations.updateOne({ _id, status: 'accepted' }, { $set: { status: 'revoked', revokedAt: new Date() } });
    revoked += result.modifiedCount;
  }

  console.info(`[migration] invitation-revoke-former-members: revoked ${revoked} invitation(s)`);
}

/**
 * Down migration: nothing to undo. A revoked row is not told apart from one revoked by a
 * later member removal, and restoring it would re-open the join.
 * @returns {Promise<void>} Resolves at once.
 */
export async function down() {
  console.warn('[migration] invitation-revoke-former-members DOWN: no-op');
}

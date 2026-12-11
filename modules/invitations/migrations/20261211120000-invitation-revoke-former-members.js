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
 * Stored data does not tell a former member from an invitee whose first email verification
 * is still to come, so both are revoked: that invitee gets a personal workspace and is
 * added to the organization by an owner.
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
    { projection: { organizationId: 1, acceptedUserId: 1 } },
  );

  let revoked = 0;
  for await (const { _id, organizationId, acceptedUserId } of cursor) {
    const membership = await db.collection('memberships').findOne({ organizationId, userId: acceptedUserId, status: 'active' }, { projection: { _id: 1 } });
    if (membership) continue;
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

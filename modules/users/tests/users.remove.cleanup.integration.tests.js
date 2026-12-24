/**
 * Module dependencies.
 */
import path from 'path';
import mongoose from 'mongoose';
import { beforeAll, beforeEach, afterEach, afterAll, describe, test, expect } from '@jest/globals';

import { bootstrap } from '../../../lib/app.js';
import mongooseService from '../../../lib/services/mongoose.js';

/**
 * Deleting an account leaves no avatar file and no invitation naming the person (#4502),
 * and touches nothing that belongs to somebody else. Real database, handlers registered at boot.
 */
describe('User removal cleanup integration tests:', () => {
  let UserService;
  let UploadsService;
  let InvitationRepository;
  let User;
  let Invitation;
  let Uploads;
  let UploadsChunks;
  let gone;
  let other;
  const files = [];
  const suffix = Date.now();
  const address = (name) => `user-cleanup-${name}-${suffix}@test.com`;

  /**
   * Store a small avatar file through the real write path.
   * @param {Object} metadata - GridFS metadata (user, organizationId)
   * @returns {Promise<Object>} the stored file document
   */
  const store = async (metadata) => {
    const file = await UploadsService.createFromBuffer(Buffer.from('x'.repeat(64)), 'image/png', 'avatar', metadata);
    files.push(file._id);
    return file;
  };

  /**
   * Insert one invitation row.
   * @param {Object} fields - overrides
   * @returns {Promise<Object>} the invitation document
   */
  const invite = (fields) => Invitation.create({
    email: address('guest'),
    token: new mongoose.Types.ObjectId().toHexString(),
    expiresAt: new Date(Date.now() + 86400000),
    ...fields,
  });

  beforeAll(async () => {
    await bootstrap();
    UserService = (await import(path.resolve('./modules/users/services/users.service.js'))).default;
    UploadsService = (await import(path.resolve('./modules/uploads/services/uploads.service.js'))).default;
    InvitationRepository = (await import(path.resolve('./modules/invitations/repositories/invitations.repository.js'))).default;
    User = mongoose.model('User');
    Invitation = mongoose.model('Invitation');
    Uploads = mongoose.model('Uploads');
    UploadsChunks = mongoose.model('UploadsChunks');
  });

  beforeEach(async () => {
    gone = await User.create({ firstName: 'Gone', lastName: 'User', email: address('gone'), provider: 'local', emailVerified: true });
    other = await User.create({ firstName: 'Other', lastName: 'User', email: address('other'), provider: 'local' });
  });

  afterEach(async () => {
    await User.deleteMany({ _id: { $in: [gone._id, other._id] } });
    await Invitation.deleteMany({ $or: [{ email: { $regex: `-${suffix}@` } }, { invitedBy: other._id }, { acceptedUserId: gone._id }] });
  });

  afterAll(async () => {
    const bucket = new mongoose.mongo.GridFSBucket(mongoose.connection.db, { bucketName: 'uploads' });
    for (const id of files) {
      try { await bucket.delete(id); } catch (_) { /* already removed */ }
    }
    await mongooseService.disconnect();
  });

  test('deletes the avatars of that user only', async () => {
    const mine = [await store({ user: gone._id }), await store({ user: String(gone._id) }),
      // Old avatars carry an organization id, set by the organizations migration.
      await store({ user: gone._id, organizationId: new mongoose.Types.ObjectId() })];
    const kept = await store({ user: other._id });

    await UserService.remove(gone);

    for (const file of mine) {
      expect(await Uploads.countDocuments({ _id: file._id })).toBe(0);
      expect(await UploadsChunks.countDocuments({ files_id: file._id })).toBe(0);
    }
    expect(await Uploads.countDocuments({ _id: kept._id })).toBe(1);
  });

  test('erases the person from the invitations, keeps the rows and the lifetime count', async () => {
    const pending = await invite({ email: gone.email, invitedBy: other._id });
    // Accepted under a former address: only the account id links it to the person.
    const accepted = await invite({ email: address('former'), invitedBy: other._id, acceptedUserId: gone._id, status: 'accepted' });
    const sent = await invite({ invitedBy: gone._id });
    const unrelated = await invite({ email: address('unrelated'), invitedBy: other._id });
    const before = await InvitationRepository.countByInvitedBy(other._id);

    await UserService.remove(gone);

    expect(await Invitation.findById(pending._id).lean()).toMatchObject({ email: '', status: 'revoked', invitedBy: other._id });
    expect(await Invitation.findById(accepted._id).lean()).toMatchObject({ email: '', status: 'accepted', invitedBy: other._id });
    expect(await Invitation.findById(sent._id).lean()).toMatchObject({ email: address('guest'), status: 'pending', invitedBy: null });
    expect(await Invitation.findById(unrelated._id).lean()).toMatchObject({ email: address('unrelated'), status: 'pending', invitedBy: other._id });
    expect(await InvitationRepository.countByInvitedBy(other._id)).toBe(before);
  });

  test('an address never verified does not cancel an invitation sent to it', async () => {
    await User.updateOne({ _id: gone._id }, { $set: { emailVerified: false } });
    const pending = await invite({ email: gone.email, invitedBy: other._id });

    await UserService.remove(await User.findById(gone._id));

    expect(await User.countDocuments({ _id: gone._id })).toBe(0);
    expect(await Invitation.findById(pending._id).lean()).toMatchObject({ email: gone.email, status: 'pending' });
  });

  test('rolling back a failed signup keeps the invitation usable', async () => {
    const pending = await invite({ email: gone.email, invitedBy: other._id });

    await UserService.remove(gone, { rollback: true });

    expect(await User.countDocuments({ _id: gone._id })).toBe(0);
    expect(await Invitation.findById(pending._id).lean()).toMatchObject({ email: gone.email, status: 'pending' });
  });
});

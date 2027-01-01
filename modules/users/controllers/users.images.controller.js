/**
 * Module dependencies
 */
import AppError from '../../../lib/helpers/AppError.js';
import errors from '../../../lib/helpers/errors.js';
import responses from '../../../lib/helpers/responses.js';
import logger from '../../../lib/services/logger.js';
import UploadsService from '../../uploads/services/uploads.service.js';
import UserService from '../services/users.service.js';

/**
 * @desc Delete the user's current avatar file, but only when that stored
 *   upload belongs to the user (`metadata.user`). A file owned by anyone else
 *   is left untouched. Called once the user no longer points to the file, so it never
 *   rejects: a failure is logged with the file name, and the saved change stands.
 * @param {Object} user - the authenticated user's `_id` and the `avatar` to delete
 * @returns {Promise<void>}
 */
const removeOwnAvatarFile = async (user) => {
  if (!user?.avatar) return;
  try {
    const upload = await UploadsService.get(user.avatar);
    if (!upload) return;
    if (!upload.metadata?.user) return;
    if (String(upload.metadata.user) !== String(user._id)) return;
    await UploadsService.remove(upload);
  } catch (err) {
    logger.warn('users.removeOwnAvatarFile failed', { filename: user.avatar, message: err?.message, stack: err?.stack });
  }
};

/**
 * @desc Endpoint to ask the service to update a user profile avatar
 * @param {Object} req - Express request object
 * @param {Object} res - Express response object
 * @returns {Promise<void>} resolves once the response has been sent; the
 *   success path replies from inside `req.login`'s callback, so nothing is
 *   returned to the caller.
 */
const updateAvatar = async (req, res) => {
  try {
    // catch multerErr — curated to `{ message }` only (issue #4059, ninth site:
    // a raw Multer error was forwarded wholesale, the identical anti-pattern the
    // other eight call sites were fixed for). Multer attaches its own `code`
    // (e.g. `LIMIT_FILE_SIZE`) and `field` on top of `message`; only `message`
    // is a deliberate, human-readable reason worth publishing.
    if (req.multerErr) throw new AppError(req.multerErr.message, { status: 422, code: 'SERVICE_ERROR', details: { message: req.multerErr.message } });
    const previous = { _id: req.user._id, avatar: req.user.avatar };
    // update user
    const user = await UserService.update(req.user, { avatar: req.file.filename });
    // delete old image once the user no longer points to it (only if it belongs to this user)
    await removeOwnAvatarFile(previous);
    // reload playload
    req.login(user, { session: false }, (errLogin) => {
      if (errLogin) return responses.error(res, 400, 'Bad Request', errors.getMessage(errLogin))(errLogin);
      return responses.success(res, 'profile avatar updated')(user);
    });
  } catch (err) {
    responses.error(res, undefined, undefined, errors.getMessage(err))(err);
  }
};

/**
 * @desc Endpoint to ask the service to remove a user profile avatar
 * @param {Object} req - Express request object
 * @param {Object} res - Express response object
 * @returns {Promise<void>} resolves once the response has been sent; the
 *   success path replies from inside `req.login`'s callback, so nothing is
 *   returned to the caller.
 */
const removeAvatar = async (req, res) => {
  try {
    const previous = { _id: req.user._id, avatar: req.user.avatar };
    // update user
    const user = await UserService.update(req.user, { avatar: '' });
    await removeOwnAvatarFile(previous);
    // reload playload
    req.login(user, { session: false }, (errLogin) => {
      if (errLogin) return responses.error(res, 400, 'Bad Request', errors.getMessage(errLogin))(errLogin);
      return responses.success(res, 'profile avatar updated')(user);
    });
  } catch (err) {
    responses.error(res, undefined, undefined, errors.getMessage(err))(err);
  }
};

export default {
  updateAvatar,
  removeAvatar,
};

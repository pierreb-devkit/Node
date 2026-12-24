/**
 * Module dependencies
 */
import mongoose from 'mongoose';

/** The only keys this migration removes: `google` and `apple` are the providers of the stack. */
const TOKEN_PATHS = ['providerData', 'additionalProvidersData.google', 'additionalProvidersData.apple'].flatMap((path) => [
  `${path}.accessToken`,
  `${path}.refreshToken`,
]);

/**
 * Migration: remove the provider tokens kept by earlier Google and Apple sign-ins.
 *
 * The strategies no longer store them and nothing reads them. The rest of the profile stays:
 * a sign-in finds its account with `sub`.
 *
 * Raw collection driver (independent of model registration). Idempotent: a cleaned account no
 * longer matches. Logs a count only, never a value.
 * @returns {Promise<void>} Resolves when the keys are removed.
 */
export async function up() {
  const result = await mongoose.connection.db.collection('users').updateMany(
    { $or: TOKEN_PATHS.map((path) => ({ [path]: { $exists: true } })) },
    { $unset: Object.fromEntries(TOKEN_PATHS.map((path) => [path, ''])) },
  );
  console.info(`[migration] users-drop-provider-tokens: cleaned ${result.modifiedCount} account(s)`);
}

/**
 * Down migration: nothing to undo, a removed token cannot be restored.
 * @returns {Promise<void>} Resolves at once.
 */
export async function down() {
  console.warn('[migration] users-drop-provider-tokens DOWN: no-op');
}

/**
 * Module dependencies
 */
import mongoose from 'mongoose';

/** The providers of the stack. An account of another provider is not touched. */
const PROVIDERS = ['google', 'apple'];

/**
 * @desc Remove the two token keys under one path
 * @param {string} path - path of the provider profile in the account
 * @param {Object} [filter] - extra condition on the account
 * @returns {Promise<number>} number of accounts changed
 */
const dropTokens = async (path, filter = {}) => {
  const keys = [`${path}.accessToken`, `${path}.refreshToken`];
  const result = await mongoose.connection.db.collection('users').updateMany(
    { ...filter, $or: keys.map((key) => ({ [key]: { $exists: true } })) },
    { $unset: Object.fromEntries(keys.map((key) => [key, ''])) },
  );
  return result.modifiedCount;
};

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
  let cleaned = await dropTokens('providerData', { provider: { $in: PROVIDERS } });
  for (const provider of PROVIDERS) cleaned += await dropTokens(`additionalProvidersData.${provider}`);
  console.info(`[migration] users-drop-provider-tokens: cleaned ${cleaned} provider profile(s)`);
}

/**
 * Down migration: nothing to undo, a removed token cannot be restored.
 * @returns {Promise<void>} Resolves at once.
 */
export async function down() {
  console.warn('[migration] users-drop-provider-tokens DOWN: no-op');
}

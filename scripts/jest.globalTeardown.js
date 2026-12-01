/**
 * Jest global teardown — drops every test database of this run after the suite finishes.
 * Companion to `scripts/jest.globalSetup.js` (#3476) and the per-pid DB suffix
 * `_p<pid>_w<workerId>` applied in `config/index.js` (#3563). Without teardown,
 * every jest run leaves its databases on the local mongod and they accumulate
 * indefinitely (#4367).
 *
 * One run writes several databases: `_w0` (globalSetup, main process) and one
 * `_w<id>` per jest worker. They all share the run pid (globalSetup exports it
 * to the workers), so the teardown lists the databases and drops every
 * `<base>_p<pid>_w<n>`. A pid prefix of another run (`_p12` vs `_p123`) never
 * matches: the pattern is anchored.
 *
 * The drop goes through a dedicated connection with no registered model: on
 * the default mongoose connection, the models imported by globalSetup would
 * auto-create their collections again right after `dropDatabase()`.
 *
 * Safety guards mirror globalSetup, but only warn and skip (a teardown never
 * throws; globalSetup already aborts a run on a non-test DB name, #4335):
 *   1. Refuse to drop anything when `NODE_ENV !== 'test'`.
 *   2. Refuse when the resolved DB name does not contain `test`
 *      (case-insensitive).
 *
 * Failures are swallowed — an offline mongod after the suite ran (e.g. the
 * developer killed it manually) must not fail the jest exit code.
 */
import mongoose from 'mongoose';
import dbNameOf from './jest.dbName.js';

/**
 * Names of this run's databases among the listed ones.
 * @param {string} dbName - resolved DB name, e.g. `NodeTest_p123_w0`
 * @param {string[]} names - every database name on the server
 * @returns {string[]} `<base>_p<pid>_w<n>` names of the run, or `[dbName]` when the name carries no worker suffix
 */
const runDbNames = (dbName, names) => {
  const prefix = /^(.*_p\d+_w)\d+$/.exec(dbName)?.[1];
  if (!prefix) return [dbName];
  const escaped = prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(`^${escaped}\\d+$`);
  return names.filter((name) => pattern.test(name));
};

/**
 * Jest global teardown entry point — drops the run's test DBs resolved from config.
 * @returns {Promise<void>} Resolves once the guard check completes and, when
 * guards pass and Mongo is reachable, once the databases have been dropped and
 * the connection closed. Never rejects.
 */
export default async () => {
  if (process.env.NODE_ENV !== 'test') {
    console.warn(
      `[jest.globalTeardown] Refusing to drop DB: NODE_ENV is "${process.env.NODE_ENV}", expected "test". Skipping drop.`,
    );
    return;
  }
  try {
    const config = (await import('../config/index.js')).default;
    const dbName = dbNameOf(config.db.uri);
    if (!/test/i.test(dbName)) {
      console.warn(
        `[jest.globalTeardown] Refusing to drop "${dbName}": name does not match /test/i. Aborting.`,
      );
      return;
    }
    const conn = await mongoose.createConnection(config.db.uri).asPromise();
    try {
      const { databases } = await conn.client.db().admin().listDatabases({ nameOnly: true });
      for (const name of runDbNames(dbName, databases.map((db) => db.name))) {
        await conn.client.db(name).dropDatabase();
      }
    } finally {
      await conn.close();
    }
  } catch (err) {
    // MongoDB unreachable or drop failed — log so silent failures don't hide
    // accumulating orphan DBs in CI logs, but never fail the suite exit code.
    console.warn(`[jest.globalTeardown] Skipped drop: ${err && err.message ? err.message : err}`);
  }
};

/**
 * Module dependencies.
 */
import chalk from 'chalk';
import nodeHttp from 'http';
import nodeHttps from 'https';

import config from '../config/index.js';
import logger from './services/logger.js';
import express from './services/express.js';
import mongooseService from './services/mongoose.js';
import migrations from './services/migrations.js';
import AnalyticsService from './services/analytics.js';
import { closeLimiters } from './middlewares/rateLimiter.js';

// Establish a MongoDB connection, instantiating all models
const startMongoose = async () => {
  try {
    await mongooseService.loadModels();
    const connection = await mongooseService.connect();
    // connect() resolving only means the socket is up — autoIndex builds still
    // run in the background. Wait for every model's indexes to finish before
    // this function (and therefore bootstrap/start) resolves, so nothing can
    // write through a unique-index idempotency guard before it exists (#3990).
    await mongooseService.awaitIndexBuilds();
    return connection;
  } catch (e) {
    throw new Error(e);
  }
};

/**
 * Establish ExpressJS powered web server
 * @return {Promise<import('express').Express>} app
 */
const startExpress = async () => {
  try {
    const app = await express.init();
    return app;
  } catch (e) {
    throw new Error(e);
  }
};

/**
 * Bootstrap the required services
 *
 * In test mode (--runInBand, single process), subsequent calls skip the
 * migrations step by checking the `DEVKIT_MIGRATIONS_RAN` environment variable.
 * That variable is set by `scripts/jest.globalSetup.js` which runs ONCE before
 * any test vm context is created. Keys set on process.env in globalSetup are
 * included in jest's protectProperties() sweep and survive per-suite vm context
 * teardown unchanged — unlike module-scope vars or globalThis which are reset
 * per test file under --experimental-vm-modules.
 *
 * Migrations are DB-backed and idempotent; skipping the glob scan + DB
 * round-trip on 2nd+ suite bootstraps saves ≈ 100 ms × 18 suites ≈ 1.8 s
 * and avoids redundant file-read accumulation under --experimental-vm-modules.
 *
 * Each test suite still gets a fresh Express app and mongoose connection so
 * per-suite module state (e.g. config mutations in tests) is correctly isolated.
 *
 * In production / non-test environments the env flag is never set, so behaviour
 * is unchanged.
 *
 * @returns {Promise<{db: object, app: object}>} Resolves with db and app instances
 */
const bootstrap = async () => {
  let db;
  let app;

  try {
    db = await startMongoose();
    // DEVKIT_MIGRATIONS_RAN is set by jest.globalSetup.js before any vm context
    // is created, so it persists across all test suite vm context teardown cycles.
    // Falls through to migrations.run() when globalSetup failed or flag is absent.
    // Scoped to NODE_ENV=test so the flag cannot accidentally skip migrations in
    // production or dev (e.g. when --env-file-if-exists=.env injects it).
    const migrationsAlreadyRan =
      process.env.NODE_ENV === 'test' && process.env.DEVKIT_MIGRATIONS_RAN === '1';
    if (!migrationsAlreadyRan) {
      await migrations.run();
    } else {
      // globalSetup already ran migrations on a DB that may differ from the one
      // this suite connects to (e.g. a per-worker DB identified by JEST_WORKER_ID,
      // or the same base DB when running with --runInBand). Ensure the unique
      // index on Migration.name exists in the currently-connected DB so
      // duplicate-rejection works correctly (e.g. migrations.integration.tests.js).
      // On the base DB this is a harmless no-op — indexes already exist after
      // globalSetup ran migrations.run().
      await migrations.ensureMigrationIndexes();
    }
    app = await startExpress();
  } catch (e) {
    throw new Error(`unable to initialize Mongoose or ExpressJS : ${e}`);
  }

  return {
    db,
    app,
  };
};

/**
 * @desc Log server configuration and SaaS readiness summary to console.
 * @returns {Promise<void>}
 */
const logConfiguration = async () => {
  // Create server URL
  const server = `${(config.secure && config.secure.credentials ? 'https://' : 'http://') + config.api.host}:${config.api.port}`;
  // Logging initialization
  logger.info(chalk.green(config.app.title));
  logger.info(chalk.green(`Environment:     ${process.env.NODE_ENV ? process.env.NODE_ENV : 'development'}`));
  logger.info(chalk.green(`Server:          ${server}`));
  const safeUri = config.db.uri.replace(/\/\/[^@]+@/, '//***:***@');
  logger.info(chalk.green(`Database:        ${safeUri}`));
  if (config.cors.origin.length > 0) logger.info(chalk.green(`Cors:            ${config.cors.origin}`));

  // SaaS readiness summary (skip in test to keep output clean)
  if (process.env.NODE_ENV !== 'test') {
    try {
      const { default: HomeService } = await import('../modules/home/services/home.service.js');
      const checks = HomeService.getReadinessStatus();

      // The billing row only asserts the key is PRESENT. When it is, spend one request proving it
      // actually works, so a revoked or expired key is visible here instead of on the first charge.
      // Gating on the row already being `ok` is also what keeps billing removable: without it the
      // row is `warning` and no billing code is ever imported.
      const billingRow = checks.find((c) => c.category === 'billing');
      if (billingRow?.status === 'ok') {
        try {
          const { default: getStripe, validateStripeKey } = await import('../modules/billing/lib/billing.stripe.js');
          Object.assign(billingRow, await validateStripeKey(getStripe()));
        } catch (err) {
          // Own try/catch: a missing module or a network failure must not take the whole summary down.
          // validateStripeKey() never throws, so only an import or getStripe() failure reaches here.
          Object.assign(billingRow, {
            status: 'warning',
            message: `Stripe key could not be validated (${err?.message ?? 'unknown error'})`,
          });
        }
      }

      logger.info(chalk.green('SaaS Readiness:'));
      checks.forEach((c) => {
        let icon;
        if (c.status === 'error') icon = chalk.red('ERR');
        else if (c.status === 'ok') icon = chalk.green('OK');
        else icon = chalk.yellow('WARN');
        const line = `  ${icon}  ${c.category.padEnd(12)} ${c.message}`;
        // A failure logged at info level is the silence this check exists to break.
        if (c.status === 'error') logger.error(line);
        else logger.info(line);
      });
    } catch (err) {
      logger.warn(chalk.yellow(`  SaaS readiness check failed: ${err.message}`), err);
    }
  }
};

// Boot up the server
const start = async () => {
  let db;
  let app;
  let http;

  try {
    ({ db, app } = await bootstrap());
  } catch (e) {
    throw new Error(e);
  }

  try {
    if (config.secure && config.secure.credentials)
      http = await nodeHttps.createServer(config.secure.credentials, app).setTimeout(config.api.timeout).listen(config.api.port, config.api.host);
    else http = await nodeHttp.createServer(app).setTimeout(config.api.timeout).listen(config.api.port, config.api.host);
    await logConfiguration();
    return {
      db,
      app,
      http,
    };
  } catch (e) {
    throw new Error(e);
  }
};

const FORCE_SHUTDOWN_TIMEOUT_MS = 5000;

/**
 * Gracefully shut down the server, disconnecting services before exiting.
 * If the server promise rejects (e.g. failed to start), logs the error and exits.
 * A forced exit is triggered after {@link FORCE_SHUTDOWN_TIMEOUT_MS} ms if shutdown hangs.
 *
 * @param {Promise<{http: import('http').Server}>} server - Promise returned by {@link start}
 * @returns {Promise<void>} Resolves when shutdown is initiated (process exits via callback)
 */
const shutdown = async (server) => {
  // Force exit if graceful shutdown hangs
  const forceTimeout = setTimeout(() => {
    logger.error(chalk.red('Forced shutdown (timeout)'));
    process.exit(1);
  }, FORCE_SHUTDOWN_TIMEOUT_MS);
  forceTimeout.unref();

  try {
    const value = await server;
    await AnalyticsService.shutdown();
    await closeLimiters();
    await mongooseService.disconnect();
    value.http.close((err) => {
      if (err) {
        logger.error(chalk.red('Error on server close.'), err);
        process.exitCode = 1;
      } else {
        logger.info(chalk.yellow('Server closed'));
      }
      process.exit();
    });
  } catch (err) {
    logger.error(chalk.red('Shutdown error: server never started or shutdown failed'), err);
    process.exit(1);
  }
};

export { bootstrap, start, shutdown };

'use strict';

require('dotenv').config();

const { createApp } = require('./app');
const config = require('./config');
const logger = require('./logger');
const { connectDb } = require('./db/mongodb');

const maintenance = require('./jobs/maintenance');

async function main() {
  const app = createApp();

  try {
    await connectDb();
  } catch (err) {
    logger.error('[Boot] Failed to connect to MongoDB:', err.message);
    process.exit(1);
  }

  app.listen(config.port, '0.0.0.0', () => {
    logger.info(`[Boot] SurfArr API listening on port ${config.port}`);
    logger.info(`[Boot] Channel lineup: ${config.gridMode === 'auto' ? 'auto (channels with videos are on)' : 'static (built-in list)'}`);
    logger.info(`[Boot] Environment: ${config.nodeEnv}`);
    logger.info(`[Boot] Rate limit: ${config.rateLimit.max} req / ${config.rateLimit.windowMs / 60000} min`);
    logger.info(`[Boot] Auth: open (no API key required)`);
    maintenance.scheduleMaintenance();
  });

  // Graceful shutdown
  const shutdown = async (signal) => {
    logger.info(`[Shutdown] Received ${signal}. Closing server...`);
    process.exit(0);
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

main().catch((err) => {
  console.error('Fatal startup error:', err);
  process.exit(1);
});
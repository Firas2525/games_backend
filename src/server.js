import app from './app.js';
import { connectDB } from './config/db.js';
import { ENV } from './config/env.js';
import { autoSyncOnStartup } from './modules/products/products.service.js';
import { ensureShortUserCodes } from './modules/users/users.service.js';
import { User } from './modules/users/users.model.js';
import { startBackgroundOrderSyncWorker } from './modules/orders/orders.service.js';
import {
  runBannerImagesMigration,
  optimizeProductIndexes,
} from './modules/banners/banners.controller.js';

const startServer = async () => {
  // Connect to Database
  await connectDB();

  // Sparse unique indexes exclude missing apiKey fields, but index explicit null values.
  try {
    const result = await User.updateMany(
      { apiKey: { $type: 'null' } },
      { $unset: { apiKey: 1 } }
    );
    if (result.modifiedCount > 0) {
      console.log(`[Startup] Removed ${result.modifiedCount} null API keys.`);
    }
  } catch (error) {
    console.warn('[Startup API Key Cleanup Warning]:', error.message);
  }

  // Ensure all users have short unique 6-digit codes
  ensureShortUserCodes();

  // Run catalog synchronization & categorization on startup
  autoSyncOnStartup();

  // Start background order sync worker for real-time order completion
  startBackgroundOrderSyncWorker();

  // Periodic check: triggers daily sync once 24h have elapsed while server stays awake
  setInterval(() => {
    import('./modules/products/products.service.js')
      .then((m) => m.checkAndRunDailySync())
      .catch((e) => console.warn('[HourlySyncCheck Error]:', e.message));
  }, 60 * 60 * 1000);

  // Zero-Downtime background migration & index optimization
  setTimeout(() => {
    runBannerImagesMigration().catch((e) =>
      console.warn('[Startup Cloudinary Migration Warning]:', e.message)
    );
    optimizeProductIndexes({ method: 'INTERNAL' }, { json: () => {} }, () => {}).catch((e) =>
      console.warn('[Startup Index Optimization Warning]:', e.message)
    );
  }, 10000);

  // Listen on PORT (Render sets process.env.PORT automatically)
  const server = app.listen(ENV.PORT, () => {
    console.log(`===============================================`);
    console.log(`🚀 Games Backend Server is running!`);
    console.log(`📡 URL: http://localhost:${ENV.PORT}`);
    console.log(`🏥 Health Check: http://localhost:${ENV.PORT}/health`);
    console.log(`⚙️  Environment: ${ENV.NODE_ENV}`);
    console.log(`===============================================`);
  });

  // Graceful shutdown handling
  const shutdown = () => {
    console.log('\n🛑 Gracefully shutting down...');
    server.close(() => {
      console.log('💥 Process terminated');
      process.exit(0);
    });
  };

  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
};

startServer();

import { buildApp } from './app.js';
import { config } from './config.js';
import { runMigrations } from './db/migrate.js';
import { closePool } from './db/pool.js';
import { runJobOnceForDay } from './modules/settings/audit.service.js';

async function main() {
  const ran = await runMigrations('up');
  if (ran.length > 0) {
    console.log(`Applied migrations: ${ran.join(', ')}`);
  }

  const app = await buildApp({ enableStatic: true, logger: !config.isProd });
  await app.listen({ port: config.port, host: config.host });
  console.log(`MUSE MBT CRM server running on http://${config.host}:${config.port} (demoMode=${config.demoMode})`);

  // Lightweight DB-backed scheduler tick (idempotent per day)
  const tick = async () => {
    try {
      await runJobOnceForDay('repeating_work');
      await runJobOnceForDay('access_expiry');
      await runJobOnceForDay('cleanup');
    } catch (err) {
      console.error('Background job tick failed:', err);
    }
  };
  void tick();
  const interval = setInterval(tick, 15 * 60 * 1000);
  interval.unref();

  const shutdown = async () => {
    clearInterval(interval);
    await app.close();
    await closePool();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error('Fatal startup error:', err);
  process.exit(1);
});

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pool, closePool } from './pool.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_DIR = path.join(__dirname, 'migrations');

async function ensureMigrationsTable() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      id text PRIMARY KEY,
      applied_at timestamptz NOT NULL DEFAULT now()
    );
  `);
}

export async function runMigrations(direction: 'up' | 'down' = 'up'): Promise<string[]> {
  await ensureMigrationsTable();
  const files = await fs.readdir(MIGRATIONS_DIR);
  const suffix = direction === 'up' ? '.up.sql' : '.down.sql';
  const migrationIds = files
    .filter((f) => f.endsWith(suffix))
    .map((f) => f.slice(0, -suffix.length))
    .sort();

  const appliedRes = await pool.query<{ id: string }>('SELECT id FROM schema_migrations ORDER BY id');
  const appliedSet = new Set(appliedRes.rows.map((r) => r.id));
  const executed: string[] = [];

  if (direction === 'up') {
    for (const id of migrationIds) {
      if (appliedSet.has(id)) continue;
      const sql = await fs.readFile(path.join(MIGRATIONS_DIR, `${id}.up.sql`), 'utf8');
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query(sql);
        await client.query('INSERT INTO schema_migrations (id) VALUES ($1)', [id]);
        await client.query('COMMIT');
        executed.push(id);
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }
    }
  } else {
    const appliedSorted = [...appliedSet].sort().reverse();
    const lastApplied = appliedSorted[0];
    if (!lastApplied) return executed;
    const downPath = path.join(MIGRATIONS_DIR, `${lastApplied}.down.sql`);
    const sql = await fs.readFile(downPath, 'utf8');
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(sql);
      await client.query('DELETE FROM schema_migrations WHERE id = $1', [lastApplied]);
      await client.query('COMMIT');
      executed.push(lastApplied);
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  return executed;
}

const isCli = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isCli) {
  const dir = process.argv[2] === 'down' ? 'down' : 'up';
  runMigrations(dir)
    .then((ran) => {
      console.log(ran.length > 0 ? `Migrations (${dir}): ${ran.join(', ')}` : `No migrations to run (${dir}).`);
      return closePool();
    })
    .catch((err) => {
      console.error('Migration failed:', err);
      process.exit(1);
    });
}

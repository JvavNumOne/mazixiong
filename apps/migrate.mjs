import { openDatabase, migrate } from './database.mjs';
const pool = openDatabase(process.env.MIGRATION_DATABASE_URL || process.env.DATABASE_URL);
try {
  await migrate(pool);
} finally {
  await pool.end();
}

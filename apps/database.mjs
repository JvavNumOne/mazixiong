import pg from 'pg';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { indexExistingChapters, indexWritingMemory } from './writing-index.mjs';

export const digest = value => createHash('sha256').update(value).digest('hex');
export const json = JSON.stringify;

export function openDatabase(connectionString = process.env.DATABASE_URL) {
  if (!connectionString) throw new Error('缺少 DATABASE_URL。');
  return new pg.Pool({ connectionString, max: 12, connectionTimeoutMillis: 5000 });
}

export async function transaction(pool, workspace, work) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    if (workspace) await client.query("SELECT set_config('leafdraft.workspace', $1, true)", [workspace]);
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

export async function migrate(pool, { vector = process.env.LEAFDRAFT_VECTOR !== 'off' } = {}) {
  const migrations = ['001_workspace.sql', '002_accounts_points.sql', '003_recharges.sql', '004_model_settings.sql', '005_local_codex.sql', '006_writing_index.sql', '007_drama_projects.sql', '008_drama_jobs.sql', '009_admin.sql', '010_super_admin.sql', '011_cinema.sql', '012_cinema_classics.sql', '013_writing_memory.sql'];
  const vectorSql = vector ? await readFile(new URL('../db/vector.sql', import.meta.url), 'utf8') : '';
  await transaction(pool, null, async client => {
    await client.query('SELECT pg_advisory_xact_lock(612944317)');
    await client.query('CREATE TABLE IF NOT EXISTS leafdraft_migrations (version int PRIMARY KEY)');
    for (const [index, name] of migrations.entries()) {
      const version = index + 1;
      const { rowCount } = await client.query('SELECT 1 FROM leafdraft_migrations WHERE version=$1', [version]);
      if (!rowCount) {
        await client.query(await readFile(new URL(`../db/${name}`, import.meta.url), 'utf8'));
        if (name === '006_writing_index.sql') await indexExistingChapters(client);
        if (name === '013_writing_memory.sql') await indexWritingMemory(client);
        if (name === '012_cinema_classics.sql') {
          const { seedClassics } = await import('./cinema-classics.mjs');
          await seedClassics(client);
        }
        await client.query('INSERT INTO leafdraft_migrations(version) VALUES($1)', [version]);
      }
    }
    if (vectorSql) await client.query(vectorSql);
  });
}

export class HttpError extends Error {
  constructor(statusCode, message, details) {
    super(message);
    this.statusCode = statusCode;
    this.details = details;
  }
}

export const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
export const validId = value => typeof value === 'string' && /^[\p{L}\p{N}_:.\-]{1,120}$/u.test(value);
export function requireId(value) {
  if (!validId(value)) throw new HttpError(400, '编号格式无效。');
  return value;
}

export async function idempotent(client, workspace, kind, key, payload, fn) {
  requireId(key);
  const hash = digest(json(payload));
  await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`${workspace}/${kind}/${key}`]);
  const prior = (await client.query('SELECT digest,result FROM requests WHERE workspace_id=$1 AND kind=$2 AND id=$3', [workspace, kind, key])).rows[0];
  if (prior) {
    if (prior.digest !== hash) throw new HttpError(409, '该操作编号已用于另一份数据。');
    return prior.result;
  }
  const result = await fn();
  await client.query('INSERT INTO requests(workspace_id,kind,id,digest,result) VALUES ($1,$2,$3,$4,$5)', [workspace, kind, key, hash, json(result)]);
  return result;
}

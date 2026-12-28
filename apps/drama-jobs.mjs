import { randomUUID } from 'node:crypto';
import { maxTextConcurrency, maxImageConcurrency } from '../public/drama/adaptation.js';
import { terminalMediaError } from '../public/drama/production.js';
import { HttpError, json, requireId, transaction } from './database.mjs';
import { mediaAddress } from './drama-media.mjs';
import { mediaProviders, saveProviders } from './drama-cloud.mjs';
import { mediaFiles } from './drama-files.mjs';
import { bindModel, planJob, runJob, resizeJob } from './drama-runner.mjs';

const fields = `id,book_id AS book,status,spec->>'title' AS title,spec->>'action' AS action,
  CASE WHEN spec->'media'->>'provider'='tencent' THEN jsonb_build_object(
    'provider','tencent', 'model',spec->>'model', 'version',spec->'media'->>'version',
    'mode',spec->'media'->>'mode', 'audio',spec->'media'->>'audio', 'size',spec->'media'->>'size',
    'continuation',spec->'media'->>'continuation',
    'estimate',spec->'voice'->'estimate', 'format',spec->'format', 'indices',spec->'clipIndices', 'episode',spec->'episode',
    'portraitLinks',spec->'portraitLinks', 'imageVersions',spec->'imageVersions','movieIndices',spec->'movieIndices') END AS pricing,
  spec->>'model' AS model,progress,error,updated_at AS "updatedAt",clock_timestamp() AS "serverTime"`;
const active = (status) => status && !['completed', 'cancelled'].includes(status);
const changed = () => new HttpError(409, '任务或项目已在别处更新，请刷新后查看最新进度。');
const lost = Symbol('lease ended');
const leaseLength = "interval '90 seconds'";
const lease = 'clock_timestamp()+' + leaseLength;

// Catalog-only jobs don't need to load the manuscript snapshot into the worker.
async function jobSource(c, key, action, lock = false) {
  const snapshot = ['organize', 'voice'].includes(action) ? '(snapshot IS NOT NULL) AS snapshot' : 'snapshot';
  return (
    await c.query(
      `SELECT revision,project,${snapshot} FROM drama_projects WHERE workspace_id=$1 AND book_id=$2${lock ? ' FOR UPDATE' : ''}`,
      key,
    )
  ).rows[0];
}

export function dramaJobs(app, { pool, models, env }) {
  mediaFiles(app, pool, env);
  // Transient output counters belong to the worker holding the current lease.
  // Never advance updated_at, completed steps or a project revision for a delta.
  const observers = new Map();
  let saving = Promise.resolve();
  app.put('/api/drama/media', { bodyLimit: 32768 }, async (request) => {
    const workspace = request.user.workspace;
    if (request.body?.workspace !== workspace) throw changed();
    const result = saving.then(() => saveProviders(env, workspace, request.body.settings));
    saving = result.catch(() => {});
    return result;
  });
  const path = '/api/drama/jobs';
  app.get(path, async (request, reply) => {
    const workspace = request.user.workspace;
    if (request.query.workspace !== workspace) throw changed();
    reply.header('cache-control', 'no-store');
    const providers = await mediaProviders(env, workspace);
    return transaction(pool, workspace, async (c) => ({
      providers,
      mediaAddress: mediaAddress(env, workspace),
      maxTextConcurrency,
      maxImageConcurrency,
      canOrganize: true,
      movieClips: true,
      scriptVersions: true,
      scriptAssetLock: true,
      scriptMerge: true,
      jobs: (
        await c.query(`SELECT ${fields},
          (SELECT json_build_object('at', due - ${leaseLength}, 'token', token)
           FROM drama_dispatch d WHERE d.id=drama_jobs.id AND d.workspace_id=$1 AND token IS NOT NULL) AS worker
          FROM drama_jobs WHERE workspace_id=$1 ORDER BY updated_at DESC`, [workspace])
      ).rows.map(({ worker, ...job }) => {
        if (!worker || !['running', 'pausing'].includes(job.status)) return job;
        const owner = observers.get(job.id);
        return { ...job, workerAt: worker.at,
          activity: owner?.token === worker.token ? Array.from(owner.activity, (stats) => ({ ...stats })) : [] };
      }),
    }));
  });
  app.post(path + '/:book', { bodyLimit: 2 * 1024 * 1024 }, async (request) => {
    const workspace = request.user.workspace,
      book = requireId(request.params.book);
    const body = request.body;
    if (body?.workspace !== workspace) throw changed();
    const result = await transaction(pool, workspace, async (c) => {
      const key = [workspace, book];
      // All commands lock the same job before touching the project or ticket.
      const current = (await c.query('SELECT * FROM drama_jobs WHERE workspace_id=$1 AND book_id=$2 FOR UPDATE', key))
        .rows[0];
      if (body.command === 'start') {
        if (active(current?.status)) throw changed();
        const row = await jobSource(c, key, body.action, true);
        if (!row || body.revision !== row.revision) throw changed();
        const { spec, progress } = await planJob(c, models, env, workspace, row, body);
        const id = randomUUID();
        await c.query('UPDATE drama_projects SET revision=revision+1 WHERE workspace_id=$1 AND book_id=$2', key);
        await c.query(
          `INSERT INTO drama_jobs (workspace_id,book_id,id,status,spec,progress)
          VALUES ($1,$2,$3,'queued',$4,$5)
          ON CONFLICT (workspace_id,book_id) DO UPDATE SET id=EXCLUDED.id,status='queued',spec=EXCLUDED.spec,
          progress=EXCLUDED.progress,error='',created_at=now(),updated_at=now()`,
          [...key, id, json(spec), json(progress)],
        );
        await c.query('INSERT INTO drama_dispatch(id,workspace_id) VALUES($1,$2)', [id, workspace]);
      } else {
        if (!current || body.jobId !== current.id) throw changed();
        const { id, status, spec, progress } = current;
        const next = {
          pause: { queued: 'paused', running: 'pausing' },
          resume: { paused: 'queued' },
          retry: { failed: 'queued' },
          release: { paused: 'cancelled', failed: 'cancelled' },
        }[body.command]?.[status];
        if (!next) throw changed();
        if (next === 'queued') {
          await bindModel(c, models, workspace, spec);
          if (body.concurrency !== undefined && body.concurrency !== spec.concurrency) {
            const source = await jobSource(c, key, spec.action);
            resizeJob(current, source, body.concurrency);
          }
          await c.query('INSERT INTO drama_dispatch(id,workspace_id) VALUES($1,$2)', [id, workspace]);
        } else if (next === 'paused') await c.query('DELETE FROM drama_dispatch WHERE id=$1', [id]);
        if (next === 'cancelled') {
          delete spec.media;
          delete spec.voice;
        }
        await c.query(
          `UPDATE drama_jobs SET status=$2,error='',spec=$3,progress=$4,
          updated_at=CASE WHEN $2='pausing' THEN updated_at ELSE now() END WHERE id=$1`,
          [id, next, json(spec), json(progress)],
        );
      }
      return (await c.query(`SELECT ${fields} FROM drama_jobs WHERE workspace_id=$1 AND book_id=$2`, key)).rows[0];
    });
    if (result.status === 'queued') wake();
    return result;
  });

  async function runNext() {
    const token = randomUUID();
    const ticket = (
      await pool.query(
        `UPDATE drama_dispatch SET due=${lease}, token=$1
      WHERE id=(SELECT id FROM drama_dispatch WHERE due<=now() ORDER BY due FOR UPDATE SKIP LOCKED LIMIT 1)
      RETURNING workspace_id,id`,
        [token],
      )
    ).rows[0];
    if (!ticket) return false;
    const { id, workspace_id: workspace } = ticket;
    const abort = new AbortController();
    const beat = setInterval(async () => {
      try {
        const r = await pool.query(`UPDATE drama_dispatch SET due=${lease} WHERE id=$1 AND token=$2`, [id, token]);
        if (!r.rowCount) abort.abort();
      } catch {
        /* A transaction must still pass the fencing check before it can commit. */
      }
    }, 20000);
    const owned = (work) =>
      transaction(pool, workspace, async (c) => {
        const job = (await c.query('SELECT * FROM drama_jobs WHERE id=$1 FOR UPDATE', [id])).rows[0];
        if (
          !job ||
          !(await c.query('SELECT 1 FROM drama_dispatch WHERE id=$1 AND token=$2 FOR UPDATE', [id, token])).rowCount
        )
          throw lost;
        return work(c, job);
      });
    const finish = async (c, job, status, error = '') => {
      if (status === 'completed') {
        delete job.spec.media;
        delete job.spec.voice;
      }
      await c.query(`UPDATE drama_jobs SET status=$2,error=$3,spec=$4,updated_at=now() WHERE id=$1`, [
        id,
        status,
        error,
        json(job.spec),
      ]);
      await c.query('DELETE FROM drama_dispatch WHERE id=$1 AND token=$2', [id, token]);
    };
    try {
      const row = await owned(async (c, job) => {
        if (job.status === 'pausing') {
          await finish(c, job, 'paused');
          return;
        }
        const source = await jobSource(c, [workspace, job.book_id], job.spec.action);
        await c.query("UPDATE drama_jobs SET status='running',updated_at=now() WHERE id=$1", [id]);
        return { ...job, ...source };
      });
      if (!row) return true;
      const update = async (progress, state, complete = false, submitted = false) => {
        const stopped = await owned(async (c, job) => {
          if (job.status === 'pausing' && !state && !submitted) {
            await finish(c, job, 'paused');
            return true;
          }
          if (stopping && !state && !submitted) {
            await c.query("UPDATE drama_jobs SET status='queued',updated_at=now() WHERE id=$1", [id]);
            await c.query('UPDATE drama_dispatch SET token=NULL,due=now() WHERE id=$1', [id]);
            return true;
          }
          if (job.spec.action !== 'episodeImages' && !state && job.progress.mediaId && !submitted) {
            progress.mediaId = job.progress.mediaId;
            progress.mediaIndex = job.progress.mediaIndex;
          }
          if (state) {
            const result = await c.query(
              `UPDATE drama_projects SET project=$3,revision=revision+1,updated_at=now()
              WHERE workspace_id=$1 AND book_id=$2 RETURNING revision`,
              [workspace, job.book_id, json(state)],
            );
            progress.revision = result.rows[0].revision;
          }
          await c.query('UPDATE drama_jobs SET progress=$2,updated_at=now() WHERE id=$1', [id, json(progress)]);
          if (complete) await finish(c, job, 'completed');
          else if (job.status === 'pausing' && progress.remaining > 0 && !progress.active) {
            await finish(c, job, 'paused');
            return true;
          }
        });
        if (stopped) throw lost;
      };
      const activity = new Set();
      observers.set(id, { token, activity });
      await runJob(row, { models, env, update, signal: abort.signal, activity });
    } catch (error) {
      if (error !== lost) {
        const reason =
          error instanceof HttpError || (error.constructor === Error && /[\u4e00-\u9fff]/u.test(error.message))
            ? error.message.slice(0, 350)
            : '生成中断，请检查模型与服务状态后重试。';
        await owned(async (c, job) => {
          const progress = { ...job.progress, inFlight: 0, active: null, runningLabels: [] };
          if (progress.mediaId && terminalMediaError(reason)) {
            // Keep the receipt available for support, separate from the live
            // polling cursor. A terminal failure needs a fresh submit on retry.
            if (job.spec.media?.provider === 'tencent') progress.failedMediaId = progress.mediaId;
            delete progress.mediaId;
          }
          await c.query('UPDATE drama_jobs SET progress=$2 WHERE id=$1', [id, json(progress)]);
          await finish(c, job, 'failed', reason);
        }).catch((e) => {
          if (e !== lost) throw e;
        });
      }
    } finally {
      clearInterval(beat);
      if (observers.get(id)?.token === token) observers.delete(id);
    }
    return true;
  }

  let started = false,
    stopping = false,
    timer,
    inflight;
  function wake(ms = 0) {
    if (!started || inflight) return;
    clearTimeout(timer);
    timer = setTimeout(async () => {
      inflight = runNext().catch((e) => {
        console.error('短剧调度暂时不可用', e.code || e.name);
        return false;
      });
      const more = await inflight;
      inflight = null;
      wake(more ? 0 : 2000);
    }, ms);
    timer.unref();
  }
  function start() {
    started = true;
    stopping = false;
    wake();
  }
  async function stop() {
    started = false;
    stopping = true;
    clearTimeout(timer);
    await inflight;
  }
  app.addHook('onClose', stop);
  return { start, stop, runNext };
}

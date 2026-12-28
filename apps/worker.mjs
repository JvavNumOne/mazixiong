import { openDatabase } from './database.mjs';
import { createKnowledge, embeddingService } from './knowledge.mjs';
import { objectStore } from './object-store.mjs';
import { openQueue, queues } from './queue.mjs';
import { writingService } from './writing.mjs';
import { modelStatus } from './model.mjs';

if (process.env.NODE_ENV === 'production' && modelStatus.mode !== 'live' && !process.env.LEAFDRAFT_MODEL_KEY?.trim()) throw new Error('生产环境需要平台模型或个人密钥加密配置。');
const pool = openDatabase();
const jobs = await openQueue();
const knowledge = createKnowledge(pool, jobs, objectStore(), embeddingService());
const writing = writingService(pool, jobs, knowledge, { dailyLimit: Number(process.env.LEAFDRAFT_DAILY_MODEL_STEPS) || 120 });
await jobs.work(queues.writing, { localConcurrency: Number(process.env.LEAFDRAFT_WRITE_WORKERS) || 3 }, async ([job]) => {
  await writing.process(job.data, job.signal);
});
await jobs.work(queues.knowledge, { localConcurrency: Number(process.env.LEAFDRAFT_INDEX_WORKERS) || 1 }, async ([job]) => {
  await knowledge.process(job.data, job.signal);
});
async function close() {
  await jobs.stop({ graceful: true, timeout: 10_000 });
  await pool.end();
}
process.once('SIGTERM', close);
process.once('SIGINT', close);
console.log('码字熊 Worker 已启动');

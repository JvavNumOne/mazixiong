import { PgBoss } from 'pg-boss';

export const queues = { writing: 'writing', knowledge: 'knowledge' };
export async function openQueue(connectionString = process.env.DATABASE_URL) {
  const queue = new PgBoss({ connectionString, schedule: false, max: 4 });
  queue.on('error', error => console.error('任务队列故障', error.code || error.name));
  await queue.start();
  await queue.createQueue(queues.writing, { retryLimit: 2, retryDelay: 8, expireInSeconds: 900, heartbeatSeconds: 30 });
  await queue.createQueue(queues.knowledge, { retryLimit: 2, retryDelay: 15, expireInSeconds: 600, heartbeatSeconds: 30 });
  return queue;
}

export function enqueue(queue, client, name, data, startAfter) {
  return queue.send(name, data, { ...(startAfter && { startAfter }), db: { executeSql: (statement, values) => client.query(statement, values) } });
}

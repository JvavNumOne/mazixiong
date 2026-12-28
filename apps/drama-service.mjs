// Local account sidecar. No migrations, catalog seeding, manuscript queue or
// access to manuscript endpoints. Vite forwards only /api/drama here.
import { pathToFileURL } from 'node:url';
import { createApi } from './api.mjs';
import { openDatabase } from './database.mjs';

export async function startDrama(env) {
  const pool = openDatabase(env.DATABASE_URL);
  pool.options.max = 4;
  const { app, drama } = createApi({ pool, queue: null, storage: null, env });
  app.addHook('onRequest', async (req, res) => {
    const path = req.url.split('?')[0];
    if (path !== '/api/drama' && !path.startsWith('/api/drama/') && path !== '/healthz')
      return res.code(404).send({ message: '接口不存在。' });
  });
  await app.listen({ host: '127.0.0.1', port: Number(env.LEAFDRAFT_DRAMA_API_PORT) || 4189 });
  drama.start();
  const close = async () => {
    await app.close();
    await pool.end();
  };
  process.once('SIGTERM', close);
  process.once('SIGINT', close);
  console.log('本机短剧后台已启动');
  return { app, close };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await startDrama(process.env);

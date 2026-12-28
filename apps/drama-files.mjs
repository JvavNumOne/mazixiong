import { registerCaptions } from './drama-asr.mjs';
import { registerExports } from './drama-export.mjs';
import { createReadStream } from 'node:fs';
import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { digest, HttpError, requireId, transaction } from './database.mjs';
import { prepareVoice, pcmLimit, prepareMix, mixLimit } from './drama-audio.mjs';
import { localCodexWorkspace } from './model-settings.mjs';

// Binary media belongs to one workspace and project. Only immutable file handles
// enter the project JSON, which is also used for snapshots and queue checkpoints.
export const mediaRoot = (env, workspace) =>
  join(env.LEAFDRAFT_DRAMA_STORAGE || join(homedir(), '.leafdraft', 'drama'), digest(workspace));
const directory = (env, workspace, book) => join(mediaRoot(env, workspace), digest(requireId(book)));
const types = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp', mp4: 'video/mp4', mp3: 'audio/mpeg' };
export const imageLimit = 12 * 1024 * 1024;
export const videoLimit = 160 * 1024 * 1024;
const missing = () => new HttpError(404, '短剧素材不存在，请重新上传或生成。');
export function filePath(env, workspace, book, filename) {
  if (typeof filename !== 'string' || !/^[a-f0-9]{64}\.(jpg|webp|png|mp4|mp3)$/u.test(filename)) throw missing();
  return join(directory(env, workspace, book), filename);
}

export async function writePrivate(path, bytes) {
  const temp = path + '-' + randomUUID();
  await writeFile(temp, bytes, { mode: 0o600, flag: 'wx' });
  await rename(temp, path);
}

export async function saveMediaFile(env, workspace, book, bytes, kind, origin = 'provider') {
  let ext;
  if (kind === 'mix') {
    if (bytes.length < 256 || bytes.length > 8 * 1024 * 1024 || bytes.toString('ascii', 0, 3) !== 'ID3')
      throw new HttpError(400, '未收到有效的配乐或音效。');
    ext = 'mp3';
  } else if (kind === 'voice') {
    if (
      bytes.length < 1000 ||
      bytes.length > 200000 ||
      !(bytes.toString('ascii', 0, 3) === 'ID3' || (bytes[0] === 255 && (bytes[1] & 224) === 224))
    )
      throw new HttpError(400, '未收到有效的角色样音。');
    ext = 'mp3';
  } else if (kind === 'video') {
    if (bytes.length <= videoLimit && bytes.toString('ascii', 4, 8) === 'ftyp') ext = 'mp4';
    else throw new HttpError(400, '未收到有效 MP4 视频，或文件超过 160 MB。');
  } else {
    if (bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a' && bytes.toString('ascii', 12, 16) === 'IHDR')
      ext = 'png';
    if (bytes.subarray(0, 3).toString('hex') === 'ffd8ff' && bytes.length > 16) ext = 'jpg';
    if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') ext = 'webp';
    if (!ext || bytes.length > imageLimit) throw new HttpError(400, '请使用 12 MB 以内的 PNG、JPG 或 WebP 图片。');
  }
  const filename = digest(bytes) + '.' + ext;
  await mkdir(directory(env, workspace, book), { recursive: true, mode: 0o700 });
  await writePrivate(filePath(env, workspace, book, filename), bytes);
  return { type: 'drama', origin, workspace, book, filename };
}

export async function readMediaFile(env, workspace, book, file) {
  if (file.type !== 'drama' || file.workspace !== workspace || file.book !== book) throw missing();
  const path = filePath(env, workspace, book, file.filename);
  const data = await readFile(path).catch(() => {
    throw missing();
  });
  return new Blob([data], { type: types[file.filename.split('.').pop()] });
}

export function mediaFiles(app, pool, env) {
  const path = '/api/drama/projects/:book/media';
  const scope = async (req) => {
    const workspace = req.user.workspace;
    if (req.query.workspace !== workspace || localCodexWorkspace(env) !== workspace)
      throw new HttpError(403, '请在原本机账号工作台打开素材。');
    const book = requireId(req.params.book);
    const exists = await transaction(
      pool,
      workspace,
      async (c) =>
        (
          await c.query('SELECT 1 FROM drama_projects WHERE workspace_id=$1 AND book_id=$2 AND project IS NOT NULL', [
            workspace,
            book,
          ])
        ).rowCount,
    );
    if (!exists) throw missing();
    return [workspace, book];
  };
  registerCaptions(app, { env, pool, scope, filePath });
  registerExports(app, { pool, env, scope, mediaRoot, filePath, writePrivate, stream });
  app.register(async (router) => {
    router.addContentTypeParser(
      ['image/png', 'image/jpeg', 'image/webp'],
      { parseAs: 'buffer', bodyLimit: imageLimit },
      (_, bytes, done) => done(null, bytes),
    );
    router.addContentTypeParser('audio/pcm', { parseAs: 'buffer', bodyLimit: pcmLimit }, (_, bytes, done) =>
      done(null, bytes),
    );
    router.addContentTypeParser('audio/x-inkbear-mix', { parseAs: 'buffer', bodyLimit: mixLimit }, (_, bytes, done) =>
      done(null, bytes),
    );
    router.post(path + '/audio', { bodyLimit: mixLimit }, async (req) => {
      if (req.headers['content-type']?.split(';')[0] !== 'audio/x-inkbear-mix')
        throw new HttpError(400, '请上传音频。');
      const [workspace, book] = await scope(req);
      const { data, seconds } = await prepareMix(env, req.body);
      return { ...(await saveMediaFile(env, workspace, book, data, 'mix', 'upload')), seconds };
    });
    router.post(path, { bodyLimit: imageLimit }, async (req) => {
      if (!Buffer.isBuffer(req.body)) throw new HttpError(400, '请选择图片文件。');
      if (req.headers['content-type']?.split(';')[0] === 'audio/x-inkbear-mix')
        throw new HttpError(400, '请选择音频上传入口。');
      const [workspace, book] = await scope(req);
      if (req.headers['content-type']?.split(';')[0] === 'audio/pcm') {
        const { data, seconds } = await prepareVoice(env, req.body);
        return { ...(await saveMediaFile(env, workspace, book, data, 'voice', 'upload')), seconds };
      }
      return saveMediaFile(env, workspace, book, req.body, 'image', 'upload');
    });
    router.get(path + '/:filename', async (req, reply) => {
      const [workspace, book] = await scope(req);
      const { filename } = req.params;
      const file = filePath(env, workspace, book, filename);
      return stream(req, reply, file, types[filename.split('.').pop()]);
    });
  });
}

async function stream(req, reply, file, mime) {
  const { size } = await stat(file).catch(() => {
    throw missing();
  });
  reply
    .type(mime)
    .header('X-Content-Type-Options', 'nosniff')
    .header('Content-Security-Policy', "default-src 'none'; sandbox")
    .header('Accept-Ranges', 'bytes');
  let start = 0,
    end = size - 1;
  if (req.headers.range) {
    const part = /^bytes=(\d+)-(\d*)$/u.exec(req.headers.range);
    if (part) {
      start = Number(part[1]);
      if (part[2]) end = Math.min(end, Number(part[2]));
      if (start > end)
        return reply
          .code(416)
          .header('Content-Range', 'bytes */' + size)
          .send();
      reply.code(206).header('Content-Range', 'bytes ' + start + '-' + end + '/' + size);
    }
  }
  return reply.header('Content-Length', end - start + 1).send(createReadStream(file, { start, end }));
}

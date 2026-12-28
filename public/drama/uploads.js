import { mediaPath } from './comfy.js';

export async function uploadReference(file, workspace, book, account, signal) {
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || !file.size || file.size > 12 * 1024 * 1024)
    throw new Error('请选择 12 MB 以内的 PNG、JPG 或 WebP 图片。');
  const image = await createImageBitmap(file).catch(() => null);
  if (!image) throw new Error('图片读取失败，请检查文件是否完整。');
  image.close();
  signal.throwIfAborted();
  if (!account) {
    const reader = new FileReader();
    const data = await new Promise((resolve, reject) => {
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(new Error('本地图片读取失败。'));
      reader.readAsDataURL(file);
    });
    return { type: 'browser', origin: 'upload', filename: 'reference.' + file.type.split('/')[1], data };
  }
  const response = await fetch(mediaPath(book, workspace), {
    method: 'POST',
    credentials: 'same-origin',
    redirect: 'error',
    body: file,
    signal: AbortSignal.any([signal, AbortSignal.timeout(45000)]),
  });
  const value = await response.json().catch(() => null);
  if (!response.ok || value?.type !== 'drama' || !value.filename)
    throw new Error(value?.message || '图片上传失败，请检查短剧服务。');
  return value;
}

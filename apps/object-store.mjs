import { DeleteObjectCommand, GetObjectCommand, HeadObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

export function objectStore(env = process.env) {
  if (!env.S3_BUCKET) return null;
  const bucket = env.S3_BUCKET;
  const client = new S3Client({
    region: env.S3_REGION || 'us-east-1', endpoint: env.S3_ENDPOINT || undefined,
    forcePathStyle: env.S3_PATH_STYLE === '1', requestChecksumCalculation: 'WHEN_REQUIRED',
  });
  return {
    async uploadUrl(key, size) {
      return getSignedUrl(client, new PutObjectCommand({ Bucket: bucket, Key: key, ContentType: 'application/octet-stream', ContentLength: size }), { expiresIn: 300, signableHeaders: new Set(['content-length', 'content-type']) });
    },
    async read(key, limit) {
      const head = await client.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
      if (!head.ContentLength || head.ContentLength > limit) throw new Error('文件为空或超过 5 MB。');
      const result = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key, IfMatch: head.ETag }));
      if (!result.ContentLength || result.ContentLength > limit) {
        result.Body?.destroy();
        throw new Error('文件为空或超过 5 MB。');
      }
      return Buffer.from(await result.Body.transformToByteArray());
    },
    async remove(key) {
      await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
    },
  };
}

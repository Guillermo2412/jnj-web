import { DeleteObjectCommand, GetObjectCommand, HeadBucketCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { Upload } from '@aws-sdk/lib-storage';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, rm, stat } from 'node:fs/promises';
import { resolve, dirname, relative, isAbsolute } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const env = process.env;
const driver = env.STORAGE_DRIVER || 'local';
const root = resolve(env.STORAGE_PATH || 'private-data');
function inside(parent: string, child: string) {
  const path = relative(parent, child);
  return !path.startsWith('..') && !isAbsolute(path);
}
if (driver === 'local' && ['dist', 'public'].some(folder => inside(resolve(folder), root) || inside(root, resolve(folder)))) {
  throw new Error('STORAGE_PATH debe ser un directorio privado independiente de public y dist');
}
const bucket = env.S3_BUCKET;
if (!['s3', 'local'].includes(driver) || (driver === 's3' && (!bucket || !env.S3_REGION))) throw new Error('Almacenamiento inválido');
const s3 = driver === 's3' ? new S3Client({
  region: env.S3_REGION, endpoint: env.S3_ENDPOINT || undefined,
  forcePathStyle: env.S3_FORCE_PATH_STYLE === 'true', maxAttempts: 3,
}) : null;
function path(key: string) {
  if (!/^(photos|exports)\/[a-z0-9.-]+$/.test(key)) throw new Error('Clave inválida');
  return resolve(root, key);
}
export const storage = {
  async health() {
    if (s3) await s3.send(new HeadBucketCommand({ Bucket: bucket }), { abortSignal: AbortSignal.timeout(4000) });
    else await mkdir(root, { recursive: true });
  },
  async put(key: string, bytes: Buffer | string, type: string) {
    const localPath = path(key);
    if (s3) {
      const params = { Bucket: bucket, Key: key, ContentType: type };
      if (typeof bytes === 'string') {
        const body = createReadStream(bytes);
        const transfer = new Upload({ client: s3, params: { ...params, Body: body },
          queueSize: 2, partSize: 16 * 1024 * 1024, leavePartsOnError: false });
        const timeout = setTimeout(() => { void transfer.abort(); body.destroy(); }, 30 * 60000);
        try { await transfer.done(); }
        finally { clearTimeout(timeout); body.destroy(); }
      } else {
        await s3.send(new PutObjectCommand({ ...params, ContentLength: bytes.length, Body: bytes }),
          { abortSignal: AbortSignal.timeout(120000) });
      }
    } else {
      await mkdir(dirname(localPath), { recursive: true });
      await pipeline(typeof bytes === 'string' ? createReadStream(bytes) : Readable.from(bytes), createWriteStream(localPath));
    }
  },
  async get(key: string): Promise<Readable> {
    const localPath = path(key);
    if (s3) {
      const result = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }), { abortSignal: AbortSignal.timeout(30000) });
      return result.Body as Readable;
    }
    await stat(localPath);
    return createReadStream(localPath);
  },
  async delete(key: string) {
    const localPath = path(key);
    if (s3) await s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }), { abortSignal: AbortSignal.timeout(15000) });
    else await rm(localPath, { force: true });
  },
};

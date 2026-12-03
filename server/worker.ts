import { createWriteStream } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { ZipFile } from 'yazl';
import type { Job } from '../src/generated/prisma/client';
import { db } from './config';
import { fields, where } from './filters';
import { storage } from './storage';

let stopping = false;
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => { stopping = true; });
const log = (event: string) => console.error(JSON.stringify({ event, at: new Date().toISOString() }));
const day = 86400000;
const lease = 45 * 60000;
const csv = (value: string) => '"' + (/^[\s\uFEFF]*[=+@-]/u.test(value) ? "'" : '') + value.replaceAll('"', '""') + '"';

async function claim() {
  return db.$transaction(async tx => {
    await tx.$queryRaw`SELECT 1 FROM (SELECT pg_advisory_xact_lock(1002)) AS locked`;
    const [job] = await tx.$queryRaw<Job[]>`
    UPDATE "Job" SET "status" = 'running', "attempts" = "attempts" + 1, "leaseUntil" = ${new Date(Date.now() + lease)}
    WHERE id = (SELECT id FROM "Job" WHERE "attempts" < 3 AND
      (("status" = 'queued' AND ("leaseUntil" IS NULL OR "leaseUntil" < NOW())) OR
       ("status" = 'running' AND "leaseUntil" < NOW()))
      ORDER BY "createdAt" FOR UPDATE SKIP LOCKED LIMIT 1)
    RETURNING *`;
    return job;
  });
}

async function* entries(job: Job) {
  const condition = where(job.filters as Record<string, unknown>);
  let cursor: string | undefined;
  for (;;) {
    const rows = await db.participation.findMany({
      where: { AND: [condition, { receivedAt: { lte: job.createdAt } }] },
      select: { ...fields, imageKey: true }, orderBy: { id: 'asc' }, take: 100,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    if (!rows.length) return;
    for (const item of rows) yield item;
    cursor = rows[rows.length - 1].id;
  }
}
async function* lines(job: Job) {
  yield '\uFEFFid,nombre,departamento,municipio,parroquia,recibida_utc\r\n';
  for await (const item of entries(job)) {
    yield [item.id, item.fullName || '', item.department || '', item.municipality || '', item.parish || '', item.receivedAt.toISOString()].map(csv).join(',') + '\r\n';
  }
}
async function zip(job: Job, path: string) {
  const archive = new ZipFile();
  const output = archive.outputStream as Readable;
  archive.on('error', error => output.destroy(error));
  const written = pipeline(output, createWriteStream(path));
  void written.catch(() => {});
  try {
    for await (const item of entries(job)) {
      if (!item.imageKey) continue;
      const key = item.imageKey;
      archive.addReadStreamLazy(item.id + '.jpg', { compress: false }, callback => {
        void storage.get(key).then(stream => callback(null, stream), error => callback(error, Readable.from([])));
      });
    }
    archive.end();
    await written;
  } catch (error) {
    output.destroy();
    await written.catch(() => {});
    throw error;
  }
}
async function run(job: Job) {
  const work = await mkdtemp(join(tmpdir(), 'jnj-export-'));
  const key = 'exports/' + randomUUID() + '.' + job.kind;
  const output = join(work, 'export.' + job.kind);
  const current = { id: job.id, status: 'running', attempts: job.attempts };
  try {
    await db.garbage.create({ data: { key } });
    if (job.kind === 'csv') await pipeline(Readable.from(lines(job)), createWriteStream(output));
    else await zip(job, output);
    if (await db.job.count({ where: current }) !== 1) return;
    await storage.put(key, output, job.kind === 'csv' ? 'text/csv' : 'application/zip');
    await db.$transaction(async tx => {
      await tx.$queryRaw`SELECT 1 FROM (SELECT pg_advisory_xact_lock(1002)) AS locked`;
      const result = await tx.job.updateMany({ where: current, data: {
        status: 'ready', objectKey: key, expiresAt: new Date(Date.now() + day), leaseUntil: null,
      } });
      if (result.count) await tx.garbage.delete({ where: { key } });
    });
  } catch {
    log('export_failure');
    const terminal = job.attempts >= 3;
    await db.job.updateMany({ where: current, data: {
      status: terminal ? 'failed' : 'queued', leaseUntil: new Date(Date.now() + job.attempts * 15000),
      expiresAt: terminal ? new Date(Date.now() + day) : null,
    } });
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}
async function cleanup() {
  const now = new Date();
  const expired = await db.job.findMany({ where: { expiresAt: { lte: now } }, take: 100 });
  await db.$transaction(async tx => {
    await tx.garbage.createMany({ data: expired.flatMap(job => job.objectKey ? [{ key: job.objectKey }] : []), skipDuplicates: true });
    await tx.job.deleteMany({ where: { id: { in: expired.map(job => job.id) }, expiresAt: { lte: now } } });
  });
  await db.job.updateMany({ where: { status: 'running', attempts: { gte: 3 }, leaseUntil: { lt: now } },
    data: { status: 'failed', expiresAt: new Date(+now + day) } });
  await db.session.deleteMany({ where: { expiresAt: { lte: now } } });
  await db.rateLimit.deleteMany({ where: { expiresAt: { lte: now } } });
  const garbage = await db.garbage.findMany({ where: { createdAt: { lt: new Date(+now - 2 * lease) } }, take: 100, orderBy: { createdAt: 'asc' } });
  for (const item of garbage) {
    try {
      await storage.delete(item.key);
      await db.garbage.deleteMany({ where: { key: item.key } });
    } catch { log('cleanup_failure'); }
  }
}

async function main() {
  let lastCleanup = 0;
  while (!stopping) {
    try {
      if (Date.now() - lastCleanup > 60000) {
        await cleanup();
        lastCleanup = Date.now();
      }
      const job = await claim();
      if (job) await run(job);
      else await delay(2000);
    } catch {
      log('worker_failure');
      await delay(5000);
    }
  }
}
console.info('JnJ worker iniciado.');
main().finally(() => db.$disconnect());

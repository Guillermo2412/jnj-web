import sharp from 'sharp';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

const target = new URL(process.argv[2] || 'http://127.0.0.1:3000');
const total = Number(process.argv[3] || 100);
const concurrency = Number(process.argv[4] || 4);
if (target.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(target.hostname) ||
    target.username || target.password || target.pathname !== '/') throw new Error('La carga solo se ejecuta contra una API HTTP local.');
if (!Number.isInteger(total) || total < 1 || total > 25000 || !Number.isInteger(concurrency) || concurrency < 1 || concurrency > 200) {
  throw new Error('Uso: npm.cmd run load -- http://127.0.0.1:3000 100 4');
}
const options = { redirect: 'error' as const };
const identity = await fetch(new URL('/api/participant', target), { ...options, signal: AbortSignal.timeout(5000) });
const config = await identity.json();
if (!identity.ok || !config.privacy?.active || !config.privacy.version.startsWith('carga-')) {
  throw new Error('Usa una base dedicada de carga y PRIVACY_VERSION=carga-...');
}
const width = 1440;
const height = 1080;
const pixels = Buffer.alloc(width * height * 3);
let seed = 91823;
for (let y = 0; y < height; y++) {
  for (let x = 0; x < width; x++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const texture = (seed >>> 26) - 32;
    const offset = (y * width + x) * 3;
    pixels[offset] = 75 + Math.floor(y / 12) + texture;
    pixels[offset + 1] = 95 + Math.floor(x / 18) + texture;
    pixels[offset + 2] = 140 + texture;
  }
}
const jpeg = await sharp(pixels, { raw: { width, height, channels: 3 } }).jpeg({ quality: 85 }).toBuffer();
const statuses = new Map<number, number>();
const latencies: number[] = [];
let next = 0;
let failures = 0;
let retries = 0;
let peakRequests = 0;
let inflight = 0;
const start = performance.now();
async function user(index: number) {
  const begin = performance.now();
  const key = randomUUID();
  try {
    const state = await fetch(new URL('/api/participant', target), { ...options, signal: AbortSignal.timeout(8000) });
    const cookie = state.headers.get('set-cookie')?.split(';')[0];
    await state.body?.cancel();
    if (!state.ok || !cookie) throw new Error();
    const data = new FormData();
    for (const [k, v] of Object.entries({ fullName: 'Carga sintética ' + index, department: 'Guatemala',
      municipality: 'Mixco', parish: 'Parroquia de pruebas' })) data.set(k, v);
    data.set('photo', new Blob([Uint8Array.from(jpeg)], { type: 'image/jpeg' }), 'foto.jpg');
    for (let attempt = 0; attempt < 4; attempt++) {
      inflight++;
      peakRequests = Math.max(peakRequests, inflight);
      let response: Response | undefined;
      try {
        response = await fetch(new URL('/api/participant', target), { ...options, method: 'POST',
          headers: { Cookie: cookie, Origin: target.origin, 'Idempotency-Key': key }, body: data,
          signal: AbortSignal.timeout(30000) });
      } catch { /* La clave permanece igual si se pierde la respuesta. */ }
      finally { inflight--; }
      const status = response?.status || 0;
      statuses.set(status, (statuses.get(status) || 0) + 1);
      if (response?.ok && (await response.json()).same) {
        latencies.push(performance.now() - begin);
        return;
      }
      await response?.body?.cancel().catch(() => {});
      if (attempt === 3 || (status > 0 && status < 500 && status !== 429)) break;
      retries++;
      await delay(250 * 2 ** attempt + Math.random() * 200);
    }
  } catch { /* Se contabiliza como participante fallido. */ }
  failures++;
}
await Promise.all(Array.from({ length: Math.min(total, concurrency) }, async () => {
  for (;;) {
    const index = next++;
    if (index >= total) return;
    await user(index);
  }
}));
latencies.sort((a, b) => a - b);
const p = (quantile: number) => latencies.length ? Math.round(latencies[Math.ceil(latencies.length * quantile) - 1]) : null;
const seconds = (performance.now() - start) / 1000;
console.log(JSON.stringify({ participants: total, successful: latencies.length, failures, concurrency, peakRequests, retries,
  jpegBytes: jpeg.length, seconds, successfulPerSecond: latencies.length / seconds,
  p50ms: p(.5), p95ms: p(.95), p99ms: p(.99), statuses: Object.fromEntries(statuses) }, null, 2));
if (failures) process.exitCode = 1;

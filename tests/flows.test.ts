import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import sharp from 'sharp';
import 'dotenv/config';

async function freePort() {
  const server = createServer();
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Puerto de prueba no disponible');
  await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  return address.port;
}

test('Flujos HTTP y almacenamiento privado con PostgreSQL real', { timeout: 90000 }, async t => {
  const testUrl = process.env.TEST_DATABASE_URL;
  assert.ok(testUrl, 'Configura TEST_DATABASE_URL con una base local exclusiva jnj_test.');
  const target = new URL(testUrl);
  assert.ok(['localhost', '127.0.0.1'].includes(target.hostname) && target.pathname === '/jnj_test');
  const privateDir = await mkdtemp(join(process.cwd(), '.verify-storage-'));
  const port = await freePort();
  const base = 'http://127.0.0.1:' + port;
  Object.assign(process.env, { DATABASE_URL: testUrl, STORAGE_DRIVER: 'local', STORAGE_PATH: privateDir,
    NODE_ENV: 'test', PUBLIC_URL: base, PORT: String(port), PRIVACY_VERSION: 'test-1', BIND_HOST: '127.0.0.1' });
  const { db, hashPassword } = await import('../server/config');
  const children: ChildProcess[] = [];
  const cleanup = async () => {
    await db.$transaction([db.job.deleteMany(), db.session.deleteMany(), db.organizer.deleteMany(),
      db.participation.deleteMany(), db.rateLimit.deleteMany(), db.garbage.deleteMany(),
      db.turnSettings.deleteMany(),
      db.eventSettings.update({ where: { id: 1 }, data: { photoLimit: 1, generalUploads: true } })]);
  };
  t.after(async () => {
    for (const child of children) {
      if (child.exitCode !== null || child.signalCode !== null) continue;
      const closed = new Promise(resolve => child.once('exit', resolve));
      child.kill();
      await closed;
    }
    try { await cleanup(); }
    finally { await db.$disconnect(); await rm(privateDir, { recursive: true, force: true }); }
  });
  await cleanup();
  const password = 'sintetica-' + randomUUID();
  const username = 'organizador-prueba';
  await db.organizer.create({ data: { username, passwordHash: hashPassword(password) } });
  function start(file: string) {
    const child = spawn(process.execPath, ['--import', 'tsx', file], { env: process.env, stdio: 'inherit', windowsHide: true });
    children.push(child);
    return child;
  }
  async function waitFor<T>(action: () => Promise<T | undefined>) {
    for (let attempt = 0; attempt < 80; attempt++) {
      const result = await action();
      if (result !== undefined) return result;
      await delay(200);
    }
    throw new Error('Se agotó la espera del servicio.');
  }
  function request(path: string, options: RequestInit = {}) {
    return fetch(base + '/api/' + path, { ...options, signal: AbortSignal.timeout(7000) });
  }
  const cookie = (res: Response) => res.headers.get('set-cookie')?.split(';')[0] || '';
  function post(path: string, data: unknown, session?: string, origin = base) {
    return request(path, { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json',
      ...(session ? { Cookie: session } : {}) }, body: JSON.stringify(data) });
  }
  const api = start('server/main.ts');
  await waitFor(async () => {
    if (api.exitCode !== null) throw new Error('La API terminó antes de estar lista.');
    return (await request('health').catch(() => undefined))?.ok ? true : undefined;
  });
  const browser = cookie(await request('participant'));
  assert.match(browser, /^jnj-browser=/);
  assert.equal(await db.participation.count(), 0);
  const image = await sharp({ create: { width: 900, height: 700, channels: 3, background: '#38735b' } })
    .withMetadata({ exif: { IFD0: { Artist: 'Prueba' } } }).jpeg().toBuffer();
  function send(id: string, browserCookie = browser, bytes: Uint8Array = image, municipality = 'Mixco', phrase = 'Frase de prueba', turn = '') {
    const body = new FormData();
    for (const [field, value] of Object.entries({ fullName: '=Foto sintética', department: 'Guatemala', municipality, parish: 'Parroquia de prueba',
      phrase })) body.set(field, value);
    body.set('photo', new Blob([Uint8Array.from(bytes)], { type: 'image/jpeg' }), 'foto.jpg');
    return request('participant' + (turn ? '?turn=' + turn : ''), { method: 'POST', headers: { Origin: base, Cookie: browserCookie, 'Idempotency-Key': id }, body });
  }

  await t.test('Guardado fallido conserva el cupo; reintento recupera la respuesta y dos envíos comparten un registro', async () => {
    const key = randomUUID();
    assert.equal((await send(key, browser, new TextEncoder().encode('esto no es JPEG'))).status, 400);
    assert.equal((await send(key, browser, image, '')).status, 400);
    assert.equal((await send(key, browser, image, 'Cobán')).status, 400);
    const blocked = join(privateDir, 'photos');
    await writeFile(blocked, 'provocar fallo de almacenamiento');
    assert.equal((await send(key)).status, 500);
    assert.equal(await db.participation.count(), 0);
    await rm(blocked);
    const [first, second] = await Promise.all([send(key), send(key)]);
    for (const response of [first, second]) {
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), { submitted: true, same: true, used: 1, photoLimit: 1 });
    }
    assert.equal(await db.participation.count(), 1);
    assert.deepEqual(await (await send(key)).json(), { submitted: true, same: true, used: 1, photoLimit: 1 });
    assert.deepEqual(await (await send(randomUUID())).json(), { submitted: false, same: false, used: 1, photoLimit: 1 });
    assert.equal((await (await request('participant', { headers: { Cookie: browser } })).json()).used, 1);
    const other = cookie(await request('participant'));
    assert.equal((await send(randomUUID(), other)).status, 200);
    assert.equal(await db.participation.count(), 2);
  });

  await t.test('Autenticación y CSRF, fotos privadas, filtros, exportación, eliminación y cierre de sesión', async () => {
    const item = await db.participation.findFirstOrThrow();
    assert.equal(item.acceptedAt, null);
    assert.equal(item.privacyVersion, null);
    const imagePath = 'photo/' + item.id + '/full';
    assert.equal((await request(imagePath)).status, 401);
    assert.equal((await request('gallery')).status, 401);
    assert.equal((await post('login', { username, password }, undefined, 'https://other.invalid')).status, 403);
    assert.equal((await post('login', { username, password: 'incorrecta' })).status, 401);
    const auth = await post('login', { username, password });
    assert.equal(auth.status, 200);
    assert.match(auth.headers.get('set-cookie') || '', /HttpOnly/i);
    const session = cookie(auth);
    const headers = { Cookie: session };
    const result = await (await request('gallery?department=Guatemala&municipality=Mixco&name=sint', { headers })).json();
    assert.equal(result.items.length, 2);
    assert.equal(result.items[0].municipality, 'Mixco');
    assert.equal(result.items[0].imageKey, undefined);
    assert.equal((await request('carousel')).status, 401);
    assert.equal((await post('photo/' + item.id + '/notes', { notes: 'Nota de prueba' })).status, 401);
    assert.deepEqual(await (await post('photo/' + item.id + '/notes', { notes: 'Nota de prueba' }, session)).json(), { notes: 'Nota de prueba' });
    const slides = await (await request('carousel', { headers })).json();
    assert.equal(slides.length, 2);
    assert.equal(slides.find((row: { id: string }) => row.id === item.id).notes, 'Nota de prueba');
    assert.equal(slides.find((row: { id: string }) => row.id === item.id).phrase, 'Frase de prueba');
    const initialProjection = await (await request('projection?turn=general', { headers })).json();
    assert.equal(initialProjection.length, 2);
    const projectionImage = await request('projection/' + item.id + '/image', { headers });
    assert.equal(projectionImage.status, 200);
    await projectionImage.arrayBuffer();
    assert.equal((await post('photo/' + item.id + '/moderation', { projectionHidden: true })).status, 401);
    assert.equal((await (await request('projection/' + item.id, { headers })).json()).phrase, null);
    assert.equal((await post('photo/' + item.id + '/moderation', { phraseApproved: true }, session)).status, 200);
    assert.equal((await (await request('projection/' + item.id, { headers })).json()).phrase, 'Frase de prueba');
    assert.equal((await post('photo/' + item.id + '/moderation', { projectionHidden: true }, session)).status, 200);
    assert.equal((await request('projection/' + item.id, { headers })).status, 404);
    assert.equal((await request('projection/' + item.id + '/image', { headers })).status, 404);
    assert.equal((await post('photo/' + item.id + '/moderation', { projectionHidden: false }, session)).status, 200);
    const other = result.items.find((row: { id: string }) => row.id !== item.id);
    await db.participation.update({ where: { id: item.id }, data: { turnId: '1' } });
    assert.deepEqual((await (await request('projection?turn=1', { headers })).json()).map((row: { id: string }) => row.id), [item.id]);
    const filtered = await (await request('gallery?turn=1', { headers })).json();
    assert.deepEqual(filtered.items.map((row: { id: string }) => row.id), [item.id]);
    const controls = await (await request('turns', { headers })).json();
    assert.equal(controls.turns[0].count, 1);
    const photo = await request(imagePath, { headers });
    assert.equal(photo.headers.get('cache-control'), 'no-store');
    assert.equal((await sharp(Buffer.from(await photo.arrayBuffer())).metadata()).exif, undefined);
    const thumb = await request('photo/' + item.id + '/thumb', { headers });
    assert.ok((await sharp(Buffer.from(await thumb.arrayBuffer())).metadata()).width! <= 360);
    const worker = start('server/worker.ts');
    for (const kind of ['csv', 'zip']) {
      const queued = await post('jobs', { kind, filters: { turn: '1' } }, session);
      assert.equal(queued.status, 201);
      const { id } = await queued.json();
      const job = await waitFor(async () => {
        if (worker.exitCode !== null) throw new Error('El worker terminó antes de procesar la exportación.');
        const jobs = await (await request('jobs', { headers })).json();
        const entry = jobs.find((row: { id: string }) => row.id === id);
        assert.notEqual(entry?.status, 'failed');
        return entry?.status === 'ready' ? entry : undefined;
      });
      assert.equal((await request('jobs/' + job.id + '/download')).status, 401);
      const download = await request('jobs/' + job.id + '/download', { headers });
      assert.equal(download.status, 200);
      if (kind === 'csv') assert.match(await download.text(), /'=Foto sintética/);
      else {
        const zip = Buffer.from(await download.arrayBuffer());
        assert.equal(zip.subarray(0, 2).toString(), 'PK');
        assert.ok(zip.includes(Buffer.from(item.id + '.jpg')));
        assert.ok(!zip.includes(Buffer.from(other.id + '.jpg')));
      }
    }
    assert.equal((await request('photo/' + item.id, { method: 'DELETE', headers: { ...headers, Origin: base } })).status, 200);
    assert.equal((await request(imagePath, { headers })).status, 404);
    const deleted = await db.participation.findUniqueOrThrow({ where: { id: item.id } });
    assert.equal(deleted.fullName, null);
    assert.equal(deleted.phrase, null);
    assert.equal(deleted.imageKey, null);
    assert.equal((await request('jobs', { headers }).then(res => res.json())).every((job: { status: string }) => job.status === 'cancelled'), true);
    assert.equal((await post('logout', {}, session)).status, 200);
    assert.equal((await request('gallery', { headers })).status, 401);
  });

  await t.test('Un organizador cambia el límite a 10 y el servidor respeta el cupo bajo concurrencia', async () => {
    assert.equal((await request('settings')).status, 401);
    assert.equal((await post('settings', { photoLimit: 10 })).status, 401);
    const session = cookie(await post('login', { username, password }));
    assert.equal((await post('settings', { photoLimit: 16 }, session)).status, 400);
    assert.deepEqual(await (await post('settings', { photoLimit: 15 }, session)).json(), { photoLimit: 15 });
    assert.deepEqual(await (await post('settings', { photoLimit: 10 }, session)).json(), { photoLimit: 10 });
    const status = () => request('participant', { headers: { Cookie: browser } }).then(res => res.json());
    assert.equal((await status()).used, 1);
    assert.equal((await status()).photoLimit, 10);
    for (let used = 2; used <= 9; used++) {
      assert.deepEqual(await (await send(randomUUID())).json(), { submitted: true, same: true, used, photoLimit: 10 });
    }
    const keys = [randomUUID(), randomUUID()];
    const replies = await Promise.all(keys.map(key => send(key).then(res => res.json())));
    assert.equal(replies.filter(reply => reply.submitted).length, 1);
    const winner = keys[replies.findIndex(reply => reply.submitted)];
    assert.deepEqual(await (await send(winner)).json(), { submitted: true, same: true, used: 10, photoLimit: 10 });
    await post('settings', { photoLimit: 3 }, session);
    assert.deepEqual(await (await send(randomUUID())).json(), { submitted: false, same: false, used: 10, photoLimit: 3 });
  });

  await t.test('Solo los organizadores pueden pausar, extender y activar la recepción general', async () => {
    assert.equal((await post('turns/1', { paused: true })).status, 401);
    const session = cookie(await post('login', { username, password }));
    const control = () => request('turns', { headers: { Cookie: session } }).then(res => res.json());
    const baseline = (await control()).turns[0];
    assert.equal((await post('turns/1', { paused: true }, session)).status, 200);
    assert.equal((await control()).turns[0].paused, true);
    assert.equal((await post('turns/1', { extendMinutes: 181 }, session)).status, 400);
    assert.equal((await post('turns/1', { extendMinutes: 15 }, session)).status, 200);
    assert.ok(Date.parse((await control()).turns[0].endsAt) >= Date.parse(baseline.endsAt) + 900000);
    assert.equal((await post('turns/1', { paused: false }, session)).status, 200);
    assert.equal((await control()).turns[0].paused, false);
    assert.equal((await post('turns/general', { enabled: false }, session)).status, 200);
    const entry = await request('participant');
    assert.equal((await entry.json()).privacy.active, false);
    assert.equal((await send(randomUUID(), cookie(entry))).status, 503);
    assert.equal((await post('turns/general', { enabled: true }, session)).status, 200);
  });

  await t.test('Los turnos acumulan cupo y respetan los envíos anteriores del mismo navegador', async () => {
    const { digest } = await import('../server/config');
    const browserValue = browser.split('=')[1];
    await db.participation.createMany({ data: Array.from({ length: 6 }, () => ({
      id: randomUUID(), requestKey: randomUUID(), browserId: digest('turn:1:' + browserValue), turnId: '1',
    })) });
    for (const [id, limit] of [[1, 10], [2, 20], [3, 30], [4, 40]]) {
      const info = await request('participant?turn=' + id, { headers: { Cookie: browser } }).then(res => res.json());
      assert.equal(info.photoLimit, limit);
      assert.equal(info.used, 6);
    }
  });

  await t.test('Un organizador crea un QR con horario y cupo propios', async () => {
    const local = (delta: number) => new Date(Date.now() - 21600000 + delta).toISOString().slice(0, 16);
    const options = { title: 'Encuentro de prueba', startsAt: local(-3600000), endsAt: local(3600000), photoLimit: 1 };
    assert.equal((await post('turns', options)).status, 401);
    const session = cookie(await post('login', { username, password }));
    assert.equal((await post('turns', { ...options, endsAt: options.startsAt }, session)).status, 400);
    assert.equal((await post('turns', { ...options, photoLimit: 16 }, session)).status, 400);
    const created = await post('turns', options, session);
    assert.equal(created.status, 201);
    const { id, qrUrl } = await created.json();
    assert.equal(qrUrl, base + '/turno/' + id);
    const png = await request('turns/' + id + '/qr?download=1', { headers: { Cookie: session } });
    assert.match(png.headers.get('content-type') ?? '', /^image\/png/);
    await png.arrayBuffer();
    const target = 'participant?turn=' + id;
    const state = await request(target, { headers: { Cookie: browser } }).then(res => res.json());
    assert.equal(state.used, 0);
    assert.equal(state.photoLimit, 1);
    assert.equal(state.turn.status, 'open');
    assert.equal((await (await send(randomUUID(), browser, image, 'Mixco', '', id)).json()).submitted, true);
    assert.equal((await (await send(randomUUID(), browser, image, 'Mixco', '', id)).json()).submitted, false);
    const filtered = await request('gallery?turn=' + id, { headers: { Cookie: session } }).then(res => res.json());
    assert.equal(filtered.count, 1);
    assert.equal((await post('turns/' + id + '/schedule', { ...options, endsAt: local(7200000), photoLimit: 15 }, session)).status, 200);
    const updated = await request(target, { headers: { Cookie: browser } }).then(res => res.json());
    assert.equal(updated.photoLimit, 15);
    assert.equal(updated.used, 1);
    assert.equal((await request('turns/' + id + '/qr', { headers: { Cookie: session } })).status, 200);
  });
});

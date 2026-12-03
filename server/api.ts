import {
  BadRequestException, Controller, Delete, Get, HttpCode, HttpException, NotFoundException,
  Param, Post, Req, Res, ServiceUnavailableException, UnauthorizedException,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { randomUUID } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import multer from 'multer';
import QRCode from 'qrcode';
import {
  browserCookie, cookieBase, db, digest, dummyHash, identifier, integer, limits, privacy,
  publicUrl, sessionCookie, timezone, token, uuid, validPassword,
} from './config';
import { departments } from '../src/departments';
import { municipalitiesFor } from '../src/municipalities';
import { turns, turnStatus, turnPhotoLimit, maxPhotoLimit } from '../src/turns';
import type { Prisma, TurnSettings } from '../src/generated/prisma/client';
import { fields, filters, order, textField, where } from './filters';
import { processImage } from './image';
import { storage } from './storage';

const upload = multer({ limits: { fileSize: limits.bytes, files: 1, fields: 7, fieldSize: 1024, parts: 9 } }).single('photo');
const sessionMs = integer('SESSION_HOURS', 8, 72) * 3600000;
let activeUploads = 0;
let activeLogins = 0;
const retry = () => new HttpException('El servicio está ocupado. Inténtalo de nuevo en unos segundos.', 429);

type Turn = { id: string; start: string; end: string; title: string; custom?: true; photoLimit?: number };

function customTurn(row: TurnSettings): Turn | undefined {
  if (!uuid.test(row.id) || !row.startsAt || !row.title) return undefined;
  return { id: row.id, start: row.startsAt.toISOString(), end: row.endsAt.toISOString(),
    title: row.title, custom: true, photoLimit: row.photoLimit };
}

async function getTurn(id: unknown): Promise<Turn | undefined> {
  if (id === undefined) return undefined;
  const scheduled = turns.find(item => item.id === id);
  if (scheduled) return { ...scheduled, title: 'Turno ' + scheduled.id };
  if (typeof id === 'string' && uuid.test(id)) {
    const row = await db.turnSettings.findUnique({ where: { id } });
    const turn = row && customTurn(row);
    if (turn) return turn;
  }
  throw new NotFoundException('Turno de fotografías no disponible.');
}

function guatemalaDate(value: unknown) {
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) {
    const date = new Date(value + ':00-06:00');
    if (!isNaN(+date) && new Date(+date - 21600000).toISOString().slice(0, 16) === value) return date;
  }
  throw new BadRequestException('Escribe una fecha y hora válida de Guatemala.');
}

function publicTurn(turn: Turn, settings: TurnSettings | null) {
  const endsAt = settings?.endsAt ?? new Date(turn.end);
  const start = settings?.startsAt?.toISOString() ?? turn.start;
  return { id: turn.id, title: turn.title, custom: Boolean(turn.custom), photoLimit: settings?.photoLimit ?? turn.photoLimit ?? turnPhotoLimit,
    startsAt: start, endsAt, paused: settings?.paused ?? false,
    status: turnStatus({ ...turn, start }, Date.now(), +endsAt, settings?.paused) };
}

function checkTurn(turn: Turn | undefined, settings: TurnSettings | null = null) {
  if (turn && publicTurn(turn, settings).status !== 'open') {
    throw new HttpException('La recepción de este turno solo está disponible en su horario de Guatemala.', 409);
  }
}

function quotaIdentity(browser: string, turn: { id: string } | undefined) {
  return digest(turn ? 'turn:' + turn.id + ':' + browser : browser);
}

function quotaUsage(browser: string, turn: Turn | undefined) {
  return turn && !turn.custom ? { browserId: { in: turns.map(item => quotaIdentity(browser, item)) } } :
    { browserId: quotaIdentity(browser, turn) };
}

async function quotaLimit(turn: Turn | undefined, generalLimit: number, tx: Prisma.TransactionClient = db) {
  if (!turn) return generalLimit;
  const ids = turn.custom ? [turn.id] : turns.slice(0, Number(turn.id)).map(item => item.id);
  const overrides = await tx.turnSettings.findMany({ where: { id: { in: ids } }, select: { id: true, photoLimit: true } });
  return ids.reduce((total, id) => total + (overrides.find(row => row.id === id)?.photoLimit ?? turnPhotoLimit), 0);
}

const generalAllowed = process.env.GENERAL_UPLOADS !== 'false';
function uploadsActive(turn: Turn | undefined, generalUploads: boolean) {
  return privacy.active && (turn !== undefined || (generalAllowed && generalUploads));
}

async function lockTurn(tx: Prisma.TransactionClient, id: string, shared = false) {
  if (shared) await tx.$queryRaw`SELECT 1 FROM (SELECT pg_advisory_xact_lock_shared(hashtextextended(${id}, 14))) AS locked`;
  else await tx.$queryRaw`SELECT 1 FROM (SELECT pg_advisory_xact_lock(hashtextextended(${id}, 14))) AS locked`;
}

async function rate(key: string, max: number, interval: number) {
  const slot = Math.floor(Date.now() / interval);
  const expires = new Date((slot + 1) * interval);
  const [row] = await db.$queryRaw<{ count: number }[]>`
    INSERT INTO "RateLimit" ("key", "count", "expiresAt") VALUES (${key + ':' + slot}, 1, ${expires})
    ON CONFLICT ("key") DO UPDATE SET "count" = "RateLimit"."count" + 1
    WHERE "RateLimit"."count" < ${max} RETURNING "count"`;
  if (!row) throw retry();
}
async function session(req: Request) {
  const cookie = req.cookies[sessionCookie] || '';
  if (!identifier.test(cookie)) throw new UnauthorizedException('Inicia sesión.');
  const entry = await db.session.findUnique({ where: { tokenHash: digest(cookie) } });
  if (!entry || entry.expiresAt <= new Date()) throw new UnauthorizedException('Tu sesión venció.');
  return entry;
}
async function serve(res: Response, key: string, type: string, filename?: string) {
  const stream = await storage.get(key);
  res.type(type);
  if (filename) res.attachment(filename).type(type);
  await pipeline(stream, res);
}
function checkId(id: string) {
  if (!uuid.test(id)) throw new NotFoundException('Registro no encontrado.');
}

@Controller('api')
export class Api {
  @Get('health')
  async health() {
    try {
      await db.$queryRaw`SELECT 1`;
      await storage.health();
      return { ok: true };
    } catch {
      throw new ServiceUnavailableException('Servicio no disponible.');
    }
  }

  @Get('participant')
  async participant(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const turn = await getTurn(req.query.turn);
    let browser = req.cookies[browserCookie];
    if (!identifier.test(browser || '')) {
      browser = token();
      res.cookie(browserCookie, browser, { ...cookieBase, maxAge: 365 * 86400000 });
    }
    const [used, settings, override] = await Promise.all([
      db.participation.count({ where: quotaUsage(browser, turn) }),
      db.eventSettings.findUniqueOrThrow({ where: { id: 1 } }),
      turn ? db.turnSettings.findUnique({ where: { id: turn.id } }) : null,
    ]);
    return { used, photoLimit: await quotaLimit(turn, settings.photoLimit),
      privacy: { ...privacy, active: uploadsActive(turn, settings.generalUploads) }, maxBytes: limits.bytes,
      formats: limits.formats, turn: turn ? publicTurn(turn, override) : null };
  }

  @Get('turns')
  async listTurns(@Req() req: Request) {
    await session(req);
    const [settings, overrides, counts] = await Promise.all([
      db.eventSettings.findUniqueOrThrow({ where: { id: 1 } }),
      db.turnSettings.findMany(),
      db.participation.groupBy({ by: ['turnId'], where: { deletedAt: null }, orderBy: { turnId: 'asc' }, _count: { _all: true } }),
    ]);
    return { generalUploads: settings.generalUploads, generalAllowed, privacyActive: privacy.active,
      turns: [
        ...turns.map(turn => ({ ...turn, title: 'Turno ' + turn.id })),
        ...overrides.flatMap(row => customTurn(row) ?? []).sort((a, b) => a.start.localeCompare(b.start)),
      ].map(turn => ({
        ...publicTurn(turn, overrides.find(item => item.id === turn.id) ?? null),
        qrUrl: new URL('/turno/' + turn.id, publicUrl).href,
        count: counts.find(item => item.turnId === turn.id)?._count._all ?? 0,
      })) };
  }

  @Post('turns')
  async createTurn(@Req() req: Request) {
    await session(req);
    const title = textField(req.body?.title, 80);
    const { photoLimit, startsAt, endsAt } = req.body ?? {};
    if (!title || !Number.isInteger(photoLimit) || photoLimit < 1 || photoLimit > maxPhotoLimit) {
      throw new BadRequestException('Escribe un nombre e indica un cupo entre 1 y 15 fotografías.');
    }
    const start = guatemalaDate(startsAt);
    const end = guatemalaDate(endsAt);
    if (start >= end) throw new BadRequestException('El cierre debe ser posterior al inicio.');
    const id = randomUUID();
    await db.turnSettings.create({ data: { id, title, startsAt: start, endsAt: end, photoLimit } });
    return { id, qrUrl: new URL('/turno/' + id, publicUrl).href };
  }

  @Post('turns/:id')
  @HttpCode(200)
  async updateTurn(@Req() req: Request, @Param('id') id: string) {
    await session(req);
    if (id === 'general') {
      const enabled = req.body?.enabled;
      if (typeof enabled !== 'boolean') throw new BadRequestException('Indica si el QR general está habilitado.');
      await db.eventSettings.update({ where: { id: 1 }, data: { generalUploads: enabled } });
      return { ok: true };
    }
    const turn = await getTurn(id);
    if (!turn) throw new NotFoundException('Turno de fotografías no disponible.');
    const { paused, extendMinutes } = req.body ?? {};
    if ((paused === undefined) === (extendMinutes === undefined) ||
        (paused !== undefined && typeof paused !== 'boolean') ||
        (extendMinutes !== undefined && (!Number.isInteger(extendMinutes) || extendMinutes < 1 || extendMinutes > 180))) {
      throw new BadRequestException('Indica si deseas pausar el turno o extenderlo entre 1 y 180 minutos.');
    }
    await db.$transaction(async tx => {
      await lockTurn(tx, id);
      const previous = await tx.turnSettings.findUnique({ where: { id } });
      const endsAt = previous?.endsAt ?? new Date(turn.end);
      const data = { paused: paused ?? previous?.paused ?? false, endsAt: extendMinutes === undefined ? endsAt :
        new Date(Math.max(+endsAt, Date.now()) + extendMinutes * 60000) };
      await tx.turnSettings.upsert({ where: { id }, create: { id, ...data }, update: data });
    });
    return { ok: true };
  }

  @Get('turns/:id/qr')
  async turnQr(@Req() req: Request, @Res() res: Response, @Param('id') id: string) {
    await session(req);
    await getTurn(id);
    const bytes = await QRCode.toBuffer(new URL('/turno/' + id, publicUrl).href, { width: 1000, margin: 4 });
    res.type('png');
    if (req.query.download === '1') res.attachment('jnj-qr-' + id + '.png');
    res.send(bytes);
  }

  @Post('turns/:id/schedule')
  @HttpCode(200)
  async editSchedule(@Req() req: Request, @Param('id') id: string) {
    await session(req);
    const turn = await getTurn(id);
    if (!turn) throw new NotFoundException('Turno de fotografías no disponible.');
    const { startsAt, endsAt, photoLimit } = req.body ?? {};
    const start = guatemalaDate(startsAt);
    const end = guatemalaDate(endsAt);
    if (start >= end) throw new BadRequestException('El cierre debe ser posterior al inicio.');
    if (!Number.isInteger(photoLimit) || photoLimit < 1 || photoLimit > maxPhotoLimit) {
      throw new BadRequestException('Elige un cupo entre 1 y 15 fotografías.');
    }
    await db.$transaction(async tx => {
      await lockTurn(tx, id);
      const data = { startsAt: start, endsAt: end, photoLimit };
      await tx.turnSettings.upsert({ where: { id }, create: { id, ...data }, update: data });
    });
    return { ok: true };
  }

  @Get('settings')
  async settings(@Req() req: Request) {
    await session(req);
    return db.eventSettings.findUniqueOrThrow({ where: { id: 1 }, select: { photoLimit: true } });
  }

  @Post('settings')
  @HttpCode(200)
  async setSettings(@Req() req: Request) {
    await session(req);
    const photoLimit = req.body?.photoLimit;
    if (!Number.isInteger(photoLimit) || photoLimit < 1 || photoLimit > maxPhotoLimit) {
      throw new BadRequestException('Indica un límite entre 1 y 15 fotografías.');
    }
    return db.eventSettings.update({ where: { id: 1 }, data: { photoLimit }, select: { photoLimit: true } });
  }

  @Post('participant')
  @HttpCode(200)
  async submit(@Req() req: Request) {
    const turn = await getTurn(req.query.turn);
    const browser = req.cookies[browserCookie] || '';
    const requestKey = req.get('Idempotency-Key') || '';
    if (!identifier.test(browser)) throw new BadRequestException('Abre nuevamente la página y habilita las cookies.');
    if (!uuid.test(requestKey)) throw new BadRequestException('Identificador de envío inválido.');
    const browserId = quotaIdentity(browser, turn);
    const key = { browserId_requestKey: { browserId, requestKey } };
    const [previous, used, settings] = await db.$transaction([
      db.participation.findUnique({ where: key, select: { id: true } }),
      db.participation.count({ where: quotaUsage(browser, turn) }),
      db.eventSettings.findUniqueOrThrow({ where: { id: 1 } }),
    ], { isolationLevel: 'RepeatableRead' });
    const photoLimit = await quotaLimit(turn, settings.photoLimit);
    if (previous || used >= photoLimit) {
      req.resume();
      return { submitted: !!previous, same: !!previous, used, photoLimit };
    }
    checkTurn(turn, turn ? await db.turnSettings.findUnique({ where: { id: turn.id } }) : null);
    if (!uploadsActive(turn, settings.generalUploads)) throw new ServiceUnavailableException('La recepción de fotografías aún no está habilitada.');
    if (activeUploads >= limits.concurrent) throw retry();
    activeUploads++;
    try {
      await rate('upload:' + browserId, 30, 600000);
      await new Promise<void>((resolve, reject) => upload(req, req.res!, err => err ? reject(err) : resolve()));
      const fullName = textField(req.body.fullName, 150);
      const department = textField(req.body.department, 40);
      const municipality = textField(req.body.municipality, 150);
      const parish = textField(req.body.parish, 150);
      const phrase = turn ? null : textField(req.body.phrase, 160) || null;
      if (!fullName || !municipality || !parish || !departments.some(x => x === department)) throw new BadRequestException('Completa nombre, departamento, municipio y parroquia.');
      if (!municipalitiesFor(department).includes(municipality)) throw new BadRequestException('Elige un municipio del departamento seleccionado.');
      if (!req.file) throw new BadRequestException('Agrega una fotografía.');
      const { full, thumb } = await processImage(req.file.buffer);
      const id = randomUUID();
      const imageKey = 'photos/' + id + '.jpg';
      const thumbKey = 'photos/' + id + '.thumb.jpg';
      await db.garbage.createMany({ data: [{ key: imageKey }, { key: thumbKey }] });
      return await db.$transaction(async tx => {
        const quotaLock = turn && !turn.custom ? 'scheduled:' + digest(browser) : browserId;
        await tx.$queryRaw`SELECT 1 FROM (SELECT pg_advisory_xact_lock(hashtextextended(${quotaLock}, 11))) AS locked`;
        const existing = await tx.participation.findUnique({ where: key, select: { id: true } });
        const used = await tx.participation.count({ where: quotaUsage(browser, turn) });
        if (existing || used >= photoLimit) return { submitted: !!existing, same: !!existing, used, photoLimit };
        await storage.put(imageKey, full, 'image/jpeg');
        await storage.put(thumbKey, thumb, 'image/jpeg');
        if (turn) {
          const ids = turn.custom ? [turn.id] : turns.slice(0, Number(turn.id)).map(item => item.id);
          for (const turnId of ids) await lockTurn(tx, turnId, true);
        }
        const current = turn ? null : (await tx.$queryRaw<{ photoLimit: number; generalUploads: boolean }[]>`SELECT "photoLimit", "generalUploads" FROM "EventSettings" WHERE id = 1 FOR SHARE`)[0];
        const currentLimit = await quotaLimit(turn, current?.photoLimit ?? settings.photoLimit, tx);
        if (used >= currentLimit) return { submitted: false, same: false, used, photoLimit: currentLimit };
        checkTurn(turn, turn ? await tx.turnSettings.findUnique({ where: { id: turn.id } }) : null);
        if (!uploadsActive(turn, current?.generalUploads ?? true)) throw new ServiceUnavailableException('La recepción de fotografías aún no está habilitada.');
        await tx.participation.create({ data: {
          id, browserId, requestKey, fullName, department, municipality, parish, phrase, imageKey, thumbKey, turnId: turn?.id ?? 'general',
        } });
        await tx.garbage.deleteMany({ where: { key: { in: [imageKey, thumbKey] } } });
        return { submitted: true, same: true, used: used + 1, photoLimit: currentLimit };
      }, { timeout: 270000 });
    } catch (error) {
      if (error instanceof multer.MulterError) {
        throw new BadRequestException(error.code === 'LIMIT_FILE_SIZE' ? 'La fotografía supera el tamaño permitido.' : 'Formulario de carga inválido.');
      }
      throw error;
    } finally {
      activeUploads--;
    }
  }

  @Post('login')
  @HttpCode(200)
  async login(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const username = textField(req.body?.username, 64).toLowerCase();
    const password = req.body?.password;
    if (!username || typeof password !== 'string' || password.length > 256) throw new UnauthorizedException('Usuario o contraseña incorrectos.');
    if (activeLogins >= 2) throw retry();
    activeLogins++;
    try {
      await rate('login:' + digest(username), 12, 900000);
      const organizer = await db.organizer.findUnique({ where: { username } });
      if (!(await validPassword(password, organizer?.passwordHash || dummyHash)) || !organizer) {
        throw new UnauthorizedException('Usuario o contraseña incorrectos.');
      }
      const value = token();
      const previous = req.cookies[sessionCookie] || '';
      await db.$transaction([
        db.session.deleteMany({ where: { tokenHash: digest(previous) } }),
        db.session.create({ data: { tokenHash: digest(value), organizerId: organizer.id, expiresAt: new Date(Date.now() + sessionMs) } }),
      ]);
      res.cookie(sessionCookie, value, { ...cookieBase, maxAge: sessionMs });
      return { ok: true };
    } finally {
      activeLogins--;
    }
  }

  @Post('logout')
  @HttpCode(200)
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const value = req.cookies[sessionCookie] || '';
    if (identifier.test(value)) await db.session.deleteMany({ where: { tokenHash: digest(value) } });
    res.clearCookie(sessionCookie, cookieBase);
    return { ok: true };
  }

  @Get('gallery')
  async gallery(@Req() req: Request) {
    await session(req);
    const condition = where(req.query);
    const page = req.query.page === undefined ? 1 : Number(req.query.page);
    if (!Number.isInteger(page) || page < 1 || page > 100000) throw new BadRequestException('Página inválida.');
    const [items, count, stats] = await db.$transaction([
      db.participation.findMany({ where: condition, select: fields, orderBy: [...order], skip: (page - 1) * 24, take: 24 }),
      db.participation.count({ where: condition }),
      db.participation.groupBy({ by: ['department'], where: { deletedAt: null }, orderBy: { department: 'asc' }, _count: { _all: true } }),
    ], { isolationLevel: 'RepeatableRead' });
    return { items, count, page, stats, timezone };
  }

  @Get('carousel')
  async carousel(@Req() req: Request) {
    await session(req);
    const ids = await db.$queryRaw<{ id: string }[]>`SELECT id FROM "Participation"
      WHERE "deletedAt" IS NULL AND "imageKey" IS NOT NULL ORDER BY random() LIMIT 24`;
    const items = await db.participation.findMany({
      where: { id: { in: ids.map(row => row.id) }, deletedAt: null }, select: fields,
    });
    const byId = new Map(items.map(item => [item.id, item]));
    return ids.flatMap(row => byId.get(row.id) ?? []);
  }

  @Get('projection')
  async projectionList(@Req() req: Request) {
    await session(req);
    return db.participation.findMany({
      where: { ...where({ turn: req.query.turn }), projectionHidden: false, imageKey: { not: null } },
      orderBy: [...order], select: { id: true, fullName: true },
    });
  }

  @Get('projection/:id')
  async projectionSlide(@Req() req: Request, @Param('id') id: string) {
    await session(req);
    checkId(id);
    const photo = await db.participation.findFirst({
      where: { id, deletedAt: null, projectionHidden: false, imageKey: { not: null } },
      select: { id: true, fullName: true, department: true, municipality: true, parish: true, phrase: true, phraseApproved: true },
    });
    if (!photo) throw new NotFoundException('Fotografía fuera de la proyección.');
    const { phrase, phraseApproved, ...details } = photo;
    return { ...details, phrase: phraseApproved ? phrase : null };
  }

  @Get('projection/:id/image')
  async projectionImage(@Req() req: Request, @Res() res: Response, @Param('id') id: string) {
    await session(req);
    checkId(id);
    const photo = await db.participation.findFirst({
      where: { id, deletedAt: null, projectionHidden: false }, select: { imageKey: true },
    });
    if (!photo?.imageKey) throw new NotFoundException('Fotografía fuera de la proyección.');
    await serve(res, photo.imageKey, 'image/jpeg');
  }

  @Post('photo/:id/moderation')
  @HttpCode(200)
  async moderate(@Req() req: Request, @Param('id') id: string) {
    await session(req);
    checkId(id);
    const { projectionHidden, phraseApproved } = req.body ?? {};
    if ((projectionHidden === undefined && phraseApproved === undefined) ||
      (projectionHidden !== undefined && typeof projectionHidden !== 'boolean') ||
      (phraseApproved !== undefined && typeof phraseApproved !== 'boolean')) {
      throw new BadRequestException('Selecciona una acción de proyección válida.');
    }
    const result = await db.participation.updateMany({
      where: { id, deletedAt: null, ...(phraseApproved === true ? { phrase: { not: null } } : {}) },
      data: { projectionHidden, phraseApproved },
    });
    if (!result.count) throw new NotFoundException('La fotografía o la frase no está disponible.');
    return { ok: true };
  }

  @Post('photo/:id/notes')
  @HttpCode(200)
  async saveNotes(@Req() req: Request, @Param('id') id: string) {
    await session(req);
    checkId(id);
    const value = req.body?.notes;
    if (typeof value !== 'string' || value.length > 2000 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value)) {
      throw new BadRequestException('Escribe una nota de hasta 2000 caracteres.');
    }
    const notes = value.trim() || null;
    const result = await db.participation.updateMany({ where: { id, deletedAt: null }, data: { notes } });
    if (!result.count) throw new NotFoundException('Fotografía no encontrada.');
    return { notes };
  }

  @Get('photo/:id/:variant')
  async photo(@Req() req: Request, @Res() res: Response, @Param('id') id: string, @Param('variant') variant: string) {
    await session(req);
    checkId(id);
    if (!['thumb', 'full', 'download'].includes(variant)) throw new NotFoundException();
    const entry = await db.participation.findFirst({ where: { id, deletedAt: null } });
    const key = variant === 'thumb' ? entry?.thumbKey : entry?.imageKey;
    if (!key) throw new NotFoundException('Fotografía no encontrada.');
    await serve(res, key, 'image/jpeg', variant === 'download' ? 'jnj-' + id + '.jpg' : undefined);
  }

  @Delete('photo/:id')
  @HttpCode(200)
  async remove(@Req() req: Request, @Param('id') id: string) {
    await session(req);
    checkId(id);
    await db.$transaction(async tx => {
      await tx.$queryRaw`SELECT 1 FROM (SELECT pg_advisory_xact_lock(1002)) AS locked`;
      const item = await tx.participation.findFirst({ where: { id, deletedAt: null } });
      if (!item) return;
      await tx.participation.update({ where: { id }, data: {
        deletedAt: new Date(), fullName: null, department: null, municipality: null, parish: null, notes: null, phrase: null,
        imageKey: null, thumbKey: null, acceptedAt: null, privacyVersion: null,
      } });
      const affected = await tx.job.findMany({ where: { status: { in: ['running', 'ready'] } }, select: { id: true, objectKey: true } });
      await tx.job.updateMany({ where: { id: { in: affected.map(job => job.id) } }, data: {
        status: 'cancelled', objectKey: null, expiresAt: new Date(Date.now() + 86400000),
      } });
      await tx.garbage.createMany({ data: [item.imageKey, item.thumbKey, ...affected.map(job => job.objectKey)]
        .filter((key): key is string => !!key).map(key => ({ key })), skipDuplicates: true });
    });
    return { ok: true };
  }

  @Get('jobs')
  async jobs(@Req() req: Request) {
    const auth = await session(req);
    return db.job.findMany({ where: { organizerId: auth.organizerId },
      select: { id: true, kind: true, status: true, createdAt: true, expiresAt: true },
      orderBy: { createdAt: 'desc' }, take: 20 });
  }

  @Post('jobs')
  async enqueue(@Req() req: Request) {
    const auth = await session(req);
    const kind = req.body?.kind;
    if (!['csv', 'zip'].includes(kind)) throw new BadRequestException('Tipo de exportación inválido.');
    const criteria = filters(req.body?.filters || {});
    await rate('export:' + auth.organizerId, 6, 3600000);
    const job = await db.job.create({ data: { organizerId: auth.organizerId, kind, filters: criteria } });
    return { id: job.id };
  }

  @Get('jobs/:id/download')
  async download(@Req() req: Request, @Res() res: Response, @Param('id') id: string) {
    const auth = await session(req);
    checkId(id);
    const job = await db.job.findFirst({ where: { id, organizerId: auth.organizerId, status: 'ready', expiresAt: { gt: new Date() } } });
    if (!job?.objectKey) throw new NotFoundException('Descarga no disponible.');
    await serve(res, job.objectKey, job.kind === 'csv' ? 'text/csv; charset=utf-8' : 'application/zip', 'jnj-' + id + '.' + job.kind);
  }
}

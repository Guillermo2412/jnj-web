import 'dotenv/config';
import { PrismaClient } from '../src/generated/prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { createHash, randomBytes, scrypt, scryptSync, timingSafeEqual } from 'node:crypto';

const env = process.env;
export const publicUrl = new URL(env.PUBLIC_URL || 'http://localhost:5173');
export const production = env.NODE_ENV === 'production';
export const secure = publicUrl.protocol === 'https:';
export function integer(name: string, fallback: number, max: number) {
  const value = Number(env[name] || fallback);
  if (!Number.isSafeInteger(value) || value < 1 || value > max) throw new Error('Configuración inválida: ' + name);
  return value;
}
export const limits = {
  bytes: integer('MAX_UPLOAD_MB', 6, 24) * 1024 * 1024,
  pixels: integer('MAX_IMAGE_PIXELS', 16000000, 50000000),
  edge: integer('MAX_IMAGE_EDGE', 8000, 20000),
  formats: (env.IMAGE_FORMATS || 'jpeg,png,webp').split(',').map(x => x.trim()),
  concurrent: integer('UPLOAD_CONCURRENCY', 4, 32),
};
if (limits.formats.some(x => !['jpeg', 'png', 'webp'].includes(x))) throw new Error('IMAGE_FORMATS inválido');
export const privacy = {
  version: env.PRIVACY_VERSION || 'borrador-1',
  responsible: env.PRIVACY_RESPONSIBLE || 'Organización de la JnJ Guatemala (por confirmar)',
  purpose: env.PRIVACY_PURPOSE || 'Recopilar fotografías para revisión interna por organizadores autorizados.',
  retention: env.PRIVACY_RETENTION || 'Pendiente de aprobación.',
  contact: env.PRIVACY_CONTACT || 'Pendiente de confirmación.',
  active: !production || (env.PRIVACY_APPROVED === 'true' &&
    ['VERSION', 'RESPONSIBLE', 'PURPOSE', 'RETENTION', 'CONTACT'].every(key => Boolean(env['PRIVACY_' + key]?.trim()))),
};
if (production && !secure) throw new Error('PUBLIC_URL debe usar HTTPS en producción');
export const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: env.DATABASE_URL, connectionTimeoutMillis: 5000 }) });
export const token = () => randomBytes(32).toString('hex');
export const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const scryptOptions = { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 };
export function hashPassword(password: string, salt = randomBytes(16).toString('hex')) {
  return salt + ':' + scryptSync(password, salt, 64, scryptOptions).toString('hex');
}
export const dummyHash = hashPassword('invalid');
export async function validPassword(password: string, stored: string) {
  const [salt, key] = stored.split(':');
  if (!/^[a-f0-9]{32}$/.test(salt || '') || !/^[a-f0-9]{128}$/.test(key || '')) return false;
  const actual = await new Promise<Buffer>((resolve, reject) => {
    scrypt(password, salt, 64, scryptOptions, (error, result) => error ? reject(error) : resolve(result));
  });
  return timingSafeEqual(Buffer.from(key, 'hex'), actual);
}
export const cookieBase = { httpOnly: true, secure, sameSite: 'lax' as const, path: '/' };
export const browserCookie = secure ? '__Host-jnj-browser' : 'jnj-browser';
export const sessionCookie = secure ? '__Host-jnj-session' : 'jnj-session';
export const identifier = /^[a-f0-9]{64}$/;
export const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const timezone = env.EVENT_TIMEZONE || 'America/Guatemala';

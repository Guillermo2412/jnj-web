import { BadRequestException } from '@nestjs/common';
import type { Prisma } from '../src/generated/prisma/client';
import { departments } from '../src/departments';
import { turns } from '../src/turns';
import { timezone, uuid } from './config';

function midnight(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new BadRequestException('Fecha inválida.');
  const utc = new Date(value + 'T00:00:00Z');
  if (isNaN(+utc) || utc.toISOString().slice(0, 10) !== value) throw new BadRequestException('Fecha inválida.');
  const format = new Intl.DateTimeFormat('en-GB', { timeZone: timezone, timeZoneName: 'longOffset' });
  const offset = format.formatToParts(utc).find(part => part.type === 'timeZoneName')?.value || 'GMT';
  return new Date(value + 'T00:00:00' + (offset.slice(3) || 'Z'));
}
export function textField(value: unknown, max: number) {
  if (value === undefined) return '';
  if (typeof value !== 'string' || value.length > max || /[\u0000-\u001f\u007f]/u.test(value)) throw new BadRequestException('Revisa los campos de texto.');
  return value.trim().normalize('NFC');
}
export function filters(input: Record<string, unknown>) {
  const result = {
    name: textField(input.name, 150), department: textField(input.department, 40),
    municipality: textField(input.municipality, 150), parish: textField(input.parish, 150),
    from: textField(input.from, 10), to: textField(input.to, 10),
    turn: textField(input.turn, 36),
  };
  if (result.department && !departments.some(x => x === result.department)) throw new BadRequestException('Departamento inválido.');
  if (result.turn && !['general', 'legacy'].includes(result.turn) && !turns.some(turn => turn.id === result.turn) && !uuid.test(result.turn)) {
    throw new BadRequestException('Turno inválido.');
  }
  if (result.from) midnight(result.from);
  if (result.to) midnight(result.to);
  if (result.from && result.to && result.from > result.to) throw new BadRequestException('Revisa el intervalo de fechas.');
  return result;
}
export function where(input: Record<string, unknown>): Prisma.ParticipationWhereInput {
  const f = filters(input);
  const next = f.to ? new Date(f.to + 'T00:00:00Z') : null;
  if (next) next.setUTCDate(next.getUTCDate() + 1);
  const literal = (value: string) => value.replace(/[\\%_]/g, '\\$&');
  return {
    deletedAt: null,
    turnId: f.turn === 'legacy' ? null : f.turn || undefined,
    fullName: f.name ? { contains: literal(f.name), mode: 'insensitive' } : undefined,
    department: f.department || undefined,
    municipality: f.municipality ? { contains: literal(f.municipality), mode: 'insensitive' } : undefined,
    parish: f.parish ? { contains: literal(f.parish), mode: 'insensitive' } : undefined,
    receivedAt: { gte: f.from ? midnight(f.from) : undefined, lt: next ? midnight(next.toISOString().slice(0, 10)) : undefined },
  };
}
export const fields = { id: true, fullName: true, department: true, municipality: true, parish: true, receivedAt: true, turnId: true, notes: true, phrase: true, projectionHidden: true, phraseApproved: true } as const;
export const order = [{ receivedAt: 'desc' }, { id: 'desc' }] as const;

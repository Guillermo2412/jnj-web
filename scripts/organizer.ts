import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { db, hashPassword } from '../server/config';

async function main() {
  if (!process.stdin.isTTY) throw new Error('Ejecuta el comando en una terminal interactiva.');
  const username = (process.argv[2] || '').trim().toLowerCase();
  if (!/^[a-z0-9._-]{3,64}$/.test(username)) throw new Error('Uso: npm.cmd run organizer -- usuario');
  const muted = new Writable({ write(_chunk, _encoding, callback) { callback(); } });
  const input = createInterface({ input: process.stdin, output: muted, terminal: true });
  let password: string;
  try {
    process.stdout.write('Contraseña (mínimo 14 caracteres): ');
    password = await input.question('');
    process.stdout.write('\nConfirma la contraseña: ');
    if (password !== await input.question('')) throw new Error('Las contraseñas no coinciden.');
    process.stdout.write('\n');
  } finally { input.close(); }
  if (password.length < 14 || password.length > 256) throw new Error('Usa entre 14 y 256 caracteres.');
  await db.organizer.create({ data: { username, passwordHash: hashPassword(password) } });
  console.info('Organizador creado.');
}
main().catch(error => {
  console.error(error.code === 'P2002' ? 'El usuario ya existe.' :
    error.code ? 'Revisa la conexión y las migraciones.' : error.message);
  process.exitCode = 1;
}).finally(() => db.$disconnect());

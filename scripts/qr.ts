import 'dotenv/config';
import QRCode from 'qrcode';
import { turns } from '../src/turns';
const url = new URL(process.env.PUBLIC_URL || 'http://localhost:5173');
const host = url.hostname;
const provisional = process.env.QR_PROVISIONAL === 'true' || url.protocol !== 'https:' ||
  !host.includes('.') || /\.(local|localhost|test|internal)$/.test(host) ||
  /^(0\.|10\.|127\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.)/.test(host);
const codes = process.argv.includes('--turnos')
  ? turns.map(turn => ({ suffix: '-turno-' + turn.id, target: new URL('/turno/' + turn.id, url) }))
  : [{ suffix: '', target: url }];
for (const { suffix, target } of codes) {
  const file = 'jnj-qr' + suffix + (provisional ? '-provisional' : '') + '.png';
  await QRCode.toFile(file, target.href, { width: 1000, errorCorrectionLevel: 'M', margin: 4 });
  console.info(file + ' → ' + target.href + (provisional ? ' (QR provisional)' : ''));
}

import 'dotenv/config';
import { defineConfig } from 'vite';
import { basename, resolve } from 'node:path';
const privatePath = resolve(process.env.STORAGE_PATH || 'private-data').replaceAll('\\', '/');
export default defineConfig({
  oxc: { jsx: { runtime: 'automatic' } },
  server: {
    host: 'localhost',
    fs: { deny: ['.env', '.env.*', '*.{crt,pem}', '**/.git/**', '**/.verify-*/**',
      '**/' + basename(privatePath) + '/**', '**/prisma/**', '**/server/**'] },
    proxy: { '/api': 'http://127.0.0.1:' + (process.env.PORT || 3000) },
  },
});

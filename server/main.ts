import 'reflect-metadata';
import { Catch, Module, HttpException, type ArgumentsHost, type ExceptionFilter } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { Request, Response, NextFunction } from 'express';
import { static as serveStatic } from 'express';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import { resolve } from 'node:path';
import { Api } from './api';
import { db, integer, publicUrl, secure } from './config';
import { turnRoute } from '../src/turns';

@Catch()
class Errors implements ExceptionFilter {
  catch(error: unknown, host: ArgumentsHost) {
    const res = host.switchToHttp().getResponse<Response>();
    if (res.headersSent) { res.destroy(); return; }
    if (error instanceof HttpException) {
      res.status(error.getStatus()).json({ message: error.message });
      return;
    }
    const code = (error as { code?: string } | null)?.code;
    if (code === 'P2034') {
      res.status(503).json({ message: 'Hubo una operación simultánea. Intenta de nuevo.' });
      return;
    }
    console.error(JSON.stringify({ event: 'api_failure', at: new Date().toISOString() }));
    res.status(500).json({ message: 'Ocurrió un error. Intenta de nuevo.' });
  }
}
@Module({ controllers: [Api] })
class App {}

async function main() {
  const app = await NestFactory.create(App, { bodyParser: false, logger: false });
  app.use(helmet({
    contentSecurityPolicy: { directives: { imgSrc: ["'self'", 'blob:', 'data:'], mediaSrc: ["'self'", 'blob:'],
      upgradeInsecureRequests: secure ? [] : null } },
    strictTransportSecurity: secure ? undefined : false,
  }));
  app.use(cookieParser());
  app.use('/api', (req: Request, res: Response, next: NextFunction) => {
    res.set('Cache-Control', 'no-store');
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && req.get('Origin') !== publicUrl.origin) {
      res.status(403).json({ message: 'Origen de solicitud no autorizado.' });
      return;
    }
    next();
  });
  const express = await import('express');
  app.use(express.json({ limit: '16kb' }));
  app.useGlobalFilters(new Errors());
  app.use(serveStatic(resolve('dist'), { index: false }));
  app.use((req: Request, res: Response, next: NextFunction) => {
    if (req.method === 'GET' && (['/', '/organizadores', '/proyeccion'].includes(req.path) || turnRoute.test(req.path))) {
      res.sendFile(resolve('dist/index.html'), error => { if (error) next(); });
      return;
    }
    next();
  });
  app.enableShutdownHooks();
  await db.$connect();
  const port = integer('PORT', 3000, 65535);
  await app.listen(port, process.env.BIND_HOST || '127.0.0.1');
  const server = app.getHttpServer();
  server.requestTimeout = integer('UPLOAD_TIMEOUT_SECONDS', 120, 300) * 1000;
  server.headersTimeout = 15000;
  console.info('JnJ API disponible en el puerto ' + port);
}
main().catch(() => {
  console.error('No se pudo iniciar la API. Revisa PostgreSQL y la configuración.');
  process.exitCode = 1;
});

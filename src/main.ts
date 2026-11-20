// The PHP front controller ran in Asia/Kolkata; set it before anything reads the clock.
process.env.TZ = 'Asia/Kolkata';

import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { loadEnvFile } from './config/load-env';
import { AppConfig } from './config/app-config';
import { bodyCaptureMiddleware, parseStr } from './common/http/body-capture.middleware';
import { corsMiddleware } from './common/http/cors.middleware';
import { LegacyExpressAdapter } from './common/http/legacy-express.adapter';
import { AppModule } from './app.module';

async function bootstrap() {
  loadEnvFile();

  const app = await NestFactory.create<NestExpressApplication>(AppModule, new LegacyExpressAdapter(), {
    bodyParser: false,
    bufferLogs: true,
  });
  const config = app.get(AppConfig);
  config.assertValid();

  const express = app.getHttpAdapter().getInstance();
  express.disable('x-powered-by');
  express.set('etag', false);
  express.set('trust proxy', true);
  // PHP-style query strings: a[]=1&a[]=2 → ['1','2'].
  express.set('query parser', (query: string) => parseStr(query));
  // CodeIgniter pretty-printed JSON outside production.
  if (!config.isProduction) express.set('json spaces', 4);

  app.use(corsMiddleware);
  app.use(bodyCaptureMiddleware);
  app.enableShutdownHooks();

  await app.listen(config.port);
  new Logger('Bootstrap').log(`EatProtein API listening on port ${config.port} (${config.environment})`);
}

bootstrap().catch((error) => {
  // eslint-disable-next-line no-console
  console.error(error);
  process.exit(1);
});

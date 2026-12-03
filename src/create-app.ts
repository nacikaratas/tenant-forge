import { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { Kysely } from 'kysely';
import { PasswordHasher } from './application/ports';
import { AppModule } from './app.module';
import { AppConfig } from './config';
import { Database } from './infrastructure/db/schema';
import { AllExceptionsFilter } from './interface/http/exception.filter';

export async function createApp(options: {
  config: AppConfig;
  db: Kysely<Database>;
  hasher?: PasswordHasher;
  logger?: false;
}): Promise<INestApplication> {
  const app = await NestFactory.create(AppModule.register(options), {
    logger: options.logger ?? ['log', 'warn', 'error'],
  });
  app.useGlobalFilters(new AllExceptionsFilter());
  app.enableCors({ origin: options.config.CORS_ORIGIN.split(','), credentials: false });
  const document = SwaggerModule.createDocument(
    app,
    new DocumentBuilder()
      .setTitle('tenant-forge')
      .setDescription(
        'Multi-tenant SaaS ERP core. Tenant isolation is enforced by PostgreSQL Row-Level Security ' +
          '(SET LOCAL app.tenant_id), not by WHERE clauses in application code.',
      )
      .setVersion('1.0.0')
      .addBearerAuth()
      .build(),
  );
  SwaggerModule.setup('docs', app, document);
  return app;
}

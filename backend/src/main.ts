import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { configureApp } from './config/configure-app';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule, { abortOnError: false });
  app.enableShutdownHooks();
  configureApp(app);

  try {
    const config = app.get(ConfigService);
    // Sandbox and public (ngrok) profiles bind to loopback; only the same-origin proxy reaches them.
    await app.listen(config.getOrThrow<number>('PORT'), config.getOrThrow<string>('BIND_HOST'));
  } catch (error) {
    await app.close();
    throw error;
  }
}

bootstrap().catch(() => {
  Logger.error(
    'Backend startup failed. Check configuration and database availability.',
    'Bootstrap',
  );
  process.exitCode = 1;
});

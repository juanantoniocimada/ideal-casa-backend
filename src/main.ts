import { NestFactory } from '@nestjs/core';
import { ValidationPipe } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { AppModule } from './app.module';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  app.setGlobalPrefix('api/v1');
  app.useGlobalPipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true, forbidUnknownValues: true }));
  const swaggerConfig = new DocumentBuilder()
    .setTitle('Ideal Casa API')
    .setDescription('API inmobiliaria de Ideal Casa. Los endpoints administrativos están disponibles solo para uso local y no tienen autenticación.')
    .setVersion('1.0.0')
    .addServer('/', 'Mismo servidor')
    .build();
  // En producción (p. ej. el DEV desplegado) /docs y /docs-json quedan cerrados (E7).
  if (process.env.NODE_ENV !== 'production') {
    const swaggerDocument = SwaggerModule.createDocument(app, swaggerConfig);
    SwaggerModule.setup('docs', app, swaggerDocument, { jsonDocumentUrl: 'docs-json' });
  }
  const origin = process.env.FRONTEND_ORIGIN;
  if (origin) app.enableCors({ origin: origin.split(',').map((item) => item.trim()), methods: ['GET', 'POST', 'PATCH', 'DELETE'], credentials: false });
  const port = Number(process.env.PORT ?? 3000);
  const host = process.env.HOST ?? '127.0.0.1';
  await app.listen(port, host);
}
bootstrap();

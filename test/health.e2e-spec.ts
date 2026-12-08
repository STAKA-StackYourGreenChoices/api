import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaHealthIndicator } from '@nestjs/terminus';
import request from 'supertest';
import { App } from 'supertest/types';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/configure-app';
import { PrismaService } from '../src/prisma/prisma.service';

// Exercise HTTP handling and the real global guards without needing Docker.
// app.e2e-spec.ts separately checks readiness against real PostgreSQL.
describe('Public health endpoints (e2e)', () => {
  let app: INestApplication<App>;
  const pingCheck = jest.fn();

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(PrismaService)
      .useValue({})
      .overrideProvider(PrismaHealthIndicator)
      .useValue({ pingCheck })
      .compile();

    app = moduleRef.createNestApplication();
    app.useLogger(false);
    configureApp(app);
    await app.init();
  });

  beforeEach(() => {
    pingCheck.mockReset();
    pingCheck.mockResolvedValue({ database: { status: 'up' } });
  });

  afterAll(async () => {
    await app?.close();
  });

  it('returns healthy readiness without a token', async () => {
    await request(app.getHttpServer())
      .get('/health')
      .expect(200)
      .expect(({ body }) => {
        expect(body.status).toBe('ok');
        expect(body.info.database.status).toBe('up');
      });
    expect(pingCheck).toHaveBeenCalledTimes(1);
  });

  it('returns 503 when the database is down without requiring a token', async () => {
    pingCheck.mockResolvedValue({ database: { status: 'down' } });
    await request(app.getHttpServer())
      .get('/health')
      .expect(503)
      .expect(({ body }) => {
        expect(body.status).toBe('error');
        expect(body.error.database.status).toBe('down');
      });
  });

  it('keeps liveness public and independent of database availability', async () => {
    pingCheck.mockRejectedValue(new Error('Database unavailable'));
    await request(app.getHttpServer())
      .get('/health/live')
      .expect(200)
      .expect(({ body }) => {
        expect(body.status).toBe('ok');
        expect(body.uptime).toEqual(expect.any(Number));
      });
    expect(pingCheck).not.toHaveBeenCalled();
  });

  it('still requires authentication on account routes', async () => {
    await request(app.getHttpServer()).get('/auth/me').expect(401);
  });
});

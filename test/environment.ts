import { randomBytes } from 'node:crypto';

// Tests must not depend on a developer's .env or send real email. The DB-backed
// suites replace DATABASE_URL with their disposable container before startup.
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = 'postgresql://test:test@localhost:5432/test';
process.env.JWT_SECRET = randomBytes(32).toString('hex');
process.env.JWT_EXPIRATION = '15m';
process.env.JWT_REFRESH_EXPIRATION = '7d';
process.env.PASSWORD_RESET_EXPIRATION = '1h';
process.env.SMTP_URL = '';
process.env.WEB_APP_URL = 'http://localhost:3000';
process.env.REDIS_URL = 'redis://127.0.0.1:6379/0';
process.env.REDIS_NAMESPACE = 'staka-test';
process.env.TRUSTED_PROXY_IPS = '';

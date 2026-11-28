/**
 * Spins a throwaway PostgreSQL in Docker for the DB-backed suites.
 *
 * Mocking the ORM tests your mocks. Anything touching a repository, a
 * transaction, a migration or a raw query gets a real database.
 */
import {
  PostgreSqlContainer,
  StartedPostgreSqlContainer,
} from '@testcontainers/postgresql';
import { execSync } from 'node:child_process';
import { join } from 'node:path';
import { startTestRedis, stopTestRedis } from './setup-redis';

let container: StartedPostgreSqlContainer | undefined;

export async function startTestDatabase(): Promise<StartedPostgreSqlContainer> {
  await startTestRedis();
  // Always start fresh so every suite exercises the complete migration chain.
  container = await new PostgreSqlContainer('postgres:16-alpine')
    .withDatabase('test')
    .withUsername('test')
    .withPassword('test')
    .start();

  process.env.DATABASE_URL = container.getConnectionUri();

  const prismaBinary = join(
    process.cwd(),
    'node_modules',
    '.bin',
    process.platform === 'win32' ? 'prisma.cmd' : 'prisma',
  );
  execSync(`"${prismaBinary}" migrate deploy`, {
    stdio: 'inherit',
    env: process.env,
  });

  return container;
}

export async function stopTestDatabase(): Promise<void> {
  await stopTestRedis();
  await container?.stop();
  container = undefined;
}

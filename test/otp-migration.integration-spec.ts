import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

describe('OTP migration on v1 data', () => {
  it('preserves existing credentials and allows multiple phone-only accounts', async () => {
    const container = await new PostgreSqlContainer('postgres:16-alpine')
      .withDatabase('test')
      .withUsername('test')
      .withPassword('test')
      .start();
    const sql = async (text: string) => {
      const result = await container.exec([
        'psql',
        '-U',
        'test',
        '-d',
        'test',
        '-v',
        'ON_ERROR_STOP=1',
        '-At',
        '-c',
        text,
      ]);
      expect(result.exitCode).toBe(0);
      return result.output;
    };
    try {
      for (const name of readdirSync('prisma/migrations')
        .filter((name) => /^\d/.test(name))
        .sort()) {
        if (name === '20261129090000_phone_otp')
          await sql(
            `INSERT INTO "User" (id,email,name,password,"updatedAt") VALUES ('legacy','legacy@example.com','Legacy','legacy-hash',NOW())`,
          );
        await sql(
          readFileSync(
            join('prisma/migrations', name, 'migration.sql'),
            'utf8',
          ),
        );
      }
      expect(
        await sql(
          `SELECT email,password,"phoneVerified" FROM "User" WHERE id='legacy'`,
        ),
      ).toContain('legacy@example.com|legacy-hash|f');
      await sql(
        `INSERT INTO "User" (id,name,phone,"phoneVerified","updatedAt") VALUES ('phone1','One','+919000000001',true,NOW()),('phone2','Two','+919000000002',true,NOW())`,
      );
      expect(
        await sql(
          `SELECT COUNT(*) FROM "User" WHERE email IS NULL AND password IS NULL`,
        ),
      ).toContain('2');
      // D3 adds an empty outbox without changing existing v1 account data.
      expect(await sql(`SELECT COUNT(*) FROM "AccountDeletionTask"`)).toContain(
        '0',
      );
      await sql(
        `INSERT INTO "AccountDeletionTask" (id,"userId","receiptPaths") VALUES ('cleanup','legacy',ARRAY['receipts/legacy.pdf'])`,
      );
      expect(
        await sql(
          `SELECT attempts, cardinality("receiptPaths") FROM "AccountDeletionTask" WHERE id='cleanup'`,
        ),
      ).toContain('0|1');
    } finally {
      await container.stop();
    }
  });
});

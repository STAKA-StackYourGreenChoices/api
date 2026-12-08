import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

describe('Brand foundations migration', () => {
  it('backfills existing brands and claims and enforces membership, invitation and dispute constraints', async () => {
    const container = await new PostgreSqlContainer('postgres:16-alpine')
      .withDatabase('test')
      .withUsername('test')
      .withPassword('test')
      .start();
    const sql = async (text: string, succeeds = true) => {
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
      if (succeeds) expect(result.exitCode).toBe(0);
      else expect(result.exitCode).not.toBe(0);
      return result.output;
    };
    try {
      for (const name of readdirSync('prisma/migrations')
        .filter((n) => /^\d/.test(n))
        .sort()) {
        if (name === '20261201090000_brand_foundations') {
          await sql(`
            INSERT INTO "User" (id,name,email,password,"updatedAt") VALUES ('u','Legacy','legacy@example.com','hash',NOW());
            INSERT INTO "Brand" (id,name) VALUES ('b','Legacy brand');
            INSERT INTO "Product" (id,gtin,sku,name,"brandId","updatedAt") VALUES ('p','00614141000418','LEGACY','Legacy piece','b',NOW());
            INSERT INTO "OwnershipClaim" (id,"userId","productId",method,status) VALUES
              ('pending','u','p','RECEIPT','PENDING'),
              ('manual','u','p','RECEIPT','REJECTED'),
              ('auto','u','p','ORDER_MATCH','APPROVED');
          `);
        }
        await sql(
          readFileSync(
            join('prisma/migrations', name, 'migration.sql'),
            'utf8',
          ),
        );
      }
      expect(await sql(`SELECT status FROM "Brand" WHERE id='b'`)).toContain(
        'ACTIVE',
      );
      expect(await sql(`SELECT COUNT(*) FROM "BrandMember"`)).toContain('0');
      expect(
        await sql(
          `SELECT id,"brandId",COALESCE("decidedBy"::text,'none') FROM "OwnershipClaim" ORDER BY id`,
        ),
      ).toContain('auto|b|SYSTEM\nmanual|b|ADMIN\npending|b|none');
      expect(await sql(`SELECT hidden FROM "Product" WHERE id='p'`)).toContain(
        'f',
      );
      expect(
        await sql(`SELECT email,password FROM "User" WHERE id='u'`),
      ).toContain('legacy@example.com|hash');
      await sql(
        `INSERT INTO "Brand" (id,name) VALUES ('new','New application')`,
      );
      expect(await sql(`SELECT status FROM "Brand" WHERE id='new'`)).toContain(
        'PENDING',
      );
      await sql(
        `INSERT INTO "BrandMember" (id,"brandId","userId",role) VALUES ('m','b','u','OWNER')`,
      );
      await sql(
        `INSERT INTO "BrandMember" (id,"brandId","userId") VALUES ('duplicate','b','u')`,
        false,
      );
      await sql(
        `INSERT INTO "BrandInvite" (id,"brandId","tokenHash","expiresAt") VALUES ('bad','b','hash',NOW())`,
        false,
      );
      await sql(
        `INSERT INTO "BrandInvite" (id,"brandId",email,phone,"tokenHash","expiresAt") VALUES ('bad','b','a@example.com','+919000000000','hash',NOW())`,
        false,
      );
      await sql(
        `INSERT INTO "BrandInvite" (id,"brandId",email,"tokenHash","expiresAt") VALUES ('valid','b','a@example.com','hash',NOW())`,
      );
      await sql(
        `INSERT INTO "ClaimDispute" (id,"claimId","userId",reason) VALUES ('d','manual','u','Please review this claim')`,
      );
      await sql(
        `INSERT INTO "ClaimDispute" (id,"claimId","userId",reason) VALUES ('again','manual','u','Duplicate dispute')`,
        false,
      );
    } finally {
      await container.stop();
    }
  });
});

import { randomBytes } from 'node:crypto';
import { VoucherCipher } from './voucher-cipher';

describe('VoucherCipher', () => {
  const cipher = new VoucherCipher(randomBytes(32));

  it('round-trips a code and never stores it in clear', () => {
    const stored = cipher.encrypt('TERRA-500-X9K2');
    expect(stored).not.toContain('TERRA');
    expect(cipher.decrypt(stored)).toBe('TERRA-500-X9K2');
    // Random IVs: the same code encrypts differently each time.
    expect(cipher.encrypt('TERRA-500-X9K2')).not.toBe(stored);
  });

  it('detects tampering and refuses another key', () => {
    const stored = cipher.encrypt('CODE-1');
    const parts = stored.split('.');
    parts[3] = Buffer.from('CODE-2').toString('base64url');
    expect(() => cipher.decrypt(parts.join('.'))).toThrow();
    expect(() => new VoucherCipher(randomBytes(32)).decrypt(stored)).toThrow();
  });

  it('hashes codes stably per key', () => {
    expect(cipher.hash('A1B2')).toBe(cipher.hash('A1B2'));
    expect(cipher.hash('A1B2')).not.toBe(cipher.hash('a1b2'));
  });

  it('needs an explicit key in production', () => {
    expect(() =>
      VoucherCipher.fromEnv({ NODE_ENV: 'production', JWT_SECRET: 'x' }),
    ).toThrow(/VOUCHER_ENCRYPTION_KEY/);
    expect(() => VoucherCipher.fromEnv({ JWT_SECRET: 'dev' })).not.toThrow();
    expect(() =>
      VoucherCipher.fromEnv({ VOUCHER_ENCRYPTION_KEY: 'c2hvcnQ=' }),
    ).toThrow(/32 bytes/);
  });
});

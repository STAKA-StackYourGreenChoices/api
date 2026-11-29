import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  randomBytes,
  scryptSync,
} from 'node:crypto';

const VERSION = 'v1';

/**
 * Voucher codes are money: they are stored encrypted (AES-256-GCM) and only
 * decrypted for the shopper who redeemed them. A keyed hash lets us refuse
 * duplicate uploads without decrypting anything.
 */
export class VoucherCipher {
  private readonly key: Buffer;
  private readonly hashKey: Buffer;

  constructor(key: Buffer) {
    if (key.length !== 32) {
      throw new Error('VOUCHER_ENCRYPTION_KEY must be 32 bytes (base64)');
    }
    this.key = key;
    this.hashKey = createHmac('sha256', key).update('voucher-hash').digest();
  }

  /**
   * VOUCHER_ENCRYPTION_KEY (base64, 32 bytes) is required in production.
   * Elsewhere a key is derived from JWT_SECRET so local setups just work.
   */
  static fromEnv(env: {
    VOUCHER_ENCRYPTION_KEY?: string;
    JWT_SECRET?: string;
    NODE_ENV?: string;
  }): VoucherCipher {
    if (env.VOUCHER_ENCRYPTION_KEY) {
      return new VoucherCipher(
        Buffer.from(env.VOUCHER_ENCRYPTION_KEY, 'base64'),
      );
    }
    if (env.NODE_ENV === 'production' || !env.JWT_SECRET) {
      throw new Error('Set VOUCHER_ENCRYPTION_KEY (32 random bytes, base64)');
    }
    return new VoucherCipher(
      scryptSync(env.JWT_SECRET, 'staka-voucher-dev', 32),
    );
  }

  encrypt(code: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    const data = Buffer.concat([cipher.update(code, 'utf8'), cipher.final()]);
    return [
      VERSION,
      iv.toString('base64url'),
      cipher.getAuthTag().toString('base64url'),
      data.toString('base64url'),
    ].join('.');
  }

  decrypt(stored: string): string {
    const [version, iv, tag, data] = stored.split('.');
    if (version !== VERSION || !iv || !tag || !data) {
      throw new Error('Unknown voucher encoding');
    }
    const decipher = createDecipheriv(
      'aes-256-gcm',
      this.key,
      Buffer.from(iv, 'base64url'),
    );
    decipher.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([
      decipher.update(Buffer.from(data, 'base64url')),
      decipher.final(),
    ]).toString('utf8');
  }

  /** Case-sensitive: codes are used exactly as the brand issued them. */
  hash(code: string): string {
    return createHmac('sha256', this.hashKey).update(code).digest('base64url');
  }
}

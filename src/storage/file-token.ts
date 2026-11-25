import { createHmac, timingSafeEqual } from 'node:crypto';

export interface FileTokenPayload {
  key: string;
  contentType: string;
  fileName?: string;
  /** Unix seconds. */
  expiresAt: number;
}

/**
 * Tamper-proof, expiring download tokens for the local driver:
 * base64url(JSON payload) + "." + base64url(HMAC-SHA256).
 */
export class FileTokenSigner {
  constructor(private readonly secret: string) {
    if (!secret) throw new Error('FileTokenSigner needs a secret');
  }

  sign(payload: FileTokenPayload): string {
    const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
    return `${body}.${this.mac(body)}`;
  }

  /** The payload, or null when the token is forged, malformed or expired. */
  verify(token: string, now = Date.now()): FileTokenPayload | null {
    const [body, mac] = token.split('.');
    if (!body || !mac) return null;
    const expected = Buffer.from(this.mac(body));
    const given = Buffer.from(mac);
    if (expected.length !== given.length || !timingSafeEqual(expected, given)) {
      return null;
    }
    try {
      const payload = JSON.parse(
        Buffer.from(body, 'base64url').toString('utf8'),
      ) as FileTokenPayload;
      if (
        typeof payload.key !== 'string' ||
        typeof payload.contentType !== 'string' ||
        typeof payload.expiresAt !== 'number' ||
        payload.expiresAt * 1000 <= now
      ) {
        return null;
      }
      return payload;
    } catch {
      return null;
    }
  }

  private mac(body: string) {
    return createHmac('sha256', this.secret).update(body).digest('base64url');
  }
}

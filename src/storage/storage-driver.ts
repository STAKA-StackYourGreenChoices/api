import type { Readable } from 'node:stream';

export interface StoredObject {
  stream: Readable;
  size: number;
}

export interface SignedUrlOptions {
  /** Seconds the link works for. */
  expiresIn: number;
  /** Content-Type the download is served with. */
  contentType: string;
  /** Suggested file name; the file opens inline either way. */
  fileName?: string;
}

/**
 * Where private files (receipts, brand documents, certificates) live.
 * Keys are relative paths such as `receipts/<uuid>.jpg`; they never come
 * from user input.
 */
export interface StorageDriver {
  readonly name: 'local' | 's3';
  put(key: string, body: Buffer, contentType: string): Promise<void>;
  get(key: string): Promise<StoredObject>;
  /** Idempotent: missing files succeed; other errors must propagate for retries. */
  delete(key: string): Promise<void>;
  /** A link anyone holding it can use until it expires. */
  signedUrl(key: string, options: SignedUrlOptions): Promise<string>;
}

export const STORAGE_DRIVER = Symbol('STORAGE_DRIVER');

import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { SignedLink, StorageService } from '../storage/storage.service';

export const MAX_RECEIPT_BYTES = 5 * 1024 * 1024;

/** Accepted receipt types, identified by their first bytes rather than by name or browser-sent type. */
const SIGNATURES: {
  mime: string;
  ext: string;
  test: (b: Buffer) => boolean;
}[] = [
  {
    mime: 'image/jpeg',
    ext: 'jpg',
    test: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  },
  {
    mime: 'image/png',
    ext: 'png',
    test: (b) =>
      b
        .subarray(0, 8)
        .equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  },
  {
    mime: 'image/webp',
    ext: 'webp',
    test: (b) =>
      b.subarray(0, 4).toString('ascii') === 'RIFF' &&
      b.subarray(8, 12).toString('ascii') === 'WEBP',
  },
  {
    mime: 'application/pdf',
    ext: 'pdf',
    test: (b) => b.subarray(0, 5).toString('ascii') === '%PDF-',
  },
];

export function detectReceiptType(buffer: Buffer) {
  return SIGNATURES.find((signature) => signature.test(buffer));
}

/**
 * Receipt uploads, kept in private object storage (see StorageService).
 * Files get random names, are never public, and can only be read back
 * through the claims endpoints after an access check, either streamed or
 * as a short-lived signed link.
 */
@Injectable()
export class ReceiptStorageService {
  constructor(private readonly storage: StorageService) {}

  async save(buffer: Buffer): Promise<{ path: string; mimeType: string }> {
    if (buffer.length === 0) {
      throw new BadRequestException('The file is empty');
    }
    if (buffer.length > MAX_RECEIPT_BYTES) {
      throw new BadRequestException('Receipts must be 5 MB or smaller');
    }
    const type = detectReceiptType(buffer);
    if (!type) {
      throw new BadRequestException(
        'Upload a photo (JPG, PNG or WebP) or a PDF of the receipt',
      );
    }

    const path = `receipts/${randomUUID()}.${type.ext}`;
    await this.storage.put(path, buffer, type.mime);
    return { path, mimeType: type.mime };
  }

  async open(path: string) {
    try {
      return await this.storage.get(path);
    } catch (error) {
      if (error instanceof NotFoundException) {
        throw new NotFoundException('The receipt file is missing');
      }
      throw error;
    }
  }

  /** A signed link that works for SIGNED_URL_SECONDS. */
  link(path: string, mimeType: string): Promise<SignedLink> {
    const ext = path.split('.').pop() ?? 'bin';
    return this.storage.signedLink(path, {
      contentType: mimeType,
      fileName: `receipt.${ext}`,
    });
  }

  /** Idempotent deletion; storage failures propagate so callers can retry. */
  async remove(path: string): Promise<void> {
    await this.storage.delete(path);
  }
}

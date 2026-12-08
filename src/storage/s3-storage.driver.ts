import {
  DeleteObjectCommand,
  GetObjectCommand,
  NoSuchKey,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { NotFoundException } from '@nestjs/common';
import { Readable } from 'node:stream';
import type {
  SignedUrlOptions,
  StorageDriver,
  StoredObject,
} from './storage-driver';

export interface S3Settings {
  bucket: string;
  region: string;
  endpoint?: string;
  accessKeyId?: string;
  secretAccessKey?: string;
  /** MinIO and most self-hosted stores need path-style URLs. */
  forcePathStyle: boolean;
}

/** Any S3-compatible store: AWS S3, Cloudflare R2, MinIO locally. */
export class S3StorageDriver implements StorageDriver {
  readonly name = 's3' as const;
  private readonly client: S3Client;

  constructor(
    private readonly settings: S3Settings,
    client?: S3Client,
  ) {
    this.client =
      client ??
      new S3Client({
        region: settings.region,
        endpoint: settings.endpoint || undefined,
        forcePathStyle: settings.forcePathStyle,
        credentials:
          settings.accessKeyId && settings.secretAccessKey
            ? {
                accessKeyId: settings.accessKeyId,
                secretAccessKey: settings.secretAccessKey,
              }
            : undefined,
      });
  }

  async put(key: string, body: Buffer, contentType: string): Promise<void> {
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.settings.bucket,
        Key: key,
        Body: body,
        ContentType: contentType,
        // Private objects only; links are always signed.
        ServerSideEncryption: this.settings.endpoint ? undefined : 'AES256',
      }),
    );
  }

  async get(key: string): Promise<StoredObject> {
    try {
      const result = await this.client.send(
        new GetObjectCommand({ Bucket: this.settings.bucket, Key: key }),
      );
      if (!(result.Body instanceof Readable)) {
        throw new NotFoundException('The file is missing');
      }
      return { stream: result.Body, size: result.ContentLength ?? 0 };
    } catch (error) {
      if (
        error instanceof NoSuchKey ||
        (error as { name?: string }).name === 'NotFound'
      ) {
        throw new NotFoundException('The file is missing');
      }
      throw error;
    }
  }

  async delete(key: string): Promise<void> {
    await this.client
      .send(new DeleteObjectCommand({ Bucket: this.settings.bucket, Key: key }))
      .catch(() => undefined);
  }

  signedUrl(key: string, options: SignedUrlOptions): Promise<string> {
    const disposition = options.fileName
      ? `inline; filename="${options.fileName.replace(/["\\\r\n]/g, '')}"`
      : 'inline';
    return getSignedUrl(
      this.client,
      new GetObjectCommand({
        Bucket: this.settings.bucket,
        Key: key,
        ResponseContentType: options.contentType,
        ResponseContentDisposition: disposition,
        ResponseCacheControl: 'private, no-store',
      }),
      { expiresIn: options.expiresIn },
    );
  }
}

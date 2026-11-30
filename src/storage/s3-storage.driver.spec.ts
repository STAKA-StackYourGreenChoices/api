import {
  DeleteObjectCommand,
  GetObjectCommand,
  NoSuchKey,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { NotFoundException } from '@nestjs/common';
import { Readable } from 'node:stream';
import { S3StorageDriver } from './s3-storage.driver';

describe('S3StorageDriver', () => {
  const send = jest.fn();
  const settings = {
    bucket: 'staka-private',
    region: 'us-east-1',
    endpoint: 'http://localhost:9000',
    accessKeyId: 'minio',
    secretAccessKey: 'minio-secret',
    forcePathStyle: true,
  };
  const driver = new S3StorageDriver(settings, {
    send,
  } as unknown as S3Client);

  beforeEach(() => send.mockReset());

  it('puts an object with its content type into the bucket', async () => {
    send.mockResolvedValue({});
    await driver.put('receipts/a.pdf', Buffer.from('%PDF'), 'application/pdf');

    const command = send.mock.calls[0][0] as PutObjectCommand;
    expect(command).toBeInstanceOf(PutObjectCommand);
    expect(command.input).toMatchObject({
      Bucket: 'staka-private',
      Key: 'receipts/a.pdf',
      ContentType: 'application/pdf',
    });
  });

  it('streams an object back with its size', async () => {
    send.mockResolvedValue({
      Body: Readable.from(['abc']),
      ContentLength: 3,
    });
    const file = await driver.get('receipts/a.pdf');
    expect(file.size).toBe(3);
    expect(send.mock.calls[0][0]).toBeInstanceOf(GetObjectCommand);
  });

  it('turns a missing key into a 404', async () => {
    send.mockRejectedValue(
      new NoSuchKey({ message: 'missing', $metadata: {} }),
    );
    await expect(driver.get('receipts/nope.pdf')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('propagates delete failures so durable cleanup can retry', async () => {
    send.mockRejectedValue(new Error('boom'));
    await expect(driver.delete('receipts/a.pdf')).rejects.toThrow('boom');
    expect(send.mock.calls[0][0]).toBeInstanceOf(DeleteObjectCommand);
  });

  it('presigns a GET that expires and forces the content type', async () => {
    const real = new S3StorageDriver(settings);
    const url = new URL(
      await real.signedUrl('receipts/a.pdf', {
        expiresIn: 300,
        contentType: 'application/pdf',
        fileName: 'receipt.pdf',
      }),
    );

    expect(url.origin + url.pathname).toBe(
      'http://localhost:9000/staka-private/receipts/a.pdf',
    );
    expect(url.searchParams.get('X-Amz-Expires')).toBe('300');
    expect(url.searchParams.get('response-content-type')).toBe(
      'application/pdf',
    );
    expect(url.searchParams.get('response-content-disposition')).toBe(
      'inline; filename="receipt.pdf"',
    );
  });
});

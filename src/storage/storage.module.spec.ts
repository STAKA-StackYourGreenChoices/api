import { ConfigService } from '@nestjs/config';
import { FileTokenSigner } from './file-token';
import { LocalStorageDriver } from './local-storage.driver';
import { S3StorageDriver } from './s3-storage.driver';
import { createStorageDriver } from './storage.module';

const config = (values: Record<string, string>) =>
  ({
    get: (key: string) => values[key],
    getOrThrow: (key: string) => {
      if (!(key in values)) throw new Error(`missing ${key}`);
      return values[key];
    },
  }) as unknown as ConfigService;
const signer = new FileTokenSigner('s');

describe('createStorageDriver', () => {
  it('defaults to the local driver', () => {
    expect(createStorageDriver(config({}), signer)).toBeInstanceOf(
      LocalStorageDriver,
    );
  });

  it('builds the S3 driver and needs a bucket', () => {
    expect(
      createStorageDriver(
        config({ STORAGE_DRIVER: 's3', S3_BUCKET: 'b' }),
        signer,
      ),
    ).toBeInstanceOf(S3StorageDriver);
    expect(() =>
      createStorageDriver(config({ STORAGE_DRIVER: 's3' }), signer),
    ).toThrow(/S3_BUCKET/);
  });

  it('rejects an unknown driver name', () => {
    expect(() =>
      createStorageDriver(config({ STORAGE_DRIVER: 'ftp' }), signer),
    ).toThrow(/Unknown STORAGE_DRIVER/);
  });
});

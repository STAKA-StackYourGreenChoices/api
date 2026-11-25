import { Global, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { FileTokenSigner } from './file-token';
import { FilesController } from './files.controller';
import { LocalStorageDriver } from './local-storage.driver';
import { S3StorageDriver } from './s3-storage.driver';
import { STORAGE_DRIVER, type StorageDriver } from './storage-driver';
import { StorageService } from './storage.service';

/**
 * STORAGE_DRIVER=local (default) keeps files under UPLOADS_DIR;
 * STORAGE_DRIVER=s3 uses S3_BUCKET on any S3-compatible store.
 */
export function createStorageDriver(
  config: ConfigService,
  signer: FileTokenSigner,
): StorageDriver {
  const driver = config.get<string>('STORAGE_DRIVER') ?? 'local';
  if (driver === 's3') {
    return new S3StorageDriver({
      bucket: config.getOrThrow<string>('S3_BUCKET'),
      region: config.get<string>('S3_REGION') ?? 'us-east-1',
      endpoint: config.get<string>('S3_ENDPOINT'),
      accessKeyId: config.get<string>('S3_ACCESS_KEY_ID'),
      secretAccessKey: config.get<string>('S3_SECRET_ACCESS_KEY'),
      forcePathStyle: config.get<string>('S3_FORCE_PATH_STYLE') !== 'false',
    });
  }
  if (driver !== 'local') {
    throw new Error(`Unknown STORAGE_DRIVER "${driver}" (use local or s3)`);
  }
  const port = config.get<string>('PORT') ?? '3000';
  return new LocalStorageDriver(
    config.get<string>('UPLOADS_DIR') ?? 'uploads',
    (
      config.get<string>('API_PUBLIC_URL') ?? `http://localhost:${port}`
    ).replace(/\/+$/, ''),
    signer,
  );
}

@Global()
@Module({
  controllers: [FilesController],
  providers: [
    {
      provide: FileTokenSigner,
      inject: [ConfigService],
      useFactory: (config: ConfigService) =>
        new FileTokenSigner(
          config.get<string>('FILE_URL_SECRET') ||
            config.getOrThrow<string>('JWT_SECRET'),
        ),
    },
    {
      provide: STORAGE_DRIVER,
      inject: [ConfigService, FileTokenSigner],
      useFactory: createStorageDriver,
    },
    StorageService,
  ],
  exports: [StorageService],
})
export class StorageModule {}

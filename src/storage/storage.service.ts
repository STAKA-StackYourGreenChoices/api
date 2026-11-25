import { Inject, Injectable } from '@nestjs/common';
import {
  STORAGE_DRIVER,
  type SignedUrlOptions,
  type StorageDriver,
  type StoredObject,
} from './storage-driver';

/** Default lifetime of a signed download link. */
export const SIGNED_URL_SECONDS = 5 * 60;

export interface SignedLink {
  url: string;
  expiresAt: Date;
}

/** Private file storage. Callers never know which driver is behind it. */
@Injectable()
export class StorageService {
  constructor(@Inject(STORAGE_DRIVER) private readonly driver: StorageDriver) {}

  get driverName() {
    return this.driver.name;
  }

  put(key: string, body: Buffer, contentType: string): Promise<void> {
    return this.driver.put(key, body, contentType);
  }

  get(key: string): Promise<StoredObject> {
    return this.driver.get(key);
  }

  delete(key: string): Promise<void> {
    return this.driver.delete(key);
  }

  async signedLink(
    key: string,
    options: Omit<SignedUrlOptions, 'expiresIn'> & { expiresIn?: number },
  ): Promise<SignedLink> {
    const expiresIn = options.expiresIn ?? SIGNED_URL_SECONDS;
    const url = await this.driver.signedUrl(key, { ...options, expiresIn });
    return { url, expiresAt: new Date(Date.now() + expiresIn * 1000) };
  }
}

import {
  Controller,
  Get,
  Inject,
  NotFoundException,
  Param,
  Res,
  StreamableFile,
} from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import type { Response } from 'express';
import { Public } from '../auth/decorators/public.decorator';
import { FileTokenSigner } from './file-token';
import { StorageService } from './storage.service';

/**
 * Serves signed links made by the local driver. With the S3 driver links go
 * straight to the bucket and this route is never used.
 */
@ApiExcludeController()
@Controller('files')
export class FilesController {
  constructor(
    private readonly storage: StorageService,
    @Inject(FileTokenSigner) private readonly signer: FileTokenSigner,
  ) {}

  @Public()
  @Get(':token')
  async download(
    @Param('token') token: string,
    @Res({ passthrough: true }) res: Response,
  ) {
    const payload = this.signer.verify(token);
    if (!payload) throw new NotFoundException('This link has expired');

    const file = await this.storage.get(payload.key);
    const name = payload.fileName?.replace(/["\\\r\n]/g, '');
    res.set({
      'Content-Type': payload.contentType,
      'Content-Length': String(file.size),
      'Content-Disposition': name ? `inline; filename="${name}"` : 'inline',
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
      // Uploaded content must never run script, even a crafted PDF.
      'Content-Security-Policy': "sandbox; default-src 'none'; img-src 'self'",
    });
    return new StreamableFile(file.stream);
  }
}

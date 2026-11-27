import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Prisma } from '../../generated/prisma';
import { detectReceiptType } from '../ownership/receipt-storage.service';
import { PrismaService } from '../prisma/prisma.service';
import { SignedLink, StorageService } from '../storage/storage.service';
import { SkuAliasDto } from './dto/product.dto';
import { codeConflict } from './variants';

export const MAX_CERTIFICATE_BYTES = 10 * 1024 * 1024;

/**
 * Brand-side extras on a product: the certificate behind "verified"
 * figures, and other shops' codes for a variant.
 */
@Injectable()
export class ProductExtrasService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
  ) {}

  /** Stores the certificate; the figures must already be marked verified. */
  async uploadCertificate(
    productId: string,
    scope: Prisma.ProductWhereInput,
    file: Buffer,
  ): Promise<void> {
    const product = await this.prisma.product.findFirst({
      where: { ...scope, id: productId },
      select: { sustainabilityInfo: true },
    });
    if (!product) throw new NotFoundException(`Product ${productId} not found`);
    const info = product.sustainabilityInfo;
    if (!info?.verified) {
      throw new ConflictException(
        'Mark the sustainability figures as verified (with the certifier name) before uploading a certificate',
      );
    }
    if (file.length === 0) throw new BadRequestException('The file is empty');
    if (file.length > MAX_CERTIFICATE_BYTES) {
      throw new BadRequestException('Certificates must be 10 MB or smaller');
    }
    const type = detectReceiptType(file);
    if (!type) {
      throw new BadRequestException(
        'Upload the certificate as a PDF or an image (JPG, PNG or WebP)',
      );
    }

    const key = `certificates/${randomUUID()}.${type.ext}`;
    await this.storage.put(key, file, type.mime);
    await this.prisma.sustainabilityInfo.update({
      where: { productId },
      data: { certificatePath: key, certificateMimeType: type.mime },
    });
    if (info.certificatePath) await this.storage.delete(info.certificatePath);
  }

  async certificateLink(
    productId: string,
    scope: Prisma.ProductWhereInput = {},
  ): Promise<SignedLink> {
    const product = await this.prisma.product.findFirst({
      where: { ...scope, id: productId },
      select: { sustainabilityInfo: true },
    });
    const info = product?.sustainabilityInfo;
    if (!info?.certificatePath) {
      throw new NotFoundException('No certificate uploaded for this product');
    }
    const ext = info.certificatePath.split('.').pop() ?? 'bin';
    return this.storage.signedLink(info.certificatePath, {
      contentType: info.certificateMimeType ?? 'application/octet-stream',
      fileName: `certificate.${ext}`,
    });
  }

  async addAlias(
    productId: string,
    variantId: string,
    scope: Prisma.ProductWhereInput,
    input: { code: string; source?: string },
  ): Promise<SkuAliasDto> {
    await this.requireVariant(productId, variantId, scope);
    const code = input.code.trim();
    const [variant, alias] = await Promise.all([
      this.prisma.productVariant.findFirst({
        where: { sku: { equals: code, mode: 'insensitive' } },
        select: { id: true, product: { select: { name: true } } },
      }),
      this.prisma.skuAlias.findFirst({
        where: { code: { equals: code, mode: 'insensitive' } },
        select: {
          variant: { select: { product: { select: { name: true } } } },
        },
      }),
    ]);
    const owner = variant?.product.name ?? alias?.variant.product.name;
    if (owner) {
      throw codeConflict(
        'code',
        code,
        `Code ${code} is already used by "${owner}"`,
      );
    }
    const created = await this.prisma.skuAlias.create({
      data: { variantId, code, source: input.source?.trim() || null },
    });
    return {
      id: created.id,
      code: created.code,
      source: created.source ?? undefined,
    };
  }

  async removeAlias(
    productId: string,
    variantId: string,
    aliasId: string,
    scope: Prisma.ProductWhereInput,
  ): Promise<void> {
    await this.requireVariant(productId, variantId, scope);
    const deleted = await this.prisma.skuAlias.deleteMany({
      where: { id: aliasId, variantId },
    });
    if (deleted.count === 0) throw new NotFoundException('Code not found');
  }

  private async requireVariant(
    productId: string,
    variantId: string,
    scope: Prisma.ProductWhereInput,
  ) {
    const variant = await this.prisma.productVariant.findFirst({
      where: { id: variantId, productId, product: scope },
      select: { id: true },
    });
    if (!variant) throw new NotFoundException('Variant not found');
  }
}

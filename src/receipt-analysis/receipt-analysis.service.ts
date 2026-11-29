import {
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  OnApplicationShutdown,
  OnModuleInit,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import type { Readable } from 'node:stream';
import { Prisma, ReceiptAnalysisStatus } from '../../generated/prisma';
import { ReceiptStorageService } from '../ownership/receipt-storage.service';
import { PrismaService } from '../prisma/prisma.service';
import { AnalysisQueue } from './analysis-queue';
import {
  OCR_PROVIDER,
  OcrUnavailableError,
  type OcrProvider,
} from './ocr-provider';
import { parseReceipt } from './receipt-parser';
import { checkReceipt, isReadable } from './receipt-score';

/** Keep stored OCR text bounded; receipts are short. */
const MAX_TEXT = 20_000;

export const hashFile = (file: Buffer) =>
  createHash('sha256').update(file).digest('hex');

async function toBuffer(stream: Readable): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string));
  }
  return Buffer.concat(chunks);
}

/**
 * The automatic receipt check. Every uploaded receipt gets a row (created
 * with the claim) and a background job that reads it, checks brand, product
 * and date, spots a receipt another shopper already used, and scores it.
 * It only advises: brands and STAKA still decide.
 */
@Injectable()
export class ReceiptAnalysisService
  implements OnModuleInit, OnApplicationShutdown
{
  private readonly logger = new Logger(ReceiptAnalysisService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly receipts: ReceiptStorageService,
    private readonly queue: AnalysisQueue,
    @Inject(OCR_PROVIDER) private readonly ocr: OcrProvider,
  ) {}

  /** Re-queues work left PENDING by a restart. */
  async onModuleInit() {
    if (process.env.RECEIPT_ANALYSIS_SWEEP === 'false') return;
    let stale: { claimId: string }[] = [];
    try {
      stale = await this.prisma.receiptAnalysis.findMany({
        where: { status: ReceiptAnalysisStatus.PENDING },
        select: { claimId: true },
        take: 500,
      });
    } catch {
      // The database isn't reachable yet; new uploads still queue themselves.
      return;
    }
    stale.forEach(({ claimId }) => this.enqueue(claimId));
  }

  async onApplicationShutdown() {
    await this.queue.drain();
  }

  /** Called inside the upload transaction, so every receipt claim has a row. */
  createPending(tx: Prisma.TransactionClient, claimId: string, file: Buffer) {
    return tx.receiptAnalysis.create({
      data: { claimId, fileHash: hashFile(file) },
    });
  }

  enqueue(claimId: string) {
    this.queue.push(`receipt analysis ${claimId}`, () => this.analyze(claimId));
  }

  /** Runs the check again (admins), e.g. after OCR was installed. */
  async rerun(claimId: string) {
    const updated = await this.prisma.receiptAnalysis.updateMany({
      where: { claimId },
      data: { status: ReceiptAnalysisStatus.PENDING, error: null },
    });
    if (updated.count === 0) {
      throw new NotFoundException('This claim has no receipt to check');
    }
    this.enqueue(claimId);
  }

  /**
   * Writes use updateMany so a claim deleted while it was being read (an
   * account deletion, say) simply ends the job.
   */
  async analyze(claimId: string): Promise<void> {
    const analysis = await this.prisma.receiptAnalysis.findUnique({
      where: { claimId },
      include: {
        claim: {
          select: {
            userId: true,
            createdAt: true,
            receiptPath: true,
            receiptMimeType: true,
            product: {
              select: {
                name: true,
                gtin: true,
                sku: true,
                brand: { select: { name: true } },
                variants: {
                  select: {
                    gtin: true,
                    sku: true,
                    aliases: { select: { code: true } },
                  },
                },
              },
            },
          },
        },
      },
    });
    const receiptPath = analysis?.claim.receiptPath;
    if (!analysis || !receiptPath) return;
    const { claim } = analysis;
    await this.prisma.receiptAnalysis.updateMany({
      where: { claimId },
      data: { attempts: { increment: 1 } },
    });

    // Same file, another shopper: never count one receipt for two people.
    const duplicate = await this.prisma.receiptAnalysis.findFirst({
      where: {
        fileHash: analysis.fileHash,
        claimId: { not: claimId },
        claim: { userId: { not: claim.userId } },
      },
      orderBy: { createdAt: 'asc' },
      select: { claimId: true },
    });

    let text: string;
    let source: string;
    try {
      const file = await toBuffer(
        (await this.receipts.open(receiptPath)).stream,
      );
      const result = await this.ocr.extract(
        file,
        claim.receiptMimeType ?? 'application/octet-stream',
      );
      text = result.text.slice(0, MAX_TEXT);
      source = result.source;
    } catch (error) {
      const message =
        error instanceof OcrUnavailableError
          ? error.message
          : 'The receipt could not be read automatically';
      if (!(error instanceof OcrUnavailableError)) {
        this.logger.warn(`OCR failed for claim ${claimId}: ${String(error)}`);
      }
      await this.prisma.receiptAnalysis.updateMany({
        where: { claimId },
        data: {
          status: ReceiptAnalysisStatus.FAILED,
          error: message,
          duplicateOfClaimId: duplicate?.claimId ?? null,
          completedAt: new Date(),
        },
      });
      return;
    }

    if (!isReadable(text)) {
      await this.prisma.receiptAnalysis.updateMany({
        where: { claimId },
        data: {
          status: ReceiptAnalysisStatus.UNREADABLE,
          source,
          text,
          score: 0,
          duplicateOfClaimId: duplicate?.claimId ?? null,
          completedAt: new Date(),
        },
      });
      return;
    }

    const parsed = parseReceipt(text);
    const { product } = claim;
    const checks = checkReceipt(
      text,
      parsed,
      {
        brandName: product.brand.name,
        productName: product.name,
        codes: [
          product.sku,
          product.gtin,
          product.gtin.replace(/^0/, ''),
          ...product.variants.flatMap((v) => [
            v.sku,
            v.gtin,
            v.gtin.replace(/^0/, ''),
            ...v.aliases.map((a) => a.code),
          ]),
        ],
        claimedAt: claim.createdAt,
      },
      Boolean(duplicate),
    );

    await this.prisma.receiptAnalysis.updateMany({
      where: { claimId },
      data: {
        status: ReceiptAnalysisStatus.DONE,
        source,
        text,
        shopName: parsed.shopName ?? null,
        purchaseDate: parsed.purchaseDate ?? null,
        totalMinor: parsed.totalMinor ?? null,
        lines: parsed.lines as unknown as Prisma.InputJsonValue,
        ...checks,
        duplicateOfClaimId: duplicate?.claimId ?? null,
        error: null,
        completedAt: new Date(),
      },
    });
  }
}

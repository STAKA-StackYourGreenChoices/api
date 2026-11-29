import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { ClaimMethod, ClaimStatus, Role } from '../../generated/prisma';
import { PrismaService } from '../prisma/prisma.service';
import { OwnershipService } from './ownership.service';
import { ReceiptStorageService } from './receipt-storage.service';

describe('OwnershipService (unit)', () => {
  const prisma = {
    digitalCard: {
      findUnique: jest.fn(),
      findUniqueOrThrow: jest.fn(),
      update: jest.fn(),
      updateMany: jest.fn(),
    },
    order: { findFirst: jest.fn() },
    user: { findFirst: jest.fn() },
    productVariant: { findMany: jest.fn() },
    ownershipClaim: {
      create: jest.fn(),
      findFirst: jest.fn(),
      findMany: jest.fn(),
      findUnique: jest.fn(),
      updateMany: jest.fn(),
    },
    claimDispute: { create: jest.fn() },
    $queryRaw: jest.fn(),
    $transaction: jest.fn(),
  };
  // The transaction client is the same mock, so writes inside it are visible.
  prisma.$transaction.mockImplementation(
    (callback: (tx: typeof prisma) => unknown) => callback(prisma),
  );
  const receipts = {
    save: jest.fn(),
    remove: jest.fn(),
    open: jest.fn(),
  };
  const points = { pieceVerified: jest.fn() };
  const audit = { record: jest.fn() };
  const analysis = { createPending: jest.fn(), enqueue: jest.fn() };
  const shopper = { id: 'user-1', role: Role.USER };
  const stranger = { id: 'user-2', role: Role.USER };
  const admin = { id: 'admin-1', role: Role.ADMIN };
  const card = {
    id: 'card-1',
    userId: 'user-1',
    productId: 'prod-1',
    ownershipVerifiedAt: null,
    product: {
      sku: 'SKU-1',
      name: 'Tee',
      brandId: 'brand-1',
      brand: { name: 'Terra' },
    },
  };
  let service: OwnershipService;

  beforeEach(() => {
    jest.clearAllMocks();
    prisma.$transaction.mockImplementation(
      (callback: (tx: typeof prisma) => unknown) => callback(prisma),
    );
    prisma.digitalCard.findUnique.mockResolvedValue(card);
    prisma.digitalCard.findUniqueOrThrow.mockResolvedValue({
      ownershipVerifiedAt: null,
    });
    prisma.ownershipClaim.findMany.mockResolvedValue([]);
    prisma.ownershipClaim.create.mockResolvedValue({ id: 'claim-9' });
    prisma.user.findFirst.mockResolvedValue({ id: 'user-1' });
    receipts.save.mockResolvedValue({
      path: 'receipts/r.jpg',
      mimeType: 'image/jpeg',
    });
    service = new OwnershipService(
      prisma as unknown as PrismaService,
      receipts as unknown as ReceiptStorageService,
      points as never,
      audit as never,
      analysis as never,
    );
  });

  const receiptClaims = (
    count: number,
    status: ClaimStatus = ClaimStatus.REJECTED,
  ) =>
    Array.from({ length: count }, (_, i) => ({
      method: ClaimMethod.RECEIPT,
      status,
      rejectionReason: null,
      reviewedAt: null,
      createdAt: new Date(2026, 0, i + 1),
    }));

  describe('claimByOrder', () => {
    it('verifies instantly from a paid order with the product SKU', async () => {
      prisma.productVariant.findMany.mockResolvedValue([]);
      prisma.order.findFirst.mockResolvedValue({ id: 'order-1' });

      await service.claimByOrder('card-1', shopper);

      expect(prisma.order.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            userId: 'user-1',
            status: 'PAID',
            items: { some: { sku: { in: ['SKU-1'], mode: 'insensitive' } } },
          },
        }),
      );
      expect(prisma.ownershipClaim.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          method: ClaimMethod.ORDER_MATCH,
          status: ClaimStatus.APPROVED,
          decidedBy: 'SYSTEM',
          brandId: 'brand-1',
          orderId: 'order-1',
        }),
      });
      expect(points.pieceVerified).toHaveBeenCalledWith('user-1', 'prod-1');
      expect(prisma.digitalCard.update).toHaveBeenCalledWith({
        where: { id: 'card-1' },
        data: { ownershipVerifiedAt: expect.any(Date) },
      });
    });

    it('matches any variant SKU or shop code of the product', async () => {
      prisma.productVariant.findMany.mockResolvedValue([
        { sku: 'SKU-1', aliases: [] },
        { sku: 'SKU-1-L', aliases: [{ code: 'MYN-42' }] },
      ]);
      prisma.order.findFirst.mockResolvedValue({ id: 'order-1' });

      await service.claimByOrder('card-1', shopper);

      expect(prisma.order.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            items: {
              some: {
                sku: {
                  in: ['SKU-1', 'SKU-1-L', 'MYN-42'],
                  mode: 'insensitive',
                },
              },
            },
          }),
        }),
      );
    });

    it('records nothing when no paid order matches', async () => {
      prisma.productVariant.findMany.mockResolvedValue([]);
      prisma.order.findFirst.mockResolvedValue(null);

      await expect(
        service.claimByOrder('card-1', shopper),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(prisma.ownershipClaim.create).not.toHaveBeenCalled();
    });

    it("hides another shopper's card behind a 404", async () => {
      await expect(
        service.claimByOrder('card-1', stranger),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(prisma.order.findFirst).not.toHaveBeenCalled();
    });
  });

  describe('claimByReceipt', () => {
    it('stores the file and opens a pending claim', async () => {
      prisma.ownershipClaim.findMany.mockResolvedValue(receiptClaims(2));

      await service.claimByReceipt('card-1', shopper, Buffer.from('x'));

      expect(prisma.$queryRaw).toHaveBeenCalled();
      expect(prisma.ownershipClaim.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            method: ClaimMethod.RECEIPT,
            brandId: 'brand-1',
            receiptPath: 'receipts/r.jpg',
            receiptMimeType: 'image/jpeg',
          }),
        }),
      );
      expect(analysis.createPending).toHaveBeenCalledWith(
        prisma,
        'claim-9',
        expect.any(Buffer),
      );
      expect(analysis.enqueue).toHaveBeenCalledWith('claim-9');
    });

    it('refuses a 6th upload after 5 in total, and deletes the file', async () => {
      prisma.ownershipClaim.findMany.mockResolvedValue(receiptClaims(5));

      await expect(
        service.claimByReceipt('card-1', shopper, Buffer.from('x')),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(prisma.ownershipClaim.create).not.toHaveBeenCalled();
      expect(receipts.remove).toHaveBeenCalledWith('receipts/r.jpg');
    });

    it('allows the 5th upload when 4 were rejected', async () => {
      prisma.ownershipClaim.findMany.mockResolvedValue(receiptClaims(4));

      await service.claimByReceipt('card-1', shopper, Buffer.from('x'));

      expect(prisma.ownershipClaim.create).toHaveBeenCalled();
    });

    it('refuses while another receipt is under review', async () => {
      prisma.ownershipClaim.findMany.mockResolvedValue(
        receiptClaims(1, ClaimStatus.PENDING),
      );

      await expect(
        service.claimByReceipt('card-1', shopper, Buffer.from('x')),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(receipts.remove).toHaveBeenCalled();
    });

    it('refuses once ownership is already verified', async () => {
      prisma.digitalCard.findUniqueOrThrow.mockResolvedValue({
        ownershipVerifiedAt: new Date(),
      });

      await expect(
        service.claimByReceipt('card-1', shopper, Buffer.from('x')),
      ).rejects.toBeInstanceOf(ConflictException);
    });
  });

  describe('dispute', () => {
    it("sends a brand's rejection to STAKA once", async () => {
      prisma.ownershipClaim.findFirst.mockResolvedValue({
        id: 'claim-1',
        status: ClaimStatus.REJECTED,
        decidedBy: 'BRAND',
        dispute: null,
      });
      prisma.claimDispute.create.mockResolvedValue({ id: 'd-1' });

      await service.dispute('card-1', shopper, '  Line 3 is the tee.  ');

      expect(prisma.claimDispute.create).toHaveBeenCalledWith({
        data: {
          claimId: 'claim-1',
          userId: 'user-1',
          reason: 'Line 3 is the tee.',
        },
      });
      expect(audit.record).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'claim.dispute' }),
      );
    });

    it.each([
      [
        'pending',
        { status: ClaimStatus.PENDING, decidedBy: null, dispute: null },
      ],
      [
        'admin decided',
        { status: ClaimStatus.REJECTED, decidedBy: 'ADMIN', dispute: null },
      ],
      [
        'already disputed',
        {
          status: ClaimStatus.REJECTED,
          decidedBy: 'BRAND',
          dispute: { id: 'd' },
        },
      ],
    ])('refuses when the latest claim is %s', async (_label, latest) => {
      prisma.ownershipClaim.findFirst.mockResolvedValue({ id: 'c', ...latest });
      await expect(
        service.dispute('card-1', shopper, 'Please look again'),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(prisma.claimDispute.create).not.toHaveBeenCalled();
    });
  });

  describe('receiptFile', () => {
    beforeEach(() => {
      prisma.ownershipClaim.findUnique.mockResolvedValue({
        userId: 'user-1',
        receiptPath: 'receipts/r.jpg',
        receiptMimeType: 'image/jpeg',
      });
      receipts.open.mockResolvedValue({ stream: 'stream', size: 3 });
    });

    it('is readable by its uploader and admins only', async () => {
      const as = (user: { id: string; role: Role }) =>
        service.receiptFile('c', { kind: 'requester', user });
      await expect(as(shopper)).resolves.toMatchObject({
        mimeType: 'image/jpeg',
      });
      await expect(as(admin)).resolves.toBeDefined();
      await expect(as(stranger)).rejects.toBeInstanceOf(NotFoundException);
    });

    it("is readable by the claim's brand only", async () => {
      prisma.ownershipClaim.findUnique.mockResolvedValue({
        userId: 'user-1',
        brandId: 'brand-1',
        receiptPath: 'receipts/r.jpg',
        receiptMimeType: 'image/jpeg',
      });
      await expect(
        service.receiptFile('c', { kind: 'brand', brandId: 'brand-1' }),
      ).resolves.toBeDefined();
      await expect(
        service.receiptFile('c', { kind: 'brand', brandId: 'brand-2' }),
      ).rejects.toBeInstanceOf(NotFoundException);
    });
  });
});

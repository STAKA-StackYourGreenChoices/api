import { ClaimMethod, Prisma } from '../../generated/prisma';
import { ClaimDto } from './dto/ownership.dto';
import { presentDispute } from './ownership-summary';

export const claimInclude = {
  user: { select: { id: true, name: true, email: true } },
  product: {
    select: {
      id: true,
      name: true,
      gtin: true,
      sku: true,
      imageUrl: true,
      brand: { select: { name: true } },
    },
  },
  reviewedBy: { select: { name: true } },
  dispute: true,
} satisfies Prisma.OwnershipClaimInclude;

export type ClaimRow = Prisma.OwnershipClaimGetPayload<{
  include: typeof claimInclude;
}>;

export interface PresentOptions {
  /** Receipt attempt number (1–5) for receipt claims. */
  receiptAttempt?: number;
  /** Size/colour on the shopper's card for this product. */
  variant?: { size: string | null; colour: string | null } | null;
  /** Brands never see the shopper's email. */
  forBrand?: boolean;
}

export function presentClaim(row: ClaimRow, options: PresentOptions = {}) {
  const claim: ClaimDto = {
    id: row.id,
    method: row.method,
    status: row.status,
    createdAt: row.createdAt,
    reviewedAt: row.reviewedAt ?? undefined,
    rejectionReason: row.rejectionReason ?? undefined,
    reviewedByName: row.reviewedBy?.name,
    orderId: row.orderId ?? undefined,
    hasReceipt: Boolean(row.receiptPath),
    receiptMimeType: row.receiptMimeType ?? undefined,
    receiptAttempt: options.receiptAttempt,
    user: options.forBrand
      ? { id: row.user.id, name: row.user.name }
      : {
          id: row.user.id,
          name: row.user.name,
          email: row.user.email ?? undefined,
        },
    product: {
      id: row.product.id,
      name: row.product.name,
      gtin: row.product.gtin,
      sku: row.product.sku,
      brandName: row.product.brand.name,
      imageUrl: row.product.imageUrl ?? undefined,
      size: options.variant?.size ?? undefined,
      colour: options.variant?.colour ?? undefined,
    },
    brandId: row.brandId ?? undefined,
    decidedBy: row.decidedBy ?? undefined,
    dispute: row.dispute ? presentDispute(row.dispute) : undefined,
  };
  return claim;
}

/** Attempt numbers (1–5) per receipt claim, counted per shopper and product. */
export function numberReceipts(
  claims: {
    id: string;
    userId: string;
    productId: string;
    method: ClaimMethod;
  }[],
) {
  const counters = new Map<string, number>();
  const numbers = new Map<string, number>();
  for (const claim of claims) {
    if (claim.method !== ClaimMethod.RECEIPT) continue;
    const key = `${claim.userId}:${claim.productId}`;
    const next = (counters.get(key) ?? 0) + 1;
    counters.set(key, next);
    numbers.set(claim.id, next);
  }
  return numbers;
}

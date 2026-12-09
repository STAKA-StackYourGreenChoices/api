import {
  ClaimDecidedBy,
  ClaimMethod,
  ClaimStatus,
  ClaimDisputeStatus,
} from '../../generated/prisma';
import { OwnershipDto, OwnershipStatus } from './dto/ownership.dto';

/** Receipt uploads allowed per user per product, counting every attempt. */
export const MAX_RECEIPT_ATTEMPTS = 5;

/** A dispute row as stored (the shopper's text is `reason`). */
export interface DisputeFacts {
  id: string;
  status: ClaimDisputeStatus;
  reason: string;
  createdAt: Date;
  resolutionReason: string | null;
  resolvedAt: Date | null;
}

export interface ClaimFacts {
  method: ClaimMethod;
  status: ClaimStatus;
  rejectionReason: string | null;
  reviewedAt: Date | null;
  createdAt: Date;
  decidedBy?: ClaimDecidedBy | null;
  dispute?: DisputeFacts | null;
}

export const presentDispute = (dispute: DisputeFacts) => ({
  id: dispute.id,
  status: dispute.status,
  message: dispute.reason,
  createdAt: dispute.createdAt,
  resolutionNote: dispute.resolutionReason ?? undefined,
  resolvedAt: dispute.resolvedAt ?? undefined,
});

/**
 * Derives what a shopper sees about owning one product from their claims for
 * it. Order of precedence: verified, then under review, then out of
 * attempts, then last rejected, then not yet claimed.
 */
export function summarizeOwnership(
  claims: ClaimFacts[],
  cardVerifiedAt: Date | null = null,
): OwnershipDto {
  const sorted = [...claims].sort(
    (a, b) => a.createdAt.getTime() - b.createdAt.getTime(),
  );
  const receiptAttemptsUsed = sorted.filter(
    (claim) => claim.method === ClaimMethod.RECEIPT,
  ).length;
  const last = sorted.at(-1);
  const lastDecided = [...sorted]
    .reverse()
    .find((claim) => claim.status !== ClaimStatus.PENDING);
  const base = {
    receiptAttemptsUsed,
    receiptAttemptsLeft: Math.max(
      0,
      MAX_RECEIPT_ATTEMPTS - receiptAttemptsUsed,
    ),
    decidedBy: lastDecided?.decidedBy ?? undefined,
    dispute: lastDecided?.dispute
      ? presentDispute(lastDecided.dispute)
      : undefined,
    canDispute: false,
  };

  const approved = sorted.find(
    (claim) => claim.status === ClaimStatus.APPROVED,
  );
  if (approved || cardVerifiedAt) {
    return {
      ...base,
      status: OwnershipStatus.VERIFIED,
      method: approved?.method,
      verifiedAt: cardVerifiedAt ?? approved?.reviewedAt ?? approved?.createdAt,
    };
  }

  const pending = sorted.find((claim) => claim.status === ClaimStatus.PENDING);
  if (pending) {
    return {
      ...base,
      status: OwnershipStatus.PENDING,
      pendingSince: pending.createdAt,
    };
  }

  // Only a brand's rejection can go to STAKA, once.
  const canDispute =
    last?.status === ClaimStatus.REJECTED &&
    last.decidedBy === ClaimDecidedBy.BRAND &&
    !last.dispute;
  if (receiptAttemptsUsed >= MAX_RECEIPT_ATTEMPTS) {
    return {
      ...base,
      canDispute,
      status: OwnershipStatus.BLOCKED,
      lastRejectionReason: last?.rejectionReason ?? undefined,
    };
  }
  if (last?.status === ClaimStatus.REJECTED) {
    return {
      ...base,
      canDispute,
      status: OwnershipStatus.REJECTED,
      lastRejectionReason: last.rejectionReason ?? undefined,
    };
  }
  return { ...base, status: OwnershipStatus.UNVERIFIED };
}

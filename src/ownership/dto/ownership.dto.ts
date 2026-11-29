import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsEnum,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Max,
  Min,
} from 'class-validator';
import {
  ClaimDecidedBy,
  ClaimMethod,
  ClaimStatus,
  ClaimDisputeStatus,
  ReceiptAnalysisStatus,
} from '../../../generated/prisma';

export enum OwnershipStatus {
  /** No proof submitted yet. */
  UNVERIFIED = 'UNVERIFIED',
  /** A receipt is waiting for an admin. */
  PENDING = 'PENDING',
  /** The last receipt was rejected; another may be uploaded. */
  REJECTED = 'REJECTED',
  /** All receipt attempts are used up; this product can't be verified. */
  BLOCKED = 'BLOCKED',
  VERIFIED = 'VERIFIED',
}

export class ClaimDisputeDto {
  @ApiProperty() id!: string;
  @ApiProperty({ enum: ClaimDisputeStatus, enumName: 'ClaimDisputeStatus' })
  status!: ClaimDisputeStatus;
  @ApiProperty({ description: "The shopper's message" }) message!: string;
  @ApiProperty() createdAt!: Date;
  @ApiPropertyOptional({ description: "STAKA's note when resolved" })
  resolutionNote?: string;
  @ApiPropertyOptional() resolvedAt?: Date;
}

export class OwnershipDto {
  @ApiProperty({ enum: OwnershipStatus }) status!: OwnershipStatus;

  @ApiPropertyOptional({
    enum: ClaimMethod,
    description: 'How it was verified',
  })
  method?: ClaimMethod;

  @ApiPropertyOptional() verifiedAt?: Date;
  @ApiPropertyOptional() pendingSince?: Date;
  @ApiPropertyOptional() lastRejectionReason?: string;
  @ApiProperty() receiptAttemptsUsed!: number;
  @ApiProperty() receiptAttemptsLeft!: number;

  @ApiPropertyOptional({
    example: 'Terra Threads',
    description: 'The brand that checks receipts for this piece',
  })
  brandName?: string;

  @ApiPropertyOptional({
    enum: ClaimDecidedBy,
    enumName: 'ClaimDecidedBy',
    description:
      'Who made the latest decision: SYSTEM (order match), BRAND, or ADMIN (STAKA)',
  })
  decidedBy?: ClaimDecidedBy;

  @ApiPropertyOptional({
    type: () => ClaimDisputeDto,
    description: 'The request to STAKA about the latest rejection, if any',
  })
  dispute?: ClaimDisputeDto;

  @ApiProperty({
    description:
      "True when the brand rejected the latest receipt and the shopper hasn't asked STAKA to look again yet",
  })
  canDispute!: boolean;
}

export class DisputeInputDto {
  @ApiProperty({
    example: 'The receipt shows the tee on line 3, under its shop code.',
    minLength: 10,
    maxLength: 1000,
  })
  @IsString()
  @Length(10, 1000)
  message!: string;
}

export enum ClaimDecision {
  APPROVE = 'APPROVE',
  REJECT = 'REJECT',
}

export class OverrideClaimDto {
  @ApiProperty({ enum: ClaimDecision, enumName: 'ClaimDecision' })
  @IsEnum(ClaimDecision)
  decision!: ClaimDecision;

  @ApiProperty({
    minLength: 3,
    maxLength: 500,
    description:
      'Why STAKA overrules. On REJECT it is shown to the shopper; always kept in the audit log.',
  })
  @IsString()
  @Length(3, 500)
  reason!: string;
}

export enum DisputeOutcome {
  /** The brand was right; the rejection stands. */
  UPHOLD = 'UPHOLD',
  /** The brand was wrong; the piece is verified. */
  OVERTURN = 'OVERTURN',
}

export class ResolveDisputeDto {
  @ApiProperty({ enum: DisputeOutcome, enumName: 'DisputeOutcome' })
  @IsEnum(DisputeOutcome)
  outcome!: DisputeOutcome;

  @ApiProperty({
    minLength: 3,
    maxLength: 500,
    description: 'Shown to the shopper and the brand',
  })
  @IsString()
  @Length(3, 500)
  note!: string;
}

export class RejectClaimDto {
  @ApiProperty({
    example: 'The receipt does not show this product',
    description: 'Shown to the shopper so they know what to fix',
  })
  @IsString()
  @Length(3, 500)
  reason!: string;
}

export enum ClaimSort {
  /** Pending first, oldest first (the default queue order). */
  DATE = 'date',
  /** Highest automatic-check score first; unchecked receipts last. */
  SCORE = 'score',
}

export class ClaimQueryDto {
  @ApiPropertyOptional({
    enum: ClaimSort,
    enumName: 'ClaimSort',
    default: ClaimSort.DATE,
  })
  @IsOptional()
  @IsEnum(ClaimSort)
  sort: ClaimSort = ClaimSort.DATE;

  @ApiPropertyOptional({ enum: ClaimStatus, default: ClaimStatus.PENDING })
  @IsOptional()
  @IsEnum(ClaimStatus)
  status: ClaimStatus = ClaimStatus.PENDING;

  @ApiPropertyOptional({
    format: 'uuid',
    description: 'Admins: one brand only',
  })
  @IsOptional()
  @IsUUID()
  brandId?: string;

  @ApiPropertyOptional({ default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page: number = 1;

  @ApiPropertyOptional({ default: 20, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit: number = 20;
}

export class BrandClaimQueryDto {
  @ApiPropertyOptional({
    enum: ClaimSort,
    enumName: 'ClaimSort',
    default: ClaimSort.DATE,
  })
  @IsOptional()
  @IsEnum(ClaimSort)
  sort: ClaimSort = ClaimSort.DATE;

  @ApiPropertyOptional({
    enum: ClaimStatus,
    description: 'Leave out for every claim, pending first',
  })
  @IsOptional()
  @IsEnum(ClaimStatus)
  status?: ClaimStatus;

  @ApiPropertyOptional({ default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page: number = 1;

  @ApiPropertyOptional({ default: 20, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit: number = 20;
}

export class DisputeQueryDto {
  @ApiPropertyOptional({
    enum: ClaimDisputeStatus,
    enumName: 'ClaimDisputeStatus',
    default: ClaimDisputeStatus.OPEN,
  })
  @IsOptional()
  @IsIn(Object.values(ClaimDisputeStatus))
  status: ClaimDisputeStatus = ClaimDisputeStatus.OPEN;

  @ApiPropertyOptional({ default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page: number = 1;

  @ApiPropertyOptional({ default: 20, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit: number = 20;
}

export class ClaimUserDto {
  @ApiProperty() id!: string;
  @ApiProperty() name!: string;
  @ApiPropertyOptional({
    description: 'Shown to STAKA admins only, never to brands',
  })
  email?: string;
}

export class ClaimProductDto {
  @ApiProperty() id!: string;
  @ApiProperty() name!: string;
  @ApiProperty() gtin!: string;
  @ApiProperty() sku!: string;
  @ApiProperty() brandName!: string;
  @ApiPropertyOptional() imageUrl?: string;
  @ApiPropertyOptional({
    example: 'M',
    description: "Size on the shopper's card",
  })
  size?: string;
  @ApiPropertyOptional({ example: 'Forest green' }) colour?: string;
}

export class ReceiptLineDto {
  @ApiProperty({ example: 'ORGANIC COTTON TEE M' }) text!: string;
  @ApiProperty({ example: 129900, description: 'Minor units (paise)' })
  amountMinor!: number;
}

/** The automatic receipt check. Advisory: a person still decides. */
export class ReceiptAnalysisDto {
  @ApiProperty({
    enum: ReceiptAnalysisStatus,
    enumName: 'ReceiptAnalysisStatus',
  })
  status!: ReceiptAnalysisStatus;
  @ApiPropertyOptional({ enum: ['pdf-text', 'ocr'] }) source?: string;
  @ApiPropertyOptional({ description: '0-100; higher is more convincing' })
  score?: number;
  @ApiProperty({
    description:
      'The same file was used by another shopper (details for STAKA only)',
  })
  isDuplicate!: boolean;
  @ApiPropertyOptional({
    format: 'uuid',
    description: 'STAKA admins only: the other claim with the same file',
  })
  duplicateOfClaimId?: string;
  @ApiPropertyOptional() shopName?: string;
  @ApiPropertyOptional() purchaseDate?: Date;
  @ApiPropertyOptional({ description: 'Minor units (paise)' })
  totalMinor?: number;
  @ApiProperty({ type: [ReceiptLineDto] }) lines!: ReceiptLineDto[];
  @ApiPropertyOptional({ description: 'The brand name appears on the receipt' })
  brandMatch?: boolean;
  @ApiPropertyOptional({
    description: 'The product name, a SKU, a shop code or the barcode appears',
  })
  productMatch?: boolean;
  @ApiPropertyOptional({
    description:
      'A purchase date was found, not in the future and under 3 years old',
  })
  dateOk?: boolean;
  @ApiPropertyOptional({ description: 'Why the check could not run' })
  error?: string;
  @ApiPropertyOptional({ description: 'All the text that was read' })
  text?: string;
  @ApiPropertyOptional() completedAt?: Date;
}

export class ClaimDto {
  @ApiProperty() id!: string;
  @ApiProperty({ enum: ClaimMethod }) method!: ClaimMethod;
  @ApiProperty({ enum: ClaimStatus }) status!: ClaimStatus;
  @ApiProperty() createdAt!: Date;
  @ApiPropertyOptional() reviewedAt?: Date;
  @ApiPropertyOptional() rejectionReason?: string;
  @ApiPropertyOptional() reviewedByName?: string;
  @ApiPropertyOptional() orderId?: string;
  @ApiProperty({ description: 'True when a receipt file can be fetched' })
  hasReceipt!: boolean;
  @ApiPropertyOptional({ example: 'image/jpeg' })
  receiptMimeType?: string;
  @ApiPropertyOptional({ description: 'Receipt attempt number, 1 to 5' })
  receiptAttempt?: number;
  @ApiProperty({ type: () => ClaimUserDto }) user!: ClaimUserDto;
  @ApiProperty({ type: () => ClaimProductDto }) product!: ClaimProductDto;
  @ApiPropertyOptional({ format: 'uuid' }) brandId?: string;
  @ApiPropertyOptional({ enum: ClaimDecidedBy, enumName: 'ClaimDecidedBy' })
  decidedBy?: ClaimDecidedBy;
  @ApiPropertyOptional({ type: () => ClaimDisputeDto })
  dispute?: ClaimDisputeDto;
  @ApiPropertyOptional({
    enum: ReceiptAnalysisStatus,
    enumName: 'ReceiptAnalysisStatus',
    description: 'Receipt claims only',
  })
  analysisStatus?: ReceiptAnalysisStatus;
  @ApiPropertyOptional({ description: 'Automatic check score, 0-100' })
  score?: number;
  @ApiPropertyOptional({
    description: 'The same receipt file was used by another shopper',
  })
  isDuplicate?: boolean;
}

export class ClaimPageDto {
  @ApiProperty({ type: [ClaimDto] }) items!: ClaimDto[];
  @ApiProperty() total!: number;
  @ApiProperty() page!: number;
  @ApiProperty() limit!: number;
}

export class ClaimDetailDto extends ClaimDto {
  @ApiPropertyOptional({
    type: () => ReceiptAnalysisDto,
    description: 'The automatic check of this receipt',
  })
  analysis?: ReceiptAnalysisDto;

  @ApiProperty({
    type: [ClaimDto],
    description: "All of this shopper's claims for this product, oldest first",
  })
  history!: ClaimDto[];
}

export class SignedLinkDto {
  @ApiProperty({
    description:
      'Open this URL directly; it needs no token and stops working at expiresAt',
  })
  url!: string;

  @ApiProperty() expiresAt!: Date;
}

export class DisputeDto extends ClaimDisputeDto {
  @ApiPropertyOptional() resolvedByName?: string;
  @ApiProperty({
    type: () => ClaimDto,
    description: 'The rejected claim, with the brand reason',
  })
  claim!: ClaimDto;
}

export class DisputePageDto {
  @ApiProperty({ type: [DisputeDto] }) items!: DisputeDto[];
  @ApiProperty() total!: number;
  @ApiProperty() page!: number;
  @ApiProperty() limit!: number;
}

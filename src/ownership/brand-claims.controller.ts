import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Res,
  StreamableFile,
  UseGuards,
} from '@nestjs/common';
import {
  ApiConflictResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiTags,
} from '@nestjs/swagger';
import type { Response } from 'express';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { RequestUser } from '../auth/request-user';
import { BrandMemberGuard } from '../brands/brand-member.guard';
import {
  CurrentBrand,
  type BrandAccess,
} from '../brands/current-brand.decorator';
import { ClaimReviewService } from './claim-review.service';
import {
  BrandClaimQueryDto,
  ClaimDecision,
  ClaimDetailDto,
  ClaimPageDto,
  RejectClaimDto,
  SignedLinkDto,
} from './dto/ownership.dto';
import { receiptHeaders } from './ownership.controller';
import { OwnershipService } from './ownership.service';

/**
 * A brand team's proof-of-purchase queue: receipts for the brand's own
 * products only. Shopper emails are never shown to brands.
 */
@ApiTags('brand portal')
@UseGuards(BrandMemberGuard)
@ApiNotFoundResponse({
  description: 'Not a member of this brand, or not its claim',
})
@ApiForbiddenResponse({
  description: 'Brand is pending, rejected or suspended',
})
@Controller('brand/:brandId/claims')
export class BrandClaimsController {
  constructor(
    private readonly review: ClaimReviewService,
    private readonly ownership: OwnershipService,
  ) {}

  @Get()
  @ApiOkResponse({ type: ClaimPageDto, description: 'Pending first' })
  list(@CurrentBrand() brand: BrandAccess, @Query() query: BrandClaimQueryDto) {
    return this.review.listForBrand(brand.brandId, query);
  }

  @Get(':id')
  @ApiOkResponse({ type: ClaimDetailDto })
  detail(
    @CurrentBrand() brand: BrandAccess,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.review.detail(id, { kind: 'brand', brandId: brand.brandId });
  }

  @Get(':id/receipt')
  @ApiOkResponse({ description: 'The receipt image or PDF' })
  async receipt(
    @CurrentBrand() brand: BrandAccess,
    @Param('id', ParseUUIDPipe) id: string,
    @Res({ passthrough: true }) res: Response,
  ) {
    const file = await this.ownership.receiptFile(id, {
      kind: 'brand',
      brandId: brand.brandId,
    });
    res.set(receiptHeaders(file));
    return new StreamableFile(file.stream);
  }

  @Get(':id/receipt/link')
  @ApiOkResponse({ type: SignedLinkDto })
  receiptLink(
    @CurrentBrand() brand: BrandAccess,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.ownership.receiptLink(id, {
      kind: 'brand',
      brandId: brand.brandId,
    });
  }

  @Post(':id/approve')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: ClaimDetailDto })
  @ApiConflictResponse({ description: 'Already decided' })
  approve(
    @CurrentBrand() brand: BrandAccess,
    @CurrentUser() user: RequestUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.review.brandDecide(
      brand.brandId,
      id,
      user.id,
      ClaimDecision.APPROVE,
    );
  }

  @Post(':id/reject')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: ClaimDetailDto })
  @ApiConflictResponse({ description: 'Already decided' })
  reject(
    @CurrentBrand() brand: BrandAccess,
    @CurrentUser() user: RequestUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: RejectClaimDto,
  ) {
    return this.review.brandDecide(
      brand.brandId,
      id,
      user.id,
      ClaimDecision.REJECT,
      dto.reason,
    );
  }
}

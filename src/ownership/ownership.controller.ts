import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Res,
  StreamableFile,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiBody,
  ApiConflictResponse,
  ApiConsumes,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import type { Response } from 'express';
import { Role } from '../../generated/prisma';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import type { RequestUser } from '../auth/request-user';
import { ClaimReviewService } from './claim-review.service';
import {
  ClaimDetailDto,
  ClaimPageDto,
  ClaimQueryDto,
  DisputeInputDto,
  OwnershipDto,
  SignedLinkDto,
} from './dto/ownership.dto';
import { OwnershipService } from './ownership.service';
import { MAX_RECEIPT_BYTES } from './receipt-storage.service';

/** Headers for streaming an uploaded receipt back to an allowed viewer. */
export function receiptHeaders(file: { mimeType: string; size: number }) {
  return {
    'Content-Type': file.mimeType,
    'Content-Length': String(file.size),
    'Content-Disposition': 'inline',
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff',
    // Uploaded content must never run script, even a crafted PDF.
    'Content-Security-Policy': "sandbox; default-src 'none'; img-src 'self'",
  };
}

const BRANDS_REVIEW =
  'Brands review claims now: POST /brand/{brandId}/claims/{id}/approve|reject. STAKA admins use POST /admin/claims/{id}/override.';

/** Proof of ownership for the signed-in shopper's own cards. */
@ApiTags('ownership')
@Controller('digital-cards/:cardId/ownership')
export class CardOwnershipController {
  constructor(private readonly ownership: OwnershipService) {}

  @Get()
  @ApiOkResponse({ type: OwnershipDto })
  @ApiNotFoundResponse()
  status(
    @Param('cardId', ParseUUIDPipe) cardId: string,
    @CurrentUser() user: RequestUser,
  ) {
    return this.ownership.ownershipForCard(cardId, user);
  }

  @Post('order-match')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({
    type: OwnershipDto,
    description: 'Verified by a paid order',
  })
  @ApiNotFoundResponse({ description: 'No paid order includes this product' })
  matchOrder(
    @Param('cardId', ParseUUIDPipe) cardId: string,
    @CurrentUser() user: RequestUser,
  ) {
    return this.ownership.claimByOrder(cardId, user);
  }

  @Post('receipt')
  @HttpCode(HttpStatus.OK)
  @UseInterceptors(
    FileInterceptor('file', {
      // One byte over the limit so the storage layer reports a friendly size error.
      limits: { fileSize: MAX_RECEIPT_BYTES + 1, files: 1 },
    }),
  )
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['file'],
      properties: { file: { type: 'string', format: 'binary' } },
    },
  })
  @ApiOkResponse({
    type: OwnershipDto,
    description: 'Receipt waiting for the brand to review',
  })
  @ApiConflictResponse({
    description: 'Already verified, or a receipt is under review',
  })
  @ApiForbiddenResponse({ description: 'All 5 receipt uploads are used' })
  uploadReceipt(
    @Param('cardId', ParseUUIDPipe) cardId: string,
    @CurrentUser() user: RequestUser,
    @UploadedFile() file: Express.Multer.File | undefined,
  ) {
    if (!file) {
      throw new BadRequestException('Attach the receipt in the "file" field');
    }
    return this.ownership.claimByReceipt(cardId, user, file.buffer);
  }

  @Post('dispute')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "Ask STAKA to look again at the brand's rejection",
  })
  @ApiOkResponse({ type: OwnershipDto })
  @ApiConflictResponse({
    description:
      "The latest claim isn't a brand rejection, or it was already disputed",
  })
  dispute(
    @Param('cardId', ParseUUIDPipe) cardId: string,
    @CurrentUser() user: RequestUser,
    @Body() dto: DisputeInputDto,
  ) {
    return this.ownership.dispute(cardId, user, dto.message);
  }
}

/** Every claim, read-only for STAKA admins, plus receipt viewing for the uploader. */
@ApiTags('ownership')
@Controller('claims')
export class ClaimsController {
  constructor(
    private readonly ownership: OwnershipService,
    private readonly review: ClaimReviewService,
  ) {}

  @Get()
  @Roles(Role.ADMIN)
  @ApiOkResponse({ type: ClaimPageDto })
  list(@Query() query: ClaimQueryDto) {
    return this.review.listForAdmin(query);
  }

  @Get(':id')
  @Roles(Role.ADMIN)
  @ApiOkResponse({ type: ClaimDetailDto })
  @ApiNotFoundResponse()
  detail(@Param('id', ParseUUIDPipe) id: string) {
    return this.review.detail(id, { kind: 'admin' });
  }

  @Get(':id/receipt')
  @ApiOkResponse({ description: 'The receipt image or PDF' })
  @ApiNotFoundResponse()
  async receipt(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: RequestUser,
    @Res({ passthrough: true }) res: Response,
  ) {
    const file = await this.ownership.receiptFile(id, {
      kind: 'requester',
      user,
    });
    res.set(receiptHeaders(file));
    return new StreamableFile(file.stream);
  }

  @Get(':id/receipt/link')
  @ApiOkResponse({
    type: SignedLinkDto,
    description: 'A signed link to the receipt that works for 5 minutes',
  })
  @ApiNotFoundResponse()
  receiptLink(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: RequestUser,
  ) {
    return this.ownership.receiptLink(id, { kind: 'requester', user });
  }

  @Post(':id/approve')
  @Roles(Role.ADMIN)
  @ApiOperation({ deprecated: true, summary: 'Retired' })
  @ApiForbiddenResponse({ description: BRANDS_REVIEW })
  approve(): never {
    throw new ForbiddenException(BRANDS_REVIEW);
  }

  @Post(':id/reject')
  @Roles(Role.ADMIN)
  @ApiOperation({ deprecated: true, summary: 'Retired' })
  @ApiForbiddenResponse({ description: BRANDS_REVIEW })
  reject(): never {
    throw new ForbiddenException(BRANDS_REVIEW);
  }
}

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
} from '@nestjs/common';
import {
  ApiAcceptedResponse,
  ApiConflictResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiTags,
} from '@nestjs/swagger';
import { Role } from '../../generated/prisma';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import type { RequestUser } from '../auth/request-user';
import { ReceiptAnalysisService } from '../receipt-analysis/receipt-analysis.service';
import { ClaimReviewService } from './claim-review.service';
import {
  ClaimDetailDto,
  DisputeDto,
  DisputePageDto,
  DisputeQueryDto,
  OverrideClaimDto,
  ResolveDisputeDto,
} from './dto/ownership.dto';

/** STAKA's backstop over brand decisions. */
@ApiTags('admin')
@Roles(Role.ADMIN)
@Controller('admin')
export class AdminClaimsController {
  constructor(
    private readonly review: ClaimReviewService,
    private readonly analysis: ReceiptAnalysisService,
  ) {}

  @Post('claims/:id/analysis/rerun')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiAcceptedResponse({
    description: 'The automatic receipt check runs again in the background',
  })
  @ApiNotFoundResponse({ description: 'No receipt on this claim' })
  async rerunAnalysis(@Param('id', ParseUUIDPipe) id: string) {
    await this.analysis.rerun(id);
    return { status: 'PENDING' };
  }

  @Post('claims/:id/override')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({
    type: ClaimDetailDto,
    description:
      'Sets the outcome of any claim. Approving verifies the piece; rejecting an approved claim un-verifies it and stops its public link.',
  })
  @ApiNotFoundResponse()
  @ApiConflictResponse({ description: 'The claim already has that outcome' })
  override(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() admin: RequestUser,
    @Body() dto: OverrideClaimDto,
  ) {
    return this.review.override(id, admin.id, dto.decision, dto.reason);
  }

  @Get('disputes')
  @ApiOkResponse({
    type: DisputePageDto,
    description: 'Open ones oldest first',
  })
  disputes(@Query() query: DisputeQueryDto) {
    return this.review.listDisputes(query);
  }

  @Get('disputes/:id')
  @ApiOkResponse({ type: DisputeDto })
  @ApiNotFoundResponse()
  dispute(@Param('id', ParseUUIDPipe) id: string) {
    return this.review.disputeDetail(id);
  }

  @Post('disputes/:id/resolve')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: DisputeDto })
  @ApiNotFoundResponse()
  @ApiConflictResponse({ description: 'Already resolved' })
  resolve(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() admin: RequestUser,
    @Body() dto: ResolveDisputeDto,
  ) {
    return this.review.resolveDispute(id, admin.id, dto.outcome, dto.note);
  }
}

import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Res,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiBody,
  ApiConflictResponse,
  ApiConsumes,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiHeader,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiTags,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import type { Response } from 'express';
import { Role } from '../../generated/prisma';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import type { RequestUser } from '../auth/request-user';
import { BrandMemberGuard } from '../brands/brand-member.guard';
import {
  CurrentBrand,
  type BrandAccess,
} from '../brands/current-brand.decorator';
import {
  AdminRewardQueryDto,
  CodeUploadReportDto,
  DeactivateRewardDto,
  ManagedRewardDto,
  RedemptionDto,
  RewardDto,
  RewardInputDto,
  RewardStatsDto,
  UpdateRewardDto,
} from './rewards.dto';
import { RewardsService } from './rewards.service';

const MAX_CODES_FILE = 2 * 1024 * 1024;

/** The rewards catalog for shoppers, and redeeming. */
@ApiTags('rewards')
@Controller()
export class RewardsController {
  constructor(private readonly rewards: RewardsService) {}

  @Get('rewards')
  @ApiOkResponse({
    type: [RewardDto],
    description: 'Active rewards from active brands, cheapest first',
  })
  list() {
    return this.rewards.listVisible();
  }

  @Get('rewards/:id')
  @ApiOkResponse({ type: RewardDto })
  @ApiNotFoundResponse()
  findOne(@Param('id', ParseUUIDPipe) id: string) {
    return this.rewards.getVisible(id);
  }

  @Post('rewards/:id/redeem')
  @ApiHeader({
    name: 'Idempotency-Key',
    required: true,
    description:
      'A new random value (e.g. a UUID) per redemption attempt; retries reuse it',
  })
  @ApiCreatedResponse({ type: RedemptionDto, description: 'Redeemed' })
  @ApiOkResponse({
    type: RedemptionDto,
    description: 'The same Idempotency-Key was used before: the first result',
  })
  @ApiNotFoundResponse()
  @ApiConflictResponse({
    description:
      'Out of stock, already redeemed, or key used for another reward',
  })
  @ApiUnprocessableEntityResponse({ description: 'Not enough points' })
  async redeem(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: RequestUser,
    @Headers('idempotency-key') key: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ) {
    const { redemption, created } = await this.rewards.redeem(id, user.id, key);
    res.status(created ? HttpStatus.CREATED : HttpStatus.OK);
    return redemption;
  }

  @Get('me/redemptions')
  @ApiOkResponse({ type: [RedemptionDto], description: 'Newest first' })
  mine(@CurrentUser() user: RequestUser) {
    return this.rewards.myRedemptions(user.id);
  }
}

/** A brand team's rewards. */
@ApiTags('brand portal')
@UseGuards(BrandMemberGuard)
@ApiNotFoundResponse({
  description: 'Not a member of this brand, or no such reward',
})
@ApiForbiddenResponse({
  description: 'Brand pending, rejected, or suspended (writes)',
})
@Controller('brand/:brandId/rewards')
export class BrandRewardsController {
  constructor(private readonly rewards: RewardsService) {}

  @Get()
  @ApiOkResponse({ type: [ManagedRewardDto] })
  list(@CurrentBrand() brand: BrandAccess) {
    return this.rewards.listForBrand(brand.brandId);
  }

  @Post()
  @ApiCreatedResponse({ type: ManagedRewardDto })
  create(
    @CurrentBrand() brand: BrandAccess,
    @CurrentUser() user: RequestUser,
    @Body() dto: RewardInputDto,
  ) {
    return this.rewards.create(brand.brandId, user.id, dto);
  }

  @Get(':id')
  @ApiOkResponse({ type: ManagedRewardDto })
  findOne(
    @CurrentBrand() brand: BrandAccess,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.rewards.getForBrand(brand.brandId, id);
  }

  @Patch(':id')
  @ApiOkResponse({ type: ManagedRewardDto })
  @ApiForbiddenResponse({ description: 'STAKA switched the reward off' })
  update(
    @CurrentBrand() brand: BrandAccess,
    @CurrentUser() user: RequestUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateRewardDto,
  ) {
    return this.rewards.update(brand.brandId, id, user.id, dto);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiNoContentResponse({
    description: 'Deleted, or archived when it has been redeemed',
  })
  remove(
    @CurrentBrand() brand: BrandAccess,
    @CurrentUser() user: RequestUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.rewards.remove(brand.brandId, id, user.id);
  }

  @Post(':id/codes')
  @HttpCode(HttpStatus.OK)
  @UseInterceptors(
    FileInterceptor('file', { limits: { fileSize: MAX_CODES_FILE, files: 1 } }),
  )
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['file'],
      properties: { file: { type: 'string', format: 'binary' } },
    },
    description: 'CSV with a "code" column and an optional "expires_at"',
  })
  @ApiOkResponse({ type: CodeUploadReportDto })
  uploadCodes(
    @CurrentBrand() brand: BrandAccess,
    @CurrentUser() user: RequestUser,
    @Param('id', ParseUUIDPipe) id: string,
    @UploadedFile() file: Express.Multer.File | undefined,
  ) {
    if (!file) {
      throw new BadRequestException('Attach a CSV file in the "file" field');
    }
    return this.rewards.uploadCodes(brand.brandId, id, user.id, file.buffer);
  }

  @Get(':id/stats')
  @ApiOkResponse({ type: RewardStatsDto })
  stats(
    @CurrentBrand() brand: BrandAccess,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.rewards.stats(brand.brandId, id);
  }
}

/** STAKA moderation of rewards. */
@ApiTags('admin')
@Roles(Role.ADMIN)
@Controller('admin/rewards')
export class AdminRewardsController {
  constructor(private readonly rewards: RewardsService) {}

  @Get()
  @ApiOkResponse({ type: [ManagedRewardDto] })
  list(@Query() query: AdminRewardQueryDto) {
    return this.rewards.listForAdmin(query);
  }

  @Post(':id/deactivate')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({
    type: ManagedRewardDto,
    description: 'Hidden from shoppers; the brand cannot switch it back on',
  })
  @ApiNotFoundResponse()
  deactivate(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() admin: RequestUser,
    @Body() dto: DeactivateRewardDto,
  ) {
    return this.rewards.setDisabled(id, admin.id, dto.reason);
  }

  @Post(':id/reactivate')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: ManagedRewardDto })
  @ApiNotFoundResponse()
  reactivate(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() admin: RequestUser,
  ) {
    return this.rewards.setDisabled(id, admin.id, null);
  }
}

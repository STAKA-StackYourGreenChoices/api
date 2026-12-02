import {
  Body,
  Controller,
  Get,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
} from '@nestjs/common';
import { ApiBearerAuth, ApiProperty, ApiTags } from '@nestjs/swagger';
import {
  IsBoolean,
  IsInt,
  IsString,
  IsUUID,
  Length,
  Max,
  Min,
  NotEquals,
} from 'class-validator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { PrismaService } from '../prisma/prisma.service';
import { PointsService } from './points.service';
import { AuditService } from '../audit/audit.service';
export class RewardRuleDto {
  @ApiProperty() @IsInt() @Min(0) @Max(10000) points!: number;
  @ApiProperty() @IsInt() @Min(0) @Max(100000) dailyCap!: number;
  @ApiProperty() @IsBoolean() enabled!: boolean;
}
export class AdjustmentDto {
  @ApiProperty()
  @IsInt()
  @Min(-100000)
  @Max(100000)
  @NotEquals(0)
  amount!: number;
  @ApiProperty() @IsString() @Length(3, 500) reason!: string;
  @ApiProperty({ format: 'uuid' }) @IsUUID() requestId!: string;
}
@Controller()
@ApiBearerAuth()
@ApiTags('points')
export class PointsController {
  constructor(
    private readonly points: PointsService,
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}
  @Get('me/points') history(@CurrentUser() user: { id: string }) {
    return this.points.history(user.id);
  }
  @Get('admin/reward-rules') @Roles('ADMIN') rules() {
    return this.prisma.rewardRule.findMany({ orderBy: { key: 'asc' } });
  }
  @Patch('admin/reward-rules/:key') @Roles('ADMIN') update(
    @Param('key') key: string,
    @Body() dto: RewardRuleDto,
    @CurrentUser() user: { id: string },
  ) {
    return this.prisma.$transaction(async (tx) => {
      if (!(await tx.rewardRule.findUnique({ where: { key } })))
        throw new NotFoundException('Reward rule not found');
      const rule = await tx.rewardRule.update({ where: { key }, data: dto });
      await this.audit.record(
        {
          actorId: user.id,
          action: 'points.rule.updated',
          entityType: 'RewardRule',
          entityId: key,
          metadata: { ...dto },
        },
        tx,
      );
      return rule;
    });
  }
  @Post('admin/users/:id/points') @Roles('ADMIN') adjust(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: { id: string },
    @Body() dto: AdjustmentDto,
  ) {
    return this.points.adjust(
      user.id,
      id,
      dto.amount,
      dto.reason,
      dto.requestId,
    );
  }
}

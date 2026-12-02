import {
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  UnauthorizedException,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiProperty,
  ApiPropertyOptional,
  ApiTags,
} from '@nestjs/swagger';
import { IsBoolean, IsIn, IsString, Length, ValidateIf } from 'class-validator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { PrismaService } from '../prisma/prisma.service';
export class DeviceDto {
  @ApiProperty() @IsString() @Length(1, 4096) token!: string;
  @ApiProperty({ enum: ['android', 'ios', 'web'] })
  @IsIn(['android', 'ios', 'web'])
  platform!: string;
}
export class NotificationSettingsDto {
  @ApiPropertyOptional()
  @ValidateIf((_o, v) => v !== undefined)
  @IsBoolean()
  push?: boolean;
  @ApiPropertyOptional()
  @ValidateIf((_o, v) => v !== undefined)
  @IsBoolean()
  email?: boolean;
  @ApiPropertyOptional()
  @ValidateIf((_o, v) => v !== undefined)
  @IsBoolean()
  brandClaims?: boolean;
}
@Controller('me')
@ApiTags('notifications')
@ApiBearerAuth()
export class NotificationsController {
  constructor(private readonly prisma: PrismaService) {}
  @Post('devices') register(
    @CurrentUser() user: { id: string },
    @Body() dto: DeviceDto,
  ) {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "User" WHERE id=${user.id} FOR NO KEY UPDATE`;
      if (
        !(await tx.user.findFirst({
          where: { id: user.id, deletedAt: null, status: 'ACTIVE' },
        }))
      )
        throw new UnauthorizedException();
      if (
        (await tx.deviceToken.count({
          where: { userId: user.id, token: { not: dto.token } },
        })) >= 20
      )
        throw new ConflictException('Device limit reached');
      return tx.deviceToken.upsert({
        where: { token: dto.token },
        create: { ...dto, userId: user.id },
        update: { userId: user.id, platform: dto.platform },
        select: { id: true, platform: true, updatedAt: true },
      });
    });
  }
  @Get('devices') devices(@CurrentUser() user: { id: string }) {
    return this.prisma.deviceToken.findMany({
      where: { userId: user.id },
      select: { id: true, platform: true, createdAt: true, updatedAt: true },
    });
  }
  @Delete('devices/:id') async remove(
    @CurrentUser() user: { id: string },
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    const result = await this.prisma.deviceToken.deleteMany({
      where: { id, userId: user.id },
    });
    if (!result.count) throw new NotFoundException();
    return { success: true };
  }
  @Get('notifications') list(@CurrentUser() user: { id: string }) {
    return this.prisma.notification.findMany({
      where: { userId: user.id },
      select: {
        id: true,
        kind: true,
        title: true,
        body: true,
        readAt: true,
        createdAt: true,
      },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
  }
  @Post('notifications/read-all') async readAll(
    @CurrentUser() user: { id: string },
  ) {
    await this.prisma.notification.updateMany({
      where: { userId: user.id, readAt: null },
      data: { readAt: new Date() },
    });
    return { success: true };
  }
  @Patch('notifications/:id/read') async read(
    @CurrentUser() user: { id: string },
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    if (
      !(await this.prisma.notification.findFirst({
        where: { id, userId: user.id },
      }))
    )
      throw new NotFoundException();
    await this.prisma.notification.updateMany({
      where: { id, userId: user.id, readAt: null },
      data: { readAt: new Date() },
    });
    return { success: true };
  }
  @Get('notification-settings') async settings(
    @CurrentUser() user: { id: string },
  ) {
    return (
      (await this.prisma.notificationSettings.findUnique({
        where: { userId: user.id },
        select: { push: true, email: true, brandClaims: true },
      })) ?? { push: true, email: true, brandClaims: true }
    );
  }
  @Patch('notification-settings') update(
    @CurrentUser() user: { id: string },
    @Body() dto: NotificationSettingsDto,
  ) {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "User" WHERE id=${user.id} FOR NO KEY UPDATE`;
      if (
        !(await tx.user.findFirst({
          where: { id: user.id, deletedAt: null, status: 'ACTIVE' },
        }))
      )
        throw new UnauthorizedException();
      return tx.notificationSettings.upsert({
        where: { userId: user.id },
        create: { userId: user.id, ...dto },
        update: dto,
        select: { push: true, email: true, brandClaims: true },
      });
    });
  }
}

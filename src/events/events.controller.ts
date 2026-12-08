import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  Header,
} from '@nestjs/common';
import { ApiBearerAuth, ApiProperty, ApiTags } from '@nestjs/swagger';
import { IsIn, IsString, IsUUID, Length } from 'class-validator';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import type { Request } from 'express';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Public } from '../auth/decorators/public.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { BrandRole } from '../brands/brand-role.decorator';
import { clientIp } from '../common/client-ip';
import { EventsService } from './events.service';
export class RecordEventDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() cardId!: string;
  @ApiProperty({ enum: ['SCAN', 'SHARED'] }) @IsIn(['SCAN', 'SHARED']) type!:
    'SCAN' | 'SHARED';
  @ApiProperty({
    enum: ['direct', 'whatsapp', 'instagram', 'facebook', 'other'],
  })
  @IsIn(['direct', 'whatsapp', 'instagram', 'facebook', 'other'])
  channel!: string;
}
export class PublicEventDto {
  @ApiProperty() @IsString() @Length(1, 128) slug!: string;
}
@Controller()
@ApiTags('events')
@ApiBearerAuth()
export class EventsController {
  constructor(
    private readonly events: EventsService,
    private readonly jwt: JwtService,
    private readonly config: ConfigService,
  ) {}
  @Post('events') record(
    @CurrentUser() user: { id: string },
    @Body() dto: RecordEventDto,
  ) {
    return this.events.signed(user.id, dto.cardId, dto.type, dto.channel);
  }
  @Public()
  @Post('public/events')
  @Header('Cache-Control', 'no-store')
  async view(@Body() dto: PublicEventDto, @Req() req: Request) {
    let viewerId: string | undefined;
    const token = req.headers.authorization?.match(/^Bearer (.+)$/i)?.[1];
    if (token)
      try {
        const payload = await this.jwt.verifyAsync<{ sub: string }>(token, {
          secret: this.config.getOrThrow<string>('JWT_SECRET'),
          algorithms: ['HS256'],
        });
        viewerId = payload.sub;
      } catch {
        /* An invalid optional credential is treated as anonymous. */
      }
    return this.events.view(dto.slug, clientIp(req), viewerId);
  }
  @Get('me/impact') impact(@CurrentUser() user: { id: string }) {
    return this.events.impact(user.id);
  }
  @Get('me/activity') activity(@CurrentUser() user: { id: string }) {
    return this.events.activity(user.id);
  }
  @Get('me/cards/:id/stats') stats(
    @CurrentUser() user: { id: string },
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.events.stats(user.id, id);
  }
  @Get('admin/analytics/funnel') @Roles('ADMIN') funnel() {
    return this.events.funnel();
  }
  @Get('admin/analytics/channels') @Roles('ADMIN') channels() {
    return this.events.channels();
  }
  @Get('admin/analytics/top-products') @Roles('ADMIN') top() {
    return this.events.topProducts();
  }
  @Get('brand/:brandId/analytics/funnel') @BrandRole('MEMBER') brandFunnel(
    @Param('brandId', ParseUUIDPipe) id: string,
  ) {
    return this.events.funnel(id);
  }
  @Get('brand/:brandId/analytics/channels') @BrandRole('MEMBER') brandChannels(
    @Param('brandId', ParseUUIDPipe) id: string,
  ) {
    return this.events.channels(id);
  }
  @Get('brand/:brandId/analytics/top-products') @BrandRole('MEMBER') brandTop(
    @Param('brandId', ParseUUIDPipe) id: string,
  ) {
    return this.events.topProducts(id);
  }
}

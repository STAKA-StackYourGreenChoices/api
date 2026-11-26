import {
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
} from '@nestjs/common';
import {
  ApiForbiddenResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiTags,
} from '@nestjs/swagger';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { RequestUser } from '../auth/request-user';
import { PublicEndpoint } from '../public-api/public-endpoint.decorator';
import { SHARE_CHANNELS } from './share-channels';
import {
  PublicWardrobeDto,
  ShareChannelDto,
  WardrobeShareDto,
  WardrobeShareStatusDto,
} from './wardrobe.dto';
import { WardrobeService } from './wardrobe.service';

@ApiTags('sharing')
@Controller('me/wardrobe-share')
export class WardrobeShareController {
  constructor(private readonly wardrobe: WardrobeService) {}

  @Get()
  @ApiOkResponse({ type: WardrobeShareStatusDto })
  status(@CurrentUser() user: RequestUser) {
    return this.wardrobe.status(user.id);
  }

  @Post()
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({
    type: WardrobeShareDto,
    description: 'The live link; a new slug if sharing had been stopped',
  })
  @ApiForbiddenResponse({ description: 'No verified piece yet' })
  share(@CurrentUser() user: RequestUser) {
    return this.wardrobe.share(user.id);
  }

  @Delete()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiNoContentResponse({ description: 'The link stops working' })
  stop(@CurrentUser() user: RequestUser) {
    return this.wardrobe.stop(user.id);
  }
}

@ApiTags('sharing')
@Controller('public')
export class PublicWardrobesController {
  constructor(private readonly wardrobe: WardrobeService) {}

  @PublicEndpoint()
  @Get('wardrobes/:slug')
  @ApiOkResponse({ type: PublicWardrobeDto })
  @ApiNotFoundResponse({ description: 'Not shared, or sharing was stopped' })
  findOne(@Param('slug') slug: string) {
    return this.wardrobe.publicWardrobe(slug);
  }

  @PublicEndpoint({ maxAge: 3600 })
  @Get('share-channels')
  @ApiOkResponse({
    type: [ShareChannelDto],
    description: 'Values for the ?ch= parameter share buttons add to links',
  })
  channels(): ShareChannelDto[] {
    return SHARE_CHANNELS.map((c) => ({ ...c }));
  }
}

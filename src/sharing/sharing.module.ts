import { Module } from '@nestjs/common';
import {
  CardShareController,
  PublicTagsController,
} from './sharing.controller';
import { SharingService } from './sharing.service';
import {
  PublicWardrobesController,
  WardrobeShareController,
} from './wardrobe.controller';
import { WardrobeService } from './wardrobe.service';

@Module({
  controllers: [
    CardShareController,
    PublicTagsController,
    WardrobeShareController,
    PublicWardrobesController,
  ],
  providers: [SharingService, WardrobeService],
})
export class SharingModule {}

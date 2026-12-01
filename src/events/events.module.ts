import { Module } from '@nestjs/common';
import { EventsService } from './events.service';
import { RateLimitModule } from '../rate-limit/rate-limit.module';
import { EventsController } from './events.controller';
import { JwtModule } from '@nestjs/jwt';
import { BrandsModule } from '../brands/brands.module';

@Module({
  imports: [RateLimitModule, JwtModule.register({}), BrandsModule],
  controllers: [EventsController],
  providers: [EventsService],
  exports: [EventsService],
})
export class EventsModule {}

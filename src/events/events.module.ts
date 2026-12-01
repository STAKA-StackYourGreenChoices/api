import { Module } from '@nestjs/common';
import { EventsService } from './events.service';
import { RateLimitModule } from '../rate-limit/rate-limit.module';

@Module({
  imports: [RateLimitModule],
  providers: [EventsService],
  exports: [EventsService],
})
export class EventsModule {}

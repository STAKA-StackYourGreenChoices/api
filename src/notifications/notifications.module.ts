import { Module } from '@nestjs/common';
import { NotificationsService } from './notifications.service';
import { MailModule } from '../mail/mail.module';
import { PushSender } from './push.sender';
import { NotificationsController } from './notifications.controller';

@Module({
  imports: [MailModule],
  controllers: [NotificationsController],
  providers: [NotificationsService, PushSender],
  exports: [NotificationsService],
})
export class NotificationsModule {}

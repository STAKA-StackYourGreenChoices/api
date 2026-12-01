import { Module } from '@nestjs/common';
import { NotificationsService } from './notifications.service';
import { MailModule } from '../mail/mail.module';
import { PushSender } from './push.sender';

@Module({
  imports: [MailModule],
  providers: [NotificationsService, PushSender],
  exports: [NotificationsService],
})
export class NotificationsModule {}

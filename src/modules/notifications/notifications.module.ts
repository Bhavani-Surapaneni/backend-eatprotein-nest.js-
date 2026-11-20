import { Global, Module } from '@nestjs/common';
import { MailService } from './mail.service';
import { NotificationsService } from './notifications.service';
import { RazorpayService } from './razorpay.service';

/** Outbound integrations shared by every module: push (FCM), email (SMTP), Razorpay. */
@Global()
@Module({
  providers: [NotificationsService, MailService, RazorpayService],
  exports: [NotificationsService, MailService, RazorpayService],
})
export class NotificationsModule {}

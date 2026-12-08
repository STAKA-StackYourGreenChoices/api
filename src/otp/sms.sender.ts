import { Injectable, Logger } from '@nestjs/common';

export abstract class SmsSender {
  abstract sendCode(phone: string, code: string): Promise<void>;
}

/** Development driver. Replace this binding with a provider before live SMS. */
@Injectable()
export class ConsoleSmsSender extends SmsSender {
  private readonly logger = new Logger(ConsoleSmsSender.name);
  sendCode(phone: string, code: string): Promise<void> {
    this.logger.log(`OTP for ${phone}: ${code} (expires in 5 minutes)`);
    return Promise.resolve();
  }
}

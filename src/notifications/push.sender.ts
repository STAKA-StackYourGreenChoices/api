import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { applicationDefault, getApps, initializeApp } from 'firebase-admin/app';
import { getMessaging } from 'firebase-admin/messaging';
@Injectable()
export class PushSender {
  private readonly logger = new Logger(PushSender.name);
  constructor(private readonly config: ConfigService) {}
  async send(tokens: string[], title: string, body: string): Promise<string[]> {
    if (!tokens.length) return [];
    if (this.config.get<string>('PUSH_DRIVER') !== 'firebase') {
      this.logger.log(`Console push delivery to ${tokens.length} device(s)`);
      return [];
    }
    const app =
      getApps().find((app) => app.name === 'staka-push') ??
      initializeApp(
        {
          credential: applicationDefault(),
          projectId: this.config.getOrThrow<string>('FIREBASE_PROJECT_ID'),
        },
        'staka-push',
      );
    const result = await getMessaging(app).sendEachForMulticast({
      tokens,
      notification: { title, body },
    });
    const invalid: string[] = [];
    let transient = false;
    result.responses.forEach((response, index) => {
      if (response.error) {
        if (
          [
            'messaging/registration-token-not-registered',
            'messaging/invalid-registration-token',
          ].includes(response.error.code)
        )
          invalid.push(tokens[index]);
        else transient = true;
      }
    });
    if (transient) throw new Error('Push delivery failed');
    return invalid;
  }
}

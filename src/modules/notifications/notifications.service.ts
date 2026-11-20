import { Injectable, Logger } from '@nestjs/common';
import { readFileSync } from 'node:fs';
import type { App } from 'firebase-admin/app';
import { AppConfig } from '../../config/app-config';
import { FcmTokenModel } from '../../common/database/models';
import { Models } from '../../common/database/models.service';
import { time } from '../../common/php/php';

/**
 * Push notifications through Firebase Cloud Messaging.
 *
 * Replaces three PHP paths: User::fcm_notification (hand-made FCM v1 call),
 * Order::fcm_notification (Kreait SDK) and Subscriptions\Notifier. One
 * difference on purpose: a failed push is logged, never a failed request
 * (in PHP an invalid device token turned an already-saved order into a 500).
 */
@Injectable()
export class NotificationsService {
  private readonly logger = new Logger(NotificationsService.name);
  private app: App | null | undefined;

  constructor(private readonly config: AppConfig, private readonly models: Models) {}

  /** Sends one notification; resolves to the FCM message id, or null when it was not sent. */
  async send(token: string | null | undefined, title: string, body: string, data: Record<string, unknown> = {}): Promise<string | null> {
    if (!token) return null;
    const app = await this.firebase();
    if (!app) return null;
    try {
      const { getMessaging } = await import('firebase-admin/messaging');
      const stringData = Object.fromEntries(Object.entries(data).map(([k, v]) => [k, String(v ?? '')]));
      return await getMessaging(app).send({ token, notification: { title, body }, data: stringData });
    } catch (error) {
      this.logger.warn(`FCM send failed (${data.type ?? title}): ${(error as Error).message}`);
      return null;
    }
  }

  /**
   * BaseController::refreshFirebaseAuthToken(): gets an OAuth token for FCM
   * and stores it in fcm_auth_token (token, expires_in). Kept while the PHP
   * app still reads that table.
   */
  async refreshAuthToken(): Promise<void> {
    const path = this.config.firebase.serviceAccountPath;
    if (!path) return;
    const { cert } = await import('firebase-admin/app');
    const credential = cert(JSON.parse(readFileSync(path, 'utf8')));
    const token = await credential.getAccessToken();
    const model = this.models.of(FcmTokenModel);
    const record = await model.first();
    const data = { token: token.access_token, expires_in: time() + 3600 };
    if (record) await model.update(record.id, data);
    else await model.insert(data);
  }

  /** The stored FCM OAuth token ('' when there is none): BaseController::getAuthToken(). */
  async storedAuthToken(): Promise<string> {
    const record = await this.models.of(FcmTokenModel).first();
    return record?.token ?? '';
  }

  private async firebase(): Promise<App | null> {
    if (this.app !== undefined) return this.app;
    const path = this.config.firebase.serviceAccountPath;
    if (!path) {
      this.logger.warn('FIREBASE_SERVICE_ACCOUNT is not set; push notifications are off');
      this.app = null;
      return null;
    }
    const { cert, getApps, initializeApp } = await import('firebase-admin/app');
    const existing = getApps().find((a) => a.name === 'notifications');
    this.app = existing ?? initializeApp({ credential: cert(JSON.parse(readFileSync(path, 'utf8'))) }, 'notifications');
    return this.app;
  }
}

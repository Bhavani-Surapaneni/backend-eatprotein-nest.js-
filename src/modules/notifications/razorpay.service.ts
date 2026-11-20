import { Injectable } from '@nestjs/common';
import Razorpay from 'razorpay';
import { AppConfig } from '../../config/app-config';

/**
 * The Razorpay API client (replaces the bundled PHP SDK in
 * Libraries/razorpay). Keys come from RAZORPAY_KEY_ID / RAZORPAY_KEY_SECRET
 * (or the CodeIgniter names razorpay.keyId / razorpay.keySecret).
 */
@Injectable()
export class RazorpayService {
  private client: Razorpay | null = null;

  constructor(private readonly config: AppConfig) {}

  /** The SDK client; throws when the keys are not configured. */
  api(keyId = this.config.razorpay.keyId, keySecret = this.config.razorpay.keySecret): Razorpay {
    if (!keyId || !keySecret) throw new Error('Razorpay keys are not configured');
    if (!this.client) this.client = new Razorpay({ key_id: keyId, key_secret: keySecret });
    return this.client;
  }

  /**
   * Order::capturePayment(): captures an authorized payment for `amount`
   * rupees (sent in paise as PHP did: amount × 100, printed with PHP's 14-digit precision).
   */
  async capture(paymentId: string, amountPaise: number): Promise<unknown> {
    return this.api().payments.capture(paymentId, amountPaise, 'INR');
  }
}

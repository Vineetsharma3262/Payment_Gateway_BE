import { Injectable } from '@nestjs/common';
import type {
  MerchantWebhookSubscription,
  MerchantWebhookSubscriptionRegistry,
} from '../application/merchant-webhook-subscription.port';

/**
 * Demo-grade registry: reads subscriptions from environment variables.
 *
 *   MERCHANT_WEBHOOK_<merchantId>_TEST_URL=https://merchant.example/webhooks
 *   MERCHANT_WEBHOOK_<merchantId>_TEST_SECRET=whsec_...
 *   MERCHANT_WEBHOOK_<merchantId>_LIVE_URL=...
 *   MERCHANT_WEBHOOK_<merchantId>_LIVE_SECRET=...
 *
 * Phase 4 replaces this with a Prisma reader against `webhook_endpoints`
 * that decrypts the application-encrypted secret. The port shape is
 * unchanged, so callers do not need to be touched.
 *
 * Merchant ids may contain characters that are not valid in env var names
 * (`_` is allowed, letters and digits are allowed; others are coerced).
 */
@Injectable()
export class EnvMerchantWebhookRegistry implements MerchantWebhookSubscriptionRegistry {
  constructor(private readonly env: Record<string, string | undefined> = process.env) {}

  async findFor(
    merchantId: string,
    mode: 'test' | 'live',
  ): Promise<MerchantWebhookSubscription | null> {
    const key = merchantId.replace(/[^A-Za-z0-9_]/g, '_').toUpperCase();
    const prefix = `MERCHANT_WEBHOOK_${key}_${mode.toUpperCase()}`;
    const url = this.env[`${prefix}_URL`];
    const signingSecret = this.env[`${prefix}_SECRET`];
    if (!url || !signingSecret) return Promise.resolve(null);
    return Promise.resolve({ url, signingSecret });
  }
}

/**
 * Where to deliver a merchant-destined event, and the secret that signs the
 * body. One subscription per (merchantId, mode).
 *
 * This port is deliberately narrow so the Phase 4 Prisma implementation (reads
 * from `webhook_endpoints` and decrypts the application-encrypted secret) can
 * replace the current env-backed adapter without touching callers.
 */
export interface MerchantWebhookSubscription {
  url: string;
  signingSecret: string;
}

export interface MerchantWebhookSubscriptionRegistry {
  findFor(merchantId: string, mode: 'test' | 'live'): Promise<MerchantWebhookSubscription | null>;
}

export const MERCHANT_WEBHOOK_SUBSCRIPTION_REGISTRY = Symbol(
  'MerchantWebhookSubscriptionRegistry',
);

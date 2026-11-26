import type { Clock } from '../../../shared/application/clock.port';
import type { IdGenerator } from '../../../shared/application/id-generator.port';
import type { AppliedOrderSummary } from '../../orders/public-api';
import { signPayload } from '../domain/webhook-signature';
import type {
  MerchantWebhookSubscriptionRegistry,
} from './merchant-webhook-subscription.port';
import type {
  WebhookDeliveryResult,
  WebhookTransport,
} from './webhook-delivery.port';

export type DispatchOrderPaidOutcome =
  | { kind: 'no_subscription' }
  | { kind: 'delivered'; deliveryId: string; status: number }
  | { kind: 'rejected'; deliveryId: string; status: number; body: string }
  | { kind: 'transport_failed'; deliveryId: string; error: string };

/**
 * Builds the public `order.paid` payload, signs it with the merchant's webhook
 * secret, and fires one best-effort POST via the configured transport. Does
 * NOT retry: a retry worker (Phase 4) re-reads unacknowledged deliveries from
 * `webhook_deliveries` and retries them.
 *
 * Public event type is `order.paid` (see event-catalog): provider identifiers
 * never cross this boundary, so the merchant sees Nimbus ids only.
 */
export const DISPATCH_ORDER_PAID_WEBHOOK_USE_CASE = Symbol('DispatchOrderPaidWebhookUseCase');

export class DispatchOrderPaidWebhookUseCase {
  constructor(
    private readonly registry: MerchantWebhookSubscriptionRegistry,
    private readonly transport: WebhookTransport,
    private readonly clock: Clock,
    private readonly ids: IdGenerator,
  ) {}

  async dispatch(input: { order: AppliedOrderSummary }): Promise<DispatchOrderPaidOutcome> {
    const subscription = await this.registry.findFor(input.order.merchantId, input.order.mode);
    if (!subscription) return { kind: 'no_subscription' };

    const deliveryId = this.ids.next('whd');
    const now = this.clock.now();
    const payload = this.buildPayload(input.order, deliveryId, now);
    const rawBody = JSON.stringify(payload);
    const signature = signPayload(rawBody, [subscription.signingSecret], Math.floor(now.getTime() / 1000));

    const result: WebhookDeliveryResult = await this.transport.send({
      url: subscription.url,
      headers: {
        'Content-Type': 'application/json',
        'PayCo-Signature': signature,
        'Nimbus-Event': 'order.paid',
        'Nimbus-Delivery': deliveryId,
      },
      rawBody,
    });

    switch (result.kind) {
      case 'delivered':
        return { kind: 'delivered', deliveryId, status: result.status };
      case 'rejected':
        return { kind: 'rejected', deliveryId, status: result.status, body: result.body };
      case 'transport_failed':
        return { kind: 'transport_failed', deliveryId, error: result.error };
    }
  }

  private buildPayload(order: AppliedOrderSummary, deliveryId: string, now: Date) {
    return {
      id: deliveryId,
      object: 'event' as const,
      type: 'order.paid' as const,
      livemode: order.mode === 'live',
      created: Math.floor(now.getTime() / 1000),
      data: {
        object: {
          id: order.id,
          object: 'order' as const,
          receipt: order.receipt,
          amount: order.amountMinor,
          currency: order.currency.toLowerCase(),
          status: 'paid' as const,
          payment_id: order.providerPaymentId,
          utr: order.utr,
          payment_mode: 'UPI' as const,
          updated_at: order.updatedAt.toISOString(),
        },
      },
    };
  }
}

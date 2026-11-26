import { DispatchOrderPaidWebhookUseCase } from '../../../modules/webhooks/application/dispatch-order-paid-webhook.use-case';
import type {
  MerchantWebhookSubscription,
  MerchantWebhookSubscriptionRegistry,
} from '../../../modules/webhooks/application/merchant-webhook-subscription.port';
import type {
  WebhookDeliveryAttempt,
  WebhookDeliveryResult,
  WebhookTransport,
} from '../../../modules/webhooks/application/webhook-delivery.port';
import { verifySignature } from '../../../modules/webhooks/domain/webhook-signature';
import type { AppliedOrderSummary } from '../../../modules/orders/public-api';
import { FixedClock, SequentialIdGenerator } from '../../support/fakes';

const now = new Date('2026-11-24T10:00:00Z');
const tSeconds = Math.floor(now.getTime() / 1000);

const order: AppliedOrderSummary = {
  id: 'ord_shop1',
  merchantId: 'mer_shop',
  mode: 'test',
  receipt: 'invoice_8842',
  amountMinor: 49900,
  currency: 'INR',
  providerPaymentId: 'PV_TXN_1',
  utr: '238412309812',
  updatedAt: now,
};

class InMemoryRegistry implements MerchantWebhookSubscriptionRegistry {
  constructor(private readonly subscriptions: Record<string, MerchantWebhookSubscription>) {}
  findFor(merchantId: string, mode: 'test' | 'live'): Promise<MerchantWebhookSubscription | null> {
    return Promise.resolve(this.subscriptions[`${merchantId}:${mode}`] ?? null);
  }
}

class RecordingTransport implements WebhookTransport {
  readonly sent: WebhookDeliveryAttempt[] = [];
  constructor(private readonly result: WebhookDeliveryResult) {}
  send(attempt: WebhookDeliveryAttempt): Promise<WebhookDeliveryResult> {
    this.sent.push(attempt);
    return Promise.resolve(this.result);
  }
}

function build(
  result: WebhookDeliveryResult,
  subscriptions: Record<string, MerchantWebhookSubscription> = {
    'mer_shop:test': { url: 'https://merchant.example/webhooks', signingSecret: 'whsec_test_1' },
  },
) {
  const registry = new InMemoryRegistry(subscriptions);
  const transport = new RecordingTransport(result);
  return {
    useCase: new DispatchOrderPaidWebhookUseCase(
      registry,
      transport,
      new FixedClock(now),
      new SequentialIdGenerator(),
    ),
    transport,
  };
}

describe('DispatchOrderPaidWebhookUseCase', () => {
  it('returns no_subscription when the merchant has no webhook registered', async () => {
    const { useCase, transport } = build({ kind: 'delivered', status: 200 }, {});
    const outcome = await useCase.dispatch({ order });
    expect(outcome).toEqual({ kind: 'no_subscription' });
    expect(transport.sent).toEqual([]);
  });

  it('signs the body with the merchant secret and POSTs to the registered URL', async () => {
    const { useCase, transport } = build({ kind: 'delivered', status: 200 });
    const outcome = await useCase.dispatch({ order });

    expect(outcome).toMatchObject({ kind: 'delivered', status: 200 });
    expect(transport.sent).toHaveLength(1);
    const sent = transport.sent[0];
    if (!sent) throw new Error('expected one send');
    expect(sent.url).toBe('https://merchant.example/webhooks');
    expect(sent.headers['Content-Type']).toBe('application/json');
    expect(sent.headers['Nimbus-Event']).toBe('order.paid');
    expect(sent.headers['Nimbus-Delivery']).toMatch(/^whd_/);
    const signatureHeader = sent.headers['PayCo-Signature'];
    if (!signatureHeader) throw new Error('expected PayCo-Signature header');
    expect(verifySignature(signatureHeader, sent.rawBody, 'whsec_test_1', tSeconds)).toBe(true);

    const body = JSON.parse(sent.rawBody);
    expect(body).toMatchObject({
      type: 'order.paid',
      livemode: false,
      data: {
        object: {
          id: 'ord_shop1',
          object: 'order',
          receipt: 'invoice_8842',
          amount: 49900,
          currency: 'inr',
          status: 'paid',
          payment_id: 'PV_TXN_1',
          utr: '238412309812',
          payment_mode: 'UPI',
        },
      },
    });
  });

  it('propagates HTTP rejection outcomes', async () => {
    const { useCase } = build({ kind: 'rejected', status: 500, body: 'oops' });
    const outcome = await useCase.dispatch({ order });
    expect(outcome).toMatchObject({ kind: 'rejected', status: 500, body: 'oops' });
  });

  it('propagates transport failures', async () => {
    const { useCase } = build({ kind: 'transport_failed', error: 'TimeoutError: aborted' });
    const outcome = await useCase.dispatch({ order });
    expect(outcome).toMatchObject({ kind: 'transport_failed', error: 'TimeoutError: aborted' });
  });
});

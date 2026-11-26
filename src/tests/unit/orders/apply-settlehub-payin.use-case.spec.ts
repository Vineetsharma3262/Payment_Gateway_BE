import { ApplySettleHubPayinOutcomeUseCase } from '../../../modules/orders/application/use-cases/apply-settlehub-payin.use-case';
import { Order } from '../../../modules/orders/domain/entities/order';
import { ProviderOrderRef } from '../../../modules/orders/domain/value-objects/provider-order-ref';
import { Money } from '../../../shared/domain/money';
import type { VerifiedProviderEvent } from '../../../integrations/payment-providers/domain-ports/payment-provider.port';
import {
  FixedClock,
  InMemoryOrderRepository,
  PassThroughUnitOfWork,
  RecordingEventPublisher,
} from '../../support/fakes';

const now = new Date('2026-11-24T10:00:00Z');
const laterClock = new FixedClock(new Date('2026-11-24T10:05:00Z'));

async function seedAwaitingPayment(
  repo: InMemoryOrderRepository,
  providerOrderId: string,
): Promise<Order> {
  const order = Order.create({
    id: 'ord_shop1',
    merchantId: 'mer_shop',
    mode: 'test',
    amount: Money.of(100, 'USD'),
    now,
  });
  order.attachProviderOrder(ProviderOrderRef.of('settlehub', providerOrderId), now);
  await repo.insert(order);
  await repo.save(order);
  return order;
}

function callback(
  status: 'success' | 'failed' | 'pending',
  providerOrderId = 'PV261124ABCDEFGH',
): VerifiedProviderEvent {
  return {
    provider: 'settlehub',
    providerEventId: providerOrderId,
    type: status === 'success' ? 'payment.captured' : status === 'failed' ? 'payment.failed' : 'unknown',
    providerType: 'payin.update',
    accountId: null,
    occurredAt: new Date(),
    payload: {
      event: 'payin.update',
      data: {
        status,
        transaction: {
          amount: '1.00',
          order_id: 'ord_shop1',
          transaction_id: providerOrderId,
          utr: status === 'success' ? '238412309812' : null,
          payment_mode: 'UPI',
          status,
          message: null,
          hash: 'stub',
        },
      },
    },
  };
}

function build(): {
  useCase: ApplySettleHubPayinOutcomeUseCase;
  orders: InMemoryOrderRepository;
  events: RecordingEventPublisher;
} {
  const orders = new InMemoryOrderRepository();
  const events = new RecordingEventPublisher();
  const useCase = new ApplySettleHubPayinOutcomeUseCase({
    unitOfWork: new PassThroughUnitOfWork(),
    orders,
    events,
    clock: laterClock,
  });
  return { useCase, orders, events };
}

describe('ApplySettleHubPayinOutcomeUseCase', () => {
  it('marks the order paid on success', async () => {
    const { useCase, orders, events } = build();
    await seedAwaitingPayment(orders, 'PV_TXN_1');

    const outcome = await useCase.apply({ mode: 'test', event: callback('success', 'PV_TXN_1') });

    expect(outcome.kind).toBe('applied');
    if (outcome.kind === 'applied') {
      expect(outcome.order.id).toBe('ord_shop1');
      expect(outcome.order.merchantId).toBe('mer_shop');
      expect(outcome.order.providerPaymentId).toBe('PV_TXN_1');
      expect(outcome.order.utr).toBe('238412309812');
      expect(outcome.order.amountMinor).toBe(100);
    }
    const stored = await orders.findByProviderOrder('settlehub', 'PV_TXN_1');
    expect(stored?.status).toBe('paid');
    expect(events.types()).toContain('order.paid');
  });

  it('is idempotent — repeat success for the same order is a no-op', async () => {
    const { useCase, orders, events } = build();
    await seedAwaitingPayment(orders, 'PV_TXN_2');

    await useCase.apply({ mode: 'test', event: callback('success', 'PV_TXN_2') });
    const second = await useCase.apply({ mode: 'test', event: callback('success', 'PV_TXN_2') });

    expect(second).toEqual({ kind: 'already_applied', orderId: 'ord_shop1' });
    // Only one paid event — the duplicate did not fan a second domain event.
    expect(events.types().filter((t) => t === 'order.paid').length).toBe(1);
  });

  it('keeps the order in awaiting_payment on failed (customer can retry)', async () => {
    const { useCase, orders, events } = build();
    await seedAwaitingPayment(orders, 'PV_TXN_3');

    const outcome = await useCase.apply({ mode: 'test', event: callback('failed', 'PV_TXN_3') });

    expect(outcome).toEqual({
      kind: 'noop',
      orderId: 'ord_shop1',
      reason: 'awaiting_retry',
    });
    const stored = await orders.findByProviderOrder('settlehub', 'PV_TXN_3');
    expect(stored?.status).toBe('awaiting_payment');
    expect(events.types()).not.toContain('order.paid');
  });

  it('ignores non-terminal statuses', async () => {
    const { useCase, orders } = build();
    await seedAwaitingPayment(orders, 'PV_TXN_4');

    const outcome = await useCase.apply({ mode: 'test', event: callback('pending', 'PV_TXN_4') });

    expect(outcome).toEqual({ kind: 'ignored', reason: 'non_terminal_status:pending' });
  });

  it('ignores callbacks for unknown orders', async () => {
    const { useCase } = build();
    const outcome = await useCase.apply({ mode: 'test', event: callback('success', 'PV_UNKNOWN') });
    expect(outcome).toEqual({ kind: 'ignored', reason: 'order_not_found' });
  });
});

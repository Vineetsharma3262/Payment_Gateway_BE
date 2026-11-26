import type { VerifiedProviderEvent } from '../../../../integrations/payment-providers/domain-ports/payment-provider.port';
import type { Clock } from '../../../../shared/application/clock.port';
import type { DomainEventPublisher } from '../../../../shared/application/domain-event-publisher.port';
import type { UnitOfWork } from '../../../../shared/application/unit-of-work.port';
import type { Order } from '../../domain/entities/order';
import type { OrderRepository } from '../../domain/repositories/order.repository';
import type {
  AppliedOrderSummary,
  SettleHubPayinApplier,
  SettleHubPayinOutcome,
} from '../../public-api';

export type ApplySettleHubPayinInput = {
  mode: 'test' | 'live';
  event: VerifiedProviderEvent;
};

/**
 * Applies a verified SettleHub `payin.update` to the owning order.
 *
 * SettleHub only confirms outcomes via this server-to-server callback. The
 * provider's `transaction_id` is set as `providerEventId` and is also the
 * order's `providerOrder.providerOrderId`, so the order is resolved by the
 * existing mapping table (no merchant context needed on the webhook path).
 *
 * `success` → `order.markPaid` (idempotent inside the aggregate). `failed`
 * leaves the order in `awaiting_payment` because PayCo's order lifecycle
 * reserves `failed` for order-creation rejections; a declined UPI attempt
 * can be retried by the customer. `pending` / `processing` are no-ops.
 *
 * The caller (`SettleHubWebhookController`) swallows thrown errors and still
 * replies 200 — SettleHub retries on 5xx so failures must be rare and
 * actionable; the retry schedule (1/2/5/10/30/60 min) gives us time to
 * recover from transient DB issues.
 */
export class ApplySettleHubPayinOutcomeUseCase implements SettleHubPayinApplier {
  constructor(
    private readonly deps: {
      unitOfWork: UnitOfWork;
      orders: OrderRepository;
      events: DomainEventPublisher;
      clock: Clock;
    },
  ) {}

  async apply(input: ApplySettleHubPayinInput): Promise<SettleHubPayinOutcome> {
    const payload = input.event.payload as
      | {
          data?: {
            transaction?: {
              status?: string;
              order_id?: string;
              transaction_id?: string;
              utr?: string | null;
              message?: string | null;
            };
          };
        }
      | undefined;
    const t = payload?.data?.transaction;
    if (!t?.status || !t.transaction_id) return { kind: 'ignored', reason: 'malformed_payload' };

    if (t.status !== 'success' && t.status !== 'failed') {
      return { kind: 'ignored', reason: `non_terminal_status:${t.status}` };
    }

    const order = await this.deps.orders.findByProviderOrder('settlehub', t.transaction_id);
    if (!order) return { kind: 'ignored', reason: 'order_not_found' };

    if (t.status === 'failed') {
      return { kind: 'noop', reason: 'awaiting_retry', orderId: order.id };
    }

    if (order.status === 'paid') {
      return { kind: 'already_applied', orderId: order.id };
    }

    const providerPaymentId = t.transaction_id;
    const utr = t.utr ?? null;
    return this.deps.unitOfWork.run(async () => {
      order.markPaid(this.deps.clock.now());
      await this.deps.orders.save(order);
      await this.deps.events.publish(order.pullEvents());
      return { kind: 'applied', order: summarise(order, providerPaymentId, utr) };
    });
  }
}

function summarise(
  order: Order,
  providerPaymentId: string,
  utr: string | null,
): AppliedOrderSummary {
  return {
    id: order.id,
    merchantId: order.merchantId,
    mode: order.mode,
    receipt: order.receipt,
    amountMinor: order.amount.amountMinor,
    currency: order.amount.currency,
    providerPaymentId,
    utr,
    updatedAt: order.updatedAt,
  };
}

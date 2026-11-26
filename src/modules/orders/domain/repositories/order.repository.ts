import type { Order } from '../entities/order';

/**
 * Merchant-facing reads MUST go through `findForMerchant`: it is deliberately
 * scoped so one merchant cannot read another's orders by guessing an id.
 * Internal flows (hosted checkout, webhook ingestion) use `findById` or
 * `findByProviderOrder` and are responsible for their own capability checks —
 * for hosted checkout the order id itself IS the capability (shared only in
 * the response to the merchant's authenticated POST /orders).
 */
export interface OrderRepository {
  findForMerchant(merchantId: string, orderId: string): Promise<Order | null>;
  findByProviderOrder(provider: string, providerOrderId: string): Promise<Order | null>;
  /** Internal, non-merchant-scoped read. Do not expose through merchant routes. */
  findById(orderId: string): Promise<Order | null>;
  insert(order: Order): Promise<void>;
  /** Optimistic concurrency: fails with ConcurrencyConflictError if the stored version changed. */
  save(order: Order): Promise<void>;
}

export const ORDER_REPOSITORY = Symbol('OrderRepository');

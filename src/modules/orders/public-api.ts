import type { VerifiedProviderEvent } from '../../integrations/payment-providers/domain-ports/payment-provider.port';

/** Published contract of the Orders context (framework-free). */
export interface OrderPaymentRecorder {
  /** Marks the order paid after a captured payment. Idempotent; joins the caller's unit of work. */
  markPaid(merchantId: string, orderId: string): Promise<void>;
}

export const ORDER_PAYMENT_RECORDER = Symbol('OrderPaymentRecorder');

/**
 * Summary of the order a terminal pay-in settled against, in the shape the
 * Webhooks context needs to build an outbound merchant notification. Kept
 * minimal: provider identifiers stay internal, nothing identifying the customer
 * crosses this boundary.
 */
export interface AppliedOrderSummary {
  id: string;
  merchantId: string;
  mode: 'test' | 'live';
  receipt: string | null;
  amountMinor: number;
  currency: string;
  providerPaymentId: string;
  utr: string | null;
  updatedAt: Date;
}

/** Outcome of applying a SettleHub `payin.update` to the owning order. */
export type SettleHubPayinOutcome =
  | { kind: 'applied'; order: AppliedOrderSummary }
  | { kind: 'already_applied'; orderId: string }
  | { kind: 'noop'; orderId: string; reason: string }
  | { kind: 'ignored'; reason: string };

export interface SettleHubPayinApplier {
  apply(input: {
    mode: 'test' | 'live';
    event: VerifiedProviderEvent;
  }): Promise<SettleHubPayinOutcome>;
}

export const SETTLEHUB_PAYIN_APPLIER = Symbol('SettleHubPayinApplier');

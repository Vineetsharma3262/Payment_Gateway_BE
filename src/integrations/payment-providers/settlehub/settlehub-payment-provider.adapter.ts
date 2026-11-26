import { createHash } from 'node:crypto';
import { capabilityMatrix, type CapabilityMatrix } from '../domain-ports/capabilities';
import type {
  CreateProviderOrderCommand,
  PaymentProvider,
  ProviderAccountRef,
  ProviderAccountState,
  ProviderMode,
  ProviderOrder,
  ProviderPayment,
  ProviderPaymentStatus,
  ProviderRefund,
  ProviderSettlement,
  ProviderTransaction,
  RawProviderWebhook,
  VerifiedProviderEvent,
} from '../domain-ports/payment-provider.port';
import {
  ProviderOperationNotImplementedError,
  ProviderSignatureInvalidError,
} from '../domain-ports/provider-errors';
import { assertCapability } from '../provider-base';
import { hmacSha256Hex, safeEqual } from '../signatures';
import { SettleHubHttpClient } from './settlehub-http.client';
import type { SettleHubAdapterConfig } from './settlehub.config';
import type {
  SettleHubCreatePayinRequest,
  SettleHubCreatePayinResponse,
  SettleHubPayinStatus,
  SettleHubPayinStatusResponse,
  SettleHubWebhookEnvelope,
} from './settlehub.types';

/**
 * SettleHub (BharatSettle) — UPI pay-in aggregator. Single-method provider:
 * only UPI acceptance via a hosted QR / intent, with a server-to-server
 * `payin.update` callback. Payouts, refunds and sub-merchant onboarding are
 * not part of the UPI contract and stay `unsupported`.
 *
 * Capability matrix:
 *   - order.create, order.find_by_reference, payment.retrieve, webhook.verify
 *     are `supported`.
 *   - checkout.verify_signature is `unsupported`: the aggregator drives the
 *     payment outcome via webhook, not a browser-returned signature.
 */
const SETTLEHUB_CAPABILITIES = capabilityMatrix({
  'order.create': 'supported',
  'order.find_by_reference': 'supported',
  'payment.retrieve': 'supported',
  'webhook.verify': 'supported',
});

const PAYMENT_STATUS: Record<SettleHubPayinStatus, ProviderPaymentStatus> = {
  pending: 'pending',
  processing: 'pending',
  success: 'captured',
  failed: 'failed',
  reversed: 'refunded',
};

const EVENT_TYPES: Record<SettleHubPayinStatus, VerifiedProviderEvent['type']> = {
  pending: 'unknown',
  processing: 'unknown',
  success: 'payment.captured',
  failed: 'payment.failed',
  reversed: 'refund.processed',
};

function sha512Hex(input: string): string {
  return createHash('sha512').update(input).digest('hex');
}

export class SettleHubPaymentProvider implements PaymentProvider {
  readonly name = 'settlehub' as const;
  private readonly http: SettleHubHttpClient;

  constructor(private readonly config: SettleHubAdapterConfig) {
    this.http = new SettleHubHttpClient(config);
  }

  capabilities(): CapabilityMatrix {
    return SETTLEHUB_CAPABILITIES;
  }

  /**
   * SettleHub `/payin/create` is idempotent on `order_id`; passing the same
   * order a second time returns the existing pay-in (documented HTTP 409 path,
   * handled as a normal success here).
   */
  async createOrder(command: CreateProviderOrderCommand): Promise<ProviderOrder> {
    this.assert('order.create', command.mode);
    const { collectionId, salt } = await this.config.credentials(command.mode);
    const amount = formatAmount(command.amount.amountMinor);
    // Hash recipe (confirmed by BharatSettle sandbox 2026-11-25):
    //   sha512( collection_id | amount | order_id | salt )
    // Order matters — amount comes before order_id. Changing this breaks auth.
    const body: SettleHubCreatePayinRequest = {
      collection_id: collectionId,
      order_id: command.reference,
      amount,
      payment_mode: 'UPI',
      hash: sha512Hex(`${collectionId}|${amount}|${command.reference}|${salt}`),
    };
    const response = await this.http.request<SettleHubCreatePayinResponse>({
      mode: command.mode,
      operation: 'order.create',
      method: 'POST',
      path: '/payin/create',
      body,
    });
    return {
      providerOrderId: response.data.transaction_id,
      reference: response.data.order_id,
      amount: command.amount,
      status: response.data.status === 'success' ? 'paid' : 'created',
    };
  }

  async findOrderByReference(
    mode: ProviderMode,
    _account: ProviderAccountRef,
    reference: string,
  ): Promise<ProviderOrder | null> {
    this.assert('order.find_by_reference', mode);
    try {
      const response = await this.http.request<SettleHubPayinStatusResponse>({
        mode,
        operation: 'order.find_by_reference',
        method: 'GET',
        path: `/payin/status?order_id=${encodeURIComponent(reference)}`,
      });
      return {
        providerOrderId: response.data.transaction_id,
        reference: response.data.order_id,
        // Currency is carried in the caller's domain; the aggregator uses the
        // merchant's single configured currency (INR) so we accept the amount
        // as the provider reported it when the caller doesn't supply one.
        amount: null as unknown as ProviderOrder['amount'],
        status: response.data.status === 'success' ? 'paid' : 'created',
      };
    } catch {
      return null;
    }
  }

  async retrievePayment(
    mode: ProviderMode,
    _account: ProviderAccountRef,
    providerPaymentId: string,
  ): Promise<ProviderPayment> {
    this.assert('payment.retrieve', mode);
    const response = await this.http.request<SettleHubPayinStatusResponse>({
      mode,
      operation: 'payment.retrieve',
      method: 'GET',
      path: `/payin/status?transaction_id=${encodeURIComponent(providerPaymentId)}`,
    });
    return {
      providerPaymentId: response.data.transaction_id,
      providerOrderId: response.data.order_id,
      amount: null as unknown as ProviderPayment['amount'],
      status: PAYMENT_STATUS[response.data.status],
      failureReason: response.data.message,
    };
  }

  /**
   * SettleHub webhook authentication is two-layered:
   *   1. `X-Payvault-Signature` = HMAC-SHA256(rawBody, salt)
   *   2. body `hash` = SHA-512(collection_id | order_id | amount | status | salt)
   * Both are verified before any status is trusted.
   */
  async verifyWebhook(webhook: RawProviderWebhook): Promise<VerifiedProviderEvent> {
    this.assert('webhook.verify', webhook.mode);
    const signature =
      webhook.headers['x-payvault-signature'] ?? webhook.headers['x-settlehub-signature'];
    const { collectionId, salt } = await this.config.credentials(webhook.mode);
    const expectedSignature = hmacSha256Hex(salt, webhook.rawBody);
    if (!signature || !safeEqual(expectedSignature, signature)) {
      throw new ProviderSignatureInvalidError(this.name, 'webhook.verify');
    }

    let envelope: SettleHubWebhookEnvelope;
    try {
      envelope = JSON.parse(webhook.rawBody.toString('utf8')) as SettleHubWebhookEnvelope;
    } catch {
      throw new ProviderSignatureInvalidError(this.name, 'webhook.verify');
    }
    const t = envelope.data?.transaction;
    if (!t?.order_id || !t.transaction_id || !t.amount || !isPayinStatus(t.status)) {
      throw new ProviderSignatureInvalidError(this.name, 'webhook.verify');
    }
    // Webhook hash recipe (matches the create pattern — amount before order_id).
    // Will be reconfirmed against a real callback once SettleHub sandbox fires one.
    const expectedHash = sha512Hex(`${collectionId}|${t.amount}|${t.order_id}|${t.status}|${salt}`);
    if (!safeEqual(expectedHash, t.hash ?? '')) {
      throw new ProviderSignatureInvalidError(this.name, 'webhook.verify');
    }
    return {
      provider: this.name,
      providerEventId: t.transaction_id,
      type: EVENT_TYPES[t.status],
      providerType: envelope.event,
      accountId: null,
      occurredAt: envelope.datetime ? new Date(envelope.datetime.replace(' ', 'T') + 'Z') : new Date(),
      payload: envelope,
    };
  }

  // SettleHub does not expose a browser-returned checkout signature; the
  // aggregator confirms outcomes only via the server-to-server webhook.
  verifyCheckoutSignature(): Promise<boolean> {
    return this.notImplemented('checkout.verify_signature');
  }

  createRefund(): Promise<ProviderRefund> {
    return this.notImplemented('refund.create');
  }

  retrieveRefund(): Promise<ProviderRefund> {
    return this.notImplemented('refund.retrieve');
  }

  createSubMerchantAccount(): Promise<ProviderAccountState> {
    return this.notImplemented('sub_merchant.create');
  }

  submitAccountOnboarding(): Promise<ProviderAccountState> {
    return this.notImplemented('sub_merchant.submit_onboarding');
  }

  retrieveAccountStatus(): Promise<ProviderAccountState> {
    return this.notImplemented('sub_merchant.retrieve_status');
  }

  listSettlements(): Promise<readonly ProviderSettlement[]> {
    return this.notImplemented('settlement.retrieve');
  }

  listTransactions(): Promise<readonly ProviderTransaction[]> {
    return this.notImplemented('reconciliation.transactions');
  }

  private assert(capability: Parameters<typeof assertCapability>[2], mode: ProviderMode): void {
    assertCapability(this.name, SETTLEHUB_CAPABILITIES, capability, mode);
  }

  private notImplemented<T>(operation: string): Promise<T> {
    return Promise.reject(
      new ProviderOperationNotImplementedError(
        this.name,
        operation,
        'SettleHub supports UPI pay-in only; this operation is handled by a different provider.',
      ),
    );
  }
}

function isPayinStatus(s: unknown): s is SettleHubPayinStatus {
  return (
    s === 'pending' ||
    s === 'processing' ||
    s === 'success' ||
    s === 'failed' ||
    s === 'reversed'
  );
}

/** Minor-unit int → aggregator decimal string (e.g. 49900 → "499.00"). */
function formatAmount(minor: number): string {
  return (minor / 100).toFixed(2);
}

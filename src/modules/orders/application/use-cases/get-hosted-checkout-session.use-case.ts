import { ResourceNotFoundError } from '../../../../shared/application/application-error';
import type { MerchantBrandingReader } from '../../../merchants/public-api';
import type { OrderRepository } from '../../domain/repositories/order.repository';

export interface HostedCheckoutPayin {
  paymentId: string;
  status: 'pending' | 'processing' | 'success' | 'failed' | 'reversed';
  utr: string | null;
}

export interface HostedCheckoutSessionDto {
  sessionId: string;
  orderId: string;
  mode: 'test' | 'live';
  status: 'created' | 'awaiting_payment' | 'paid' | 'failed' | 'expired';
  amount: number;
  currency: string;
  receipt: string | null;
  returnUrl: string | null;
  merchant: {
    id: string;
    displayName: string;
    brandColor: string | null;
    logoUrl: string | null;
    supportEmail: string | null;
  };
  methods: readonly string[];
  provider: { name: string };
  payin: HostedCheckoutPayin | null;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * Serves the hosted checkout page read model. Session id == order id — the
 * capability token is the id itself, handed only to the merchant in the
 * response to their authenticated POST /orders call. This endpoint returns
 * only fields that are safe to show without authentication; contact and KYC
 * data never appear here.
 */
export class GetHostedCheckoutSessionUseCase {
  constructor(
    private readonly deps: {
      orders: OrderRepository;
      branding: MerchantBrandingReader;
    },
  ) {}

  async execute(input: { orderId: string }): Promise<HostedCheckoutSessionDto> {
    const order = await this.deps.orders.findById(input.orderId);
    if (!order) throw new ResourceNotFoundError('order', input.orderId);

    const branding = await this.deps.branding.getBranding(order.merchantId);
    if (!branding) throw new ResourceNotFoundError('merchant', order.merchantId);

    const providerRef = order.providerOrder;
    const providerName = providerRef?.provider ?? 'none';
    return {
      sessionId: order.id,
      orderId: order.id,
      mode: order.mode,
      status: order.status,
      amount: order.amount.amountMinor,
      currency: order.amount.currency,
      receipt: order.receipt,
      returnUrl: order.returnUrl,
      merchant: {
        id: branding.merchantId,
        displayName: branding.displayName,
        brandColor: branding.brandColor,
        logoUrl: branding.logoUrl,
        supportEmail: branding.supportEmail,
      },
      methods: branding.paymentMethods,
      provider: { name: providerName },
      payin:
        providerRef && providerName === 'settlehub'
          ? {
              paymentId: providerRef.providerOrderId,
              status: derivePayinStatus(order.status),
              utr: null,
            }
          : null,
      createdAt: order.createdAt,
      updatedAt: order.updatedAt,
    };
  }
}

function derivePayinStatus(
  status: HostedCheckoutSessionDto['status'],
): HostedCheckoutPayin['status'] {
  switch (status) {
    case 'paid':
      return 'success';
    case 'failed':
    case 'expired':
      return 'failed';
    case 'awaiting_payment':
    case 'created':
      return 'pending';
  }
}

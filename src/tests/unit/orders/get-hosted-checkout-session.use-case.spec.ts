import { ResourceNotFoundError } from '../../../shared/application/application-error';
import { GetHostedCheckoutSessionUseCase } from '../../../modules/orders/application/use-cases/get-hosted-checkout-session.use-case';
import { Order } from '../../../modules/orders/domain/entities/order';
import { ProviderOrderRef } from '../../../modules/orders/domain/value-objects/provider-order-ref';
import type {
  MerchantBranding,
  MerchantBrandingReader,
} from '../../../modules/merchants/public-api';
import { Money } from '../../../shared/domain/money';
import { InMemoryOrderRepository } from '../../support/fakes';

const now = new Date('2026-11-25T10:00:00Z');

class StubBrandingReader implements MerchantBrandingReader {
  constructor(private readonly branding: MerchantBranding | null) {}
  getBranding(): Promise<MerchantBranding | null> {
    return Promise.resolve(this.branding);
  }
}

const branding: MerchantBranding = {
  merchantId: 'mer_shop',
  displayName: 'Example Coffee',
  brandColor: '#3b82f6',
  logoUrl: null,
  supportEmail: null,
  paymentMethods: ['upi'],
};

async function seed(repo: InMemoryOrderRepository, withProvider: boolean) {
  const order = Order.create({
    id: 'ord_abc',
    merchantId: 'mer_shop',
    mode: 'test',
    amount: Money.of(49900, 'USD'),
    receipt: 'invoice_1',
    now,
  });
  await repo.insert(order);
  if (withProvider) {
    order.attachProviderOrder(ProviderOrderRef.of('settlehub', 'PV_TXN_1'), now);
    await repo.save(order);
  }
  return order;
}

describe('GetHostedCheckoutSessionUseCase', () => {
  it('returns the session for the merchant with payin when settlehub-backed', async () => {
    const orders = new InMemoryOrderRepository();
    await seed(orders, true);
    const dto = await new GetHostedCheckoutSessionUseCase({
      orders,
      branding: new StubBrandingReader(branding),
    }).execute({ orderId: 'ord_abc' });

    expect(dto.sessionId).toBe('ord_abc');
    expect(dto.merchant.displayName).toBe('Example Coffee');
    expect(dto.methods).toEqual(['upi']);
    expect(dto.provider.name).toBe('settlehub');
    expect(dto.payin).toEqual({
      paymentId: 'PV_TXN_1',
      status: 'pending',
      utr: null,
    });
  });

  it('omits payin when no provider is attached', async () => {
    const orders = new InMemoryOrderRepository();
    await seed(orders, false);
    const dto = await new GetHostedCheckoutSessionUseCase({
      orders,
      branding: new StubBrandingReader(branding),
    }).execute({ orderId: 'ord_abc' });

    expect(dto.provider.name).toBe('none');
    expect(dto.payin).toBeNull();
  });

  it('throws NotFound when the order does not exist', async () => {
    const orders = new InMemoryOrderRepository();
    await expect(
      new GetHostedCheckoutSessionUseCase({
        orders,
        branding: new StubBrandingReader(branding),
      }).execute({ orderId: 'ord_missing' }),
    ).rejects.toBeInstanceOf(ResourceNotFoundError);
  });

  it('throws NotFound when merchant branding has been purged', async () => {
    const orders = new InMemoryOrderRepository();
    await seed(orders, true);
    await expect(
      new GetHostedCheckoutSessionUseCase({
        orders,
        branding: new StubBrandingReader(null),
      }).execute({ orderId: 'ord_abc' }),
    ).rejects.toBeInstanceOf(ResourceNotFoundError);
  });
});

import { Module } from '@nestjs/common';
import {
  PAYMENT_PROVIDER_REGISTRY,
  type PaymentProviderRegistry,
} from '../../integrations/payment-providers/domain-ports/payment-provider.port';
import type { Clock } from '../../shared/application/clock.port';
import { CLOCK } from '../../shared/application/clock.port';
import { ID_GENERATOR, type IdGenerator } from '../../shared/application/id-generator.port';
import { OrdersModule } from '../orders/orders.module';
import {
  DISPATCH_ORDER_PAID_WEBHOOK_USE_CASE,
  DispatchOrderPaidWebhookUseCase,
} from './application/dispatch-order-paid-webhook.use-case';
import {
  MERCHANT_WEBHOOK_SUBSCRIPTION_REGISTRY,
  type MerchantWebhookSubscriptionRegistry,
} from './application/merchant-webhook-subscription.port';
import {
  VERIFY_SETTLEHUB_CALLBACK_USE_CASE,
  VerifySettleHubCallbackUseCase,
} from './application/verify-settlehub-callback.use-case';
import {
  WEBHOOK_TRANSPORT,
  type WebhookTransport,
} from './application/webhook-delivery.port';
import { EnvMerchantWebhookRegistry } from './infrastructure/env-merchant-webhook-registry';
import { FetchWebhookTransport } from './infrastructure/fetch-webhook-transport';
import { SettleHubWebhookController } from './presentation/settlehub-webhook.controller';
import {
  ProviderWebhooksController,
  WebhookEndpointsController,
} from './presentation/webhooks.controllers';

/**
 * Webhooks context. Implemented and unit-tested: public event catalogue,
 * PayCo signatures (with rotation), endpoint aggregate (SSRF guard), delivery
 * retry state (24h), inbound ProviderEvent and IngestProviderWebhookUseCase.
 * Persistence and wiring of ingestion (Phase 3) and delivery (Phase 4) remain.
 *
 * `SettleHubWebhookController` is a dedicated route for the UPI aggregator's
 * `payin.update` callback. On a verified terminal event the controller calls
 * the Orders context's `SETTLEHUB_PAYIN_APPLIER` to mark the order paid, then
 * the `DISPATCH_ORDER_PAID_WEBHOOK_USE_CASE` to deliver a signed `order.paid`
 * event to the merchant's registered webhook URL.
 *
 * Merchant subscriptions currently resolve from environment variables through
 * `EnvMerchantWebhookRegistry`; Phase 4 swaps it for a Prisma reader against
 * `webhook_endpoints` with the application-encrypted secret decrypted here.
 * Both adapters are constructed in factories: their constructors take a plain
 * env map and a timeout, which Nest cannot inject.
 */
@Module({
  imports: [OrdersModule],
  controllers: [
    WebhookEndpointsController,
    ProviderWebhooksController,
    SettleHubWebhookController,
  ],
  providers: [
    {
      provide: VERIFY_SETTLEHUB_CALLBACK_USE_CASE,
      inject: [PAYMENT_PROVIDER_REGISTRY],
      useFactory: (providers: PaymentProviderRegistry) =>
        new VerifySettleHubCallbackUseCase(providers),
    },
    {
      provide: MERCHANT_WEBHOOK_SUBSCRIPTION_REGISTRY,
      useFactory: () => new EnvMerchantWebhookRegistry(process.env),
    },
    {
      provide: WEBHOOK_TRANSPORT,
      useFactory: () => new FetchWebhookTransport(),
    },
    {
      provide: DISPATCH_ORDER_PAID_WEBHOOK_USE_CASE,
      inject: [MERCHANT_WEBHOOK_SUBSCRIPTION_REGISTRY, WEBHOOK_TRANSPORT, CLOCK, ID_GENERATOR],
      useFactory: (
        registry: MerchantWebhookSubscriptionRegistry,
        transport: WebhookTransport,
        clock: Clock,
        ids: IdGenerator,
      ) => new DispatchOrderPaidWebhookUseCase(registry, transport, clock, ids),
    },
  ],
})
export class WebhooksModule {}

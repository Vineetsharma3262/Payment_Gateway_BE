import {
  Controller,
  HttpCode,
  HttpStatus,
  Inject,
  Logger,
  Param,
  Post,
  Req,
  VERSION_NEUTRAL,
} from '@nestjs/common';
import type { RawBodyRequest } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import type { Request } from 'express';
import {
  SETTLEHUB_PAYIN_APPLIER,
  type SettleHubPayinApplier,
} from '../../orders/public-api';
import {
  DISPATCH_ORDER_PAID_WEBHOOK_USE_CASE,
  type DispatchOrderPaidWebhookUseCase,
} from '../application/dispatch-order-paid-webhook.use-case';
import {
  VERIFY_SETTLEHUB_CALLBACK_USE_CASE,
  type VerifySettleHubCallbackUseCase,
} from '../application/verify-settlehub-callback.use-case';

type ProviderMode = 'test' | 'live';

/**
 * Gateway → PayCo for the SettleHub (BharatSettle) UPI aggregator.
 *
 * Pipeline, all through use cases so this layer stays out of `integrations/`:
 *   1. Verify signature + body hash  (`VERIFY_SETTLEHUB_CALLBACK_USE_CASE`)
 *   2. Apply terminal outcome to the owning order (`SETTLEHUB_PAYIN_APPLIER`)
 *   3. On `applied`, deliver a signed `order.paid` to the merchant's webhook
 *      URL (`DISPATCH_ORDER_PAID_WEBHOOK_USE_CASE`) — best-effort; a retry
 *      worker (Phase 4) re-reads unacknowledged deliveries.
 *
 * Reply is always 200 within 10s so SettleHub's retry schedule doesn't fire
 * on tampered payloads (handled silently) or transient downstream hiccups.
 */
@ApiExcludeController()
@SkipThrottle()
@Controller({ path: 'webhooks/settlehub', version: VERSION_NEUTRAL })
export class SettleHubWebhookController {
  private readonly logger = new Logger(SettleHubWebhookController.name);

  constructor(
    @Inject(VERIFY_SETTLEHUB_CALLBACK_USE_CASE)
    private readonly verify: VerifySettleHubCallbackUseCase,
    @Inject(SETTLEHUB_PAYIN_APPLIER)
    private readonly apply: SettleHubPayinApplier,
    @Inject(DISPATCH_ORDER_PAID_WEBHOOK_USE_CASE)
    private readonly dispatch: DispatchOrderPaidWebhookUseCase,
  ) {}

  @Post('payin')
  @HttpCode(HttpStatus.OK)
  async receive(@Req() req: RawBodyRequest<Request>): Promise<{ ok: true }> {
    return this.ingest('test', req);
  }

  @Post('payin/:mode')
  @HttpCode(HttpStatus.OK)
  async receiveModeScoped(
    @Param('mode') mode: string,
    @Req() req: RawBodyRequest<Request>,
  ): Promise<{ ok: true }> {
    return this.ingest(mode === 'live' ? 'live' : 'test', req);
  }

  private async ingest(
    mode: ProviderMode,
    req: RawBodyRequest<Request>,
  ): Promise<{ ok: true }> {
    const verified = await this.verify.execute({
      mode,
      rawBody: req.rawBody ?? Buffer.alloc(0),
      headers: normaliseHeaders(req.headers),
    });
    if (verified.kind === 'invalid_signature') {
      this.logger.warn({ mode }, 'settlehub.payin rejected: invalid signature');
      return { ok: true };
    }

    let appliedOrderId: string | null = null;
    try {
      const outcome = await this.apply.apply({ mode, event: verified.event });
      this.logger.log(
        {
          providerEventId: verified.event.providerEventId,
          type: verified.event.providerType,
          outcome,
          mode,
        },
        'settlehub.payin applied',
      );
      if (outcome.kind === 'applied') {
        appliedOrderId = outcome.order.id;
        try {
          const delivery = await this.dispatch.dispatch({ order: outcome.order });
          this.logger.log({ delivery, orderId: outcome.order.id }, 'order.paid dispatched');
        } catch (error) {
          this.logger.error(
            { err: error, orderId: outcome.order.id },
            'order.paid dispatch failed',
          );
        }
      }
    } catch (error) {
      this.logger.error(
        { err: error, providerEventId: verified.event.providerEventId, mode, appliedOrderId },
        'settlehub.payin apply failed',
      );
    }
    return { ok: true };
  }
}

function normaliseHeaders(
  input: Record<string, string | string[] | undefined>,
): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(input)) {
    out[k.toLowerCase()] = Array.isArray(v) ? v[0] : v;
  }
  return out;
}

import type {
  PaymentProviderRegistry,
  ProviderMode,
  VerifiedProviderEvent,
} from '../../../integrations/payment-providers/domain-ports/payment-provider.port';
import { ProviderSignatureInvalidError } from '../../../integrations/payment-providers/domain-ports/provider-errors';

export interface VerifySettleHubCallbackInput {
  mode: ProviderMode;
  rawBody: Buffer;
  headers: Record<string, string | undefined>;
}

export type VerifySettleHubCallbackResult =
  | { kind: 'verified'; event: VerifiedProviderEvent }
  | { kind: 'invalid_signature' };

/**
 * Keeps the presentation layer out of `integrations/`: the controller hands
 * over the raw bytes and mode, and this use case asks the SettleHub adapter
 * to verify the aggregator's `X-Payvault-Signature` and body `hash`.
 *
 * Returns `invalid_signature` instead of throwing so the controller can
 * always reply 200 (SettleHub retries 4xx aggressively on tampered payloads
 * which would hide the real problem on their side).
 *
 * Phase 3 extends this: on `verified`, hand off to
 * `IngestProviderWebhookUseCase` so the event is persisted, deduped and
 * queued for the outbound delivery worker.
 */
export const VERIFY_SETTLEHUB_CALLBACK_USE_CASE = Symbol('VerifySettleHubCallbackUseCase');

export class VerifySettleHubCallbackUseCase {
  constructor(private readonly providers: PaymentProviderRegistry) {}

  async execute(input: VerifySettleHubCallbackInput): Promise<VerifySettleHubCallbackResult> {
    try {
      const event = await this.providers.get('settlehub').verifyWebhook({
        mode: input.mode,
        rawBody: input.rawBody,
        headers: input.headers,
      });
      return { kind: 'verified', event };
    } catch (error) {
      if (error instanceof ProviderSignatureInvalidError) return { kind: 'invalid_signature' };
      throw error;
    }
  }
}

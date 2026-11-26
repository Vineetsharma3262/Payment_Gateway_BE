import { Injectable } from '@nestjs/common';
import type {
  WebhookDeliveryAttempt,
  WebhookDeliveryResult,
  WebhookTransport,
} from '../application/webhook-delivery.port';

/**
 * fetch-based transport. The timeout is intentionally short so one slow merchant
 * endpoint can't block the request-path dispatcher; the retry worker handles
 * recovery when it lands.
 */
@Injectable()
export class FetchWebhookTransport implements WebhookTransport {
  constructor(private readonly timeoutMs: number = 8_000) {}

  async send(attempt: WebhookDeliveryAttempt): Promise<WebhookDeliveryResult> {
    let response: Response;
    try {
      response = await fetch(attempt.url, {
        method: 'POST',
        headers: attempt.headers,
        body: attempt.rawBody,
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (error) {
      const message =
        error instanceof Error ? `${error.name}: ${error.message.slice(0, 200)}` : 'transport error';
      return { kind: 'transport_failed', error: message };
    }
    if (response.ok) return { kind: 'delivered', status: response.status };
    let body = '';
    try {
      body = (await response.text()).slice(0, 500);
    } catch {
      body = '';
    }
    return { kind: 'rejected', status: response.status, body };
  }
}

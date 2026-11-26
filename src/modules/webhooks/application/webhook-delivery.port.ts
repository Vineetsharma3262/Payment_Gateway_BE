export interface WebhookDeliveryAttempt {
  url: string;
  headers: Readonly<Record<string, string>>;
  rawBody: string;
}

export type WebhookDeliveryResult =
  | { kind: 'delivered'; status: number }
  | { kind: 'rejected'; status: number; body: string }
  | { kind: 'transport_failed'; error: string };

/** Fires one best-effort HTTP POST. Retries are the caller's responsibility. */
export interface WebhookTransport {
  send(attempt: WebhookDeliveryAttempt): Promise<WebhookDeliveryResult>;
}

export const WEBHOOK_TRANSPORT = Symbol('WebhookTransport');

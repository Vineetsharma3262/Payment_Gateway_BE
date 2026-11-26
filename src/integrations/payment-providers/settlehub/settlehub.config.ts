import type { ProviderMode } from '../domain-ports/payment-provider.port';

/**
 * SettleHub (BharatSettle) UPI aggregator credentials.
 *
 * `collectionId` is the public API key sent as an Authorization value on every
 * request; `salt` is the secret used to sign outgoing requests and to verify
 * inbound `payin.update` webhooks. The salt must never leave the backend.
 */
export interface SettleHubCredentials {
  collectionId: string;
  salt: string;
}

export interface SettleHubAdapterConfig {
  baseUrl: string;
  timeoutMs: number;
  credentials: (mode: ProviderMode) => Promise<SettleHubCredentials>;
}

import {
  ProviderOutcomeUnknownError,
  ProviderRejectedError,
  ProviderUnavailableError,
} from '../domain-ports/provider-errors';
import type { ProviderMode } from '../domain-ports/payment-provider.port';
import type { SettleHubAdapterConfig } from './settlehub.config';

const PROVIDER = 'settlehub';
const NOT_SENT_CODES = new Set([
  'ECONNREFUSED',
  'ENOTFOUND',
  'EAI_AGAIN',
  'ECONNRESET_BEFORE_SEND',
]);

interface RequestOptions {
  mode: ProviderMode;
  operation: string;
  method: 'GET' | 'POST';
  path: string;
  body?: unknown;
}

/**
 * Minimal server-to-server client for the BharatSettle (SettleHub) UPI
 * aggregator. Maps transport outcomes to the shared provider error taxonomy
 * so callers can decide whether a retry is safe:
 *   - 4xx (except 429)         → rejected (definitive)
 *   - 429 / connection refused → unavailable (not processed)
 *   - timeout / 5xx            → outcome unknown (must reconcile)
 *
 * SettleHub expects `collection_id` as the API key; it is injected into the
 * JSON body by the adapter, not sent as a header.
 */
export class SettleHubHttpClient {
  constructor(private readonly config: SettleHubAdapterConfig) {}

  async request<T>(options: RequestOptions): Promise<T> {
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (options.body !== undefined) headers['Content-Type'] = 'application/json';

    // Concatenate explicitly: `new URL('/x', 'https://host/base/')` would
    // DROP `/base`. Base may end with or without a trailing slash; path
    // always starts with `/`.
    const base = this.config.baseUrl.replace(/\/+$/, '');
    const url = `${base}${options.path}`;
    let response: Response;
    try {
      response = await fetch(url, {
        method: options.method,
        headers,
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
        signal: AbortSignal.timeout(this.config.timeoutMs),
      });
    } catch (error) {
      const code = errorCode(error);
      if (code && NOT_SENT_CODES.has(code)) {
        throw new ProviderUnavailableError(PROVIDER, options.operation, code);
      }
      if (options.method === 'GET') {
        throw new ProviderUnavailableError(PROVIDER, options.operation, code);
      }
      throw new ProviderOutcomeUnknownError(PROVIDER, options.operation, code ?? 'network error');
    }

    if (response.ok) return (await response.json()) as T;

    const description = await safeErrorDescription(response);
    if (response.status === 429) {
      throw new ProviderUnavailableError(PROVIDER, options.operation, 'rate limited');
    }
    if (response.status >= 400 && response.status < 500) {
      throw new ProviderRejectedError(PROVIDER, options.operation, description);
    }
    if (options.method === 'GET') {
      throw new ProviderUnavailableError(PROVIDER, options.operation, `HTTP ${response.status}`);
    }
    throw new ProviderOutcomeUnknownError(PROVIDER, options.operation, `HTTP ${response.status}`);
  }
}

function errorCode(error: unknown): string | undefined {
  if (error instanceof Error && error.name === 'TimeoutError') return 'TIMEOUT';
  const cause = (error as { cause?: { code?: unknown } } | undefined)?.cause;
  return typeof cause?.code === 'string' ? cause.code : undefined;
}

async function safeErrorDescription(response: Response): Promise<string> {
  try {
    const body = (await response.json()) as { message?: unknown; error?: unknown };
    const description = body.message ?? body.error;
    return typeof description === 'string' ? description.slice(0, 200) : `HTTP ${response.status}`;
  } catch {
    return `HTTP ${response.status}`;
  }
}

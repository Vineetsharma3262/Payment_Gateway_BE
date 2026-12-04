import type { Clock } from '../../../shared/application/clock.port';

/**
 * Discount rate for one payment method. Basis points (195 = 1.95%). Fixed
 * fee is minor units per transaction (paise for INR).
 */
export interface MethodRate {
  method: string;
  percentBps: number;
  fixedFee: number;
}

export interface TransactionLimits {
  maxPerTxn: number;
  dailyAmount: number;
  monthlyAmount: number;
}

export interface AdminPricing {
  merchantId: string;
  rates: MethodRate[];
  gstBps: number;
  limits: TransactionLimits;
  updatedAt: string;
}

/**
 * Per-merchant pricing exposed to the admin dashboard. Phase 4 replaces the
 * in-memory default in infrastructure with a `merchant_pricing` table; the
 * port shape is stable so the controller does not need to change.
 */
export interface AdminMerchantPricingStore {
  get(merchantId: string): Promise<AdminPricing>;
  put(merchantId: string, patch: { rates: MethodRate[]; limits: TransactionLimits }): Promise<AdminPricing>;
  /** Returns every merchant's current pricing; used by the paginated list endpoint. */
  all(): Promise<readonly AdminPricing[]>;
}

export const ADMIN_MERCHANT_PRICING_STORE = Symbol('AdminMerchantPricingStore');

/** The seed every brand-new merchant starts on; matches the demo in the FE mocks. */
export const DEFAULT_PRICING: Pick<AdminPricing, 'rates' | 'gstBps' | 'limits'> = {
  rates: [
    { method: 'card', percentBps: 195, fixedFee: 0 },
    { method: 'upi', percentBps: 0, fixedFee: 0 },
    { method: 'netbanking', percentBps: 150, fixedFee: 0 },
    { method: 'wallet', percentBps: 180, fixedFee: 0 },
  ],
  gstBps: 1800,
  limits: {
    maxPerTxn: 1_00_000_00,
    dailyAmount: 10_00_000_00,
    monthlyAmount: 1_00_00_000_00,
  },
};

export function seedPricing(merchantId: string, now: Date): AdminPricing {
  return {
    merchantId,
    rates: DEFAULT_PRICING.rates.map((r) => ({ ...r })),
    gstBps: DEFAULT_PRICING.gstBps,
    limits: { ...DEFAULT_PRICING.limits },
    updatedAt: now.toISOString(),
  };
}

/** Framework-free implementation. Infrastructure wraps it when Nest injection is needed. */
export class DefaultAdminMerchantPricingStore implements AdminMerchantPricingStore {
  private readonly records = new Map<string, AdminPricing>();

  constructor(private readonly clock: Clock) {}

  get(merchantId: string): Promise<AdminPricing> {
    const existing = this.records.get(merchantId);
    if (existing) return Promise.resolve(existing);
    const seeded = seedPricing(merchantId, this.clock.now());
    this.records.set(merchantId, seeded);
    return Promise.resolve(seeded);
  }

  put(
    merchantId: string,
    patch: { rates: MethodRate[]; limits: TransactionLimits },
  ): Promise<AdminPricing> {
    const existing = this.records.get(merchantId) ?? seedPricing(merchantId, this.clock.now());
    const next: AdminPricing = {
      ...existing,
      rates: patch.rates.map((r) => ({ ...r })),
      limits: { ...patch.limits },
      updatedAt: this.clock.now().toISOString(),
    };
    this.records.set(merchantId, next);
    return Promise.resolve(next);
  }

  all(): Promise<readonly AdminPricing[]> {
    return Promise.resolve([...this.records.values()]);
  }
}

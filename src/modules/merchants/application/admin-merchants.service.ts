import { ConflictError } from '../../../shared/application/application-error';
import type {
  AdminUserProvisioning,
  AdminUserSummary,
} from '../../identity-access/public-api';
import type {
  OnboardingAdminReader,
  OnboardingAdminReviewer,
  OnboardingAdminView,
} from '../../merchant-onboarding/public-api';
import type { Page, PageRequest } from '../../../shared/application/pagination';
import type {
  AdminMerchantPricingStore,
  AdminPricing,
  MethodRate,
  TransactionLimits,
} from './admin-merchant-pricing';
import type { MerchantDto, MerchantUseCases } from './merchant.use-cases';

type Actor = { type: 'user' | 'system' | 'provider'; id: string };

/**
 * Dashboard shape of a merchant — what the merchants admin UI expects.
 * camelCase, with sensible defaults for fields the DB does not persist yet
 * (business type, MCC, settlement cycle, 30-day rollups). The real values
 * land as the onboarding flow and analytics pipelines populate them.
 */
export interface DashboardMerchant {
  id: string;
  name: string;
  legalName: string;
  businessType: 'private_limited' | 'public_limited' | 'llp' | 'partnership' | 'proprietorship';
  category: string;
  mcc: string;
  website: string;
  email: string;
  contact: string;
  status: MerchantDto['status'];
  kycStatus: 'draft' | 'submitted' | 'in_review' | 'approved' | 'needs_information' | 'rejected';
  riskLevel: 'low' | 'medium' | 'high';
  settlementCycle: 'T+1' | 'T+2' | 'T+3';
  gmv30d: number;
  txnCount30d: number;
  successRate: number;
  midIds: string[];
  createdAt: string;
}

export interface DashboardMerchantDetail extends DashboardMerchant {
  mids: readonly unknown[];
  volumeSeries: readonly { date: string; amount: number }[];
}

export interface DashboardOwner {
  id: string;
  name: string;
  email: string;
  role: 'owner';
  merchant: { id: string; name: string };
  status: 'invited' | 'active';
  mustChangePassword: boolean;
  lastLoginAt: string | null;
  createdAt: string;
}

export interface DashboardKycApplication {
  merchantId: string;
  merchantName: string;
  status: DashboardMerchant['kycStatus'];
  business: {
    legalName: string;
    businessType: DashboardMerchant['businessType'];
    category: string;
    website: string;
    pan: string;
    gstin: string;
    address: string;
  } | null;
  signatory: { name: string; pan: string; email: string; phone: string } | null;
  bankAccount: { holderName: string; accountNumberMasked: string; ifsc: string } | null;
  documents: readonly { type: string; fileName: string; sizeBytes: number; uploadedAt: string }[];
  submittedAt: string | null;
  reviewedAt: string | null;
  rejectionReason: string | null;
  updatedAt: string;
}

export interface DashboardPricing {
  merchantId: string;
  merchantName: string;
  rates: MethodRate[];
  gstBps: number;
  limits: TransactionLimits;
  updatedAt: string;
}

/**
 * Admin-facing merchants service for the dashboard. Centralises the dashboard
 * shape mapping so every route (list, get, options, create, kyc, pricing)
 * returns the same camelCase contract the merchants admin UI expects.
 */
export class AdminMerchantsService {
  constructor(
    private readonly deps: {
      merchants: MerchantUseCases;
      admins: AdminUserProvisioning;
      kycReader: OnboardingAdminReader;
      kycReviewer: OnboardingAdminReviewer;
      pricing: AdminMerchantPricingStore;
    },
  ) {}

  async list(
    filter: { status?: MerchantDto['status'] },
    page: PageRequest,
  ): Promise<Page<DashboardMerchant>> {
    const result = await this.deps.merchants.list(filter, page);
    return {
      ...result,
      items: result.items.map((m) => toDashboardMerchant(m)),
    };
  }

  async options(): Promise<{ id: string; name: string }[]> {
    const result = await this.deps.merchants.list({}, { limit: 200, startingAfter: undefined });
    return result.items.map((m) => ({ id: m.id, name: m.displayName }));
  }

  async get(merchantId: string): Promise<DashboardMerchantDetail> {
    const merchant = await this.deps.merchants.get(merchantId);
    const kyc = await this.deps.kycReader.getByMerchantId(merchantId);
    return {
      ...toDashboardMerchant(merchant, kyc),
      mids: [],
      volumeSeries: [],
    };
  }

  async create(input: {
    name: string;
    legalName: string;
    category: string;
    owner: { name: string; email: string };
    password: string;
    sendLoginEmail: boolean;
    actor: { userId: string };
  }): Promise<{ merchant: DashboardMerchant; owner: DashboardOwner }> {
    const actorEmail = (await this.deps.admins.emailOf(input.actor.userId)) ?? 'A Nimbus admin';
    // Pre-check the owner email BEFORE creating the merchant row so an email
    // conflict does not leave an orphan merchant behind (the merchant insert
    // and user insert cross module boundaries and cannot share a single
    // transaction without a Nest-wide unit of work).
    if (!(await this.deps.admins.emailAvailable(input.owner.email))) {
      throw new ConflictError('An account with this email already exists.');
    }
    const { merchantId } = await this.deps.merchants.register({
      legalName: input.legalName,
      displayName: input.name,
    });
    const owner = await this.deps.admins.createMerchantOwner({
      name: input.owner.name,
      email: input.owner.email,
      merchantId,
      password: input.password,
      sendLoginEmail: input.sendLoginEmail,
      actorEmail,
    });
    const merchant = await this.deps.merchants.get(merchantId);
    return {
      merchant: toDashboardMerchant(merchant, null, input.category),
      owner: toDashboardOwner(owner, merchant.displayName),
    };
  }

  async getKyc(merchantId: string): Promise<DashboardKycApplication> {
    const merchant = await this.deps.merchants.get(merchantId);
    const kyc = await this.deps.kycReader.getByMerchantId(merchantId);
    return toDashboardKyc(merchant, kyc);
  }

  async reviewKyc(
    merchantId: string,
    input: { decision: 'approve' | 'reject'; reason?: string; actor: Actor },
  ): Promise<DashboardKycApplication> {
    const merchant = await this.deps.merchants.get(merchantId);
    const view = await this.deps.kycReviewer.review(merchantId, {
      type: input.decision === 'approve' ? 'approved' : 'rejected',
      reason: input.reason,
      actor: input.actor,
    });
    return toDashboardKyc(merchant, view);
  }

  async listPricing(page: PageRequest): Promise<Page<DashboardPricing>> {
    const merchants = await this.deps.merchants.list({}, page);
    const items: DashboardPricing[] = [];
    for (const m of merchants.items) {
      const pricing = await this.deps.pricing.get(m.id);
      items.push(toDashboardPricing(pricing, m.displayName));
    }
    return { ...merchants, items };
  }

  async updatePricing(
    merchantId: string,
    input: { rates: MethodRate[]; limits: TransactionLimits },
  ): Promise<DashboardPricing> {
    const merchant = await this.deps.merchants.get(merchantId);
    const pricing = await this.deps.pricing.put(merchantId, input);
    return toDashboardPricing(pricing, merchant.displayName);
  }
}

function toDashboardMerchant(
  m: MerchantDto,
  kyc: OnboardingAdminView | null = null,
  category = '',
): DashboardMerchant {
  return {
    id: m.id,
    name: m.displayName,
    legalName: m.legalName,
    businessType: 'private_limited',
    category: category || '',
    mcc: '',
    website: kyc?.website ?? '',
    email: '',
    contact: kyc?.phone ?? '',
    status: m.status,
    kycStatus: toKycStatus(kyc?.status ?? 'draft'),
    riskLevel: 'low',
    settlementCycle: 'T+2',
    gmv30d: 0,
    txnCount30d: 0,
    successRate: 0,
    midIds: [],
    createdAt: m.createdAt,
  };
}

function toKycStatus(s: OnboardingAdminView['status']): DashboardMerchant['kycStatus'] {
  switch (s) {
    case 'draft':
      return 'draft';
    case 'submitted':
      return 'submitted';
    case 'pending_review':
      return 'in_review';
    case 'needs_information':
      return 'needs_information';
    case 'approved':
      return 'approved';
    case 'rejected':
      return 'rejected';
  }
}

function toDashboardOwner(owner: AdminUserSummary, merchantName: string): DashboardOwner {
  return {
    id: owner.id,
    name: owner.name,
    email: owner.email,
    role: 'owner',
    merchant: owner.merchant ?? { id: '', name: merchantName },
    status: owner.mustChangePassword && owner.lastLoginAt === null ? 'invited' : 'active',
    mustChangePassword: owner.mustChangePassword,
    lastLoginAt: owner.lastLoginAt,
    createdAt: owner.createdAt,
  };
}

function toDashboardKyc(
  merchant: MerchantDto,
  view: OnboardingAdminView | null,
): DashboardKycApplication {
  if (!view) {
    return {
      merchantId: merchant.id,
      merchantName: merchant.displayName,
      status: 'draft',
      business: null,
      signatory: null,
      bankAccount: null,
      documents: [],
      submittedAt: null,
      reviewedAt: null,
      rejectionReason: null,
      updatedAt: merchant.createdAt,
    };
  }
  const address = view.address
    ? [view.address.line1, view.address.line2, view.address.city, view.address.state, view.address.postalCode, view.address.country]
        .filter(Boolean)
        .join(', ')
    : '';
  return {
    merchantId: view.merchantId,
    merchantName: merchant.displayName,
    status: toKycStatus(view.status),
    business:
      view.legalBusinessName || view.website || view.businessType
        ? {
            legalName: view.legalBusinessName ?? merchant.legalName,
            businessType: 'private_limited',
            category: '',
            website: view.website ?? '',
            pan: '',
            gstin: '',
            address,
          }
        : null,
    signatory: null,
    bankAccount: view.bankAccountLast4
      ? {
          holderName: '',
          accountNumberMasked: `••••${view.bankAccountLast4}`,
          ifsc: '',
        }
      : null,
    documents: [],
    submittedAt: view.submittedAt,
    reviewedAt: view.decidedAt,
    rejectionReason: view.rejectionReason,
    updatedAt: view.decidedAt ?? view.submittedAt ?? merchant.createdAt,
  };
}

function toDashboardPricing(p: AdminPricing, merchantName: string): DashboardPricing {
  return {
    merchantId: p.merchantId,
    merchantName,
    rates: p.rates.map((r) => ({ ...r })),
    gstBps: p.gstBps,
    limits: { ...p.limits },
    updatedAt: p.updatedAt,
  };
}

export const ADMIN_MERCHANTS_SERVICE = Symbol('AdminMerchantsService');

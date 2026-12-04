/** Published contract of the Merchant Onboarding context (framework-free). */
export interface OnboardingStarter {
  /** Creates the draft application for a new merchant. Idempotent per merchant. */
  start(merchantId: string, legalBusinessName: string): Promise<void>;
}

export const ONBOARDING_STARTER = Symbol('OnboardingStarter');

/**
 * Admin-facing view of an onboarding application summarised for the merchant
 * admin dashboard. Mirrors the FE's `KycApplication` shape — sensitive values
 * (SSN, full account number) stay internal.
 */
export type OnboardingAdminStatus =
  | 'draft'
  | 'submitted'
  | 'pending_review'
  | 'needs_information'
  | 'approved'
  | 'rejected';

export interface OnboardingAdminDecision {
  type: 'approved' | 'needs_information' | 'rejected';
  requirements?: string[];
  reason?: string;
  actor: { type: 'user' | 'system' | 'provider'; id: string };
}

export interface OnboardingAdminView {
  applicationId: string;
  merchantId: string;
  status: OnboardingAdminStatus;
  legalBusinessName: string | null;
  doingBusinessAs: string | null;
  businessType: string | null;
  einLast4: string | null;
  website: string | null;
  phone: string | null;
  address: {
    line1: string;
    line2: string | null;
    city: string;
    state: string;
    postalCode: string;
    country: string;
  } | null;
  bankAccountLast4: string | null;
  requirements: readonly string[];
  submittedAt: string | null;
  decidedAt: string | null;
  rejectionReason: string | null;
}

export interface OnboardingAdminReader {
  /** Returns null when the merchant has no application yet (brand-new workspace). */
  getByMerchantId(merchantId: string): Promise<OnboardingAdminView | null>;
}

export interface OnboardingAdminReviewer {
  /** Records the KYB decision. Approving enables live mode on the merchant. */
  review(merchantId: string, decision: OnboardingAdminDecision): Promise<OnboardingAdminView>;
}

export const ONBOARDING_ADMIN_READER = Symbol('OnboardingAdminReader');
export const ONBOARDING_ADMIN_REVIEWER = Symbol('OnboardingAdminReviewer');

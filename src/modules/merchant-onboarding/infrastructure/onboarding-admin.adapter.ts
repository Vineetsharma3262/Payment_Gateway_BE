import { Inject, Injectable } from '@nestjs/common';
import { ResourceNotFoundError } from '../../../shared/application/application-error';
import type {
  ApplicationDto,
  OnboardingUseCases,
} from '../application/onboarding.use-cases';
import type {
  OnboardingApplicationRepository,
} from '../domain/onboarding.repositories';
import { ONBOARDING_APPLICATION_REPOSITORY } from '../domain/onboarding.repositories';
import { ONBOARDING_USE_CASES } from '../onboarding.tokens';
import type {
  OnboardingAdminDecision,
  OnboardingAdminReader,
  OnboardingAdminReviewer,
  OnboardingAdminView,
} from '../public-api';

/**
 * Wraps `OnboardingUseCases` behind the two public-api ports the merchants
 * admin UI reads. Keeps the onboarding module's internal ApplicationDto and
 * repository surface hidden from other contexts.
 */
@Injectable()
export class OnboardingAdminAdapter implements OnboardingAdminReader, OnboardingAdminReviewer {
  constructor(
    @Inject(ONBOARDING_USE_CASES) private readonly onboarding: OnboardingUseCases,
    @Inject(ONBOARDING_APPLICATION_REPOSITORY)
    private readonly applications: OnboardingApplicationRepository,
  ) {}

  async getByMerchantId(merchantId: string): Promise<OnboardingAdminView | null> {
    try {
      const dto = await this.onboarding.get(merchantId);
      return toAdminView(dto);
    } catch (error) {
      if (error instanceof ResourceNotFoundError) return null;
      throw error;
    }
  }

  async review(
    merchantId: string,
    decision: OnboardingAdminDecision,
  ): Promise<OnboardingAdminView> {
    const current = await this.applications.findByMerchant(merchantId);
    if (!current) throw new ResourceNotFoundError('onboarding_application', merchantId);
    const dto = await this.onboarding.recordProviderDecision(
      current.id,
      decision.type,
      { requirements: decision.requirements, reason: decision.reason },
      decision.actor,
    );
    return toAdminView(dto);
  }
}

function toAdminView(dto: ApplicationDto): OnboardingAdminView {
  return {
    applicationId: dto.id,
    merchantId: dto.merchantId,
    status: dto.status,
    legalBusinessName: dto.legalBusinessName,
    doingBusinessAs: dto.doingBusinessAs,
    businessType: dto.businessType,
    einLast4: dto.einLast4,
    website: dto.website,
    phone: dto.phone,
    address: dto.address
      ? {
          line1: dto.address.line1,
          line2: dto.address.line2,
          city: dto.address.city,
          state: dto.address.state,
          postalCode: dto.address.postalCode,
          country: dto.address.country,
        }
      : null,
    bankAccountLast4: dto.bankAccountLast4,
    requirements: dto.requirements,
    submittedAt: dto.submittedAt,
    decidedAt: dto.decidedAt,
    rejectionReason: dto.rejectionReason,
  };
}

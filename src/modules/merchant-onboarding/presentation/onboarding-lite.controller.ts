import { Body, Controller, Get, HttpCode, HttpStatus, Inject, Param, Post, Put, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiExcludeController, ApiOperation } from '@nestjs/swagger';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { PrismaService } from '../../../shared/infrastructure/database/prisma.service';
import type { UserContext } from '../../../shared/application/user-context';
import { CurrentUser } from '../../../shared/presentation/decorators/current-user.decorator';
import { JwtAuthGuard, RequirePermissions } from '../../../shared/presentation/guards/jwt-auth.guard';
import { toOpenApiSchema } from '../../../shared/presentation/validation/zod-validation.pipe';

/**
 * India-KYC dashboard bridge. Backs the `/v1/onboarding` endpoints the FE
 * dashboard calls. Persists the merchant's self-reported KYC data as a JSON
 * blob on the existing `onboarding_applications` row (`kyc_data` column); the
 * generic US-KYB fields next to it stay untouched and the admin KYB review
 * flow keeps working through the existing use case.
 *
 * Separate controller rather than extending the generic onboarding one so the
 * blob-based shape does not pollute the US-KYB contract. Delete this surface
 * when the dashboard migrates to the shared KYB flow.
 */

const businessSchema = z.object({
  step: z.literal('business'),
  business: z.object({
    legalName: z.string().trim().min(1).max(200),
    businessType: z.enum(['private_limited', 'public_limited', 'llp', 'partnership', 'proprietorship']),
    category: z.string().trim().min(1).max(80),
    website: z.string().trim().max(300).default(''),
    pan: z.string().trim().min(1).max(20),
    gstin: z.string().trim().max(20).default(''),
    address: z.string().trim().min(1).max(500),
  }),
}).strict();

const signatorySchema = z.object({
  step: z.literal('signatory'),
  signatory: z.object({
    name: z.string().trim().min(1).max(120),
    pan: z.string().trim().min(1).max(20),
    email: z.email().max(254),
    phone: z.string().trim().min(5).max(20),
  }),
}).strict();

const bankSchema = z.object({
  step: z.literal('bank'),
  bankAccount: z.object({
    holderName: z.string().trim().min(1).max(120),
    accountNumber: z.string().trim().min(6).max(30),
    ifsc: z.string().trim().min(5).max(20),
  }),
}).strict();

interface KycBlob {
  business?: {
    legalName: string;
    businessType: string;
    category: string;
    website: string;
    pan: string;
    gstin: string;
    address: string;
  };
  signatory?: { name: string; pan: string; email: string; phone: string };
  bankAccount?: { holderName: string; accountNumberMasked: string; ifsc: string };
  documents?: { type: string; fileName: string; sizeBytes: number; uploadedAt: string }[];
}

function toKycApplicationResponse(
  merchantId: string,
  merchantName: string,
  status: string,
  blob: KycBlob,
  submittedAt: Date | null,
  decidedAt: Date | null,
  rejectionReason: string | null,
  updatedAt: Date,
) {
  return {
    merchantId,
    merchantName,
    status: mapStatus(status),
    business: blob.business ?? null,
    signatory: blob.signatory ?? null,
    bankAccount: blob.bankAccount ?? null,
    documents: blob.documents ?? [],
    submittedAt: submittedAt?.toISOString() ?? null,
    reviewedAt: decidedAt?.toISOString() ?? null,
    rejectionReason,
    updatedAt: updatedAt.toISOString(),
  };
}

function mapStatus(s: string) {
  switch (s) {
    case 'draft':
      return 'not_started';
    case 'submitted':
    case 'pending_review':
      return 'submitted';
    case 'needs_information':
      return 'in_progress';
    case 'approved':
      return 'approved';
    case 'rejected':
      return 'rejected';
    default:
      return 'in_progress';
  }
}

@ApiExcludeController()
@ApiBearerAuth('session')
@UseGuards(JwtAuthGuard)
@Controller({ path: 'onboarding', version: '1' })
export class OnboardingLiteController {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  @Get()
  @RequirePermissions('onboarding:read')
  @ApiOperation({ summary: 'Get the India-KYC application (FE dashboard shape)' })
  async get(@CurrentUser() user: UserContext) {
    const app = await this.loadOrSeed(user.merchantId!);
    const merchant = await this.prisma.merchant.findUnique({
      where: { id: app.merchantId },
      select: { displayName: true },
    });
    return toKycApplicationResponse(
      app.merchantId,
      merchant?.displayName ?? '',
      app.status,
      (app.kycData as unknown as KycBlob) ?? {},
      app.submittedAt,
      app.decidedAt,
      app.rejectionReason,
      app.updatedAt,
    );
  }

  @Put(':step')
  @RequirePermissions('onboarding:write')
  @ApiOperation({ summary: 'Save a step (business / signatory / bank)' })
  @ApiBody({
    schema: toOpenApiSchema(z.discriminatedUnion('step', [businessSchema, signatorySchema, bankSchema])),
  })
  async saveStep(
    @CurrentUser() user: UserContext,
    @Param('step') step: string,
    @Body() rawBody: unknown,
  ) {
    const body = { ...(rawBody as object), step };
    const app = await this.loadOrSeed(user.merchantId!);
    const blob = ((app.kycData as unknown as KycBlob) ?? {});

    if (step === 'business') {
      const parsed = businessSchema.parse(body);
      blob.business = parsed.business;
    } else if (step === 'signatory') {
      const parsed = signatorySchema.parse(body);
      blob.signatory = parsed.signatory;
    } else if (step === 'bank') {
      const parsed = bankSchema.parse(body);
      const acct = parsed.bankAccount;
      // Only the last 4 are stored visibly; the full number is never returned.
      blob.bankAccount = {
        holderName: acct.holderName,
        accountNumberMasked: `••••${acct.accountNumber.slice(-4)}`,
        ifsc: acct.ifsc.toUpperCase(),
      };
    } else {
      throw new Error('Unknown step');
    }

    const updated = await this.prisma.onboardingApplication.update({
      where: { merchantId: user.merchantId! },
      // Prisma's generated JSON input type is a union that the structural type
      // of our KYC blob doesn't satisfy; cast at the boundary.
      data: {
        kycData: blob as unknown as Prisma.InputJsonValue,
        updatedAt: new Date(),
      },
    });

    const merchant = await this.prisma.merchant.findUnique({
      where: { id: updated.merchantId },
      select: { displayName: true },
    });
    return toKycApplicationResponse(
      updated.merchantId,
      merchant?.displayName ?? '',
      updated.status,
      updated.kycData as unknown as KycBlob,
      updated.submittedAt,
      updated.decidedAt,
      updated.rejectionReason,
      updated.updatedAt,
    );
  }

  @Post('submit')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions('onboarding:write')
  @ApiOperation({ summary: 'Submit the application for KYB review' })
  async submit(@CurrentUser() user: UserContext) {
    const app = await this.loadOrSeed(user.merchantId!);
    const blob = ((app.kycData as unknown as KycBlob) ?? {});
    if (!blob.business || !blob.signatory || !blob.bankAccount) {
      throw new Error('All sections (business, signatory, bank) must be completed before submitting.');
    }
    const now = new Date();
    const updated = await this.prisma.onboardingApplication.update({
      where: { merchantId: user.merchantId! },
      data: { status: 'submitted', submittedAt: app.submittedAt ?? now, updatedAt: now },
    });
    const merchant = await this.prisma.merchant.findUnique({
      where: { id: updated.merchantId },
      select: { displayName: true },
    });
    return toKycApplicationResponse(
      updated.merchantId,
      merchant?.displayName ?? '',
      updated.status,
      updated.kycData as unknown as KycBlob,
      updated.submittedAt,
      updated.decidedAt,
      updated.rejectionReason,
      updated.updatedAt,
    );
  }

  /** Ensures a row exists so GETs/PUTs can proceed on a brand-new merchant. */
  private async loadOrSeed(merchantId: string) {
    const existing = await this.prisma.onboardingApplication.findUnique({ where: { merchantId } });
    if (existing) return existing;
    const merchant = await this.prisma.merchant.findUnique({ where: { id: merchantId } });
    const now = new Date();
    return this.prisma.onboardingApplication.create({
      data: {
        id: `onb_${Math.random().toString(36).slice(2, 10)}${Math.random().toString(36).slice(2, 10)}`,
        merchantId,
        status: 'draft',
        legalBusinessName: merchant?.legalName ?? null,
        createdAt: now,
        updatedAt: now,
      },
    });
  }
}

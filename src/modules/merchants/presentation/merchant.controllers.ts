import { Body, Controller, Get, HttpCode, HttpStatus, Inject, Param, Patch, Post, Put, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import type { UserContext } from '../../../shared/application/user-context';
import { CurrentUser } from '../../../shared/presentation/decorators/current-user.decorator';
import {
  JwtAuthGuard,
  RequirePermissions,
  RequirePlatformAdmin,
} from '../../../shared/presentation/guards/jwt-auth.guard';
import { paginationQuerySchema } from '../../../shared/presentation/validation/pagination';
import {
  toOpenApiSchema,
  ZodValidationPipe,
} from '../../../shared/presentation/validation/zod-validation.pipe';
import {
  ADMIN_MERCHANTS_SERVICE,
  type AdminMerchantsService,
} from '../application/admin-merchants.service';
import type { MerchantDto, MerchantUseCases } from '../application/merchant.use-cases';
import { PAYMENT_METHODS } from '../domain/merchant';
import { MERCHANT_USE_CASES } from '../merchants.tokens';

const settingsSchema = z
  .object({
    display_name: z.string().trim().min(2).max(200).optional(),
    brand_color: z.string().nullable().optional(),
    logo_url: z.string().max(500).nullable().optional(),
    statement_descriptor: z.string().nullable().optional(),
    payment_methods: z.array(z.enum(PAYMENT_METHODS)).min(1).optional(),
  })
  .strict();
const statusSchema = z
  .object({
    status: z.enum(['active', 'suspended', 'closed']),
    reason: z.string().trim().min(3).max(500),
  })
  .strict();
const feeScheduleSchema = z.object({ fee_schedule_id: z.string().max(40).nullable() }).strict();
const listSchema = paginationQuerySchema.extend({
  status: z.enum(['onboarding', 'active', 'suspended', 'closed']).optional(),
});
const createMerchantSchema = z
  .object({
    name: z.string().trim().min(2).max(200),
    legalName: z.string().trim().min(2).max(200),
    /** Free-text business category (e.g. "E-commerce"). Echoed back; not persisted on the merchant row yet. */
    category: z.string().trim().min(1).max(80),
    owner: z.object({
      name: z.string().trim().min(1).max(120),
      email: z.email().max(254),
    }),
    password: z.string().min(1).max(200),
    sendLoginEmail: z.boolean().default(true),
  })
  .strict();

const kycReviewSchema = z
  .object({
    decision: z.enum(['approve', 'reject']),
    reason: z.string().trim().max(500).optional(),
  })
  .strict();

const methodRateSchema = z.object({
  method: z.enum(PAYMENT_METHODS),
  percentBps: z.coerce.number().int().min(0).max(10_000),
  fixedFee: z.coerce.number().int().min(0),
});

const updatePricingSchema = z
  .object({
    rates: z.array(methodRateSchema).min(1),
    limits: z.object({
      maxPerTxn: z.coerce.number().int().positive(),
      dailyAmount: z.coerce.number().int().positive(),
      monthlyAmount: z.coerce.number().int().positive(),
    }),
  })
  .strict();

export function merchantResponse(m: MerchantDto) {
  return {
    id: m.id,
    object: 'merchant',
    legal_name: m.legalName,
    display_name: m.displayName,
    status: m.status,
    live_charges_enabled: m.liveChargesEnabled,
    branding: { brand_color: m.brandColor, logo_url: m.logoUrl },
    statement_descriptor: m.statementDescriptor,
    payment_methods: m.paymentMethods,
    created_at: m.createdAt,
  };
}

/** Dashboard: the signed-in merchant's own settings. */
@ApiTags('Merchant')
@ApiBearerAuth('session')
@UseGuards(JwtAuthGuard)
@Controller({ path: 'merchant', version: '1' })
export class MerchantController {
  constructor(@Inject(MERCHANT_USE_CASES) private readonly merchants: MerchantUseCases) {}

  @Get()
  @RequirePermissions('merchant:read')
  @ApiOperation({ summary: 'Get merchant profile and settings' })
  async get(@CurrentUser() user: UserContext) {
    return merchantResponse(await this.merchants.get(user.merchantId!));
  }

  @Patch('settings')
  @RequirePermissions('merchant:write')
  @ApiOperation({ summary: 'Update branding, statement descriptor and payment methods' })
  @ApiBody({ schema: toOpenApiSchema(settingsSchema) })
  async update(
    @CurrentUser() user: UserContext,
    @Body(new ZodValidationPipe(settingsSchema)) body: z.infer<typeof settingsSchema>,
  ) {
    const dto = await this.merchants.updateSettings(
      user.merchantId!,
      {
        displayName: body.display_name,
        brandColor: body.brand_color,
        logoUrl: body.logo_url,
        statementDescriptor: body.statement_descriptor,
        paymentMethods: body.payment_methods,
      },
      { type: 'user', id: user.userId },
    );
    return merchantResponse(dto);
  }
}

/**
 * Internal administrators only.
 *
 * The dashboard expects a richer merchant shape than the DB currently persists
 * (business type, MCC, settlement cycle, 30-day rollups). `AdminMerchantsService`
 * maps the stored data to the dashboard contract with sensible defaults; the
 * real values will land as the onboarding flow, analytics pipelines and a
 * dedicated `merchant_pricing` table populate them.
 */
@ApiTags('Admin')
@ApiBearerAuth('session')
@UseGuards(JwtAuthGuard)
@RequirePlatformAdmin()
@Controller({ path: 'admin/merchants', version: '1' })
export class AdminMerchantsController {
  constructor(
    @Inject(MERCHANT_USE_CASES) private readonly merchants: MerchantUseCases,
    @Inject(ADMIN_MERCHANTS_SERVICE) private readonly admin: AdminMerchantsService,
  ) {}

  @Get()
  @ApiOperation({ summary: 'List merchants' })
  async list(@Query(new ZodValidationPipe(listSchema)) q: z.infer<typeof listSchema>) {
    return this.admin.list(
      { status: q.status },
      { limit: q.limit, startingAfter: q.starting_after },
    );
  }

  @Get('options')
  @ApiOperation({
    summary: 'Lightweight {id, name} list for FE pickers',
    description: 'Returns at most 200 merchants for merchant-filter dropdowns.',
  })
  async options() {
    return this.admin.options();
  }

  @Get('pricing')
  @ApiOperation({ summary: 'List per-merchant pricing (discount rates + limits)' })
  async listPricing(@Query(new ZodValidationPipe(paginationQuerySchema)) q: z.infer<typeof paginationQuerySchema>) {
    return this.admin.listPricing({ limit: q.limit, startingAfter: q.starting_after });
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Create a new merchant workspace with its first (owner) login',
    description:
      'Starts the merchant in onboarding status (test mode unlocked immediately, live after KYB approval). The owner can sign in with the temporary password and is forced to rotate it.',
  })
  @ApiBody({ schema: toOpenApiSchema(createMerchantSchema) })
  async create(
    @CurrentUser() actor: UserContext,
    @Body(new ZodValidationPipe(createMerchantSchema)) body: z.infer<typeof createMerchantSchema>,
  ) {
    return this.admin.create({
      name: body.name,
      legalName: body.legalName,
      category: body.category,
      owner: body.owner,
      password: body.password,
      sendLoginEmail: body.sendLoginEmail,
      actor: { userId: actor.userId },
    });
  }

  @Get(':merchantId')
  @ApiOperation({ summary: 'Get a merchant' })
  async get(@Param('merchantId') merchantId: string) {
    return this.admin.get(merchantId);
  }

  @Get(':merchantId/kyc')
  @ApiOperation({ summary: 'Get the merchant’s KYC application' })
  async kyc(@Param('merchantId') merchantId: string) {
    return this.admin.getKyc(merchantId);
  }

  @Post(':merchantId/kyc/review')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Approve or reject the merchant’s KYC application (audited)' })
  @ApiBody({ schema: toOpenApiSchema(kycReviewSchema) })
  async reviewKyc(
    @CurrentUser() user: UserContext,
    @Param('merchantId') merchantId: string,
    @Body(new ZodValidationPipe(kycReviewSchema)) body: z.infer<typeof kycReviewSchema>,
  ) {
    return this.admin.reviewKyc(merchantId, {
      decision: body.decision,
      reason: body.reason,
      actor: { type: 'user', id: user.userId },
    });
  }

  @Put(':merchantId/pricing')
  @ApiOperation({ summary: 'Update the merchant’s pricing (discount rates + limits)' })
  @ApiBody({ schema: toOpenApiSchema(updatePricingSchema) })
  async updatePricing(
    @Param('merchantId') merchantId: string,
    @Body(new ZodValidationPipe(updatePricingSchema)) body: z.infer<typeof updatePricingSchema>,
  ) {
    return this.admin.updatePricing(merchantId, body);
  }

  @Patch(':merchantId/status')
  @ApiOperation({ summary: 'Suspend, reactivate or close a merchant (audited)' })
  @ApiBody({ schema: toOpenApiSchema(statusSchema) })
  async status(
    @CurrentUser() user: UserContext,
    @Param('merchantId') merchantId: string,
    @Body(new ZodValidationPipe(statusSchema)) body: z.infer<typeof statusSchema>,
  ) {
    return merchantResponse(
      await this.merchants.changeStatus(merchantId, body.status, body.reason, {
        type: 'user',
        id: user.userId,
      }),
    );
  }

  @Put(':merchantId/fee-schedule')
  @ApiOperation({ summary: 'Assign a pricing (fee) schedule (audited)' })
  @ApiBody({ schema: toOpenApiSchema(feeScheduleSchema) })
  async feeSchedule(
    @CurrentUser() user: UserContext,
    @Param('merchantId') merchantId: string,
    @Body(new ZodValidationPipe(feeScheduleSchema)) body: z.infer<typeof feeScheduleSchema>,
  ) {
    const m = await this.merchants.assignFeeSchedule(merchantId, body.fee_schedule_id, {
      type: 'user',
      id: user.userId,
    });
    return { ...merchantResponse(m), fee_schedule_id: m.feeScheduleId };
  }
}

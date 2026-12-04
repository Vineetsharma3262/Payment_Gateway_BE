import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { ForbiddenError } from '../../../shared/application/application-error';
import { CurrentUser } from '../../../shared/presentation/decorators/current-user.decorator';
import {
  JwtAuthGuard,
  RequirePlatformAdmin,
} from '../../../shared/presentation/guards/jwt-auth.guard';
import { ZodValidationPipe } from '../../../shared/presentation/validation/zod-validation.pipe';
import type { UserContext } from '../../../shared/application/user-context';
import {
  AnalyticsReader,
  type MerchantSummary,
  type PlatformSummary,
  type TransactionRow,
} from '../infrastructure/analytics.reader';

const rangeQuerySchema = z.object({
  range: z.enum(['7d', '30d', '90d']).default('30d'),
});

function toWireTxn(r: TransactionRow): Record<string, unknown> {
  return {
    id: r.id,
    type: r.type,
    direction: r.direction,
    status: r.status,
    amount: r.amount,
    fee: r.fee,
    tax: r.tax,
    currency: r.currency,
    method: r.method,
    description: r.description,
    sourceId: r.sourceId,
    orderId: r.orderId,
    customer: null,
    merchant: { id: r.merchantId, name: r.merchantName ?? r.merchantId },
    createdAt: r.createdAt.toISOString(),
    settledAt: r.settledAt ? r.settledAt.toISOString() : null,
  };
}

function toMerchantWire(s: MerchantSummary): Record<string, unknown> {
  return {
    range: s.range,
    grossVolume: s.grossVolume,
    successfulPayments: s.successfulPayments,
    successRate: s.successRate,
    refunds: s.refunds,
    volumeSeries: s.volumeSeries,
    methodBreakdown: s.methodBreakdown,
    recentTransactions: s.recentTransactions.map(toWireTxn),
  };
}

function toPlatformWire(s: PlatformSummary): Record<string, unknown> {
  return {
    range: s.range,
    gmv: s.gmv,
    successfulPayments: s.successfulPayments,
    successRate: s.successRate,
    platformRevenue: s.platformRevenue,
    activeMerchants: s.activeMerchants,
    volumeSeries: s.volumeSeries,
    topMerchants: s.topMerchants,
    kycQueue: s.kycQueue,
    recentTransactions: s.recentTransactions.map(toWireTxn),
  };
}

/**
 * `GET /v1/dashboard/summary` — merchant-scoped KPIs for the signed-in user.
 * `GET /v1/dashboard/platform-summary` — platform-wide KPIs (Nimbus team).
 *
 * Deltas are the ratio of the current period vs. the immediately preceding
 * one of the same length. `null` means there is no baseline (prior period
 * had zero activity) and the UI should render it as `—` rather than `0%`.
 */
@ApiTags('Dashboard')
@ApiBearerAuth('session')
@UseGuards(JwtAuthGuard)
@Controller({ path: 'dashboard', version: '1' })
export class DashboardController {
  constructor(private readonly reader: AnalyticsReader) {}

  @Get('summary')
  @ApiOperation({ summary: "Signed-in merchant's KPI summary" })
  async summary(
    @CurrentUser() user: UserContext,
    @Query(new ZodValidationPipe(rangeQuerySchema)) q: z.infer<typeof rangeQuerySchema>,
  ) {
    if (!user.merchantId) {
      // Platform admins hit platform-summary; this endpoint is merchant-only.
      throw new ForbiddenError('No merchant workspace attached to this session.');
    }
    const summary = await this.reader.merchantSummary(user.merchantId, q.range);
    return toMerchantWire(summary);
  }

  @Get('platform-summary')
  @RequirePlatformAdmin()
  @ApiOperation({ summary: 'Cross-merchant KPI summary (Nimbus team only)' })
  async platform(
    @Query(new ZodValidationPipe(rangeQuerySchema)) q: z.infer<typeof rangeQuerySchema>,
  ) {
    const summary = await this.reader.platformSummary(q.range);
    return toPlatformWire(summary);
  }
}

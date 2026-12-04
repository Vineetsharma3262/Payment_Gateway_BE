import { Controller, Get, Param, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { ResourceNotFoundError } from '../../../shared/application/application-error';
import { CurrentUser } from '../../../shared/presentation/decorators/current-user.decorator';
import { JwtAuthGuard } from '../../../shared/presentation/guards/jwt-auth.guard';
import { ZodValidationPipe } from '../../../shared/presentation/validation/zod-validation.pipe';
import type { UserContext } from '../../../shared/application/user-context';
import { AnalyticsReader, type TransactionRow } from '../infrastructure/analytics.reader';

const listQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
  status: z.enum(['success', 'pending', 'failed']).optional(),
  type: z.enum(['payment', 'refund', 'settlement', 'adjustment']).optional(),
  merchantId: z.string().max(40).optional(),
});

function toWireRow(r: TransactionRow): Record<string, unknown> {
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

/**
 * `GET /v1/transactions` powers both the merchant Transactions tab and the
 * super-admin cross-merchant Transactions view. Scoping:
 *   - platform admins can filter by `merchantId` or see everything;
 *   - merchant users always see only their own merchant's rows.
 *
 * We only return `payment` rows for now (sourced from `orders`); the `type`
 * filter is accepted for parity with the FE contract but any non-`payment`
 * value returns an empty page until refund/settlement ledger lands.
 */
@ApiTags('Transactions')
@ApiBearerAuth('session')
@UseGuards(JwtAuthGuard)
@Controller({ path: 'transactions', version: '1' })
export class TransactionsController {
  constructor(private readonly reader: AnalyticsReader) {}

  @Get()
  @ApiOperation({ summary: 'List transactions (merchant-scoped unless platform admin)' })
  async list(
    @CurrentUser() user: UserContext,
    @Query(new ZodValidationPipe(listQuerySchema)) q: z.infer<typeof listQuerySchema>,
  ) {
    if (q.type && q.type !== 'payment') {
      return {
        data: [],
        meta: {
          pagination: { page: q.page, page_size: q.pageSize, total_items: 0, total_pages: 1 },
        },
      };
    }
    const merchantFilter = user.isPlatformAdmin ? q.merchantId ?? null : user.merchantId;
    const result = await this.reader.listTransactions({
      merchantId: merchantFilter,
      status: q.status,
      page: q.page,
      pageSize: q.pageSize,
    });
    return {
      data: result.items.map(toWireRow),
      meta: {
        pagination: {
          page: result.page,
          page_size: result.pageSize,
          total_items: result.total,
          total_pages: Math.max(1, Math.ceil(result.total / result.pageSize)),
        },
      },
    };
  }

  @Get(':id')
  @ApiOperation({ summary: 'Retrieve a single transaction' })
  async get(@CurrentUser() user: UserContext, @Param('id') id: string) {
    const row = await this.reader.getTransaction(id);
    if (!row) throw new ResourceNotFoundError('transaction', id);
    if (!user.isPlatformAdmin && row.merchantId !== user.merchantId) {
      throw new ResourceNotFoundError('transaction', id);
    }
    return toWireRow(row);
  }
}

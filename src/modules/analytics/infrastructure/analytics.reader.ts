import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../../shared/infrastructure/database/prisma.service';

/**
 * Query-only reader that powers the Transactions page and the merchant/platform
 * Dashboards. Reads from the orders table — payments are the only transaction
 * kind Nimbus currently materialises; refunds/settlements become additional
 * `type`s once their modules land.
 *
 * Kept deliberately thin: one Prisma session, no caching, no cross-module
 * joins other than the merchant display name needed by the platform view.
 * Numbers are correct-to-the-paise (BigInt amount_minor summed server-side).
 */
export type DashboardRange = '7d' | '30d' | '90d';
export type TxnStatus = 'success' | 'pending' | 'failed';

export interface TransactionRow {
  id: string;
  type: 'payment';
  direction: 'credit';
  status: TxnStatus;
  amount: number;
  fee: number;
  tax: number;
  currency: string;
  method: 'upi';
  description: string;
  sourceId: string;
  orderId: string;
  merchantId: string;
  merchantName: string | null;
  createdAt: Date;
  settledAt: Date | null;
}

export interface TransactionListResult {
  items: TransactionRow[];
  page: number;
  pageSize: number;
  total: number;
}

export interface MetricWithDelta {
  value: number;
  delta: number | null;
}

export interface MerchantSummary {
  range: DashboardRange;
  grossVolume: MetricWithDelta;
  successfulPayments: MetricWithDelta;
  successRate: MetricWithDelta;
  refunds: MetricWithDelta;
  volumeSeries: { date: string; amount: number; count: number }[];
  methodBreakdown: { method: 'upi'; amount: number; count: number }[];
  recentTransactions: TransactionRow[];
}

export interface PlatformSummary {
  range: DashboardRange;
  gmv: MetricWithDelta;
  successfulPayments: MetricWithDelta;
  successRate: MetricWithDelta;
  platformRevenue: MetricWithDelta;
  activeMerchants: number;
  volumeSeries: { date: string; amount: number }[];
  topMerchants: {
    merchantId: string;
    name: string;
    gmv: number;
    payments: number;
    successRate: number;
  }[];
  kycQueue: { merchantId: string; name: string; submittedAt: string | null }[];
  recentTransactions: TransactionRow[];
}

const DAY_MS = 24 * 60 * 60 * 1000;

function daysFor(range: DashboardRange): number {
  return range === '7d' ? 7 : range === '30d' ? 30 : 90;
}

function statusOf(orderStatus: string): TxnStatus {
  if (orderStatus === 'paid') return 'success';
  if (orderStatus === 'failed' || orderStatus === 'expired') return 'failed';
  return 'pending';
}

function describe(row: { receipt: string | null; id: string }): string {
  return row.receipt ? `Payment for ${row.receipt}` : `Payment ${row.id}`;
}

function toDeltaRatio(current: number, previous: number): number | null {
  if (previous === 0) return current === 0 ? 0 : null;
  return (current - previous) / previous;
}

@Injectable()
export class AnalyticsReader {
  constructor(private readonly prisma: PrismaService) {}

  async listTransactions(filters: {
    merchantId: string | null;
    status?: TxnStatus;
    page: number;
    pageSize: number;
  }): Promise<TransactionListResult> {
    const where: Record<string, unknown> = {};
    if (filters.merchantId) where.merchantId = filters.merchantId;
    if (filters.status) where.status = this.toOrderStatusFilter(filters.status);
    const skip = (filters.page - 1) * filters.pageSize;
    const [rows, total] = await Promise.all([
      this.prisma.order.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip,
        take: filters.pageSize,
        include: { merchant: { select: { id: true, displayName: true } } },
      }),
      this.prisma.order.count({ where }),
    ]);
    return {
      items: rows.map((r) => this.toTransactionRow(r)),
      page: filters.page,
      pageSize: filters.pageSize,
      total,
    };
  }

  async getTransaction(id: string): Promise<TransactionRow | null> {
    const row = await this.prisma.order.findUnique({
      where: { id },
      include: { merchant: { select: { id: true, displayName: true } } },
    });
    return row ? this.toTransactionRow(row) : null;
  }

  async merchantSummary(merchantId: string, range: DashboardRange): Promise<MerchantSummary> {
    const days = daysFor(range);
    const now = new Date();
    const periodStart = new Date(now.getTime() - days * DAY_MS);
    const previousStart = new Date(periodStart.getTime() - days * DAY_MS);

    const [current, previous, series, recent] = await Promise.all([
      this.aggregates({ merchantId, from: periodStart, to: now }),
      this.aggregates({ merchantId, from: previousStart, to: periodStart }),
      this.dailySeries({ merchantId, from: periodStart, to: now }),
      this.prisma.order.findMany({
        where: { merchantId },
        orderBy: { createdAt: 'desc' },
        take: 5,
        include: { merchant: { select: { id: true, displayName: true } } },
      }),
    ]);

    return {
      range,
      grossVolume: {
        value: current.grossMinor,
        delta: toDeltaRatio(current.grossMinor, previous.grossMinor),
      },
      successfulPayments: {
        value: current.successCount,
        delta: toDeltaRatio(current.successCount, previous.successCount),
      },
      successRate: {
        value: current.successRate,
        delta: toDeltaRatio(current.successRate, previous.successRate),
      },
      refunds: { value: 0, delta: null },
      volumeSeries: series,
      methodBreakdown:
        current.successCount > 0
          ? [{ method: 'upi', amount: current.grossMinor, count: current.successCount }]
          : [],
      recentTransactions: recent.map((r) => this.toTransactionRow(r)),
    };
  }

  async platformSummary(range: DashboardRange): Promise<PlatformSummary> {
    const days = daysFor(range);
    const now = new Date();
    const periodStart = new Date(now.getTime() - days * DAY_MS);
    const previousStart = new Date(periodStart.getTime() - days * DAY_MS);

    const [current, previous, series, top, recent, kyc, activeCount] = await Promise.all([
      this.aggregates({ merchantId: null, from: periodStart, to: now }),
      this.aggregates({ merchantId: null, from: previousStart, to: periodStart }),
      this.dailySeries({ merchantId: null, from: periodStart, to: now }),
      this.topMerchants(periodStart, now, 5),
      this.prisma.order.findMany({
        orderBy: { createdAt: 'desc' },
        take: 5,
        include: { merchant: { select: { id: true, displayName: true } } },
      }),
      this.kycQueue(10),
      this.prisma.merchant.count({ where: { status: 'active' } }),
    ]);

    return {
      range,
      gmv: {
        value: current.grossMinor,
        delta: toDeltaRatio(current.grossMinor, previous.grossMinor),
      },
      successfulPayments: {
        value: current.successCount,
        delta: toDeltaRatio(current.successCount, previous.successCount),
      },
      successRate: {
        value: current.successRate,
        delta: toDeltaRatio(current.successRate, previous.successRate),
      },
      platformRevenue: { value: 0, delta: null },
      activeMerchants: activeCount,
      volumeSeries: series.map((s) => ({ date: s.date, amount: s.amount })),
      topMerchants: top,
      kycQueue: kyc,
      recentTransactions: recent.map((r) => this.toTransactionRow(r)),
    };
  }

  private async aggregates(opts: {
    merchantId: string | null;
    from: Date;
    to: Date;
  }): Promise<{
    grossMinor: number;
    successCount: number;
    totalCount: number;
    successRate: number;
  }> {
    const base: Record<string, unknown> = { createdAt: { gte: opts.from, lt: opts.to } };
    if (opts.merchantId) base.merchantId = opts.merchantId;

    const [paidAgg, totalCount] = await Promise.all([
      this.prisma.order.aggregate({
        _sum: { amountMinor: true },
        _count: { _all: true },
        where: { ...base, status: 'paid' },
      }),
      this.prisma.order.count({ where: base }),
    ]);
    const grossMinor = Number(paidAgg._sum.amountMinor ?? 0n);
    const successCount = paidAgg._count._all;
    const successRate = totalCount === 0 ? 0 : successCount / totalCount;
    return { grossMinor, successCount, totalCount, successRate };
  }

  private async dailySeries(opts: {
    merchantId: string | null;
    from: Date;
    to: Date;
  }): Promise<{ date: string; amount: number; count: number }[]> {
    // Group by day, paid orders only. Postgres date_trunc is the simplest way
    // to bucket without pulling every row into Node.
    const params: unknown[] = [opts.from, opts.to];
    let merchantPredicate = '';
    if (opts.merchantId) {
      params.push(opts.merchantId);
      merchantPredicate = ` AND merchant_id = $3`;
    }
    const rows = await this.prisma.$queryRawUnsafe<
      { day: Date; amount: bigint; count: bigint }[]
    >(
      `SELECT date_trunc('day', created_at) AS day,
              COALESCE(SUM(amount_minor), 0) AS amount,
              COUNT(*) AS count
         FROM orders
        WHERE status = 'paid'
          AND created_at >= $1 AND created_at < $2${merchantPredicate}
        GROUP BY day
        ORDER BY day ASC`,
      ...params,
    );
    return rows.map((r) => ({
      date: r.day.toISOString(),
      amount: Number(r.amount),
      count: Number(r.count),
    }));
  }

  private async topMerchants(
    from: Date,
    to: Date,
    limit: number,
  ): Promise<PlatformSummary['topMerchants']> {
    const rows = await this.prisma.$queryRawUnsafe<
      {
        merchant_id: string;
        display_name: string | null;
        gmv: bigint;
        payments: bigint;
        total: bigint;
      }[]
    >(
      `SELECT o.merchant_id,
              m.display_name,
              COALESCE(SUM(CASE WHEN o.status = 'paid' THEN o.amount_minor ELSE 0 END), 0) AS gmv,
              COUNT(*) FILTER (WHERE o.status = 'paid') AS payments,
              COUNT(*) AS total
         FROM orders o
         LEFT JOIN merchants m ON m.id = o.merchant_id
        WHERE o.created_at >= $1 AND o.created_at < $2
        GROUP BY o.merchant_id, m.display_name
        ORDER BY gmv DESC
        LIMIT $3`,
      from,
      to,
      limit,
    );
    return rows.map((r) => {
      const payments = Number(r.payments);
      const total = Number(r.total);
      return {
        merchantId: r.merchant_id,
        name: r.display_name ?? r.merchant_id,
        gmv: Number(r.gmv),
        payments,
        successRate: total === 0 ? 0 : payments / total,
      };
    });
  }

  private async kycQueue(limit: number): Promise<PlatformSummary['kycQueue']> {
    const apps = await this.prisma.onboardingApplication.findMany({
      where: { status: { in: ['submitted', 'pending_review'] } },
      orderBy: { submittedAt: 'asc' },
      take: limit,
    });
    if (apps.length === 0) return [];
    const merchants = await this.prisma.merchant.findMany({
      where: { id: { in: apps.map((a) => a.merchantId) } },
      select: { id: true, displayName: true },
    });
    const nameOf = new Map(merchants.map((m) => [m.id, m.displayName]));
    return apps.map((a) => ({
      merchantId: a.merchantId,
      name: nameOf.get(a.merchantId) ?? a.merchantId,
      submittedAt: a.submittedAt ? a.submittedAt.toISOString() : null,
    }));
  }

  private toOrderStatusFilter(status: TxnStatus): { in: string[] } | string {
    if (status === 'success') return 'paid';
    if (status === 'failed') return { in: ['failed', 'expired'] };
    return { in: ['created', 'awaiting_payment'] };
  }

  private toTransactionRow(row: {
    id: string;
    merchantId: string;
    amountMinor: bigint;
    currency: string;
    status: string;
    receipt: string | null;
    createdAt: Date;
    updatedAt: Date;
    merchant?: { id: string; displayName: string } | null;
  }): TransactionRow {
    const status = statusOf(row.status);
    return {
      id: row.id,
      type: 'payment',
      direction: 'credit',
      status,
      amount: Number(row.amountMinor),
      fee: 0,
      tax: 0,
      currency: row.currency.toLowerCase(),
      method: 'upi',
      description: describe(row),
      sourceId: row.id,
      orderId: row.id,
      merchantId: row.merchantId,
      merchantName: row.merchant?.displayName ?? null,
      createdAt: row.createdAt,
      settledAt: status === 'success' ? row.updatedAt : null,
    };
  }
}

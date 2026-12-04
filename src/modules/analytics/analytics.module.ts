import { Module } from '@nestjs/common';
import { AnalyticsReader } from './infrastructure/analytics.reader';
import { DashboardController } from './presentation/dashboard.controller';
import { TransactionsController } from './presentation/transactions.controller';

/**
 * Query surface behind the Transactions tab and the merchant/platform
 * Dashboards. Read-only — no commands live here, so there is no application
 * layer: the reader sits in infrastructure (it touches Prisma) and the
 * controllers depend on it directly. If a write-side (e.g. manual
 * adjustments) ever lands, add an application/ port and split the reader.
 */
@Module({
  controllers: [TransactionsController, DashboardController],
  providers: [AnalyticsReader],
})
export class AnalyticsModule {}

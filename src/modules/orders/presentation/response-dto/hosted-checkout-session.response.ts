import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import type { HostedCheckoutSessionDto } from '../../application/use-cases/get-hosted-checkout-session.use-case';

class MerchantResponse {
  @ApiProperty() id!: string;
  @ApiProperty() display_name!: string;
  @ApiPropertyOptional({ nullable: true, type: String }) brand_color!: string | null;
  @ApiPropertyOptional({ nullable: true, type: String }) logo_url!: string | null;
  @ApiPropertyOptional({ nullable: true, type: String }) support_email!: string | null;
}

class PayinResponse {
  @ApiProperty() payment_id!: string;
  @ApiProperty() status!: string;
  @ApiPropertyOptional({ nullable: true, type: String }) utr!: string | null;
}

/**
 * Public read-only view of a checkout session served to the hosted checkout
 * page. No provider identifiers that would leak the aggregator — only Nimbus's
 * own payment id. Session id == order id (that is the capability token).
 */
export class HostedCheckoutSessionResponse {
  @ApiProperty() id!: string;
  @ApiProperty({ enum: ['checkout_session'] }) object!: 'checkout_session';
  @ApiProperty() order_id!: string;
  @ApiProperty() mode!: 'test' | 'live';
  @ApiProperty({ enum: ['created', 'awaiting_payment', 'paid', 'failed', 'expired'] })
  status!: 'created' | 'awaiting_payment' | 'paid' | 'failed' | 'expired';
  @ApiProperty({ description: 'Amount in the smallest currency unit.' }) amount!: number;
  @ApiProperty() currency!: string;
  @ApiPropertyOptional({ nullable: true, type: String }) receipt!: string | null;
  @ApiPropertyOptional({ nullable: true, type: String }) return_url!: string | null;
  @ApiProperty({ type: MerchantResponse }) merchant!: MerchantResponse;
  @ApiProperty({ type: [String] }) methods!: readonly string[];
  @ApiProperty() provider_name!: string;
  @ApiPropertyOptional({ nullable: true, type: PayinResponse }) payin!: PayinResponse | null;
  @ApiProperty({ format: 'date-time' }) created_at!: string;
  @ApiProperty({ format: 'date-time' }) updated_at!: string;

  static from(dto: HostedCheckoutSessionDto): HostedCheckoutSessionResponse {
    return {
      id: dto.sessionId,
      object: 'checkout_session',
      order_id: dto.orderId,
      mode: dto.mode,
      status: dto.status,
      amount: dto.amount,
      currency: dto.currency.toLowerCase(),
      receipt: dto.receipt,
      return_url: dto.returnUrl,
      merchant: {
        id: dto.merchant.id,
        display_name: dto.merchant.displayName,
        brand_color: dto.merchant.brandColor,
        logo_url: dto.merchant.logoUrl,
        support_email: dto.merchant.supportEmail,
      },
      methods: dto.methods,
      provider_name: dto.provider.name,
      payin: dto.payin
        ? {
            payment_id: dto.payin.paymentId,
            status: dto.payin.status,
            utr: dto.payin.utr,
          }
        : null,
      created_at: dto.createdAt.toISOString(),
      updated_at: dto.updatedAt.toISOString(),
    };
  }
}

import { Injectable } from '@nestjs/common';
import { TransactionHost } from '../../../shared/infrastructure/database/transaction-host';
import type { MerchantBranding, MerchantBrandingReader } from '../public-api';

/**
 * Minimal public-facing merchant branding reader used by the hosted checkout
 * page. Returns only the fields that are safe to show without authentication;
 * contact and KYC data are never selected.
 */
@Injectable()
export class PrismaMerchantBrandingReader implements MerchantBrandingReader {
  constructor(private readonly host: TransactionHost) {}

  async getBranding(merchantId: string): Promise<MerchantBranding | null> {
    const merchant = await this.host.client.merchant.findUnique({
      where: { id: merchantId },
      select: {
        id: true,
        displayName: true,
        brandColor: true,
        logoUrl: true,
        paymentMethods: true,
      },
    });
    if (!merchant) return null;
    return {
      merchantId: merchant.id,
      displayName: merchant.displayName,
      brandColor: merchant.brandColor,
      logoUrl: merchant.logoUrl,
      supportEmail: null,
      paymentMethods: merchant.paymentMethods,
    };
  }
}

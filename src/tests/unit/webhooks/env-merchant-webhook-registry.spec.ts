import { EnvMerchantWebhookRegistry } from '../../../modules/webhooks/infrastructure/env-merchant-webhook-registry';

describe('EnvMerchantWebhookRegistry', () => {
  const registry = new EnvMerchantWebhookRegistry({
    MERCHANT_WEBHOOK_MER_SHOP_TEST_URL: 'https://merchant.example/webhooks',
    MERCHANT_WEBHOOK_MER_SHOP_TEST_SECRET: 'whsec_test_1',
    MERCHANT_WEBHOOK_MER_SHOP_LIVE_URL: 'https://merchant.example/live',
  });

  it('returns the url and secret for a configured merchant and mode', async () => {
    await expect(registry.findFor('mer_shop', 'test')).resolves.toEqual({
      url: 'https://merchant.example/webhooks',
      signingSecret: 'whsec_test_1',
    });
  });

  it('returns null when the url or secret for that mode is missing', async () => {
    await expect(registry.findFor('mer_shop', 'live')).resolves.toBeNull();
    await expect(registry.findFor('mer_other', 'test')).resolves.toBeNull();
  });
});

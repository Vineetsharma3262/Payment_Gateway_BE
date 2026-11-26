import { Controller, Get, Inject, Param } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiParam, ApiTags } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import type { GetHostedCheckoutSessionUseCase } from '../../application/use-cases/get-hosted-checkout-session.use-case';
import { GET_HOSTED_CHECKOUT_SESSION_USE_CASE } from '../../orders.tokens';
import { HostedCheckoutSessionResponse } from '../response-dto/hosted-checkout-session.response';

/**
 * Public read model powering the hosted checkout page. Unauthenticated:
 * knowing the session id (== order id, handed to the merchant on POST
 * /orders) is the capability. The response never includes contact or KYC
 * data, and aggregator identifiers are hidden behind Nimbus's own ids.
 *
 * Not throttled: the hosted page polls this during a UPI collect flow
 * (customer takes 10-30s on the UPI app). The global `defaultThrottle` would
 * fire-rate-limit a legitimate customer's own device.
 */
@ApiTags('Checkout')
@SkipThrottle()
@Controller({ path: 'checkout/sessions', version: '1' })
export class HostedCheckoutController {
  constructor(
    @Inject(GET_HOSTED_CHECKOUT_SESSION_USE_CASE)
    private readonly getSession: GetHostedCheckoutSessionUseCase,
  ) {}

  @Get(':orderId')
  @ApiOperation({
    summary: 'Read a hosted checkout session',
    description:
      'Public, read-only. The session id is the order id returned by POST /orders. Safe to call from the browser.',
  })
  @ApiParam({ name: 'orderId', example: 'ord_3fZk9Qm2LxV8pR1sT4uW6yA0' })
  @ApiOkResponse({ type: HostedCheckoutSessionResponse })
  async retrieve(@Param('orderId') orderId: string): Promise<HostedCheckoutSessionResponse> {
    const dto = await this.getSession.execute({ orderId });
    return HostedCheckoutSessionResponse.from(dto);
  }
}

/** Wire shapes used by the adapter only. Never exported beyond the settlehub folder. */

export type SettleHubPayinStatus =
  | 'pending'
  | 'processing'
  | 'success'
  | 'failed'
  | 'reversed';

/** Request body for POST /payin/create. */
export interface SettleHubCreatePayinRequest {
  collection_id: string;
  order_id: string;
  amount: string;
  customer_name?: string;
  customer_email?: string;
  customer_mobile?: string;
  customer_ip?: string;
  payment_mode: 'UPI';
  /** SHA-512( collection_id | amount | order_id | salt ) — order confirmed 2026-11-25. */
  hash: string;
}

export interface SettleHubCreatePayinResponse {
  status: boolean;
  data: {
    transaction_id: string;
    order_id: string;
    amount: string;
    fee: string;
    status: SettleHubPayinStatus;
    payment_url: string;
    upi_intent: string;
    expires_at: string;
  };
}

export interface SettleHubPayinStatusResponse {
  status: boolean;
  data: {
    transaction_id: string;
    order_id: string;
    amount: string;
    status: SettleHubPayinStatus;
    utr: string | null;
    payment_mode: 'UPI';
    message: string | null;
  };
}

/** Body of the payin.update callback that SettleHub POSTs to the callback URL. */
export interface SettleHubWebhookEnvelope {
  event: 'payin.update';
  datetime: string;
  environment: 'test' | 'live';
  data: {
    status: SettleHubPayinStatus;
    transaction: {
      amount: string;
      order_id: string;
      transaction_id: string;
      utr: string | null;
      payment_mode: 'UPI';
      status: SettleHubPayinStatus;
      message: string | null;
      /** SHA-512( collection_id | order_id | amount | status | salt ). */
      hash: string;
    };
  };
}

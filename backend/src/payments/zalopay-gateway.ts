import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac } from 'node:crypto';
import type { Payment } from '../../generated/prisma/client';

export const paymentWindow = 300_000;
export function orderId(row: Pick<Payment, 'createdAt' | 'requestId'>) {
  const date = new Date(row.createdAt.getTime() + 7 * 3600_000)
    .toISOString()
    .slice(2, 10)
    .replaceAll('-', '');
  return date + '_' + row.requestId.replaceAll('-', '');
}

interface Reply {
  return_code: number;
  sub_return_code: number;
  is_processing?: boolean;
  amount?: number;
  zp_trans_id?: string;
  order_url?: string;
  return_message?: string;
  refund_id?: string;
}

/** Vietnam calendar date as yymmdd (ZaloPay merchant IDs must start with the current date). */
export function vnDate(at = new Date()) {
  return new Date(at.getTime() + 7 * 3600_000).toISOString().slice(2, 10).replaceAll('-', '');
}

@Injectable()
export class ZaloPayGateway {
  constructor(private readonly config: ConfigService) {}

  get appId() {
    return this.config.get<string>('ZALOPAY_APP_ID') || '';
  }
  get enabled() {
    const db = new URL(this.config.getOrThrow<string>('DATABASE_URL'));
    return (
      this.config.get('NODE_ENV') !== 'production' &&
      !!this.appId &&
      !!this.config.get('ZALOPAY_KEY1') &&
      decodeURIComponent(db.pathname.slice(1)) === this.config.get('ZALOPAY_SANDBOX_DATABASE')
    );
  }

  private sign(parts: (string | number)[]) {
    return createHmac('sha256', this.config.getOrThrow<string>('ZALOPAY_KEY1'))
      .update(parts.join('|'))
      .digest('hex');
  }
  private async post(
    action: 'create' | 'query' | 'cancel' | 'refund' | 'query_refund',
    body: Record<string, string>,
  ): Promise<Reply> {
    if (!this.enabled)
      throw new ServiceUnavailableException('ZaloPay Sandbox is disabled for this database.');
    const response = await fetch('https://sb-openapi.zalopay.vn/v2/' + action, {
      method: 'POST',
      body: new URLSearchParams(body),
      redirect: 'error',
      signal: AbortSignal.timeout(6000),
    });
    if (!response.ok) throw new Error('ZaloPay Sandbox HTTP ' + response.status);
    // Node 22 exposes the original numeric token before JavaScript rounds a 64-bit receipt.
    const result = JSON.parse(
      await response.text(),
      (field: string, value: unknown, context?: { source?: string }) =>
        (field === 'zp_trans_id' || field === 'refund_id') && typeof value === 'number' ? context?.source : value,
    );
    if (!Number.isInteger(result?.return_code) || !Number.isInteger(result.sub_return_code))
      throw new Error('Invalid ZaloPay Sandbox response.');
    return result;
  }

  create(row: Payment) {
    const app_id = this.appId,
      app_trans_id = orderId(row),
      app_user = 'RetailSensePOS';
    const app_time = String(row.createdAt.getTime()),
      amount = String(row.amount);
    const embed_data = JSON.stringify({ preferred_payment_method: ['zalopay_wallet'] }),
      item = '[]';
    return this.post('create', {
      app_id,
      app_trans_id,
      app_user,
      app_time,
      amount,
      embed_data,
      item,
      description: 'RetailSense Sandbox ' + app_trans_id,
      bank_code: '',
      expire_duration_seconds: '300',
      mac: this.sign([app_id, app_trans_id, app_user, amount, app_time, embed_data, item]),
    });
  }
  /**
   * Full refund of a verified wallet payment. ZaloPay only acknowledges the request here
   * (return_code 3 = processing); the result comes from queryRefund.
   */
  refund(input: { mRefundId: string; zpTransId: string; amount: number; description: string }) {
    const app_id = this.appId,
      amount = String(input.amount),
      timestamp = String(Date.now());
    return this.post('refund', {
      app_id,
      m_refund_id: input.mRefundId,
      zp_trans_id: input.zpTransId,
      amount,
      timestamp,
      description: input.description,
      mac: this.sign([app_id, input.zpTransId, amount, input.description, timestamp]),
    });
  }
  queryRefund(mRefundId: string) {
    const app_id = this.appId,
      timestamp = String(Date.now());
    return this.post('query_refund', {
      app_id,
      m_refund_id: mRefundId,
      timestamp,
      mac: this.sign([app_id, mRefundId, timestamp]),
    });
  }
  status(action: 'cancel' | 'query', row: Payment) {
    const app_trans_id = orderId(row),
      app_id = this.appId;
    return this.post(action, {
      app_id,
      app_trans_id,
      mac: this.sign([app_id, app_trans_id, this.config.getOrThrow<string>('ZALOPAY_KEY1')]),
    });
  }
}

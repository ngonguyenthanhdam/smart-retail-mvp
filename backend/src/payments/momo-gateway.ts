import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import type { MomoPayment } from '../../generated/prisma/client';
import { sandboxOrigin, type MomoConfig } from './momo-config';
import { qrFormat } from './momo-qr.cjs';

const createKeys = [
  'accessKey',
  'amount',
  'extraData',
  'ipnUrl',
  'orderId',
  'orderInfo',
  'partnerCode',
  'redirectUrl',
  'requestId',
  'requestType',
];
const queryKeys = ['accessKey', 'orderId', 'partnerCode', 'requestId'];
const ipnKeys = [
  'accessKey',
  'amount',
  'extraData',
  'message',
  'orderId',
  'orderInfo',
  'orderType',
  'partnerCode',
  'payType',
  'requestId',
  'responseTime',
  'resultCode',
  'transId',
];
const createResponseKeys = [
  'accessKey',
  'amount',
  'message',
  'orderId',
  'partnerCode',
  'payUrl',
  'requestId',
  'responseTime',
  'resultCode',
];
type Fields = Record<string, unknown>;

function signature(config: MomoConfig, fields: Fields, keys: string[]) {
  const data: Fields = { ...fields, accessKey: config.accessKey };
  const raw = keys
    .map((key) => {
      const value = data[key];
      if (typeof value !== 'string' && !(typeof value === 'number' && Number.isSafeInteger(value)))
        throw new BadRequestException('Invalid MoMo data.');
      return key + '=' + value;
    })
    .join('&');
  return createHmac('sha256', config.secretKey).update(raw, 'utf8').digest('hex');
}
function verify(config: MomoConfig, data: Fields, keys: string[]) {
  if (
    typeof data.signature !== 'string' ||
    !/^[0-9a-f]{64}$/i.test(data.signature) ||
    !timingSafeEqual(
      Buffer.from(signature(config, data, keys), 'hex'),
      Buffer.from(data.signature, 'hex'),
    )
  )
    throw new ForbiddenException('Invalid payment signature.');
}
function integer(value: unknown) {
  return (
    (typeof value === 'number' && Number.isSafeInteger(value)) ||
    (typeof value === 'string' && /^\d+$/.test(value) && Number.isSafeInteger(Number(value)))
  );
}
export const orderInfo = (id: string) => 'RetailSense ' + id;

export function validateResult(row: MomoPayment, data: Fields, requestId: string) {
  if (
    data.partnerCode !== row.partnerCode ||
    data.orderId !== row.id ||
    data.requestId !== requestId ||
    !integer(data.amount) ||
    Number(data.amount) !== row.amount ||
    !Number.isSafeInteger(data.resultCode)
  )
    throw new BadRequestException('Payment reference or amount mismatch.');
  const code = Number(data.resultCode);
  const trans = data.transId;
  if (
    code === 0 &&
    !(
      (typeof trans === 'number' && Number.isSafeInteger(trans) && trans > 0) ||
      (typeof trans === 'string' && /^[1-9]\d{0,18}$/.test(trans))
    )
  )
    throw new BadRequestException('Missing payment transaction reference.');
  return { code, transId: code === 0 ? String(trans) : null };
}

@Injectable()
export class MomoGateway {
  constructor(private readonly configService: ConfigService) {}
  get config() {
    return this.configService.get<MomoConfig | null>('MOMO_CONFIG') ?? null;
  }
  registerInfo() {
    if (this.configService.get('MOMO_MODE') !== 'public_sandbox') return {};
    const reason = this.configService.get('MOMO_ENABLED') !== 'true' ? 'disabled' : 'configuration';
    return { mode: 'public_sandbox', ...(!this.config ? { reason } : {}) };
  }
  ready() {
    const config = this.config;
    if (!config)
      throw new ServiceUnavailableException({
        code: 'MOMO_UNAVAILABLE',
        message: 'MoMo QR is unavailable.',
      });
    return config;
  }
  private async post(path: 'create' | 'query', fields: Fields, keys: string[]) {
    const config = this.ready();
    const response = await fetch(sandboxOrigin + '/v2/gateway/api/' + path, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(32000),
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...fields, lang: 'vi', signature: signature(config, fields, keys) }),
    });
    if (!response.ok) throw new Error('MoMo service unavailable');
    // Node 22 exposes the original JSON numeral to the reviver. MoMo transId is a Long.
    const data: Fields = JSON.parse(await response.text(), (name, value: unknown, context?: { source?: string }) =>
      name === 'transId' && typeof value === 'number' ? (context?.source ?? value) : value);
    if (
      !data ||
      data.partnerCode !== config.partnerCode ||
      data.orderId !== fields.orderId ||
      data.requestId !== fields.requestId ||
      !Number.isSafeInteger(data.resultCode)
    )
      throw new Error('Invalid MoMo response');
    return data;
  }
  async create(row: MomoPayment) {
    const data = await this.post(
      'create',
      {
        partnerCode: row.partnerCode,
        orderId: row.id,
        requestId: row.requestId,
        orderInfo: orderInfo(row.id),
        amount: row.amount,
        ipnUrl: row.ipnUrl,
        redirectUrl: row.redirectUrl,
        requestType: 'captureWallet',
        extraData: '',
        autoCapture: true,
      },
      createKeys,
    );
    if (data.signature !== undefined) verify(this.ready(), data, createResponseKeys);
    if (!integer(data.amount) || Number(data.amount) !== row.amount)
      throw new Error('Invalid MoMo amount');
    return {
      code: Number(data.resultCode),
      qr:
        typeof data.qrCodeUrl === 'string' &&
        data.qrCodeUrl.trim() &&
        Buffer.byteLength(data.qrCodeUrl) <= 2200 &&
        (this.ready().mode !== 'public_sandbox' ||
          ['dynamic-emv', 'sandbox-url', 'momo-scan'].includes(qrFormat(data.qrCodeUrl, row.amount, row.id, row.partnerCode)))
          ? data.qrCodeUrl
          : null,
    };
  }
  async query(row: MomoPayment) {
    const requestId = randomUUID();
    const data = await this.post(
      'query',
      { partnerCode: row.partnerCode, orderId: row.id, requestId },
      queryKeys,
    );
    // Unknown order is not a terminal order result. It may follow an interrupted Create.
    if (data.resultCode === 42) return { code: 42, transId: null };
    // An acknowledged Create can expire with all three references echoed but no amount.
    if (data.resultCode === 1005 && data.amount == null && (row.resultCode === 0 || row.qrData)
        && data.partnerCode === row.partnerCode) return { code: 1005, transId: null };
    return validateResult(row, data, requestId);
  }
  notification(input: unknown) {
    if (!input || typeof input !== 'object' || Array.isArray(input))
      throw new BadRequestException();
    const data = input as Fields;
    const config = this.ready();
    verify(config, data, ipnKeys);
    if (
      data.partnerCode !== config.partnerCode ||
      data.orderType !== 'momo_wallet' ||
      data.orderInfo !== orderInfo(String(data.orderId)) ||
      data.extraData !== ''
    )
      throw new BadRequestException('Invalid payment notification.');
    return data;
  }
}

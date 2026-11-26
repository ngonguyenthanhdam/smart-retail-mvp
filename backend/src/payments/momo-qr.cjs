'use strict';
const origin = 'https://test-payment.momo.vn';

function sandboxUrl(value) {
  if (typeof value !== 'string' || /\s/.test(value) || !URL.canParse(value)) return false;
  const url = new URL(value);
  return url.origin === origin && !url.username && !url.password && url.pathname !== '/';
}

// MoMo also documents EMV QR text. Validate its dynamic indicator, currency and CRC.
function dynamicEmv(value, expectedAmount) {
  const bytes = Buffer.from(value);
  const tags = new Map();
  for (let i = 0; i < bytes.length;) {
    const head = bytes.subarray(i, i + 4).toString();
    if (!/^\d{4}$/.test(head)) return false;
    const tag = head.slice(0, 2);
    const end = i + 4 + Number(head.slice(2));
    if (end > bytes.length || tags.has(tag) || (tag === '63' && end !== bytes.length)) return false;
    tags.set(tag, bytes.subarray(i + 4, end).toString());
    i = end;
  }
  let crc = 0xffff;
  for (const byte of bytes.subarray(0, -4)) {
    crc ^= byte << 8;
    for (let bit = 0; bit < 8; bit++) crc = ((crc << 1) ^ ((crc & 0x8000) ? 0x1021 : 0)) & 0xffff;
  }
  return tags.get('00') === '01' && tags.get('01') === '12' && tags.get('53') === '704'
    && (!tags.has('54') || new RegExp('^' + expectedAmount + '(?:\\.0{1,2})?$').test(tags.get('54')))
    && crc.toString(16).padStart(4, '0').toUpperCase() === tags.get('63');
}

function qrFormat(value, expectedAmount, orderId, partnerCode) {
  if (value === undefined || value === null || value === '') return 'absent';
  if (typeof value !== 'string' || Buffer.byteLength(value) > 2200 || /\p{Cc}/u.test(value)) return 'unrecognized';
  if (sandboxUrl(value)) return 'sandbox-url';
  if (value.startsWith('momo://app?') && orderId && partnerCode && !/\s/.test(value)) {
    const url = new URL(value);
    const p = url.searchParams;
    const sid = Buffer.from(partnerCode + '|' + orderId).toString('base64url');
    if (!url.hash && new Set(p.keys()).size === p.size && p.get('action') === 'payWithApp'
        && p.get('serviceType') === 'qr' && p.get('isScanQR') === 'true'
        && p.get('v') === '3.0' && p.get('sid')?.replace(/=+$/, '') === sid) return 'momo-scan';
  }
  if (value.startsWith('000201') && dynamicEmv(value, expectedAmount)) return 'dynamic-emv';
  return 'unrecognized';
}

module.exports = { qrFormat, sandboxUrl };

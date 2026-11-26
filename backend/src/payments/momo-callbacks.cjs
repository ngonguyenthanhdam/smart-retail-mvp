'use strict';

function callbackUrls(ipnValue, redirectValue) {
  if (!ipnValue || !redirectValue) throw new Error('MOMO_IPN_URL and MOMO_REDIRECT_URL are required');
  const ipn = new URL(ipnValue);
  const redirect = new URL(redirectValue);
  if (ipn.protocol !== 'https:' || !/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(ipn.hostname) ||
      /(?:^|\.)(?:localhost|local|internal|invalid|example|test)$/i.test(ipn.hostname) ||
      ipn.pathname !== '/payments/momo/ipn' || ipn.search || ipn.hash || ipn.username || ipn.password)
    throw new Error('MOMO_IPN_URL must be a public HTTPS URL for the MoMo IPN endpoint');
  if (!(redirect.protocol === 'https:' ||
      (redirect.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(redirect.hostname))) ||
      redirect.username || redirect.password || redirect.hash)
    throw new Error('MOMO_REDIRECT_URL must be HTTPS or localhost HTTP');
  return { ipnUrl: ipn.href, redirectUrl: redirect.href };
}
module.exports = { callbackUrls };

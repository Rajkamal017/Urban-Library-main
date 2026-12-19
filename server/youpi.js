import crypto from 'node:crypto';

function trimTrailingSlash(url) {
  return String(url || '').trim().replace(/\/+$/, '');
}

function getYoupiSettings() {
  const apiUrl = trimTrailingSlash(process.env.YOUPI_API_URL);
  const checkoutBaseUrl = trimTrailingSlash(process.env.YOUPI_CHECKOUT_URL) || apiUrl;
  const merchantId = String(process.env.YOUPI_MERCHANT_ID || '').trim();
  const apiKey = String(
    process.env.YOUPI_MERCHANT_API_KEY || process.env.YOUPI_API_KEY || ''
  ).trim();
  const webhookSecret = String(process.env.YOUPI_WEBHOOK_SECRET || '').trim();
  const autoActivateOnObserved =
    String(process.env.YOUPI_AUTO_ACTIVATE_ON_OBSERVED ?? 'true').toLowerCase() !== 'false';

  return {
    apiUrl,
    checkoutBaseUrl,
    merchantId,
    apiKey,
    webhookSecret,
    autoActivateOnObserved,
  };
}

export function getYoupiPublicConfig() {
  const { apiUrl, checkoutBaseUrl, autoActivateOnObserved } = getYoupiSettings();
  const enabled = Boolean(apiUrl);
  return {
    enabled,
    checkout_url: enabled ? checkoutBaseUrl : null,
    auto_activate_on_observed: autoActivateOnObserved,
  };
}

function buildAuthHeaders({ merchantId, apiKey, idempotencyKey } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (merchantId) headers['X-Merchant-Id'] = merchantId;
  if (apiKey) {
    headers['X-Merchant-Key'] = apiKey;
    headers.Authorization = `Bearer ${apiKey}`;
    headers['x-api-key'] = apiKey;
  }
  if (idempotencyKey) headers['Idempotency-Key'] = String(idempotencyKey);
  return headers;
}

function resolveCheckoutUrl(rawUrl, paymentId, checkoutBaseUrl) {
  const trimmed = String(rawUrl || '').trim();
  if (trimmed) {
    if (/^https?:\/\//i.test(trimmed)) return trimmed;
    if (trimmed.startsWith('/')) return `${checkoutBaseUrl}${trimmed}`;
    return `${checkoutBaseUrl}/${trimmed}`;
  }
  return paymentId ? `${checkoutBaseUrl}/checkout/${encodeURIComponent(paymentId)}` : null;
}

function timingSafeHexEqual(expectedHex, actualHex) {
  const a = Buffer.from(String(expectedHex || '').trim().toLowerCase(), 'utf8');
  const b = Buffer.from(String(actualHex || '').trim().toLowerCase(), 'utf8');
  if (a.length === 0 || a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

/**
 * Create a YouPI-PG payment session via POST /api/v1/payments.
 */
export async function createYoupiPayment({
  orderId,
  amountRupees,
  customerName,
  customerPhone,
  returnUrl,
  metadata = {},
}) {
  const { apiUrl, checkoutBaseUrl, merchantId, apiKey } = getYoupiSettings();
  if (!apiUrl) {
    throw new Error('YouPI-PG is not configured on the server.');
  }

  const amountNum = Number(amountRupees);
  const amountPaise = Math.round(amountNum * 100);
  if (!Number.isFinite(amountPaise) || amountPaise < 100) {
    throw new Error('Invalid payment amount for YouPI-PG.');
  }

  const response = await fetch(`${apiUrl}/api/v1/payments`, {
    method: 'POST',
    headers: buildAuthHeaders({ merchantId, apiKey, idempotencyKey: orderId }),
    body: JSON.stringify({
      orderId: String(orderId),
      amount: (amountPaise / 100).toFixed(2),
      amountPaise,
      currency: 'INR',
      customer: {
        name: String(customerName || '').trim(),
        phoneNumber: String(customerPhone || '').trim(),
      },
      returnUrl,
      metadata,
    }),
  });

  const data = await response.json().catch(() => ({}));
  const paymentId = data.paymentId || data.id || data.data?.paymentId || data.data?.id;
  const rawCheckoutUrl = data.checkoutUrl || data.checkout_url || data.data?.checkoutUrl;

  if (!response.ok || !paymentId) {
    const rawMsg =
      data?.message || data?.error?.message || data?.error || 'Failed to create YouPI-PG payment.';
    const err = new Error(
      `YouPI-PG: ${typeof rawMsg === 'string' ? rawMsg : 'Failed to create payment.'}`
    );
    err.status = response.status >= 400 && response.status < 500 && response.status !== 401 ? response.status : 502;
    err.expose = true;
    throw err;
  }

  return {
    paymentId: String(paymentId),
    orderId: String(data.orderId || orderId),
    amountPaise: Number(data.amountPaise || amountPaise),
    status: String(data.status || 'INITIATED').toUpperCase(),
    checkoutUrl: resolveCheckoutUrl(rawCheckoutUrl, paymentId, checkoutBaseUrl),
  };
}

/**
 * Fetch current payment session state directly from YouPI-PG Core API.
 */
export async function fetchYoupiPaymentStatus(paymentId) {
  const { apiUrl, merchantId, apiKey } = getYoupiSettings();
  if (!apiUrl || !paymentId) {
    throw new Error('YouPI-PG payment lookup unavailable.');
  }

  const response = await fetch(`${apiUrl}/api/v1/payments/${encodeURIComponent(paymentId)}`, {
    method: 'GET',
    headers: buildAuthHeaders({ merchantId, apiKey }),
  });

  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const msg = data?.message || data?.error || 'Unable to fetch YouPI-PG payment status.';
    throw new Error(typeof msg === 'string' ? msg : 'Unable to fetch YouPI-PG payment status.');
  }

  const payload = data.data || data;
  return {
    paymentId: String(payload.paymentId || payload.id || paymentId),
    orderId: payload.orderId ? String(payload.orderId) : null,
    status: String(payload.status || '').toUpperCase(),
    settlementState: payload.settlementState ? String(payload.settlementState).toUpperCase() : null,
    utr: payload.utr ? String(payload.utr).trim() : null,
    amountPaise:
      payload.amountPaise !== undefined && payload.amountPaise !== null
        ? Number(payload.amountPaise)
        : payload.amount !== undefined
        ? Math.round(Number(payload.amount) * 100)
        : null,
    method: payload.method ? String(payload.method).toUpperCase() : 'UPI',
  };
}

/**
 * Verify X-Gateway-Signature HMAC-SHA256 header against raw request body.
 */
export function verifyYoupiWebhookSignature(rawBodyBuffer, signatureHeader) {
  const { webhookSecret } = getYoupiSettings();
  if (!webhookSecret || !rawBodyBuffer || !signatureHeader) return false;

  const expectedHex = crypto
    .createHmac('sha256', webhookSecret)
    .update(rawBodyBuffer)
    .digest('hex');

  const rawSig = String(signatureHeader).trim();
  const actualHex = rawSig.toLowerCase().startsWith('sha256=') ? rawSig.slice(7) : rawSig;
  return timingSafeHexEqual(expectedHex, actualHex);
}

/**
 * Evaluate whether a YouPI-PG status/event should activate membership.
 */
export function classifyYoupiOutcome({ status, event, settlementState }) {
  const { autoActivateOnObserved } = getYoupiSettings();
  const code = String(event || status || '').toUpperCase();
  const settlement = String(settlementState || '').toUpperCase();

  if (code === 'RECONCILED' || settlement === 'RECONCILED') {
    return 'reconciled';
  }
  if (code === 'SUCCESS' || code === 'PAID' || code === 'COMPLETED') {
    return 'paid';
  }
  if (code === 'OBSERVED_SUCCESS') {
    return autoActivateOnObserved ? 'observed_paid' : 'observed_pending';
  }
  if (code === 'FAILED' || code === 'EXPIRED' || code === 'CANCELLED') {
    return code.toLowerCase();
  }
  return 'pending';
}

export function doesAmountMatchRupees(expectedRupees, receivedPaise) {
  if (receivedPaise === null || receivedPaise === undefined || Number.isNaN(Number(receivedPaise))) {
    return true;
  }
  const expectedPaise = Math.round(Number(expectedRupees) * 100);
  return Math.abs(expectedPaise - Number(receivedPaise)) <= 1;
}

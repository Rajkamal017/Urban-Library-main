import crypto from 'node:crypto';

function getCredentials() {
  const keyId = String(process.env.RAZORPAY_KEY_ID || '').trim();
  const keySecret = String(process.env.RAZORPAY_KEY_SECRET || '').trim();
  const webhookSecret = String(process.env.RAZORPAY_WEBHOOK_SECRET || '').trim();
  return { keyId, keySecret, webhookSecret };
}

export function getRazorpayPublicConfig() {
  const { keyId, keySecret } = getCredentials();
  const enabled = Boolean(keyId && keySecret);
  return {
    enabled,
    key_id: enabled ? keyId : null,
    mode: keyId.startsWith('rzp_test_') ? 'test' : 'live',
  };
}

function timingSafeHexEqual(expectedHex, actualHex) {
  const a = Buffer.from(String(expectedHex || '').trim(), 'utf8');
  const b = Buffer.from(String(actualHex || '').trim(), 'utf8');
  if (a.length === 0 || a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export async function createRazorpayOrder({ amountRupees, receipt, notes = {} }) {
  const { keyId, keySecret } = getCredentials();
  if (!keyId || !keySecret) {
    throw new Error('Razorpay is not configured on the server.');
  }

  const amountPaise = Math.round(Number(amountRupees) * 100);
  if (!Number.isFinite(amountPaise) || amountPaise < 100) {
    throw new Error('Invalid payment amount for Razorpay.');
  }

  const authHeader = Buffer.from(`${keyId}:${keySecret}`).toString('base64');
  const response = await fetch('https://api.razorpay.com/v1/orders', {
    method: 'POST',
    headers: {
      Authorization: `Basic ${authHeader}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      amount: amountPaise,
      currency: 'INR',
      receipt: String(receipt).slice(0, 40),
      notes,
    }),
  });

  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.id) {
    const msg = data?.error?.description || data?.error?.reason || 'Failed to create Razorpay order.';
    throw new Error(msg);
  }

  return data;
}

export function verifyRazorpayPaymentSignature({ orderId, paymentId, signature }) {
  const { keySecret } = getCredentials();
  if (!keySecret || !orderId || !paymentId || !signature) return false;

  const expected = crypto
    .createHmac('sha256', keySecret)
    .update(`${orderId}|${paymentId}`)
    .digest('hex');

  return timingSafeHexEqual(expected, signature);
}

export function verifyRazorpayWebhookSignature(rawBodyBuffer, signatureHeader) {
  const { webhookSecret } = getCredentials();
  if (!webhookSecret || !rawBodyBuffer || !signatureHeader) return false;

  const expected = crypto
    .createHmac('sha256', webhookSecret)
    .update(rawBodyBuffer)
    .digest('hex');

  return timingSafeHexEqual(expected, signatureHeader);
}

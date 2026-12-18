import express from 'express';
import cors from 'cors';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pool, getTodayStr, formatTimeNow } from './db.js';
import { ensureSchema } from './migrate.js';
import {
  attachAuth,
  clearSessionCookie,
  generateTempPin,
  hashPin,
  isHashedPin,
  LOCKOUT_DURATION_MS,
  MAX_LOGIN_ATTEMPTS,
  requireOwner,
  requireSelfOrOwner,
  setSessionCookie,
  validateNewPassword,
  verifyOwnerCredentials,
  verifyPin,
} from './auth.js';
import {
  createRazorpayOrder,
  getRazorpayPublicConfig,
  verifyRazorpayPaymentSignature,
  verifyRazorpayWebhookSignature,
} from './razorpay.js';
import {
  classifyYoupiOutcome,
  createYoupiPayment,
  doesAmountMatchRupees,
  fetchYoupiPaymentStatus,
  getYoupiPublicConfig,
  verifyYoupiWebhookSignature,
} from './youpi.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const PORT = process.env.PORT || 3001;

function asyncHandler(fn) {
  return (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
}

app.set('trust proxy', 1);
app.use(cors({ origin: true, credentials: true }));

// Razorpay webhook needs exact raw JSON body for HMAC verification
app.post(
  '/api/webhooks/razorpay',
  express.raw({ type: 'application/json' }),
  asyncHandler(async (req, res) => {
    const signature = req.headers['x-razorpay-signature'];
    if (!verifyRazorpayWebhookSignature(req.body, signature)) {
      return res.status(401).json({ ok: false, message: 'Invalid Razorpay webhook signature.' });
    }
    const event = JSON.parse(req.body.toString('utf8'));
    if (event?.event === 'payment.captured' || event?.event === 'order.paid') {
      const payEntity = event?.payload?.payment?.entity;
      const orderId = payEntity?.order_id || event?.payload?.order?.entity?.id;
      const paymentId = payEntity?.id;
      if (orderId && paymentId) {
        await fulfillRazorpayOrder(orderId, paymentId);
      }
    }
    res.json({ ok: true });
  })
);

// YouPI-PG webhook needs exact raw JSON body for X-Gateway-Signature HMAC-SHA256 verification
app.post(
  '/api/webhooks/youpi',
  express.raw({ type: 'application/json' }),
  asyncHandler(async (req, res) => {
    const signature = req.headers['x-gateway-signature'];
    if (!verifyYoupiWebhookSignature(req.body, signature)) {
      return res.status(401).json({ ok: false, message: 'Invalid YouPI-PG webhook signature.' });
    }

    let event;
    try {
      event = JSON.parse(req.body.toString('utf8'));
    } catch {
      return res.status(400).json({ ok: false, message: 'Invalid JSON payload.' });
    }

    const eventName = event?.event || req.headers['x-gateway-event'];
    const orderId = event?.orderId ? String(event.orderId) : null;
    const paymentId = event?.paymentId ? String(event.paymentId) : null;

    if (!orderId && !paymentId) {
      return res.status(400).json({ ok: false, message: 'Missing orderId or paymentId.' });
    }

    await processYoupiOutcome({
      orderId,
      paymentId,
      event: eventName,
      status: event?.status,
      settlementState: event?.settlementState,
      utr: event?.utr,
      amountPaise:
        event?.amountPaise !== undefined && event?.amountPaise !== null
          ? Number(event.amountPaise)
          : event?.amount !== undefined
          ? Math.round(Number(event.amount) * 100)
          : null,
    });

    res.json({ ok: true, received: true });
  })
);

app.use(express.json());
app.use(attachAuth);

app.get(
  '/api/health',
  asyncHandler(async (_req, res) => {
    await pool.query('SELECT 1');
    res.json({ ok: true, db: 'connected', today: getTodayStr() });
  })
);

function sanitizeStudent(row) {
  if (!row) return null;
  const { pin: _pin, ...safe } = row;
  return safe;
}

async function getSettingsMap() {
  const { rows } = await pool.query('SELECT key, value FROM settings');
  const map = {};
  for (const r of rows) map[r.key] = r.value;
  return map;
}

function addDaysToDateStr(dateStr, days) {
  const todayStr = getTodayStr();
  const baseStr = dateStr && dateStr > todayStr ? dateStr : todayStr;
  const [y, m, d] = baseStr.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  dt.setDate(dt.getDate() + days);
  const yyyy = dt.getFullYear();
  const mm = String(dt.getMonth() + 1).padStart(2, '0');
  const dd = String(dt.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

function daysBetween(fromStr, toStr) {
  const [y1, m1, d1] = fromStr.split('-').map(Number);
  const [y2, m2, d2] = toStr.split('-').map(Number);
  const a = new Date(y1, m1 - 1, d1);
  const b = new Date(y2, m2 - 1, d2);
  return Math.round((b - a) / (1000 * 60 * 60 * 24));
}

async function computeOccupancy(settings) {
  const today = getTodayStr();
  const [{ rows: activeStudents }, { rows: lockerCounts }] = await Promise.all([
    pool.query(
      "SELECT shift FROM students WHERE status = 'active' AND valid_till >= $1",
      [today]
    ),
    pool.query("SELECT COUNT(*)::int AS c FROM lockers WHERE status = 'available'"),
  ]);

  let morningOccupied = 0;
  let eveningOccupied = 0;
  for (const s of activeStudents) {
    if (s.shift === 'Morning' || s.shift === 'Full Day') morningOccupied++;
    if (s.shift === 'Evening' || s.shift === 'Full Day') eveningOccupied++;
  }

  const totalMorning = Number(settings.total_morning_seats || 50);
  const totalEvening = Number(settings.total_evening_seats || 50);
  const availableLockers = lockerCounts[0]?.c || 0;

  return {
    morning_occupied: morningOccupied,
    evening_occupied: eveningOccupied,
    total_morning_seats: totalMorning,
    total_evening_seats: totalEvening,
    morning_available: Math.max(0, totalMorning - morningOccupied),
    evening_available: Math.max(0, totalEvening - eveningOccupied),
    available_lockers: availableLockers,
  };
}

function formatPlanLabel(planType) {
  if (planType === 'monthly_full') return 'Monthly · Full Day';
  if (planType === 'quarterly') return '3 Months Saver';
  return 'Monthly · Shift Wise';
}

function calculatePlanBaseFee(settings, planType) {
  if (planType === 'monthly_full') return Number(settings.price_monthly_full || 1000);
  if (planType === 'quarterly') return Number(settings.price_quarterly || 2800);
  return Number(settings.price_monthly_shift || 700);
}

async function prepareJoinPayload(body) {
  const {
    name,
    phone,
    pin = '1234',
    exam_goal = 'Competitive Exam',
    plan_type = 'monthly_shift',
    shift = 'Morning',
    include_locker = false,
  } = body || {};

  if (!name || !name.trim()) {
    return { errorStatus: 400, errorMessage: 'Please enter your full name.' };
  }
  const cleanPhone = String(phone || '').replace(/\D/g, '').slice(-10);
  if (cleanPhone.length < 10) {
    return { errorStatus: 400, errorMessage: 'Please enter a valid 10-digit mobile number.' };
  }
  const pinCheck = validateNewPassword(pin);
  if (!pinCheck.ok) {
    return { errorStatus: 400, errorMessage: pinCheck.message };
  }

  const { rows: existing } = await pool.query('SELECT id FROM students WHERE phone = $1', [
    cleanPhone,
  ]);
  if (existing.length > 0) {
    return {
      errorStatus: 409,
      errorMessage: 'This mobile number is already registered. Please sign in to renew.',
    };
  }

  const settings = await getSettingsMap();
  const months = plan_type === 'quarterly' ? 3 : 1;
  const effectiveShift = plan_type === 'monthly_shift' ? shift : 'Full Day';
  const baseFee = calculatePlanBaseFee(settings, plan_type);
  const registrationFee = Number(settings.registration_fee || 100);
  const securityDeposit = Number(settings.security_deposit || 300);
  const lockerFee = include_locker ? Number(settings.locker_fee || 150) * months : 0;
  const totalAmount = baseFee + registrationFee + securityDeposit + lockerFee;

  return {
    data: {
      name: name.trim(),
      phone: cleanPhone,
      pinHash: hashPin(pinCheck.value),
      exam_goal: String(exam_goal || '').trim() || 'Competitive Exam',
      plan_type,
      effectiveShift,
      months,
      include_locker: Boolean(include_locker),
      baseFee,
      registrationFee,
      securityDeposit,
      lockerFee,
      totalAmount,
    },
  };
}

async function allocateFreeLocker(client, studentId) {
  const { rows: freeRows } = await client.query(
    "SELECT locker_no FROM lockers WHERE status = 'available' ORDER BY locker_no ASC LIMIT 1 FOR UPDATE SKIP LOCKED"
  );
  if (!freeRows[0]) return null;
  const lockerNo = freeRows[0].locker_no;
  await client.query("UPDATE lockers SET student_id = $1, status = 'occupied' WHERE locker_no = $2", [
    studentId,
    lockerNo,
  ]);
  return lockerNo;
}

async function applyGatewayOrderFulfillment(
  client,
  {
    order,
    utrNumber,
    razorpayOrderId = null,
    razorpayPaymentId = null,
    youpiOrderId = null,
    youpiPaymentId = null,
    joinNote,
    renewNote,
  }
) {
  const payload = JSON.parse(order.payload);
  const today = getTodayStr();
  const nowIso = new Date().toISOString();
  let finalStudent = null;

  if (order.kind === 'join') {
    const { rows: existingPhone } = await client.query(
      'SELECT * FROM students WHERE phone = $1 FOR UPDATE',
      [payload.phone]
    );
    if (existingPhone.length > 0) {
      const err = new Error('This mobile number is already registered.');
      err.status = 409;
      throw err;
    }

    const validTill = addDaysToDateStr(today, payload.months * 30);
    const { rows: stuRows } = await client.query(
      `INSERT INTO students (name, phone, pin, exam_goal, plan_type, shift, seat_no, locker_no, valid_till, status, whatsapp_reminder, joined_at)
       VALUES ($1, $2, $3, $4, $5, $6, NULL, NULL, $7, 'active', 1, $8)
       RETURNING *`,
      [
        payload.name,
        payload.phone,
        payload.pinHash,
        payload.exam_goal,
        payload.plan_type,
        payload.effectiveShift,
        validTill,
        today,
      ]
    );
    finalStudent = stuRows[0];

    if (payload.include_locker) {
      const lockerNo = await allocateFreeLocker(client, finalStudent.id);
      if (lockerNo) {
        const { rows: updated } = await client.query(
          'UPDATE students SET locker_no = $1 WHERE id = $2 RETURNING *',
          [lockerNo, finalStudent.id]
        );
        finalStudent = updated[0];
      }
    }

    await client.query(
      `INSERT INTO payments (student_id, student_name, amount, base_fee, registration_fee, security_deposit, locker_fee, mode, status, plan_label, shift, months, utr_number, razorpay_order_id, razorpay_payment_id, youpi_order_id, youpi_payment_id, note, created_at, paid_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'Online', 'paid', $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18)`,
      [
        finalStudent.id,
        finalStudent.name,
        payload.totalAmount,
        payload.baseFee,
        payload.registrationFee,
        payload.securityDeposit,
        payload.lockerFee,
        formatPlanLabel(payload.plan_type),
        payload.effectiveShift,
        payload.months,
        utrNumber,
        razorpayOrderId,
        razorpayPaymentId,
        youpiOrderId,
        youpiPaymentId,
        joinNote,
        nowIso,
        nowIso,
      ]
    );
  } else {
    const { rows: stuRows } = await client.query('SELECT * FROM students WHERE id = $1 FOR UPDATE', [
      order.student_id,
    ]);
    const student = stuRows[0];
    if (!student) {
      const err = new Error('Student not found for renewal.');
      err.status = 404;
      throw err;
    }

    let assignedLocker = student.locker_no;
    if (payload.wantsLocker && !assignedLocker) {
      assignedLocker = await allocateFreeLocker(client, student.id);
    }

    const baseDate =
      student.status === 'pending_cash' || student.status === 'pending_verification'
        ? student.valid_till
        : student.valid_till && student.valid_till > today
        ? student.valid_till
        : today;
    const nextValid = addDaysToDateStr(baseDate, payload.months * 30);

    const { rows: updated } = await client.query(
      "UPDATE students SET plan_type = $1, shift = $2, locker_no = $3, valid_till = $4, status = 'active' WHERE id = $5 RETURNING *",
      [payload.plan_type, payload.effectiveShift, assignedLocker, nextValid, student.id]
    );
    finalStudent = updated[0];

    await client.query(
      `INSERT INTO payments (student_id, student_name, amount, base_fee, registration_fee, security_deposit, locker_fee, mode, status, plan_label, shift, months, utr_number, razorpay_order_id, razorpay_payment_id, youpi_order_id, youpi_payment_id, note, created_at, paid_at)
       VALUES ($1, $2, $3, $4, 0, 0, $5, 'Online', 'paid', $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)`,
      [
        finalStudent.id,
        finalStudent.name,
        payload.totalAmount,
        payload.baseFee,
        payload.lockerFee,
        formatPlanLabel(payload.plan_type),
        payload.effectiveShift,
        payload.months,
        utrNumber,
        razorpayOrderId,
        razorpayPaymentId,
        youpiOrderId,
        youpiPaymentId,
        renewNote,
        nowIso,
        nowIso,
      ]
    );
  }

  return { finalStudent, nowIso };
}

async function fetchOrderStudent(client, studentId) {
  if (!studentId) return null;
  const { rows } = await client.query('SELECT * FROM students WHERE id = $1', [studentId]);
  return rows[0] || null;
}

async function fulfillRazorpayOrder(orderId, paymentId) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows: ordRows } = await client.query(
      'SELECT * FROM razorpay_orders WHERE order_id = $1 FOR UPDATE',
      [orderId]
    );
    const order = ordRows[0];
    if (!order) {
      await client.query('ROLLBACK');
      const err = new Error('Razorpay order not found.');
      err.status = 404;
      throw err;
    }

    if (order.status === 'paid') {
      const existingStudent = await fetchOrderStudent(client, order.student_id);
      await client.query('COMMIT');
      return {
        kind: order.kind,
        student: sanitizeStudent(existingStudent),
        amount: order.amount,
        alreadyProcessed: true,
      };
    }

    const { finalStudent, nowIso } = await applyGatewayOrderFulfillment(client, {
      order,
      utrNumber: paymentId,
      razorpayOrderId: orderId,
      razorpayPaymentId: paymentId,
      joinNote: `Razorpay Payment (${paymentId})`,
      renewNote: `Renewal Razorpay (${paymentId})`,
    });

    await client.query(
      "UPDATE razorpay_orders SET status = 'paid', student_id = $1, payment_id = $2, paid_at = $3 WHERE order_id = $4",
      [finalStudent.id, paymentId, nowIso, orderId]
    );

    await client.query('COMMIT');
    return {
      kind: order.kind,
      student: sanitizeStudent(finalStudent),
      amount: order.amount,
      alreadyProcessed: false,
    };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

function formatYoupiNote(isRenewal, settlementLabel, utr, paymentId) {
  const prefix = isRenewal ? 'Renewal YouPI-PG UPI' : 'YouPI-PG UPI';
  const ref = utr ? `UTR ${utr}` : paymentId;
  return `${prefix} (${settlementLabel} · ${ref})`;
}

async function processYoupiOutcome({
  orderId,
  paymentId,
  event,
  status,
  settlementState,
  utr,
  amountPaise,
}) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows: ordRows } = orderId
      ? await client.query('SELECT * FROM youpi_orders WHERE order_id = $1 FOR UPDATE', [orderId])
      : await client.query('SELECT * FROM youpi_orders WHERE youpi_payment_id = $1 FOR UPDATE', [
          paymentId,
        ]);

    const order = ordRows[0];
    if (!order) {
      await client.query('ROLLBACK');
      const err = new Error('YouPI-PG order not found.');
      err.status = 404;
      throw err;
    }

    if (!doesAmountMatchRupees(order.amount, amountPaise)) {
      await client.query('ROLLBACK');
      const err = new Error('YouPI-PG payment amount mismatch.');
      err.status = 400;
      throw err;
    }

    const effectivePaymentId = paymentId || order.youpi_payment_id || order.order_id;
    const effectiveUtr = utr ? String(utr).trim() : order.utr_number || null;
    const outcome = classifyYoupiOutcome({ status, event, settlementState });

    if (order.status === 'paid') {
      if (outcome === 'reconciled' && order.settlement_state !== 'RECONCILED') {
        const reconciledNote = formatYoupiNote(
          order.kind !== 'join',
          'Reconciled',
          effectiveUtr,
          effectivePaymentId
        );
        await client.query(
          "UPDATE youpi_orders SET settlement_state = 'RECONCILED', utr_number = COALESCE($1, utr_number) WHERE order_id = $2",
          [effectiveUtr, order.order_id]
        );
        await client.query(
          'UPDATE payments SET note = $1, utr_number = COALESCE($2, utr_number) WHERE youpi_order_id = $3',
          [reconciledNote, effectiveUtr, order.order_id]
        );
      }
      const existingStudent = await fetchOrderStudent(client, order.student_id);
      await client.query('COMMIT');
      return {
        status: 'paid',
        kind: order.kind,
        student: sanitizeStudent(existingStudent),
        amount: order.amount,
        settlement_state: outcome === 'reconciled' ? 'RECONCILED' : order.settlement_state,
        alreadyProcessed: true,
      };
    }

    if (outcome === 'reconciled' || outcome === 'paid' || outcome === 'observed_paid') {
      const nextSettlement =
        outcome === 'reconciled'
          ? 'RECONCILED'
          : settlementState || (outcome === 'observed_paid' ? 'NOT_RECONCILED' : 'RECONCILED');
      const label = nextSettlement === 'RECONCILED' ? 'Reconciled' : 'Observed';

      const { finalStudent, nowIso } = await applyGatewayOrderFulfillment(client, {
        order,
        utrNumber: effectiveUtr || effectivePaymentId,
        youpiOrderId: order.order_id,
        youpiPaymentId: effectivePaymentId,
        joinNote: formatYoupiNote(false, label, effectiveUtr, effectivePaymentId),
        renewNote: formatYoupiNote(true, label, effectiveUtr, effectivePaymentId),
      });

      await client.query(
        `UPDATE youpi_orders
         SET status = 'paid',
             student_id = $1,
             youpi_payment_id = COALESCE($2, youpi_payment_id),
             settlement_state = $3,
             utr_number = COALESCE($4, utr_number),
             paid_at = $5
         WHERE order_id = $6`,
        [
          finalStudent.id,
          effectivePaymentId,
          nextSettlement,
          effectiveUtr,
          nowIso,
          order.order_id,
        ]
      );

      await client.query('COMMIT');
      return {
        status: 'paid',
        kind: order.kind,
        student: sanitizeStudent(finalStudent),
        amount: order.amount,
        settlement_state: nextSettlement,
        alreadyProcessed: false,
      };
    }

    if (outcome === 'observed_pending') {
      await client.query(
        `UPDATE youpi_orders
         SET status = 'observed_pending',
             settlement_state = 'NOT_RECONCILED',
             utr_number = COALESCE($1, utr_number)
         WHERE order_id = $2`,
        [effectiveUtr, order.order_id]
      );
      await client.query('COMMIT');
      return {
        status: 'observed_pending',
        kind: order.kind,
        amount: order.amount,
        settlement_state: 'NOT_RECONCILED',
      };
    }

    if (outcome === 'failed' || outcome === 'expired' || outcome === 'cancelled') {
      await client.query('UPDATE youpi_orders SET status = $1 WHERE order_id = $2', [
        outcome,
        order.order_id,
      ]);
      await client.query('COMMIT');
      return {
        status: outcome,
        kind: order.kind,
        amount: order.amount,
      };
    }

    await client.query('COMMIT');
    return {
      status: 'pending',
      kind: order.kind,
      amount: order.amount,
      settlement_state: order.settlement_state || null,
    };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

function validateUtr(utr) {
  const clean = String(utr || '').replace(/\s+/g, '');
  if (!/^\d{12}$/.test(clean)) {
    return null;
  }
  return clean;
}

async function checkLoginLock(key) {
  const { rows } = await pool.query('SELECT attempts, locked_until FROM login_attempts WHERE key = $1', [
    key,
  ]);
  const row = rows[0];
  if (!row || !row.locked_until) return { locked: false };
  const lockedUntil = Number(row.locked_until);
  if (Date.now() < lockedUntil) {
    const minsLeft = Math.max(1, Math.ceil((lockedUntil - Date.now()) / 60000));
    return {
      locked: true,
      message: `Too many failed login attempts. Try again in ${minsLeft} minute${minsLeft === 1 ? '' : 's'}.`,
    };
  }
  // Lock expired — reset counter
  await pool.query('DELETE FROM login_attempts WHERE key = $1', [key]);
  return { locked: false };
}

async function recordFailedLogin(key) {
  const { rows } = await pool.query('SELECT attempts FROM login_attempts WHERE key = $1', [key]);
  const nextAttempts = (rows[0]?.attempts || 0) + 1;
  const lockedUntil =
    nextAttempts >= MAX_LOGIN_ATTEMPTS ? Date.now() + LOCKOUT_DURATION_MS : null;

  await pool.query(
    `INSERT INTO login_attempts (key, attempts, locked_until)
     VALUES ($1, $2, $3)
     ON CONFLICT (key) DO UPDATE SET attempts = EXCLUDED.attempts, locked_until = EXCLUDED.locked_until`,
    [key, nextAttempts, lockedUntil]
  );

  if (lockedUntil) {
    return {
      locked: true,
      remaining: 0,
      message: '5 failed attempts reached. Account locked for 15 minutes.',
    };
  }
  const remaining = MAX_LOGIN_ATTEMPTS - nextAttempts;
  return {
    locked: false,
    remaining,
    message: `Incorrect credentials. ${remaining} attempt${remaining === 1 ? '' : 's'} left before 15-min lock.`,
  };
}

async function clearLoginLock(key) {
  await pool.query('DELETE FROM login_attempts WHERE key = $1', [key]);
}

// 1. Public Overview
app.get(
  '/api/public/overview',
  asyncHandler(async (_req, res) => {
    const settings = await getSettingsMap();
    const occupancy = await computeOccupancy(settings);
    res.json({
      settings,
      occupancy,
      razorpay: getRazorpayPublicConfig(),
      youpi: getYoupiPublicConfig(),
    });
  })
);

// 2. Authentication
app.get('/api/auth/me', (req, res) => {
  if (!req.auth) {
    return res.json({ authenticated: false });
  }
  if (req.auth.role === 'owner') {
    return res.json({
      authenticated: true,
      role: 'owner',
      user: { name: 'Library Owner', username: req.auth.username },
    });
  }
  return res.json({
    authenticated: true,
    role: 'student',
    studentId: req.auth.studentId,
  });
});

app.post('/api/auth/logout', (_req, res) => {
  clearSessionCookie(res);
  res.json({ ok: true });
});

app.post(
  '/api/auth/login',
  asyncHandler(async (req, res) => {
    const { role, phone, pin, username, password } = req.body || {};

    if (role === 'owner') {
      const ownerLockKey = `owner:${req.ip || 'local'}`;
      const lockCheck = await checkLoginLock(ownerLockKey);
      if (lockCheck.locked) {
        return res.status(429).json({ ok: false, message: lockCheck.message });
      }

      if (verifyOwnerCredentials(username, password)) {
        await clearLoginLock(ownerLockKey);
        const cleanUser = String(username || '').trim();
        setSessionCookie(req, res, { role: 'owner', username: cleanUser });
        return res.json({
          ok: true,
          role: 'owner',
          user: { name: 'Library Owner', username: cleanUser },
        });
      }

      const failInfo = await recordFailedLogin(ownerLockKey);
      return res
        .status(failInfo.locked ? 429 : 401)
        .json({ ok: false, message: failInfo.message });
    }

    const cleanPhone = String(phone || '').replace(/\D/g, '').slice(-10);
    if (cleanPhone.length < 10) {
      return res.status(400).json({ ok: false, message: 'Please enter a valid 10-digit mobile number.' });
    }

    const stuLockKey = `student:${cleanPhone}`;
    const lockCheck = await checkLoginLock(stuLockKey);
    if (lockCheck.locked) {
      return res.status(429).json({ ok: false, message: lockCheck.message });
    }

    const { rows } = await pool.query('SELECT * FROM students WHERE phone = $1', [cleanPhone]);
    const student = rows[0];
    if (!student || !verifyPin(pin, student.pin)) {
      const failInfo = await recordFailedLogin(stuLockKey);
      return res
        .status(failInfo.locked ? 429 : 401)
        .json({ ok: false, message: failInfo.message });
    }

    await clearLoginLock(stuLockKey);

    // Upgrade legacy plaintext PIN seamlessly if needed
    if (!isHashedPin(student.pin)) {
      await pool.query('UPDATE students SET pin = $1 WHERE id = $2', [hashPin(pin), student.id]);
    }

    setSessionCookie(req, res, { role: 'student', studentId: student.id });
    return res.json({
      ok: true,
      role: 'student',
      student: sanitizeStudent(student),
    });
  })
);

// 3. Public Join Flow (with mandatory 12-digit UTR for Online UPI)
app.post(
  '/api/public/join',
  asyncHandler(async (req, res) => {
    const {
      name,
      phone,
      pin = '1234',
      exam_goal = 'Competitive Exam',
      plan_type = 'monthly_shift',
      shift = 'Morning',
      include_locker = false,
      payment_mode = 'Online',
      utr_number,
    } = req.body || {};

    if (!name || !name.trim()) {
      return res.status(400).json({ ok: false, message: 'Please enter your full name.' });
    }
    const cleanPhone = String(phone || '').replace(/\D/g, '').slice(-10);
    if (cleanPhone.length < 10) {
      return res.status(400).json({ ok: false, message: 'Please enter a valid 10-digit mobile number.' });
    }
    const pinCheck = validateNewPassword(pin);
    if (!pinCheck.ok) {
      return res.status(400).json({ ok: false, message: pinCheck.message });
    }
    const cleanPin = pinCheck.value;

    const isOnline = payment_mode === 'Online';
    let cleanUtr = null;
    if (isOnline) {
      cleanUtr = validateUtr(utr_number);
      if (!cleanUtr) {
        return res.status(400).json({
          ok: false,
          message: 'Please enter a valid 12-digit UPI UTR / Transaction Reference Number.',
        });
      }
      const { rows: dupUtr } = await pool.query(
        "SELECT id FROM payments WHERE utr_number = $1 AND status != 'rejected'",
        [cleanUtr]
      );
      if (dupUtr.length > 0) {
        return res.status(409).json({
          ok: false,
          message: 'This UTR number has already been submitted.',
        });
      }
    }

    const { rows: existing } = await pool.query('SELECT id FROM students WHERE phone = $1', [
      cleanPhone,
    ]);
    if (existing.length > 0) {
      return res.status(409).json({
        ok: false,
        message: 'This mobile number is already registered. Please sign in to renew.',
      });
    }

    const settings = await getSettingsMap();
    const months = plan_type === 'quarterly' ? 3 : 1;
    const effectiveShift = plan_type === 'monthly_shift' ? shift : 'Full Day';

    let baseFee = Number(settings.price_monthly_shift || 700);
    if (plan_type === 'monthly_full') baseFee = Number(settings.price_monthly_full || 1000);
    if (plan_type === 'quarterly') baseFee = Number(settings.price_quarterly || 2800);

    const registrationFee = Number(settings.registration_fee || 100);
    const securityDeposit = Number(settings.security_deposit || 300);
    const lockerFee = include_locker ? Number(settings.locker_fee || 150) * months : 0;
    const totalAmount = baseFee + registrationFee + securityDeposit + lockerFee;

    const today = getTodayStr();
    const validTill = addDaysToDateStr(today, months * 30);
    const studentStatus = isOnline ? 'pending_verification' : 'pending_cash';
    const paymentStatus = isOnline ? 'pending_verification' : 'pending';
    const nowIso = new Date().toISOString();

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      let assignedLocker = null;
      if (include_locker) {
        const { rows: freeRows } = await client.query(
          "SELECT locker_no FROM lockers WHERE status = 'available' ORDER BY locker_no ASC LIMIT 1 FOR UPDATE SKIP LOCKED"
        );
        if (freeRows[0]) {
          assignedLocker = freeRows[0].locker_no;
        }
      }

      const { rows: stuRows } = await client.query(
        `INSERT INTO students (name, phone, pin, exam_goal, plan_type, shift, seat_no, locker_no, valid_till, status, whatsapp_reminder, joined_at)
         VALUES ($1, $2, $3, $4, $5, $6, NULL, $7, $8, $9, 1, $10)
         RETURNING *`,
        [
          name.trim(),
          cleanPhone,
          hashPin(cleanPin),
          exam_goal.trim() || 'Competitive Exam',
          plan_type,
          effectiveShift,
          assignedLocker,
          validTill,
          studentStatus,
          today,
        ]
      );
      const student = stuRows[0];

      if (assignedLocker) {
        await client.query(
          "UPDATE lockers SET student_id = $1, status = 'occupied' WHERE locker_no = $2",
          [student.id, assignedLocker]
        );
      }

      await client.query(
        `INSERT INTO payments (student_id, student_name, amount, base_fee, registration_fee, security_deposit, locker_fee, mode, status, plan_label, shift, months, utr_number, note, created_at, paid_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, NULL)`,
        [
          student.id,
          name.trim(),
          totalAmount,
          baseFee,
          registrationFee,
          securityDeposit,
          lockerFee,
          isOnline ? 'Online' : 'Cash',
          paymentStatus,
          formatPlanLabel(plan_type),
          effectiveShift,
          months,
          cleanUtr,
          isOnline ? `UPI UTR: ${cleanUtr}` : 'Pay Cash at Counter',
          nowIso,
        ]
      );

      await client.query('COMMIT');
      setSessionCookie(req, res, { role: 'student', studentId: student.id });
      res.status(201).json({ ok: true, student: sanitizeStudent(student), amount: totalAmount });
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  })
);

// 3b. Razorpay Public Join Order & Signature Verification
app.post(
  '/api/payments/razorpay/join-order',
  asyncHandler(async (req, res) => {
    const rpConfig = getRazorpayPublicConfig();
    if (!rpConfig.enabled) {
      return res.status(503).json({ ok: false, message: 'Razorpay is not configured on the server.' });
    }

    const prep = await prepareJoinPayload(req.body);
    if (prep.errorStatus) {
      return res.status(prep.errorStatus).json({ ok: false, message: prep.errorMessage });
    }

    const d = prep.data;
    const order = await createRazorpayOrder({
      amountRupees: d.totalAmount,
      receipt: `join_${d.phone}_${Date.now()}`,
      notes: { kind: 'join', phone: d.phone, plan_type: d.plan_type },
    });

    await pool.query(
      `INSERT INTO razorpay_orders (order_id, kind, student_id, amount, payload, status, created_at)
       VALUES ($1, 'join', NULL, $2, $3, 'created', $4)`,
      [order.id, d.totalAmount, JSON.stringify(d), new Date().toISOString()]
    );

    res.json({
      ok: true,
      key_id: rpConfig.key_id,
      order_id: order.id,
      amount_paise: order.amount,
      amount: d.totalAmount,
      student_name: d.name,
      phone: d.phone,
    });
  })
);

app.post(
  '/api/payments/razorpay/verify',
  asyncHandler(async (req, res) => {
    const { razorpay_order_id, razorpay_payment_id, razorpay_signature } = req.body || {};
    if (
      !verifyRazorpayPaymentSignature({
        orderId: razorpay_order_id,
        paymentId: razorpay_payment_id,
        signature: razorpay_signature,
      })
    ) {
      return res.status(400).json({ ok: false, message: 'Payment signature verification failed.' });
    }

    const result = await fulfillRazorpayOrder(razorpay_order_id, razorpay_payment_id);
    if (result.kind === 'join' && result.student?.id) {
      setSessionCookie(req, res, { role: 'student', studentId: result.student.id });
    }
    res.json({ ok: true, ...result });
  })
);

function buildYoupiReturnUrl(req, orderId) {
  const origin =
    req.headers.origin || `${req.protocol}://${req.get('host') || 'localhost:5173'}`;
  return `${String(origin).replace(/\/+$/, '')}/?youpi_order=${encodeURIComponent(orderId)}`;
}

// 3c. YouPI-PG Public Join Order & Status Verification
app.post(
  '/api/payments/youpi/join-order',
  asyncHandler(async (req, res) => {
    const ypConfig = getYoupiPublicConfig();
    if (!ypConfig.enabled) {
      return res.status(503).json({ ok: false, message: 'YouPI-PG is not configured on the server.' });
    }

    const prep = await prepareJoinPayload(req.body);
    if (prep.errorStatus) {
      return res.status(prep.errorStatus).json({ ok: false, message: prep.errorMessage });
    }

    const d = prep.data;
    const orderId = `UL_JOIN_${Date.now()}_${crypto.randomBytes(5).toString('hex')}`;
    const payment = await createYoupiPayment({
      orderId,
      amountRupees: d.totalAmount,
      customerName: d.name,
      customerPhone: d.phone,
      returnUrl: buildYoupiReturnUrl(req, orderId),
      metadata: { kind: 'join', phone: d.phone, plan_type: d.plan_type },
    });

    await pool.query(
      `INSERT INTO youpi_orders (order_id, youpi_payment_id, kind, student_id, amount, payload, checkout_url, status, created_at)
       VALUES ($1, $2, 'join', NULL, $3, $4, $5, 'created', $6)`,
      [
        orderId,
        payment.paymentId,
        d.totalAmount,
        JSON.stringify(d),
        payment.checkoutUrl,
        new Date().toISOString(),
      ]
    );

    res.json({
      ok: true,
      order_id: orderId,
      payment_id: payment.paymentId,
      checkout_url: payment.checkoutUrl,
      amount: d.totalAmount,
      amount_paise: payment.amountPaise,
      student_name: d.name,
      phone: d.phone,
    });
  })
);

app.get(
  '/api/payments/youpi/status/:orderId',
  asyncHandler(async (req, res) => {
    const orderId = String(req.params.orderId || '').trim();
    if (!orderId) {
      return res.status(400).json({ ok: false, message: 'Order ID is required.' });
    }

    const { rows } = await pool.query('SELECT * FROM youpi_orders WHERE order_id = $1', [orderId]);
    const order = rows[0];
    if (!order) {
      return res.status(404).json({ ok: false, message: 'YouPI-PG order not found.' });
    }

    if (order.kind === 'renew') {
      const isAllowed =
        req.auth &&
        (req.auth.role === 'owner' || Number(req.auth.studentId) === Number(order.student_id));
      if (!isAllowed) {
        return res.status(401).json({ ok: false, message: 'Unauthorized to view this order.' });
      }
    }

    if (order.status === 'paid') {
      const student = order.student_id
        ? (await pool.query('SELECT * FROM students WHERE id = $1', [order.student_id])).rows[0]
        : null;
      if (order.kind === 'join' && student?.id) {
        setSessionCookie(req, res, { role: 'student', studentId: student.id });
      }
      return res.json({
        ok: true,
        status: 'paid',
        kind: order.kind,
        amount: order.amount,
        settlement_state: order.settlement_state || null,
        utr: order.utr_number || null,
        student: sanitizeStudent(student),
      });
    }

    if (order.status === 'failed' || order.status === 'expired' || order.status === 'cancelled') {
      return res.json({ ok: true, status: order.status, kind: order.kind, amount: order.amount });
    }

    if (order.youpi_payment_id) {
      try {
        const remote = await fetchYoupiPaymentStatus(order.youpi_payment_id);
        const result = await processYoupiOutcome({
          orderId: order.order_id,
          paymentId: remote.paymentId,
          status: remote.status,
          settlementState: remote.settlementState,
          utr: remote.utr,
          amountPaise: remote.amountPaise,
        });
        if (result.status === 'paid' && result.kind === 'join' && result.student?.id) {
          setSessionCookie(req, res, { role: 'student', studentId: result.student.id });
        }
        return res.json({ ok: true, ...result });
      } catch (err) {
        // If YouPI-PG API is momentarily unreachable, report current DB status gracefully
        console.warn('YouPI-PG status check warning:', err.message);
      }
    }

    res.json({
      ok: true,
      status: order.status === 'observed_pending' ? 'observed_pending' : 'pending',
      kind: order.kind,
      amount: order.amount,
      settlement_state: order.settlement_state || null,
    });
  })
);

// 4. Protected Student Portal Routes
app.get(
  '/api/student/:id',
  requireSelfOrOwner,
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    const { rows: stuRows } = await pool.query('SELECT * FROM students WHERE id = $1', [id]);
    const student = stuRows[0];
    if (!student) return res.status(404).json({ ok: false, message: 'Student not found.' });

    const today = getTodayStr();
    const monthPrefix = today.slice(0, 7);

    const [monthStatsRes, recentAttRes, todayAttRes, paymentsRes, settings] = await Promise.all([
      pool.query(
        'SELECT COUNT(*)::int AS c, COALESCE(SUM(duration_minutes), 0)::int AS total_mins FROM attendance WHERE student_id = $1 AND date LIKE $2',
        [id, `${monthPrefix}%`]
      ),
      pool.query(
        'SELECT * FROM attendance WHERE student_id = $1 ORDER BY date DESC, id DESC LIMIT 15',
        [id]
      ),
      pool.query('SELECT * FROM attendance WHERE student_id = $1 AND date = $2', [id, today]),
      pool.query('SELECT * FROM payments WHERE student_id = $1 ORDER BY id DESC', [id]),
      getSettingsMap(),
    ]);

    const occupancy = await computeOccupancy(settings);
    const daysLeft = daysBetween(today, student.valid_till);
    const recentAttendance = recentAttRes.rows;
    const todayRec = todayAttRes.rows[0] || null;
    const currentlyCheckedIn = Boolean(todayRec && !todayRec.check_out_at);

    let liveOngoingMinutes = 0;
    if (currentlyCheckedIn && todayRec.check_in_at) {
      const startMs = Date.parse(todayRec.check_in_at);
      if (!Number.isNaN(startMs)) {
        liveOngoingMinutes = Math.max(0, Math.round((Date.now() - startMs) / 60000));
      }
    }

    res.json({
      student: { ...sanitizeStudent(student), days_left: daysLeft },
      attendance: {
        present_days: monthStatsRes.rows[0].c,
        total_minutes_this_month: (monthStatsRes.rows[0].total_mins || 0) + liveOngoingMinutes,
        last_check_in: recentAttendance[0] || null,
        today_record: todayRec,
        checked_in_today: Boolean(todayRec),
        currently_checked_in: currentlyCheckedIn,
        history: recentAttendance,
      },
      payments: paymentsRes.rows,
      settings,
      occupancy,
      razorpay: getRazorpayPublicConfig(),
      youpi: getYoupiPublicConfig(),
    });
  })
);

app.post(
  '/api/student/:id/checkin',
  requireSelfOrOwner,
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    const { qr_code, seat_used } = req.body || {};
    const { rows: stuRows } = await pool.query('SELECT * FROM students WHERE id = $1', [id]);
    const student = stuRows[0];
    if (!student) return res.status(404).json({ ok: false, message: 'Student not found.' });

    if (student.status !== 'active') {
      return res.status(403).json({
        ok: false,
        message: 'Your membership is not active yet. Please wait for payment verification.',
      });
    }

    const settings = await getSettingsMap();
    if (qr_code && qr_code.trim() !== settings.daily_qr_code) {
      return res.status(400).json({
        ok: false,
        message: `Invalid QR code. Please scan the desk code (${settings.daily_qr_code}).`,
      });
    }

    const today = getTodayStr();
    const { rows: existingRows } = await pool.query(
      'SELECT * FROM attendance WHERE student_id = $1 AND date = $2',
      [id, today]
    );

    const timeNow = formatTimeNow();
    const nowIso = new Date().toISOString();
    const seatNum = seat_used ? Number(seat_used) : student.seat_no;

    if (existingRows[0]) {
      const existing = existingRows[0];
      if (!existing.check_out_at) {
        return res.json({
          ok: true,
          already_checked_in: true,
          attendance: existing,
          message: `You are already checked in since ${existing.check_in_time}.`,
        });
      }
      // Resume another study session on the same day while keeping accumulated duration
      const { rows: resumed } = await pool.query(
        `UPDATE attendance
         SET check_in_at = $1, check_out_at = NULL, check_out_time = NULL, seat_used = COALESCE($2, seat_used)
         WHERE id = $3 RETURNING *`,
        [nowIso, seatNum, existing.id]
      );
      return res.json({
        ok: true,
        already_checked_in: false,
        attendance: resumed[0],
        message: `Welcome back! Session resumed at ${timeNow}.`,
      });
    }

    const { rows: inserted } = await pool.query(
      'INSERT INTO attendance (student_id, date, check_in_time, check_in_at, seat_used, method) VALUES ($1, $2, $3, $4, $5, $6) RETURNING *',
      [id, today, timeNow, nowIso, seatNum, 'QR']
    );

    res.json({
      ok: true,
      already_checked_in: false,
      attendance: inserted[0],
      message: `Checked in at ${timeNow}. Happy studying!`,
    });
  })
);

app.post(
  '/api/student/:id/checkout',
  requireSelfOrOwner,
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    const today = getTodayStr();
    const { rows } = await pool.query(
      'SELECT * FROM attendance WHERE student_id = $1 AND date = $2',
      [id, today]
    );
    const row = rows[0];
    if (!row || row.check_out_at) {
      return res.status(400).json({ ok: false, message: 'No active check-in session found today.' });
    }

    const nowIso = new Date().toISOString();
    const outTime = formatTimeNow();
    const startMs = row.check_in_at ? Date.parse(row.check_in_at) : Date.now();
    const sessionMins = Number.isNaN(startMs)
      ? 1
      : Math.max(1, Math.round((Date.now() - startMs) / 60000));
    const totalToday = (row.duration_minutes || 0) + sessionMins;

    const { rows: updated } = await pool.query(
      `UPDATE attendance
       SET check_out_time = $1, check_out_at = $2, duration_minutes = $3
       WHERE id = $4 RETURNING *`,
      [outTime, nowIso, totalToday, row.id]
    );

    res.json({
      ok: true,
      attendance: updated[0],
      session_minutes: sessionMins,
      message: `Checked out at ${outTime}. Studied ${sessionMins} min in this session.`,
    });
  })
);

app.post(
  '/api/student/:id/renew',
  requireSelfOrOwner,
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    const {
      plan_type = 'monthly_shift',
      shift,
      include_locker,
      payment_mode = 'Online',
      utr_number,
    } = req.body || {};

    const { rows: stuRows } = await pool.query('SELECT * FROM students WHERE id = $1', [id]);
    const student = stuRows[0];
    if (!student) return res.status(404).json({ ok: false, message: 'Student not found.' });

    const isOnline = payment_mode === 'Online';
    let cleanUtr = null;
    if (isOnline) {
      cleanUtr = validateUtr(utr_number);
      if (!cleanUtr) {
        return res.status(400).json({
          ok: false,
          message: 'Please enter a valid 12-digit UPI UTR / Transaction Reference Number.',
        });
      }
      const { rows: dupUtr } = await pool.query(
        "SELECT id FROM payments WHERE utr_number = $1 AND status != 'rejected'",
        [cleanUtr]
      );
      if (dupUtr.length > 0) {
        return res.status(409).json({
          ok: false,
          message: 'This UTR number has already been submitted.',
        });
      }
    }

    const settings = await getSettingsMap();
    const months = plan_type === 'quarterly' ? 3 : 1;
    const effectiveShift =
      plan_type === 'monthly_shift' ? shift || student.shift || 'Morning' : 'Full Day';

    let baseFee = Number(settings.price_monthly_shift || 700);
    if (plan_type === 'monthly_full') baseFee = Number(settings.price_monthly_full || 1000);
    if (plan_type === 'quarterly') baseFee = Number(settings.price_quarterly || 2800);

    const wantsLocker = include_locker !== undefined ? include_locker : Boolean(student.locker_no);
    const lockerFee = wantsLocker ? Number(settings.locker_fee || 150) * months : 0;
    const totalAmount = baseFee + lockerFee;
    const nowIso = new Date().toISOString();

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      let assignedLocker = student.locker_no;
      if (wantsLocker && !assignedLocker) {
        const { rows: freeRows } = await client.query(
          "SELECT locker_no FROM lockers WHERE status = 'available' ORDER BY locker_no ASC LIMIT 1 FOR UPDATE SKIP LOCKED"
        );
        if (freeRows[0]) {
          assignedLocker = freeRows[0].locker_no;
          await client.query(
            "UPDATE lockers SET student_id = $1, status = 'occupied' WHERE locker_no = $2",
            [id, assignedLocker]
          );
        }
      }

      const { rows: updatedRows } = await client.query(
        `UPDATE students SET plan_type = $1, shift = $2, locker_no = $3 WHERE id = $4 RETURNING *`,
        [plan_type, effectiveShift, assignedLocker, id]
      );

      await client.query(
        `INSERT INTO payments (student_id, student_name, amount, base_fee, registration_fee, security_deposit, locker_fee, mode, status, plan_label, shift, months, utr_number, note, created_at, paid_at)
         VALUES ($1, $2, $3, $4, 0, 0, $5, $6, $7, $8, $9, $10, $11, $12, $13, NULL)`,
        [
          id,
          student.name,
          totalAmount,
          baseFee,
          lockerFee,
          isOnline ? 'Online' : 'Cash',
          isOnline ? 'pending_verification' : 'pending',
          formatPlanLabel(plan_type),
          effectiveShift,
          months,
          cleanUtr,
          isOnline ? `Renewal UPI UTR: ${cleanUtr}` : 'Renewal - Pay Cash at Counter',
          nowIso,
        ]
      );

      await client.query('COMMIT');
      res.json({ ok: true, student: sanitizeStudent(updatedRows[0]), amount: totalAmount });
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  })
);

async function prepareRenewOrderData(studentId, body) {
  const { plan_type = 'monthly_shift', shift, include_locker } = body || {};
  const { rows: stuRows } = await pool.query('SELECT * FROM students WHERE id = $1', [studentId]);
  const student = stuRows[0];
  if (!student) return { errorStatus: 404, errorMessage: 'Student not found.' };

  const settings = await getSettingsMap();
  const months = plan_type === 'quarterly' ? 3 : 1;
  const effectiveShift =
    plan_type === 'monthly_shift' ? shift || student.shift || 'Morning' : 'Full Day';
  const baseFee = calculatePlanBaseFee(settings, plan_type);
  const wantsLocker = include_locker !== undefined ? Boolean(include_locker) : Boolean(student.locker_no);
  const lockerFee = wantsLocker ? Number(settings.locker_fee || 150) * months : 0;
  const totalAmount = baseFee + lockerFee;

  return {
    student,
    payload: {
      plan_type,
      effectiveShift,
      months,
      wantsLocker,
      baseFee,
      lockerFee,
      totalAmount,
    },
  };
}

app.post(
  '/api/student/:id/razorpay-order',
  requireSelfOrOwner,
  asyncHandler(async (req, res) => {
    const rpConfig = getRazorpayPublicConfig();
    if (!rpConfig.enabled) {
      return res.status(503).json({ ok: false, message: 'Razorpay is not configured on the server.' });
    }

    const id = Number(req.params.id);
    const prep = await prepareRenewOrderData(id, req.body);
    if (prep.errorStatus) {
      return res.status(prep.errorStatus).json({ ok: false, message: prep.errorMessage });
    }

    const { student, payload } = prep;
    const order = await createRazorpayOrder({
      amountRupees: payload.totalAmount,
      receipt: `renew_${id}_${Date.now()}`,
      notes: { kind: 'renew', student_id: String(id), plan_type: payload.plan_type },
    });

    await pool.query(
      `INSERT INTO razorpay_orders (order_id, kind, student_id, amount, payload, status, created_at)
       VALUES ($1, 'renew', $2, $3, $4, 'created', $5)`,
      [order.id, id, payload.totalAmount, JSON.stringify(payload), new Date().toISOString()]
    );

    res.json({
      ok: true,
      key_id: rpConfig.key_id,
      order_id: order.id,
      amount_paise: order.amount,
      amount: payload.totalAmount,
      student_name: student.name,
      phone: student.phone,
    });
  })
);

app.post(
  '/api/student/:id/youpi-order',
  requireSelfOrOwner,
  asyncHandler(async (req, res) => {
    const ypConfig = getYoupiPublicConfig();
    if (!ypConfig.enabled) {
      return res.status(503).json({ ok: false, message: 'YouPI-PG is not configured on the server.' });
    }

    const id = Number(req.params.id);
    const prep = await prepareRenewOrderData(id, req.body);
    if (prep.errorStatus) {
      return res.status(prep.errorStatus).json({ ok: false, message: prep.errorMessage });
    }

    const { student, payload } = prep;
    const orderId = `UL_RENEW_${id}_${Date.now()}_${crypto.randomBytes(5).toString('hex')}`;
    const payment = await createYoupiPayment({
      orderId,
      amountRupees: payload.totalAmount,
      customerName: student.name,
      customerPhone: student.phone,
      returnUrl: buildYoupiReturnUrl(req, orderId),
      metadata: { kind: 'renew', student_id: String(id), plan_type: payload.plan_type },
    });

    await pool.query(
      `INSERT INTO youpi_orders (order_id, youpi_payment_id, kind, student_id, amount, payload, checkout_url, status, created_at)
       VALUES ($1, $2, 'renew', $3, $4, $5, $6, 'created', $7)`,
      [
        orderId,
        payment.paymentId,
        id,
        payload.totalAmount,
        JSON.stringify(payload),
        payment.checkoutUrl,
        new Date().toISOString(),
      ]
    );

    res.json({
      ok: true,
      order_id: orderId,
      payment_id: payment.paymentId,
      checkout_url: payment.checkoutUrl,
      amount: payload.totalAmount,
      amount_paise: payment.amountPaise,
      student_name: student.name,
      phone: student.phone,
    });
  })
);

app.patch(
  '/api/student/:id/preferences',
  requireSelfOrOwner,
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    const { whatsapp_reminder, exam_goal } = req.body || {};
    const { rows: stuRows } = await pool.query('SELECT * FROM students WHERE id = $1', [id]);
    const student = stuRows[0];
    if (!student) return res.status(404).json({ ok: false, message: 'Student not found.' });

    const nextReminder =
      whatsapp_reminder !== undefined ? (whatsapp_reminder ? 1 : 0) : student.whatsapp_reminder;
    const nextGoal = exam_goal !== undefined ? exam_goal : student.exam_goal;

    const { rows: updated } = await pool.query(
      'UPDATE students SET whatsapp_reminder = $1, exam_goal = $2 WHERE id = $3 RETURNING *',
      [nextReminder, nextGoal, id]
    );

    res.json({ ok: true, student: sanitizeStudent(updated[0]) });
  })
);

app.post(
  '/api/student/:id/change-password',
  requireSelfOrOwner,
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    const { current_password, new_password } = req.body || {};
    const { rows: stuRows } = await pool.query('SELECT * FROM students WHERE id = $1', [id]);
    const student = stuRows[0];
    if (!student) return res.status(404).json({ ok: false, message: 'Student not found.' });

    const mustChange = Number(student.must_change_pin) === 1;
    if (!mustChange && req.auth?.role !== 'owner') {
      if (!verifyPin(current_password, student.pin)) {
        return res.status(401).json({ ok: false, message: 'Current password / PIN is incorrect.' });
      }
    }

    const check = validateNewPassword(new_password);
    if (!check.ok) {
      return res.status(400).json({ ok: false, message: check.message });
    }

    if (verifyPin(check.value, student.pin)) {
      return res.status(400).json({
        ok: false,
        message: 'New password must be different from your temporary PIN.',
      });
    }

    const { rows: updated } = await pool.query(
      'UPDATE students SET pin = $1, must_change_pin = 0 WHERE id = $2 RETURNING *',
      [hashPin(check.value), id]
    );

    res.json({
      ok: true,
      student: sanitizeStudent(updated[0]),
      message: 'Your personal password has been updated.',
    });
  })
);

// 5. Protected Owner Routes
app.use('/api/owner', requireOwner);

app.get(
  '/api/owner/dashboard',
  asyncHandler(async (_req, res) => {
    const settings = await getSettingsMap();
    const occupancy = await computeOccupancy(settings);
    const today = getTodayStr();
    const monthPrefix = today.slice(0, 7);

    const [
      todayPresentRes,
      currentlyInsideRes,
      onlineRes,
      cashRes,
      pendingPaymentsRes,
      allStudentsRes,
      recentCheckinsRes,
    ] = await Promise.all([
      pool.query('SELECT COUNT(*)::int AS c FROM attendance WHERE date = $1', [today]),
      pool.query(
        'SELECT COUNT(*)::int AS c FROM attendance WHERE date = $1 AND check_out_at IS NULL',
        [today]
      ),
      pool.query(
        "SELECT COALESCE(SUM(amount), 0)::int AS total FROM payments WHERE mode = 'Online' AND status = 'paid' AND COALESCE(paid_at, created_at) LIKE $1",
        [`${monthPrefix}%`]
      ),
      pool.query(
        "SELECT COALESCE(SUM(amount), 0)::int AS total FROM payments WHERE mode = 'Cash' AND status = 'paid' AND COALESCE(paid_at, created_at) LIKE $1",
        [`${monthPrefix}%`]
      ),
      pool.query(
        `SELECT p.*, s.phone, s.shift AS student_shift
         FROM payments p
         JOIN students s ON p.student_id = s.id
         WHERE p.status IN ('pending', 'pending_verification')
         ORDER BY p.id DESC`
      ),
      pool.query('SELECT * FROM students ORDER BY id DESC'),
      pool.query(
        `SELECT a.*, s.name, s.shift, s.phone
         FROM attendance a
         JOIN students s ON a.student_id = s.id
         WHERE a.date = $1
         ORDER BY a.id DESC LIMIT 12`,
        [today]
      ),
    ]);

    const pendingPayments = pendingPaymentsRes.rows;
    const allStudents = allStudentsRes.rows;

    const expiringSoon = allStudents
      .map((s) => ({ ...sanitizeStudent(s), days_left: daysBetween(today, s.valid_till) }))
      .filter((s) => s.status === 'active' && s.days_left >= 0 && s.days_left <= 7)
      .sort((a, b) => a.days_left - b.days_left);

    const feesPendingStudentsCount = new Set([
      ...pendingPayments.map((p) => p.student_id),
      ...allStudents
        .filter(
          (s) =>
            s.status === 'pending_cash' ||
            s.status === 'pending_verification' ||
            daysBetween(today, s.valid_till) < 0
        )
        .map((s) => s.id),
    ]).size;

    res.json({
      settings,
      metrics: {
        ...occupancy,
        today_present: todayPresentRes.rows[0].c,
        currently_inside_count: currentlyInsideRes.rows[0].c,
        online_this_month: onlineRes.rows[0].total,
        cash_this_month: cashRes.rows[0].total,
        fees_pending_count: feesPendingStudentsCount,
        expiring_soon_count: expiringSoon.length,
      },
      pending_payments: pendingPayments,
      expiring_soon: expiringSoon,
      recent_checkins: recentCheckinsRes.rows,
    });
  })
);

app.get(
  '/api/owner/students',
  asyncHandler(async (_req, res) => {
    const today = getTodayStr();
    const monthPrefix = today.slice(0, 7);

    const [studentsRes, attCountsRes, todayAttRes, pendingSumsRes] = await Promise.all([
      pool.query('SELECT * FROM students ORDER BY id DESC'),
      pool.query(
        'SELECT student_id, COUNT(*)::int AS c, COALESCE(SUM(duration_minutes), 0)::int AS mins FROM attendance WHERE date LIKE $1 GROUP BY student_id',
        [`${monthPrefix}%`]
      ),
      pool.query(
        'SELECT student_id, check_in_time, check_in_at, check_out_time, check_out_at FROM attendance WHERE date = $1',
        [today]
      ),
      pool.query(
        "SELECT student_id, COALESCE(SUM(amount), 0)::int AS amt FROM payments WHERE status IN ('pending', 'pending_verification') GROUP BY student_id"
      ),
    ]);

    const attMap = Object.fromEntries(attCountsRes.rows.map((r) => [r.student_id, r]));
    const todayMap = Object.fromEntries(todayAttRes.rows.map((r) => [r.student_id, r]));
    const pendingMap = Object.fromEntries(pendingSumsRes.rows.map((r) => [r.student_id, r.amt]));

    const enriched = studentsRes.rows.map((s) => {
      const todayRow = todayMap[s.id];
      const currentlyInside = Boolean(todayRow && !todayRow.check_out_at);
      let extraMins = 0;
      if (currentlyInside && todayRow.check_in_at) {
        const ms = Date.parse(todayRow.check_in_at);
        if (!Number.isNaN(ms)) extraMins = Math.max(0, Math.round((Date.now() - ms) / 60000));
      }
      return {
        ...sanitizeStudent(s),
        days_left: daysBetween(today, s.valid_till),
        present_this_month: attMap[s.id]?.c || 0,
        study_minutes_this_month: (attMap[s.id]?.mins || 0) + extraMins,
        checked_in_today: todayRow?.check_in_time || null,
        checked_out_today: todayRow?.check_out_time || null,
        currently_inside: currentlyInside,
        pending_amount: pendingMap[s.id] || 0,
      };
    });

    res.json({ students: enriched });
  })
);

app.post(
  '/api/owner/students',
  asyncHandler(async (req, res) => {
    const {
      name,
      phone,
      exam_goal = 'Competitive Exam',
      plan_type = 'monthly_shift',
      shift = 'Morning',
      seat_no = null,
      locker_no = null,
      amount_paid = 0,
      payment_mode = 'Cash',
      payment_status = 'paid',
    } = req.body || {};

    if (!name || !name.trim()) {
      return res.status(400).json({ ok: false, message: 'Student name is required.' });
    }
    const cleanPhone = String(phone || '').replace(/\D/g, '').slice(-10);
    if (cleanPhone.length < 10) {
      return res.status(400).json({ ok: false, message: 'Please enter a valid 10-digit mobile number.' });
    }

    const { rows: existing } = await pool.query('SELECT id FROM students WHERE phone = $1', [
      cleanPhone,
    ]);
    if (existing.length > 0) {
      return res.status(409).json({ ok: false, message: 'This mobile number is already registered.' });
    }

    const tempPin = generateTempPin();
    const today = getTodayStr();
    const months = plan_type === 'quarterly' ? 3 : 1;
    const effectiveShift = plan_type === 'monthly_shift' ? shift : 'Full Day';
    const validTill = addDaysToDateStr(today, months * 30);
    const parsedLocker = locker_no ? Number(locker_no) : null;
    const parsedSeat = seat_no ? Number(seat_no) : null;
    const studentStatus = payment_status === 'pending' ? 'pending_cash' : 'active';

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const { rows: stuRows } = await client.query(
        `INSERT INTO students (name, phone, pin, exam_goal, plan_type, shift, seat_no, locker_no, valid_till, status, whatsapp_reminder, must_change_pin, joined_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 1, 1, $11)
         RETURNING *`,
        [
          name.trim(),
          cleanPhone,
          hashPin(tempPin),
          exam_goal.trim() || 'Competitive Exam',
          plan_type,
          effectiveShift,
          parsedSeat,
          parsedLocker,
          validTill,
          studentStatus,
          today,
        ]
      );
      const student = stuRows[0];

      if (parsedLocker) {
        await client.query(
          "UPDATE lockers SET student_id = $1, status = 'occupied' WHERE locker_no = $2",
          [student.id, parsedLocker]
        );
      }

      const amt = Number(amount_paid || 0);
      if (amt > 0) {
        const nowIso = new Date().toISOString();
        await client.query(
          `INSERT INTO payments (student_id, student_name, amount, base_fee, registration_fee, security_deposit, locker_fee, mode, status, plan_label, shift, months, note, created_at, paid_at)
           VALUES ($1, $2, $3, $4, 0, 0, 0, $5, $6, $7, $8, $9, $10, $11, $12)`,
          [
            student.id,
            name.trim(),
            amt,
            amt,
            payment_mode,
            payment_status,
            formatPlanLabel(plan_type),
            effectiveShift,
            months,
            'Owner Desk Entry',
            nowIso,
            payment_status === 'paid' ? nowIso : null,
          ]
        );
      }

      await client.query('COMMIT');
      res.status(201).json({ ok: true, student: sanitizeStudent(student), temp_pin: tempPin });
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  })
);

app.post(
  '/api/owner/students/:id/reset-pin',
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    const { rows: stuRows } = await pool.query('SELECT * FROM students WHERE id = $1', [id]);
    const student = stuRows[0];
    if (!student) return res.status(404).json({ ok: false, message: 'Student not found.' });

    const tempPin = generateTempPin();
    const { rows: updated } = await pool.query(
      'UPDATE students SET pin = $1, must_change_pin = 1 WHERE id = $2 RETURNING *',
      [hashPin(tempPin), id]
    );
    await clearLoginLock(`student:${student.phone}`);

    res.json({ ok: true, temp_pin: tempPin, student: sanitizeStudent(updated[0]) });
  })
);

app.patch(
  '/api/owner/students/:id',
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    const { rows: stuRows } = await pool.query('SELECT * FROM students WHERE id = $1', [id]);
    const student = stuRows[0];
    if (!student) return res.status(404).json({ ok: false, message: 'Student not found.' });

    const { name, phone, exam_goal, plan_type, shift, seat_no, locker_no, valid_till, status } =
      req.body || {};

    const nextLocker =
      locker_no !== undefined ? (locker_no ? Number(locker_no) : null) : student.locker_no;

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      if (nextLocker !== student.locker_no) {
        if (student.locker_no) {
          await client.query(
            "UPDATE lockers SET student_id = NULL, status = 'available' WHERE locker_no = $1",
            [student.locker_no]
          );
        }
        if (nextLocker) {
          await client.query(
            "UPDATE lockers SET student_id = $1, status = 'occupied' WHERE locker_no = $2",
            [id, nextLocker]
          );
        }
      }

      const { rows: updated } = await client.query(
        `UPDATE students
         SET name = $1, phone = $2, exam_goal = $3, plan_type = $4, shift = $5, seat_no = $6, locker_no = $7, valid_till = $8, status = $9
         WHERE id = $10
         RETURNING *`,
        [
          name !== undefined ? name.trim() : student.name,
          phone !== undefined ? String(phone).replace(/\D/g, '').slice(-10) : student.phone,
          exam_goal !== undefined ? exam_goal : student.exam_goal,
          plan_type !== undefined ? plan_type : student.plan_type,
          shift !== undefined ? shift : student.shift,
          seat_no !== undefined ? (seat_no ? Number(seat_no) : null) : student.seat_no,
          nextLocker,
          valid_till !== undefined ? valid_till : student.valid_till,
          status !== undefined ? status : student.status,
          id,
        ]
      );

      await client.query('COMMIT');
      res.json({ ok: true, student: sanitizeStudent(updated[0]) });
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  })
);

app.delete(
  '/api/owner/students/:id',
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        "UPDATE lockers SET student_id = NULL, status = 'available' WHERE student_id = $1",
        [id]
      );
      await client.query('DELETE FROM students WHERE id = $1', [id]);
      await client.query('COMMIT');
      res.json({ ok: true });
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  })
);

app.post(
  '/api/owner/students/:id/checkin',
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    const { rows: stuRows } = await pool.query('SELECT * FROM students WHERE id = $1', [id]);
    const student = stuRows[0];
    if (!student) return res.status(404).json({ ok: false, message: 'Student not found.' });

    const today = getTodayStr();
    const { rows: existing } = await pool.query(
      'SELECT * FROM attendance WHERE student_id = $1 AND date = $2',
      [id, today]
    );
    if (existing[0]) {
      return res.json({ ok: true, already_checked_in: true, attendance: existing[0] });
    }

    const timeNow = formatTimeNow();
    const nowIso = new Date().toISOString();
    const { rows: inserted } = await pool.query(
      'INSERT INTO attendance (student_id, date, check_in_time, check_in_at, seat_used, method) VALUES ($1, $2, $3, $4, $5, $6) RETURNING *',
      [id, today, timeNow, nowIso, student.seat_no, 'Owner']
    );

    res.json({ ok: true, attendance: inserted[0] });
  })
);

app.post(
  '/api/owner/students/:id/checkout',
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    const today = getTodayStr();
    const { rows } = await pool.query(
      'SELECT * FROM attendance WHERE student_id = $1 AND date = $2',
      [id, today]
    );
    const row = rows[0];
    if (!row || row.check_out_at) {
      return res.status(400).json({ ok: false, message: 'Student is not currently checked in.' });
    }

    const nowIso = new Date().toISOString();
    const outTime = formatTimeNow();
    const startMs = row.check_in_at ? Date.parse(row.check_in_at) : Date.now();
    const sessionMins = Number.isNaN(startMs)
      ? 1
      : Math.max(1, Math.round((Date.now() - startMs) / 60000));
    const totalToday = (row.duration_minutes || 0) + sessionMins;

    const { rows: updated } = await pool.query(
      `UPDATE attendance
       SET check_out_time = $1, check_out_at = $2, duration_minutes = $3
       WHERE id = $4 RETURNING *`,
      [outTime, nowIso, totalToday, row.id]
    );
    res.json({ ok: true, attendance: updated[0] });
  })
);

app.get(
  '/api/owner/seats',
  asyncHandler(async (_req, res) => {
    const settings = await getSettingsMap();
    const totalSeats = Math.max(
      Number(settings.total_morning_seats || 50),
      Number(settings.total_evening_seats || 50)
    );
    const today = getTodayStr();

    const [studentsRes, todayAttRes] = await Promise.all([
      pool.query(
        "SELECT id, name, phone, shift, seat_no, status, valid_till FROM students WHERE status = 'active' AND valid_till >= $1",
        [today]
      ),
      pool.query(
        'SELECT student_id, seat_used, check_in_time, check_out_at FROM attendance WHERE date = $1',
        [today]
      ),
    ]);

    const students = studentsRes.rows;
    const attByStudent = Object.fromEntries(todayAttRes.rows.map((a) => [a.student_id, a]));

    const seats = [];
    for (let num = 1; num <= totalSeats; num++) {
      const morningHolder = students.find(
        (s) => s.seat_no === num && (s.shift === 'Morning' || s.shift === 'Full Day')
      );
      const eveningHolder = students.find(
        (s) => s.seat_no === num && (s.shift === 'Evening' || s.shift === 'Full Day')
      );
      const presentHolder = students.find((s) => attByStudent[s.id]?.seat_used === num);

      seats.push({
        seat_no: num,
        label: `A-${num}`,
        morning_holder: morningHolder
          ? { id: morningHolder.id, name: morningHolder.name, shift: morningHolder.shift }
          : null,
        evening_holder: eveningHolder
          ? { id: eveningHolder.id, name: eveningHolder.name, shift: eveningHolder.shift }
          : null,
        present_today: presentHolder
          ? {
              id: presentHolder.id,
              name: presentHolder.name,
              check_in_time: attByStudent[presentHolder.id].check_in_time,
              currently_inside: !attByStudent[presentHolder.id].check_out_at,
            }
          : null,
      });
    }

    const occupancy = await computeOccupancy(settings);
    res.json({ seats, occupancy, settings });
  })
);

app.post(
  '/api/owner/seats/:seatNo/assign',
  asyncHandler(async (req, res) => {
    const seatNo = Number(req.params.seatNo);
    const { morning_student_id, evening_student_id } = req.body || {};
    if (!Number.isInteger(seatNo) || seatNo < 1) {
      return res.status(400).json({ ok: false, message: 'Invalid booth number.' });
    }

    const mId = morning_student_id ? Number(morning_student_id) : null;
    const eId = evening_student_id ? Number(evening_student_id) : null;

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      // Clear existing assignments on this seat first
      await client.query('UPDATE students SET seat_no = NULL WHERE seat_no = $1', [seatNo]);

      if (mId) {
        await client.query('UPDATE students SET seat_no = $1 WHERE id = $2', [seatNo, mId]);
      }
      if (eId && eId !== mId) {
        const { rows: mRows } = mId
          ? await client.query('SELECT shift FROM students WHERE id = $1', [mId])
          : { rows: [] };
        if (mRows[0]?.shift === 'Full Day') {
          await client.query('ROLLBACK');
          return res.status(400).json({
            ok: false,
            message: 'Morning slot has a Full Day student who occupies both shifts.',
          });
        }
        await client.query('UPDATE students SET seat_no = $1 WHERE id = $2', [seatNo, eId]);
      }

      await client.query('COMMIT');
      res.json({ ok: true });
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  })
);

app.get(
  '/api/owner/export/attendance',
  asyncHandler(async (req, res) => {
    const month = String(req.query.month || getTodayStr().slice(0, 7));
    const { rows } = await pool.query(
      `SELECT a.date, a.check_in_time, a.check_out_time, a.duration_minutes, a.seat_used, a.method,
              s.name AS student_name, s.phone, s.shift
       FROM attendance a
       JOIN students s ON a.student_id = s.id
       WHERE a.date LIKE $1
       ORDER BY a.date DESC, a.id DESC`,
      [`${month}%`]
    );
    res.json({ month, records: rows });
  })
);

app.get(
  '/api/owner/payments',
  asyncHandler(async (_req, res) => {
    const { rows } = await pool.query(
      `SELECT p.*, s.phone, s.valid_till
       FROM payments p
       LEFT JOIN students s ON p.student_id = s.id
       ORDER BY p.id DESC`
    );
    res.json({ payments: rows });
  })
);

app.post(
  '/api/owner/payments/cash',
  asyncHandler(async (req, res) => {
    const { student_id, amount, months = 1, note = 'Counter Cash Entry', extend_plan = true } =
      req.body || {};
    const id = Number(student_id);
    const { rows: stuRows } = await pool.query('SELECT * FROM students WHERE id = $1', [id]);
    const student = stuRows[0];
    if (!student) return res.status(404).json({ ok: false, message: 'Please select a student.' });

    const amt = Number(amount || 0);
    if (amt <= 0) return res.status(400).json({ ok: false, message: 'Please enter a valid amount.' });

    const nowIso = new Date().toISOString();
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const { rows: pendingRows } = await client.query(
        "SELECT * FROM payments WHERE student_id = $1 AND status IN ('pending', 'pending_verification') ORDER BY id DESC LIMIT 1",
        [id]
      );
      const pending = pendingRows[0];

      if (pending && Math.abs(pending.amount - amt) < 1) {
        await client.query(
          "UPDATE payments SET status = 'paid', mode = 'Cash', paid_at = $1, note = $2 WHERE id = $3",
          [nowIso, note || 'Counter Cash Received', pending.id]
        );
        const nextValid =
          student.status === 'pending_cash' || student.status === 'pending_verification'
            ? student.valid_till
            : extend_plan
            ? addDaysToDateStr(student.valid_till, Number(months) * 30)
            : student.valid_till;
        await client.query("UPDATE students SET status = 'active', valid_till = $1 WHERE id = $2", [
          nextValid,
          id,
        ]);
        await client.query('COMMIT');
        return res.json({ ok: true, approved_pending: true });
      }

      await client.query(
        `INSERT INTO payments (student_id, student_name, amount, base_fee, registration_fee, security_deposit, locker_fee, mode, status, plan_label, shift, months, note, created_at, paid_at)
         VALUES ($1, $2, $3, $4, 0, 0, 0, 'Cash', 'paid', $5, $6, $7, $8, $9, $10)`,
        [
          id,
          student.name,
          amt,
          amt,
          formatPlanLabel(student.plan_type),
          student.shift,
          Number(months),
          note || 'Counter Cash Entry',
          nowIso,
          nowIso,
        ]
      );

      const nextValid = extend_plan
        ? addDaysToDateStr(student.valid_till, Number(months) * 30)
        : student.valid_till;
      await client.query("UPDATE students SET status = 'active', valid_till = $1 WHERE id = $2", [
        nextValid,
        id,
      ]);

      await client.query('COMMIT');
      res.status(201).json({ ok: true });
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  })
);

app.post(
  '/api/owner/payments/:id/approve',
  asyncHandler(async (req, res) => {
    const paymentId = Number(req.params.id);
    const { rows: payRows } = await pool.query('SELECT * FROM payments WHERE id = $1', [paymentId]);
    const payment = payRows[0];
    if (!payment) return res.status(404).json({ ok: false, message: 'Payment record not found.' });

    const nowIso = new Date().toISOString();
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query("UPDATE payments SET status = 'paid', paid_at = $1 WHERE id = $2", [
        nowIso,
        paymentId,
      ]);

      const { rows: stuRows } = await client.query('SELECT * FROM students WHERE id = $1', [
        payment.student_id,
      ]);
      const student = stuRows[0];
      if (student) {
        const nextValid =
          student.status === 'pending_cash' || student.status === 'pending_verification'
            ? student.valid_till
            : addDaysToDateStr(student.valid_till, Number(payment.months || 1) * 30);
        await client.query("UPDATE students SET status = 'active', valid_till = $1 WHERE id = $2", [
          nextValid,
          student.id,
        ]);
      }

      await client.query('COMMIT');
      res.json({ ok: true });
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  })
);

app.post(
  '/api/owner/payments/:id/reject',
  asyncHandler(async (req, res) => {
    const paymentId = Number(req.params.id);
    const { rows: payRows } = await pool.query('SELECT * FROM payments WHERE id = $1', [paymentId]);
    const payment = payRows[0];
    if (!payment) return res.status(404).json({ ok: false, message: 'Payment record not found.' });

    await pool.query(
      "UPDATE payments SET status = 'rejected', note = COALESCE(note, '') || ' [Rejected by Owner]' WHERE id = $1",
      [paymentId]
    );
    res.json({ ok: true });
  })
);

app.get(
  '/api/owner/lockers',
  asyncHandler(async (_req, res) => {
    const { rows } = await pool.query(
      `SELECT l.locker_no, l.student_id, l.status, s.name AS student_name, s.phone AS student_phone, s.shift AS student_shift
       FROM lockers l
       LEFT JOIN students s ON l.student_id = s.id
       ORDER BY l.locker_no ASC`
    );
    res.json({ lockers: rows });
  })
);

app.post(
  '/api/owner/lockers/:lockerNo/assign',
  asyncHandler(async (req, res) => {
    const lockerNo = Number(req.params.lockerNo);
    const { student_id } = req.body || {};

    const { rows: lockerRows } = await pool.query('SELECT * FROM lockers WHERE locker_no = $1', [
      lockerNo,
    ]);
    const locker = lockerRows[0];
    if (!locker) return res.status(404).json({ ok: false, message: 'Locker not found.' });

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      if (locker.student_id) {
        await client.query('UPDATE students SET locker_no = NULL WHERE id = $1', [locker.student_id]);
      }

      if (!student_id) {
        await client.query(
          "UPDATE lockers SET student_id = NULL, status = 'available' WHERE locker_no = $1",
          [lockerNo]
        );
        await client.query('COMMIT');
        return res.json({ ok: true });
      }

      const stuId = Number(student_id);
      const { rows: stuRows } = await client.query('SELECT * FROM students WHERE id = $1', [stuId]);
      const student = stuRows[0];
      if (!student) {
        await client.query('ROLLBACK');
        return res.status(404).json({ ok: false, message: 'Student not found.' });
      }

      if (student.locker_no && student.locker_no !== lockerNo) {
        await client.query(
          "UPDATE lockers SET student_id = NULL, status = 'available' WHERE locker_no = $1",
          [student.locker_no]
        );
      }

      await client.query(
        "UPDATE lockers SET student_id = $1, status = 'occupied' WHERE locker_no = $2",
        [stuId, lockerNo]
      );
      await client.query('UPDATE students SET locker_no = $1 WHERE id = $2', [lockerNo, stuId]);

      await client.query('COMMIT');
      res.json({ ok: true });
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  })
);

app.put(
  '/api/owner/settings',
  asyncHandler(async (req, res) => {
    const updates = req.body || {};
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      for (const [k, v] of Object.entries(updates)) {
        await client.query(
          'INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value',
          [k, String(v)]
        );
      }

      if (updates.total_lockers !== undefined) {
        const count = Math.max(1, Math.min(200, Number(updates.total_lockers) || 24));
        for (let i = 1; i <= count; i++) {
          await client.query(
            "INSERT INTO lockers (locker_no, student_id, status) VALUES ($1, NULL, 'available') ON CONFLICT (locker_no) DO NOTHING",
            [i]
          );
        }
        await client.query(
          "DELETE FROM lockers WHERE locker_no > $1 AND status = 'available'",
          [count]
        );
      }

      await client.query('COMMIT');
      const settings = await getSettingsMap();
      res.json({ ok: true, settings });
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  })
);

app.post(
  '/api/owner/reset-demo',
  asyncHandler(async (req, res) => {
    if (req.body?.confirm !== 'RESET') {
      return res.status(400).json({ ok: false, message: 'Confirmation required.' });
    }
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        'TRUNCATE TABLE attendance, payments, razorpay_orders, youpi_orders, students RESTART IDENTITY CASCADE'
      );
      await client.query("UPDATE lockers SET student_id = NULL, status = 'available'");
      await client.query('COMMIT');
      res.json({ ok: true });
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  })
);

// Serve static production build if available
const distDir = path.resolve(__dirname, '..', 'dist');
if (fs.existsSync(distDir)) {
  app.use(express.static(distDir));
  app.get('/{*splat}', (_req, res) => {
    res.sendFile(path.join(distDir, 'index.html'));
  });
}

app.use((err, _req, res, _next) => {
  console.error('API Error:', err);
  res.status(500).json({ ok: false, message: 'Server database error. Please try again.' });
});

await ensureSchema();

app.listen(PORT, () => {
  console.log(`The Urban Library server (Neon Postgres) running on http://localhost:${PORT}`);
});

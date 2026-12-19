import express from 'express';
import cors from 'cors';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  getDb,
  getNextSeq,
  stripMongoId,
  getTodayStr,
  formatTimeNow,
} from './db.js';
import { ensureSchema } from './migrate.js';
import { clearDemoRecords } from './reset-clean.js';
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
    const db = await getDb();
    await db.command({ ping: 1 });
    res.json({ ok: true, db: 'connected', engine: 'mongodb', today: getTodayStr() });
  })
);

function sanitizeStudent(row) {
  if (!row) return null;
  const { _id, pin: _pin, ...safe } = row;
  return safe;
}

async function getSettingsMap() {
  const db = await getDb();
  const rows = await db.collection('settings').find({}).toArray();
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
  const db = await getDb();
  const today = getTodayStr();
  const [activeStudents, availableLockers] = await Promise.all([
    db
      .collection('students')
      .find({ status: 'active', valid_till: { $gte: today } }, { projection: { shift: 1 } })
      .toArray(),
    db.collection('lockers').countDocuments({ status: 'available' }),
  ]);

  let morningOccupied = 0;
  let eveningOccupied = 0;
  for (const s of activeStudents) {
    if (s.shift === 'Morning' || s.shift === 'Full Day') morningOccupied++;
    if (s.shift === 'Evening' || s.shift === 'Full Day') eveningOccupied++;
  }

  const totalMorning = Number(settings.total_morning_seats || 50);
  const totalEvening = Number(settings.total_evening_seats || 50);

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

  const db = await getDb();
  const existing = await db.collection('students').findOne({ phone: cleanPhone });
  if (existing) {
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

async function allocateFreeLocker(db, studentId) {
  const updated = await db.collection('lockers').findOneAndUpdate(
    { status: 'available' },
    { $set: { student_id: studentId, status: 'occupied' } },
    { sort: { locker_no: 1 }, returnDocument: 'after' }
  );
  return updated ? updated.locker_no : null;
}

async function applyGatewayOrderFulfillment(
  db,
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
    const existingPhone = await db.collection('students').findOne({ phone: payload.phone });
    if (existingPhone) {
      const err = new Error('This mobile number is already registered.');
      err.status = 409;
      throw err;
    }

    const validTill = addDaysToDateStr(today, payload.months * 30);
    const studentId = await getNextSeq('students');
    finalStudent = {
      id: studentId,
      name: payload.name,
      phone: payload.phone,
      pin: payload.pinHash,
      exam_goal: payload.exam_goal,
      plan_type: payload.plan_type,
      shift: payload.effectiveShift,
      seat_no: null,
      locker_no: null,
      valid_till: validTill,
      status: 'active',
      whatsapp_reminder: 1,
      must_change_pin: 0,
      joined_at: today,
    };
    await db.collection('students').insertOne(finalStudent);

    if (payload.include_locker) {
      const lockerNo = await allocateFreeLocker(db, finalStudent.id);
      if (lockerNo) {
        await db
          .collection('students')
          .updateOne({ id: finalStudent.id }, { $set: { locker_no: lockerNo } });
        finalStudent.locker_no = lockerNo;
      }
    }

    const paymentIdSeq = await getNextSeq('payments');
    await db.collection('payments').insertOne({
      id: paymentIdSeq,
      student_id: finalStudent.id,
      student_name: finalStudent.name,
      amount: payload.totalAmount,
      base_fee: payload.baseFee,
      registration_fee: payload.registrationFee,
      security_deposit: payload.securityDeposit,
      locker_fee: payload.lockerFee,
      mode: 'Online',
      status: 'paid',
      plan_label: formatPlanLabel(payload.plan_type),
      shift: payload.effectiveShift,
      months: payload.months,
      utr_number: utrNumber,
      razorpay_order_id: razorpayOrderId,
      razorpay_payment_id: razorpayPaymentId,
      youpi_order_id: youpiOrderId,
      youpi_payment_id: youpiPaymentId,
      note: joinNote,
      created_at: nowIso,
      paid_at: nowIso,
    });
  } else {
    const student = await db.collection('students').findOne({ id: order.student_id });
    if (!student) {
      const err = new Error('Student not found for renewal.');
      err.status = 404;
      throw err;
    }

    let assignedLocker = student.locker_no;
    if (payload.wantsLocker && !assignedLocker) {
      assignedLocker = await allocateFreeLocker(db, student.id);
    }

    const baseDate =
      student.status === 'pending_cash' || student.status === 'pending_verification'
        ? student.valid_till
        : student.valid_till && student.valid_till > today
        ? student.valid_till
        : today;
    const nextValid = addDaysToDateStr(baseDate, payload.months * 30);

    finalStudent = await db.collection('students').findOneAndUpdate(
      { id: student.id },
      {
        $set: {
          plan_type: payload.plan_type,
          shift: payload.effectiveShift,
          locker_no: assignedLocker,
          valid_till: nextValid,
          status: 'active',
        },
      },
      { returnDocument: 'after' }
    );

    const paymentIdSeq = await getNextSeq('payments');
    await db.collection('payments').insertOne({
      id: paymentIdSeq,
      student_id: finalStudent.id,
      student_name: finalStudent.name,
      amount: payload.totalAmount,
      base_fee: payload.baseFee,
      registration_fee: 0,
      security_deposit: 0,
      locker_fee: payload.lockerFee,
      mode: 'Online',
      status: 'paid',
      plan_label: formatPlanLabel(payload.plan_type),
      shift: payload.effectiveShift,
      months: payload.months,
      utr_number: utrNumber,
      razorpay_order_id: razorpayOrderId,
      razorpay_payment_id: razorpayPaymentId,
      youpi_order_id: youpiOrderId,
      youpi_payment_id: youpiPaymentId,
      note: renewNote,
      created_at: nowIso,
      paid_at: nowIso,
    });
  }

  return { finalStudent, nowIso };
}

async function fetchOrderStudent(db, studentId) {
  if (!studentId) return null;
  return db.collection('students').findOne({ id: studentId });
}

async function fulfillRazorpayOrder(orderId, paymentId) {
  const db = await getDb();
  const existing = await db.collection('razorpay_orders').findOne({ order_id: orderId });
  if (!existing) {
    const err = new Error('Razorpay order not found.');
    err.status = 404;
    throw err;
  }

  if (existing.status === 'paid') {
    const existingStudent = await fetchOrderStudent(db, existing.student_id);
    return {
      kind: existing.kind,
      student: sanitizeStudent(existingStudent),
      amount: existing.amount,
      alreadyProcessed: true,
    };
  }

  const claimed = await db.collection('razorpay_orders').findOneAndUpdate(
    { order_id: orderId, status: { $nin: ['paid', 'processing'] } },
    { $set: { status: 'processing' } },
    { returnDocument: 'before' }
  );

  if (!claimed) {
    const refreshed = await db.collection('razorpay_orders').findOne({ order_id: orderId });
    const existingStudent = await fetchOrderStudent(db, refreshed?.student_id);
    return {
      kind: refreshed?.kind || existing.kind,
      student: sanitizeStudent(existingStudent),
      amount: refreshed?.amount || existing.amount,
      alreadyProcessed: true,
    };
  }

  try {
    const { finalStudent, nowIso } = await applyGatewayOrderFulfillment(db, {
      order: claimed,
      utrNumber: paymentId,
      razorpayOrderId: orderId,
      razorpayPaymentId: paymentId,
      joinNote: `Razorpay Payment (${paymentId})`,
      renewNote: `Renewal Razorpay (${paymentId})`,
    });

    await db.collection('razorpay_orders').updateOne(
      { order_id: orderId },
      { $set: { status: 'paid', student_id: finalStudent.id, payment_id: paymentId, paid_at: nowIso } }
    );

    return {
      kind: claimed.kind,
      student: sanitizeStudent(finalStudent),
      amount: claimed.amount,
      alreadyProcessed: false,
    };
  } catch (err) {
    await db
      .collection('razorpay_orders')
      .updateOne({ order_id: orderId, status: 'processing' }, { $set: { status: claimed.status } });
    throw err;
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
  const db = await getDb();
  const filter = orderId ? { order_id: orderId } : { youpi_payment_id: paymentId };
  const order = await db.collection('youpi_orders').findOne(filter);
  if (!order) {
    const err = new Error('YouPI-PG order not found.');
    err.status = 404;
    throw err;
  }

  if (!doesAmountMatchRupees(order.amount, amountPaise)) {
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
      await db.collection('youpi_orders').updateOne(
        { order_id: order.order_id },
        {
          $set: {
            settlement_state: 'RECONCILED',
            ...(effectiveUtr ? { utr_number: effectiveUtr } : {}),
          },
        }
      );
      await db.collection('payments').updateOne(
        { youpi_order_id: order.order_id },
        {
          $set: {
            note: reconciledNote,
            ...(effectiveUtr ? { utr_number: effectiveUtr } : {}),
          },
        }
      );
    }
    const existingStudent = await fetchOrderStudent(db, order.student_id);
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
    const claimed = await db.collection('youpi_orders').findOneAndUpdate(
      { order_id: order.order_id, status: { $nin: ['paid', 'processing'] } },
      { $set: { status: 'processing' } },
      { returnDocument: 'before' }
    );

    if (!claimed) {
      const refreshed = await db.collection('youpi_orders').findOne({ order_id: order.order_id });
      const existingStudent = await fetchOrderStudent(db, refreshed?.student_id);
      return {
        status: refreshed?.status === 'paid' ? 'paid' : 'pending',
        kind: order.kind,
        student: sanitizeStudent(existingStudent),
        amount: order.amount,
        settlement_state: refreshed?.settlement_state || null,
        alreadyProcessed: true,
      };
    }

    try {
      const nextSettlement =
        outcome === 'reconciled'
          ? 'RECONCILED'
          : settlementState || (outcome === 'observed_paid' ? 'NOT_RECONCILED' : 'RECONCILED');
      const label = nextSettlement === 'RECONCILED' ? 'Reconciled' : 'Observed';

      const { finalStudent, nowIso } = await applyGatewayOrderFulfillment(db, {
        order: claimed,
        utrNumber: effectiveUtr || effectivePaymentId,
        youpiOrderId: order.order_id,
        youpiPaymentId: effectivePaymentId,
        joinNote: formatYoupiNote(false, label, effectiveUtr, effectivePaymentId),
        renewNote: formatYoupiNote(true, label, effectiveUtr, effectivePaymentId),
      });

      await db.collection('youpi_orders').updateOne(
        { order_id: order.order_id },
        {
          $set: {
            status: 'paid',
            student_id: finalStudent.id,
            youpi_payment_id: effectivePaymentId,
            settlement_state: nextSettlement,
            ...(effectiveUtr ? { utr_number: effectiveUtr } : {}),
            paid_at: nowIso,
          },
        }
      );

      return {
        status: 'paid',
        kind: claimed.kind,
        student: sanitizeStudent(finalStudent),
        amount: claimed.amount,
        settlement_state: nextSettlement,
        alreadyProcessed: false,
      };
    } catch (err) {
      await db
        .collection('youpi_orders')
        .updateOne(
          { order_id: order.order_id, status: 'processing' },
          { $set: { status: claimed.status } }
        );
      throw err;
    }
  }

  if (outcome === 'observed_pending') {
    await db.collection('youpi_orders').updateOne(
      { order_id: order.order_id },
      {
        $set: {
          status: 'observed_pending',
          settlement_state: 'NOT_RECONCILED',
          ...(effectiveUtr ? { utr_number: effectiveUtr } : {}),
        },
      }
    );
    return {
      status: 'observed_pending',
      kind: order.kind,
      amount: order.amount,
      settlement_state: 'NOT_RECONCILED',
    };
  }

  if (outcome === 'failed' || outcome === 'expired' || outcome === 'cancelled') {
    await db.collection('youpi_orders').updateOne(
      { order_id: order.order_id },
      { $set: { status: outcome } }
    );
    return {
      status: outcome,
      kind: order.kind,
      amount: order.amount,
    };
  }

  return {
    status: 'pending',
    kind: order.kind,
    amount: order.amount,
    settlement_state: order.settlement_state || null,
  };
}

function validateUtr(utr) {
  const clean = String(utr || '').replace(/\s+/g, '');
  if (!/^\d{12}$/.test(clean)) {
    return null;
  }
  return clean;
}

async function checkLoginLock(key) {
  const db = await getDb();
  const row = await db.collection('login_attempts').findOne({ key });
  if (!row || !row.locked_until) return { locked: false };
  const lockedUntil = Number(row.locked_until);
  if (Date.now() < lockedUntil) {
    const minsLeft = Math.max(1, Math.ceil((lockedUntil - Date.now()) / 60000));
    return {
      locked: true,
      message: `Too many failed login attempts. Try again in ${minsLeft} minute${minsLeft === 1 ? '' : 's'}.`,
    };
  }
  await db.collection('login_attempts').deleteOne({ key });
  return { locked: false };
}

async function recordFailedLogin(key) {
  const db = await getDb();
  const existing = await db.collection('login_attempts').findOne({ key });
  const nextAttempts = (existing?.attempts || 0) + 1;
  const lockedUntil =
    nextAttempts >= MAX_LOGIN_ATTEMPTS ? Date.now() + LOCKOUT_DURATION_MS : null;

  await db.collection('login_attempts').updateOne(
    { key },
    { $set: { key, attempts: nextAttempts, locked_until: lockedUntil } },
    { upsert: true }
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
  const db = await getDb();
  await db.collection('login_attempts').deleteOne({ key });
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

    const db = await getDb();
    const student = await db.collection('students').findOne({ phone: cleanPhone });
    if (!student || !verifyPin(pin, student.pin)) {
      const failInfo = await recordFailedLogin(stuLockKey);
      return res
        .status(failInfo.locked ? 429 : 401)
        .json({ ok: false, message: failInfo.message });
    }

    await clearLoginLock(stuLockKey);

    // Upgrade legacy plaintext PIN seamlessly if needed
    if (!isHashedPin(student.pin)) {
      await db
        .collection('students')
        .updateOne({ id: student.id }, { $set: { pin: hashPin(pin) } });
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

    const db = await getDb();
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
      const dupUtr = await db
        .collection('payments')
        .findOne({ utr_number: cleanUtr, status: { $ne: 'rejected' } });
      if (dupUtr) {
        return res.status(409).json({
          ok: false,
          message: 'This UTR number has already been submitted.',
        });
      }
    }

    const existing = await db.collection('students').findOne({ phone: cleanPhone });
    if (existing) {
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

    const studentId = await getNextSeq('students');
    const assignedLocker = include_locker ? await allocateFreeLocker(db, studentId) : null;

    const studentDoc = {
      id: studentId,
      name: name.trim(),
      phone: cleanPhone,
      pin: hashPin(cleanPin),
      exam_goal: exam_goal.trim() || 'Competitive Exam',
      plan_type,
      shift: effectiveShift,
      seat_no: null,
      locker_no: assignedLocker,
      valid_till: validTill,
      status: studentStatus,
      whatsapp_reminder: 1,
      must_change_pin: 0,
      joined_at: today,
    };
    await db.collection('students').insertOne(studentDoc);

    const paymentIdSeq = await getNextSeq('payments');
    await db.collection('payments').insertOne({
      id: paymentIdSeq,
      student_id: studentId,
      student_name: name.trim(),
      amount: totalAmount,
      base_fee: baseFee,
      registration_fee: registrationFee,
      security_deposit: securityDeposit,
      locker_fee: lockerFee,
      mode: isOnline ? 'Online' : 'Cash',
      status: paymentStatus,
      plan_label: formatPlanLabel(plan_type),
      shift: effectiveShift,
      months,
      utr_number: cleanUtr,
      razorpay_order_id: null,
      razorpay_payment_id: null,
      youpi_order_id: null,
      youpi_payment_id: null,
      note: isOnline ? `UPI UTR: ${cleanUtr}` : 'Pay Cash at Counter',
      created_at: nowIso,
      paid_at: null,
    });

    setSessionCookie(req, res, { role: 'student', studentId });
    res.status(201).json({ ok: true, student: sanitizeStudent(studentDoc), amount: totalAmount });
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

    const db = await getDb();
    await db.collection('razorpay_orders').insertOne({
      order_id: order.id,
      kind: 'join',
      student_id: null,
      amount: d.totalAmount,
      payload: JSON.stringify(d),
      status: 'created',
      payment_id: null,
      created_at: new Date().toISOString(),
      paid_at: null,
    });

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

    const db = await getDb();
    await db.collection('youpi_orders').insertOne({
      order_id: orderId,
      youpi_payment_id: payment.paymentId,
      kind: 'join',
      student_id: null,
      amount: d.totalAmount,
      payload: JSON.stringify(d),
      checkout_url: payment.checkoutUrl,
      status: 'created',
      settlement_state: null,
      utr_number: null,
      created_at: new Date().toISOString(),
      paid_at: null,
    });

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

    const db = await getDb();
    const order = await db.collection('youpi_orders').findOne({ order_id: orderId });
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
        ? await db.collection('students').findOne({ id: order.student_id })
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
    const db = await getDb();
    const student = await db.collection('students').findOne({ id });
    if (!student) return res.status(404).json({ ok: false, message: 'Student not found.' });

    const today = getTodayStr();
    const monthPrefix = today.slice(0, 7);

    const [monthAtt, recentAttDocs, todayRecDoc, paymentDocs, settings] = await Promise.all([
      db
        .collection('attendance')
        .find({ student_id: id, date: { $regex: `^${monthPrefix}` } })
        .toArray(),
      db
        .collection('attendance')
        .find({ student_id: id })
        .sort({ date: -1, id: -1 })
        .limit(15)
        .toArray(),
      db.collection('attendance').findOne({ student_id: id, date: today }),
      db.collection('payments').find({ student_id: id }).sort({ id: -1 }).toArray(),
      getSettingsMap(),
    ]);

    const occupancy = await computeOccupancy(settings);
    const daysLeft = daysBetween(today, student.valid_till);
    const recentAttendance = recentAttDocs.map(stripMongoId);
    const todayRec = stripMongoId(todayRecDoc);
    const currentlyCheckedIn = Boolean(todayRec && !todayRec.check_out_at);

    let liveOngoingMinutes = 0;
    if (currentlyCheckedIn && todayRec.check_in_at) {
      const startMs = Date.parse(todayRec.check_in_at);
      if (!Number.isNaN(startMs)) {
        liveOngoingMinutes = Math.max(0, Math.round((Date.now() - startMs) / 60000));
      }
    }

    const totalMinsThisMonth =
      monthAtt.reduce((sum, a) => sum + Number(a.duration_minutes || 0), 0) + liveOngoingMinutes;

    res.json({
      student: { ...sanitizeStudent(student), days_left: daysLeft },
      attendance: {
        present_days: monthAtt.length,
        total_minutes_this_month: totalMinsThisMonth,
        last_check_in: recentAttendance[0] || null,
        today_record: todayRec,
        checked_in_today: Boolean(todayRec),
        currently_checked_in: currentlyCheckedIn,
        history: recentAttendance,
      },
      payments: paymentDocs.map(stripMongoId),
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
    const db = await getDb();
    const student = await db.collection('students').findOne({ id });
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
    const existing = await db.collection('attendance').findOne({ student_id: id, date: today });

    const timeNow = formatTimeNow();
    const nowIso = new Date().toISOString();
    const seatNum = seat_used ? Number(seat_used) : student.seat_no;

    if (existing) {
      if (!existing.check_out_at) {
        return res.json({
          ok: true,
          already_checked_in: true,
          attendance: stripMongoId(existing),
          message: `You are already checked in since ${existing.check_in_time}.`,
        });
      }
      const resumed = await db.collection('attendance').findOneAndUpdate(
        { id: existing.id },
        {
          $set: {
            check_in_at: nowIso,
            check_out_at: null,
            check_out_time: null,
            seat_used: seatNum ?? existing.seat_used,
          },
        },
        { returnDocument: 'after' }
      );
      return res.json({
        ok: true,
        already_checked_in: false,
        attendance: stripMongoId(resumed),
        message: `Welcome back! Session resumed at ${timeNow}.`,
      });
    }

    const attId = await getNextSeq('attendance');
    const inserted = {
      id: attId,
      student_id: id,
      date: today,
      check_in_time: timeNow,
      check_in_at: nowIso,
      check_out_time: null,
      check_out_at: null,
      duration_minutes: 0,
      seat_used: seatNum,
      method: 'QR',
    };
    await db.collection('attendance').insertOne(inserted);

    res.json({
      ok: true,
      already_checked_in: false,
      attendance: stripMongoId(inserted),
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
    const db = await getDb();
    const row = await db.collection('attendance').findOne({ student_id: id, date: today });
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

    const updated = await db.collection('attendance').findOneAndUpdate(
      { id: row.id },
      { $set: { check_out_time: outTime, check_out_at: nowIso, duration_minutes: totalToday } },
      { returnDocument: 'after' }
    );

    res.json({
      ok: true,
      attendance: stripMongoId(updated),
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

    const db = await getDb();
    const student = await db.collection('students').findOne({ id });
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
      const dupUtr = await db
        .collection('payments')
        .findOne({ utr_number: cleanUtr, status: { $ne: 'rejected' } });
      if (dupUtr) {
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

    let assignedLocker = student.locker_no;
    if (wantsLocker && !assignedLocker) {
      assignedLocker = await allocateFreeLocker(db, id);
    }

    const updated = await db.collection('students').findOneAndUpdate(
      { id },
      { $set: { plan_type, shift: effectiveShift, locker_no: assignedLocker } },
      { returnDocument: 'after' }
    );

    const paymentIdSeq = await getNextSeq('payments');
    await db.collection('payments').insertOne({
      id: paymentIdSeq,
      student_id: id,
      student_name: student.name,
      amount: totalAmount,
      base_fee: baseFee,
      registration_fee: 0,
      security_deposit: 0,
      locker_fee: lockerFee,
      mode: isOnline ? 'Online' : 'Cash',
      status: isOnline ? 'pending_verification' : 'pending',
      plan_label: formatPlanLabel(plan_type),
      shift: effectiveShift,
      months,
      utr_number: cleanUtr,
      razorpay_order_id: null,
      razorpay_payment_id: null,
      youpi_order_id: null,
      youpi_payment_id: null,
      note: isOnline ? `Renewal UPI UTR: ${cleanUtr}` : 'Renewal - Pay Cash at Counter',
      created_at: nowIso,
      paid_at: null,
    });

    res.json({ ok: true, student: sanitizeStudent(updated), amount: totalAmount });
  })
);

async function prepareRenewOrderData(studentId, body) {
  const { plan_type = 'monthly_shift', shift, include_locker } = body || {};
  const db = await getDb();
  const student = await db.collection('students').findOne({ id: studentId });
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

    const db = await getDb();
    await db.collection('razorpay_orders').insertOne({
      order_id: order.id,
      kind: 'renew',
      student_id: id,
      amount: payload.totalAmount,
      payload: JSON.stringify(payload),
      status: 'created',
      payment_id: null,
      created_at: new Date().toISOString(),
      paid_at: null,
    });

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

    const db = await getDb();
    await db.collection('youpi_orders').insertOne({
      order_id: orderId,
      youpi_payment_id: payment.paymentId,
      kind: 'renew',
      student_id: id,
      amount: payload.totalAmount,
      payload: JSON.stringify(payload),
      checkout_url: payment.checkoutUrl,
      status: 'created',
      settlement_state: null,
      utr_number: null,
      created_at: new Date().toISOString(),
      paid_at: null,
    });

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
    const db = await getDb();
    const student = await db.collection('students').findOne({ id });
    if (!student) return res.status(404).json({ ok: false, message: 'Student not found.' });

    const nextReminder =
      whatsapp_reminder !== undefined ? (whatsapp_reminder ? 1 : 0) : student.whatsapp_reminder;
    const nextGoal = exam_goal !== undefined ? exam_goal : student.exam_goal;

    const updated = await db.collection('students').findOneAndUpdate(
      { id },
      { $set: { whatsapp_reminder: nextReminder, exam_goal: nextGoal } },
      { returnDocument: 'after' }
    );

    res.json({ ok: true, student: sanitizeStudent(updated) });
  })
);

app.post(
  '/api/student/:id/change-password',
  requireSelfOrOwner,
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    const { current_password, new_password } = req.body || {};
    const db = await getDb();
    const student = await db.collection('students').findOne({ id });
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

    const updated = await db.collection('students').findOneAndUpdate(
      { id },
      { $set: { pin: hashPin(check.value), must_change_pin: 0 } },
      { returnDocument: 'after' }
    );

    res.json({
      ok: true,
      student: sanitizeStudent(updated),
      message: 'Your personal password has been updated.',
    });
  })
);

// 5. Protected Owner Routes
app.use('/api/owner', requireOwner);

app.get(
  '/api/owner/dashboard',
  asyncHandler(async (_req, res) => {
    const db = await getDb();
    const settings = await getSettingsMap();
    const occupancy = await computeOccupancy(settings);
    const today = getTodayStr();
    const monthPrefix = today.slice(0, 7);

    const [
      todayPresent,
      currentlyInsideCount,
      paidMonthPayments,
      pendingPaymentDocs,
      allStudents,
      recentAttendanceDocs,
    ] = await Promise.all([
      db.collection('attendance').countDocuments({ date: today }),
      db.collection('attendance').countDocuments({ date: today, check_out_at: null }),
      db.collection('payments').find({ status: 'paid' }).toArray(),
      db
        .collection('payments')
        .find({ status: { $in: ['pending', 'pending_verification'] } })
        .sort({ id: -1 })
        .toArray(),
      db.collection('students').find({}).sort({ id: -1 }).toArray(),
      db.collection('attendance').find({ date: today }).sort({ id: -1 }).limit(12).toArray(),
    ]);

    const studentMap = Object.fromEntries(allStudents.map((s) => [s.id, s]));

    let onlineThisMonth = 0;
    let cashThisMonth = 0;
    for (const p of paidMonthPayments) {
      const ts = String(p.paid_at || p.created_at || '');
      if (!ts.startsWith(monthPrefix)) continue;
      if (p.mode === 'Online') onlineThisMonth += Number(p.amount || 0);
      if (p.mode === 'Cash') cashThisMonth += Number(p.amount || 0);
    }

    const pendingPayments = pendingPaymentDocs
      .map((p) => {
        const s = studentMap[p.student_id];
        if (!s) return null;
        return {
          ...stripMongoId(p),
          phone: s.phone,
          student_shift: s.shift,
        };
      })
      .filter(Boolean);

    const recentCheckins = recentAttendanceDocs
      .map((a) => {
        const s = studentMap[a.student_id];
        if (!s) return null;
        return {
          ...stripMongoId(a),
          name: s.name,
          shift: s.shift,
          phone: s.phone,
        };
      })
      .filter(Boolean);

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
        today_present: todayPresent,
        currently_inside_count: currentlyInsideCount,
        online_this_month: onlineThisMonth,
        cash_this_month: cashThisMonth,
        fees_pending_count: feesPendingStudentsCount,
        expiring_soon_count: expiringSoon.length,
      },
      pending_payments: pendingPayments,
      expiring_soon: expiringSoon,
      recent_checkins: recentCheckins,
    });
  })
);

app.get(
  '/api/owner/students',
  asyncHandler(async (_req, res) => {
    const db = await getDb();
    const today = getTodayStr();
    const monthPrefix = today.slice(0, 7);

    const [studentsDocs, monthAttDocs, todayAttDocs, pendingPaymentDocs] = await Promise.all([
      db.collection('students').find({}).sort({ id: -1 }).toArray(),
      db
        .collection('attendance')
        .find({ date: { $regex: `^${monthPrefix}` } })
        .toArray(),
      db.collection('attendance').find({ date: today }).toArray(),
      db
        .collection('payments')
        .find({ status: { $in: ['pending', 'pending_verification'] } })
        .toArray(),
    ]);

    const attMap = {};
    for (const a of monthAttDocs) {
      if (!attMap[a.student_id]) attMap[a.student_id] = { c: 0, mins: 0 };
      attMap[a.student_id].c += 1;
      attMap[a.student_id].mins += Number(a.duration_minutes || 0);
    }
    const todayMap = Object.fromEntries(todayAttDocs.map((r) => [r.student_id, r]));
    const pendingMap = {};
    for (const p of pendingPaymentDocs) {
      pendingMap[p.student_id] = (pendingMap[p.student_id] || 0) + Number(p.amount || 0);
    }

    const enriched = studentsDocs.map((s) => {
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

    const db = await getDb();
    const existing = await db.collection('students').findOne({ phone: cleanPhone });
    if (existing) {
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

    const studentId = await getNextSeq('students');
    const studentDoc = {
      id: studentId,
      name: name.trim(),
      phone: cleanPhone,
      pin: hashPin(tempPin),
      exam_goal: exam_goal.trim() || 'Competitive Exam',
      plan_type,
      shift: effectiveShift,
      seat_no: parsedSeat,
      locker_no: parsedLocker,
      valid_till: validTill,
      status: studentStatus,
      whatsapp_reminder: 1,
      must_change_pin: 1,
      joined_at: today,
    };
    await db.collection('students').insertOne(studentDoc);

    if (parsedLocker) {
      await db
        .collection('lockers')
        .updateOne(
          { locker_no: parsedLocker },
          { $set: { student_id: studentId, status: 'occupied' } }
        );
    }

    const amt = Number(amount_paid || 0);
    if (amt > 0) {
      const nowIso = new Date().toISOString();
      const paymentIdSeq = await getNextSeq('payments');
      await db.collection('payments').insertOne({
        id: paymentIdSeq,
        student_id: studentId,
        student_name: name.trim(),
        amount: amt,
        base_fee: amt,
        registration_fee: 0,
        security_deposit: 0,
        locker_fee: 0,
        mode: payment_mode,
        status: payment_status,
        plan_label: formatPlanLabel(plan_type),
        shift: effectiveShift,
        months,
        utr_number: null,
        razorpay_order_id: null,
        razorpay_payment_id: null,
        youpi_order_id: null,
        youpi_payment_id: null,
        note: 'Owner Desk Entry',
        created_at: nowIso,
        paid_at: payment_status === 'paid' ? nowIso : null,
      });
    }

    res.status(201).json({ ok: true, student: sanitizeStudent(studentDoc), temp_pin: tempPin });
  })
);

app.post(
  '/api/owner/students/:id/reset-pin',
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    const db = await getDb();
    const student = await db.collection('students').findOne({ id });
    if (!student) return res.status(404).json({ ok: false, message: 'Student not found.' });

    const tempPin = generateTempPin();
    const updated = await db.collection('students').findOneAndUpdate(
      { id },
      { $set: { pin: hashPin(tempPin), must_change_pin: 1 } },
      { returnDocument: 'after' }
    );
    await clearLoginLock(`student:${student.phone}`);

    res.json({ ok: true, temp_pin: tempPin, student: sanitizeStudent(updated) });
  })
);

app.patch(
  '/api/owner/students/:id',
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    const db = await getDb();
    const student = await db.collection('students').findOne({ id });
    if (!student) return res.status(404).json({ ok: false, message: 'Student not found.' });

    const { name, phone, exam_goal, plan_type, shift, seat_no, locker_no, valid_till, status } =
      req.body || {};

    const nextLocker =
      locker_no !== undefined ? (locker_no ? Number(locker_no) : null) : student.locker_no;

    if (nextLocker !== student.locker_no) {
      if (student.locker_no) {
        await db
          .collection('lockers')
          .updateOne(
            { locker_no: student.locker_no },
            { $set: { student_id: null, status: 'available' } }
          );
      }
      if (nextLocker) {
        await db
          .collection('lockers')
          .updateOne(
            { locker_no: nextLocker },
            { $set: { student_id: id, status: 'occupied' } }
          );
      }
    }

    const updated = await db.collection('students').findOneAndUpdate(
      { id },
      {
        $set: {
          name: name !== undefined ? name.trim() : student.name,
          phone: phone !== undefined ? String(phone).replace(/\D/g, '').slice(-10) : student.phone,
          exam_goal: exam_goal !== undefined ? exam_goal : student.exam_goal,
          plan_type: plan_type !== undefined ? plan_type : student.plan_type,
          shift: shift !== undefined ? shift : student.shift,
          seat_no: seat_no !== undefined ? (seat_no ? Number(seat_no) : null) : student.seat_no,
          locker_no: nextLocker,
          valid_till: valid_till !== undefined ? valid_till : student.valid_till,
          status: status !== undefined ? status : student.status,
        },
      },
      { returnDocument: 'after' }
    );

    res.json({ ok: true, student: sanitizeStudent(updated) });
  })
);

app.delete(
  '/api/owner/students/:id',
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    const db = await getDb();
    await Promise.all([
      db
        .collection('lockers')
        .updateMany({ student_id: id }, { $set: { student_id: null, status: 'available' } }),
      db.collection('attendance').deleteMany({ student_id: id }),
      db.collection('payments').deleteMany({ student_id: id }),
      db.collection('students').deleteOne({ id }),
    ]);
    res.json({ ok: true });
  })
);

app.post(
  '/api/owner/students/:id/checkin',
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    const db = await getDb();
    const student = await db.collection('students').findOne({ id });
    if (!student) return res.status(404).json({ ok: false, message: 'Student not found.' });

    const today = getTodayStr();
    const existing = await db.collection('attendance').findOne({ student_id: id, date: today });
    if (existing) {
      return res.json({ ok: true, already_checked_in: true, attendance: stripMongoId(existing) });
    }

    const timeNow = formatTimeNow();
    const nowIso = new Date().toISOString();
    const attId = await getNextSeq('attendance');
    const inserted = {
      id: attId,
      student_id: id,
      date: today,
      check_in_time: timeNow,
      check_in_at: nowIso,
      check_out_time: null,
      check_out_at: null,
      duration_minutes: 0,
      seat_used: student.seat_no,
      method: 'Owner',
    };
    await db.collection('attendance').insertOne(inserted);

    res.json({ ok: true, attendance: stripMongoId(inserted) });
  })
);

app.post(
  '/api/owner/students/:id/checkout',
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    const today = getTodayStr();
    const db = await getDb();
    const row = await db.collection('attendance').findOne({ student_id: id, date: today });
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

    const updated = await db.collection('attendance').findOneAndUpdate(
      { id: row.id },
      { $set: { check_out_time: outTime, check_out_at: nowIso, duration_minutes: totalToday } },
      { returnDocument: 'after' }
    );
    res.json({ ok: true, attendance: stripMongoId(updated) });
  })
);

app.get(
  '/api/owner/seats',
  asyncHandler(async (_req, res) => {
    const db = await getDb();
    const settings = await getSettingsMap();
    const totalSeats = Math.max(
      Number(settings.total_morning_seats || 50),
      Number(settings.total_evening_seats || 50)
    );
    const today = getTodayStr();

    const [students, todayAtt] = await Promise.all([
      db
        .collection('students')
        .find(
          { status: 'active', valid_till: { $gte: today } },
          { projection: { id: 1, name: 1, phone: 1, shift: 1, seat_no: 1, status: 1, valid_till: 1 } }
        )
        .toArray(),
      db
        .collection('attendance')
        .find(
          { date: today },
          { projection: { student_id: 1, seat_used: 1, check_in_time: 1, check_out_at: 1 } }
        )
        .toArray(),
    ]);

    const attByStudent = Object.fromEntries(todayAtt.map((a) => [a.student_id, a]));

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

    const db = await getDb();
    if (mId && eId && eId !== mId) {
      const mStudent = await db.collection('students').findOne({ id: mId }, { projection: { shift: 1 } });
      if (mStudent?.shift === 'Full Day') {
        return res.status(400).json({
          ok: false,
          message: 'Morning slot has a Full Day student who occupies both shifts.',
        });
      }
    }

    await db.collection('students').updateMany({ seat_no: seatNo }, { $set: { seat_no: null } });

    if (mId) {
      await db.collection('students').updateOne({ id: mId }, { $set: { seat_no: seatNo } });
    }
    if (eId && eId !== mId) {
      await db.collection('students').updateOne({ id: eId }, { $set: { seat_no: seatNo } });
    }

    res.json({ ok: true });
  })
);

app.get(
  '/api/owner/export/attendance',
  asyncHandler(async (req, res) => {
    const month = String(req.query.month || getTodayStr().slice(0, 7));
    const db = await getDb();
    const [attDocs, stuDocs] = await Promise.all([
      db
        .collection('attendance')
        .find({ date: { $regex: `^${month}` } })
        .sort({ date: -1, id: -1 })
        .toArray(),
      db.collection('students').find({}, { projection: { id: 1, name: 1, phone: 1, shift: 1 } }).toArray(),
    ]);
    const stuMap = Object.fromEntries(stuDocs.map((s) => [s.id, s]));
    const records = attDocs
      .map((a) => {
        const s = stuMap[a.student_id];
        if (!s) return null;
        return {
          date: a.date,
          check_in_time: a.check_in_time,
          check_out_time: a.check_out_time,
          duration_minutes: a.duration_minutes,
          seat_used: a.seat_used,
          method: a.method,
          student_name: s.name,
          phone: s.phone,
          shift: s.shift,
        };
      })
      .filter(Boolean);
    res.json({ month, records });
  })
);

app.get(
  '/api/owner/payments',
  asyncHandler(async (_req, res) => {
    const db = await getDb();
    const [paymentDocs, stuDocs] = await Promise.all([
      db.collection('payments').find({}).sort({ id: -1 }).toArray(),
      db.collection('students').find({}, { projection: { id: 1, phone: 1, valid_till: 1 } }).toArray(),
    ]);
    const stuMap = Object.fromEntries(stuDocs.map((s) => [s.id, s]));
    const payments = paymentDocs.map((p) => ({
      ...stripMongoId(p),
      phone: stuMap[p.student_id]?.phone || null,
      valid_till: stuMap[p.student_id]?.valid_till || null,
    }));
    res.json({ payments });
  })
);

app.post(
  '/api/owner/payments/cash',
  asyncHandler(async (req, res) => {
    const { student_id, amount, months = 1, note = 'Counter Cash Entry', extend_plan = true } =
      req.body || {};
    const id = Number(student_id);
    const db = await getDb();
    const student = await db.collection('students').findOne({ id });
    if (!student) return res.status(404).json({ ok: false, message: 'Please select a student.' });

    const amt = Number(amount || 0);
    if (amt <= 0) return res.status(400).json({ ok: false, message: 'Please enter a valid amount.' });

    const nowIso = new Date().toISOString();
    const pending = await db
      .collection('payments')
      .find({ student_id: id, status: { $in: ['pending', 'pending_verification'] } })
      .sort({ id: -1 })
      .limit(1)
      .next();

    if (pending && Math.abs(pending.amount - amt) < 1) {
      await db.collection('payments').updateOne(
        { id: pending.id },
        { $set: { status: 'paid', mode: 'Cash', paid_at: nowIso, note: note || 'Counter Cash Received' } }
      );
      const nextValid =
        student.status === 'pending_cash' || student.status === 'pending_verification'
          ? student.valid_till
          : extend_plan
          ? addDaysToDateStr(student.valid_till, Number(months) * 30)
          : student.valid_till;
      await db
        .collection('students')
        .updateOne({ id }, { $set: { status: 'active', valid_till: nextValid } });
      return res.json({ ok: true, approved_pending: true });
    }

    const paymentIdSeq = await getNextSeq('payments');
    await db.collection('payments').insertOne({
      id: paymentIdSeq,
      student_id: id,
      student_name: student.name,
      amount: amt,
      base_fee: amt,
      registration_fee: 0,
      security_deposit: 0,
      locker_fee: 0,
      mode: 'Cash',
      status: 'paid',
      plan_label: formatPlanLabel(student.plan_type),
      shift: student.shift,
      months: Number(months),
      utr_number: null,
      razorpay_order_id: null,
      razorpay_payment_id: null,
      youpi_order_id: null,
      youpi_payment_id: null,
      note: note || 'Counter Cash Entry',
      created_at: nowIso,
      paid_at: nowIso,
    });

    const nextValid = extend_plan
      ? addDaysToDateStr(student.valid_till, Number(months) * 30)
      : student.valid_till;
    await db
      .collection('students')
      .updateOne({ id }, { $set: { status: 'active', valid_till: nextValid } });

    res.status(201).json({ ok: true });
  })
);

app.post(
  '/api/owner/payments/:id/approve',
  asyncHandler(async (req, res) => {
    const paymentId = Number(req.params.id);
    const db = await getDb();
    const payment = await db.collection('payments').findOne({ id: paymentId });
    if (!payment) return res.status(404).json({ ok: false, message: 'Payment record not found.' });

    const nowIso = new Date().toISOString();
    await db
      .collection('payments')
      .updateOne({ id: paymentId }, { $set: { status: 'paid', paid_at: nowIso } });

    const student = await db.collection('students').findOne({ id: payment.student_id });
    if (student) {
      const nextValid =
        student.status === 'pending_cash' || student.status === 'pending_verification'
          ? student.valid_till
          : addDaysToDateStr(student.valid_till, Number(payment.months || 1) * 30);
      await db
        .collection('students')
        .updateOne({ id: student.id }, { $set: { status: 'active', valid_till: nextValid } });
    }

    res.json({ ok: true });
  })
);

app.post(
  '/api/owner/payments/:id/reject',
  asyncHandler(async (req, res) => {
    const paymentId = Number(req.params.id);
    const db = await getDb();
    const payment = await db.collection('payments').findOne({ id: paymentId });
    if (!payment) return res.status(404).json({ ok: false, message: 'Payment record not found.' });

    const nextNote = `${payment.note || ''} [Rejected by Owner]`;
    await db
      .collection('payments')
      .updateOne({ id: paymentId }, { $set: { status: 'rejected', note: nextNote } });
    res.json({ ok: true });
  })
);

app.get(
  '/api/owner/lockers',
  asyncHandler(async (_req, res) => {
    const db = await getDb();
    const [lockerDocs, stuDocs] = await Promise.all([
      db.collection('lockers').find({}).sort({ locker_no: 1 }).toArray(),
      db.collection('students').find({}, { projection: { id: 1, name: 1, phone: 1, shift: 1 } }).toArray(),
    ]);
    const stuMap = Object.fromEntries(stuDocs.map((s) => [s.id, s]));
    const lockers = lockerDocs.map((l) => {
      const s = l.student_id ? stuMap[l.student_id] : null;
      return {
        locker_no: l.locker_no,
        student_id: l.student_id,
        status: l.status,
        student_name: s?.name || null,
        student_phone: s?.phone || null,
        student_shift: s?.shift || null,
      };
    });
    res.json({ lockers });
  })
);

app.post(
  '/api/owner/lockers/:lockerNo/assign',
  asyncHandler(async (req, res) => {
    const lockerNo = Number(req.params.lockerNo);
    const { student_id } = req.body || {};

    const db = await getDb();
    const locker = await db.collection('lockers').findOne({ locker_no: lockerNo });
    if (!locker) return res.status(404).json({ ok: false, message: 'Locker not found.' });

    if (locker.student_id) {
      await db
        .collection('students')
        .updateOne({ id: locker.student_id }, { $set: { locker_no: null } });
    }

    if (!student_id) {
      await db
        .collection('lockers')
        .updateOne({ locker_no: lockerNo }, { $set: { student_id: null, status: 'available' } });
      return res.json({ ok: true });
    }

    const stuId = Number(student_id);
    const student = await db.collection('students').findOne({ id: stuId });
    if (!student) {
      return res.status(404).json({ ok: false, message: 'Student not found.' });
    }

    if (student.locker_no && student.locker_no !== lockerNo) {
      await db
        .collection('lockers')
        .updateOne(
          { locker_no: student.locker_no },
          { $set: { student_id: null, status: 'available' } }
        );
    }

    await db
      .collection('lockers')
      .updateOne({ locker_no: lockerNo }, { $set: { student_id: stuId, status: 'occupied' } });
    await db.collection('students').updateOne({ id: stuId }, { $set: { locker_no: lockerNo } });

    res.json({ ok: true });
  })
);

app.put(
  '/api/owner/settings',
  asyncHandler(async (req, res) => {
    const updates = req.body || {};
    const db = await getDb();
    for (const [k, v] of Object.entries(updates)) {
      await db
        .collection('settings')
        .updateOne({ key: k }, { $set: { key: k, value: String(v) } }, { upsert: true });
    }

    if (updates.total_lockers !== undefined) {
      const count = Math.max(1, Math.min(200, Number(updates.total_lockers) || 24));
      for (let i = 1; i <= count; i++) {
        await db
          .collection('lockers')
          .updateOne(
            { locker_no: i },
            { $setOnInsert: { locker_no: i, student_id: null, status: 'available' } },
            { upsert: true }
          );
      }
      await db
        .collection('lockers')
        .deleteMany({ locker_no: { $gt: count }, status: 'available' });
    }

    const settings = await getSettingsMap();
    res.json({ ok: true, settings });
  })
);

app.post(
  '/api/owner/reset-demo',
  asyncHandler(async (req, res) => {
    if (req.body?.confirm !== 'RESET') {
      return res.status(400).json({ ok: false, message: 'Confirmation required.' });
    }
    await clearDemoRecords();
    res.json({ ok: true });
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
  if (err?.expose && err?.message) {
    return res.status(err.status || 502).json({ ok: false, message: err.message });
  }
  res.status(500).json({ ok: false, message: 'Server database error. Please try again.' });
});

await ensureSchema();

app.listen(PORT, () => {
  console.log(`The Urban Library server (MongoDB) running on http://localhost:${PORT}`);
});

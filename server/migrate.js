import { loadLocalEnv, formatDate, getDb, closeDb, getNextSeq } from './db.js';
import { hashPin, isHashedPin } from './auth.js';

loadLocalEnv();

function addDays(base, days) {
  const d = new Date(base);
  d.setDate(d.getDate() + days);
  return d;
}

const DEFAULT_SETTINGS = {
  library_name: 'The Urban Library · Dhanbad',
  address: '2A, 2nd Floor, Shrishti Arijit Enclave, Opp. Police Line Main Gate, Hirapur, Dhanbad - 826001',
  maps_url:
    'https://www.google.com/maps/place/The+Urban+Library+dhanbad/@23.8052564,86.4432654,820m/data=!3m2!1e3!4b1!4m6!3m5!1s0x39f6bd36052a7209:0xf8761ad1b579bf4c!8m2!3d23.8052564!4d86.4432654!16s%2Fg%2F11njr3xfh0?entry=ttu&g_ep=EgoyMDI2MTIxNC4wIKXMDSoASAFQAw%3D%3D',
  whatsapp: '919835200369',
  morning_timing: '6:00 AM – 2:00 PM',
  evening_timing: '2:00 PM – 10:00 PM',
  full_timing: '6:00 AM – 10:00 PM',
  total_morning_seats: '50',
  total_evening_seats: '50',
  total_lockers: '24',
  price_monthly_shift: '700',
  price_monthly_full: '1200',
  price_quarterly: '1900',
  registration_fee: '100',
  security_deposit: '300',
  locker_fee: '150',
  upi_id: '9835200368@slc',
  daily_qr_code: 'URBAN-DHANBAD-2026',
};

export async function ensureSchema() {
  const db = await getDb();

  await Promise.all([
    db.collection('settings').createIndex({ key: 1 }, { unique: true }),
    db.collection('login_attempts').createIndex({ key: 1 }, { unique: true }),
    db.collection('lockers').createIndex({ locker_no: 1 }, { unique: true }),
    db.collection('students').createIndex({ id: 1 }, { unique: true }),
    db.collection('students').createIndex({ phone: 1 }, { unique: true }),
    db.collection('students').createIndex({ status: 1, valid_till: 1 }),
    db.collection('payments').createIndex({ id: 1 }, { unique: true }),
    db.collection('payments').createIndex({ student_id: 1 }),
    db.collection('payments').createIndex({ status: 1 }),
    db.collection('payments').createIndex({ razorpay_order_id: 1 }),
    db.collection('payments').createIndex({ youpi_order_id: 1 }),
    db.collection('payments').createIndex(
      { utr_number: 1 },
      {
        unique: true,
        partialFilterExpression: {
          utr_number: { $type: 'string' },
          status: { $ne: 'rejected' },
        },
      }
    ),
    db.collection('payments').createIndex(
      { razorpay_payment_id: 1 },
      {
        unique: true,
        partialFilterExpression: { razorpay_payment_id: { $type: 'string' } },
      }
    ),
    db.collection('payments').createIndex(
      { youpi_payment_id: 1 },
      {
        unique: true,
        partialFilterExpression: { youpi_payment_id: { $type: 'string' } },
      }
    ),
    db.collection('razorpay_orders').createIndex({ order_id: 1 }, { unique: true }),
    db.collection('youpi_orders').createIndex({ order_id: 1 }, { unique: true }),
    db.collection('youpi_orders').createIndex({ youpi_payment_id: 1 }),
    db.collection('attendance').createIndex({ id: 1 }, { unique: true }),
    db.collection('attendance').createIndex({ student_id: 1, date: 1 }, { unique: true }),
    db.collection('attendance').createIndex({ date: 1 }),
  ]);

  // Upgrade any existing plaintext student PINs to scrypt hashes
  const students = await db.collection('students').find({}).toArray();
  for (const row of students) {
    if (!isHashedPin(row.pin)) {
      await db
        .collection('students')
        .updateOne({ id: row.id }, { $set: { pin: hashPin(row.pin || '1234') } });
    }
  }

  for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) {
    await db
      .collection('settings')
      .updateOne({ key: k }, { $setOnInsert: { key: k, value: v } }, { upsert: true });
  }

  const lockerCount = await db.collection('lockers').countDocuments();
  if (lockerCount === 0) {
    const totalSetting = await db.collection('settings').findOne({ key: 'total_lockers' });
    const totalLockers = Number(totalSetting?.value || 24);
    const docs = [];
    for (let i = 1; i <= totalLockers; i++) {
      docs.push({ locker_no: i, student_id: null, status: 'available' });
    }
    if (docs.length > 0) {
      await db.collection('lockers').insertMany(docs, { ordered: false }).catch(() => {});
    }
  }

  console.log('MongoDB schema and indexes verified.');
}

export async function runMigrationAndSeed() {
  await ensureSchema();
  if (process.env.SEED_DEMO !== '1') return;

  const db = await getDb();
  const existingCount = await db.collection('students').countDocuments();
  if (existingCount > 0) {
    console.log('Students already exist; skipping demo seed.');
    return;
  }

  const today = new Date();
  const todayStr = formatDate(today);
  const currentMonthPrefix = todayStr.slice(0, 7);

  const seedStudents = [
    {
      name: 'Aarav Kumar',
      phone: '9876500001',
      pin: '1234',
      exam_goal: 'BPSC / UPSC',
      plan_type: 'monthly_shift',
      shift: 'Morning',
      seat_no: 4,
      locker_no: 3,
      valid_till: formatDate(addDays(today, 18)),
      status: 'active',
      joined_at: formatDate(addDays(today, -45)),
    },
    {
      name: 'Priya Sharma',
      phone: '9876500002',
      pin: '1234',
      exam_goal: 'SSC CGL',
      plan_type: 'monthly_full',
      shift: 'Full Day',
      seat_no: 11,
      locker_no: 7,
      valid_till: formatDate(addDays(today, 22)),
      status: 'active',
      joined_at: formatDate(addDays(today, -60)),
    },
    {
      name: 'Rohan Verma',
      phone: '9876500003',
      pin: '1234',
      exam_goal: 'GATE / PSU',
      plan_type: 'quarterly',
      shift: 'Evening',
      seat_no: 19,
      locker_no: 12,
      valid_till: formatDate(addDays(today, 58)),
      status: 'active',
      joined_at: formatDate(addDays(today, -32)),
    },
    {
      name: 'Sneha Kumari',
      phone: '9876500004',
      pin: '1234',
      exam_goal: 'NEET UG',
      plan_type: 'monthly_shift',
      shift: 'Morning',
      seat_no: 7,
      locker_no: null,
      valid_till: formatDate(addDays(today, 3)),
      status: 'active',
      joined_at: formatDate(addDays(today, -27)),
    },
    {
      name: 'Vikash Mahto',
      phone: '9876500005',
      pin: '1234',
      exam_goal: 'JPSC',
      plan_type: 'monthly_full',
      shift: 'Full Day',
      seat_no: 15,
      locker_no: 15,
      valid_till: formatDate(addDays(today, 2)),
      status: 'active',
      joined_at: formatDate(addDays(today, -28)),
    },
    {
      name: 'Ankit Raj',
      phone: '9876500006',
      pin: '1234',
      exam_goal: 'CA Intermediate',
      plan_type: 'monthly_shift',
      shift: 'Evening',
      seat_no: 23,
      locker_no: 2,
      valid_till: formatDate(addDays(today, 14)),
      status: 'pending_cash',
      joined_at: formatDate(addDays(today, -2)),
    },
    {
      name: 'Neha Singh',
      phone: '9876500007',
      pin: '1234',
      exam_goal: 'Banking PO',
      plan_type: 'monthly_shift',
      shift: 'Morning',
      seat_no: 2,
      locker_no: null,
      valid_till: formatDate(addDays(today, 25)),
      status: 'active',
      joined_at: formatDate(addDays(today, -35)),
    },
    {
      name: 'Saurabh Tiwari',
      phone: '9876500008',
      pin: '1234',
      exam_goal: 'JEE Advanced',
      plan_type: 'quarterly',
      shift: 'Full Day',
      seat_no: 28,
      locker_no: 19,
      valid_till: formatDate(addDays(today, 4)),
      status: 'active',
      joined_at: formatDate(addDays(today, -86)),
    },
    {
      name: 'Pooja Kumari',
      phone: '9876500009',
      pin: '1234',
      exam_goal: 'Railway RRB',
      plan_type: 'monthly_shift',
      shift: 'Evening',
      seat_no: 31,
      locker_no: null,
      valid_till: formatDate(addDays(today, 20)),
      status: 'pending_cash',
      joined_at: todayStr,
    },
    {
      name: 'Deepak Mandal',
      phone: '9876500010',
      pin: '1234',
      exam_goal: 'UPSC CSE',
      plan_type: 'monthly_full',
      shift: 'Full Day',
      seat_no: 9,
      locker_no: 5,
      valid_till: formatDate(addDays(today, 12)),
      status: 'active',
      joined_at: formatDate(addDays(today, -50)),
    },
    {
      name: 'Kajal Jha',
      phone: '9876500011',
      pin: '1234',
      exam_goal: 'CUET PG',
      plan_type: 'monthly_shift',
      shift: 'Morning',
      seat_no: 14,
      locker_no: null,
      valid_till: formatDate(addDays(today, 19)),
      status: 'active',
      joined_at: formatDate(addDays(today, -11)),
    },
    {
      name: 'Harshvardhan Roy',
      phone: '9876500012',
      pin: '1234',
      exam_goal: 'CAT',
      plan_type: 'monthly_shift',
      shift: 'Evening',
      seat_no: 36,
      locker_no: 21,
      valid_till: formatDate(addDays(today, 27)),
      status: 'active',
      joined_at: formatDate(addDays(today, -3)),
    },
  ];

  const studentIds = [];
  for (const s of seedStudents) {
    const id = await getNextSeq('students');
    const doc = {
      id,
      name: s.name,
      phone: s.phone,
      pin: hashPin(s.pin),
      exam_goal: s.exam_goal,
      plan_type: s.plan_type,
      shift: s.shift,
      seat_no: s.seat_no,
      locker_no: s.locker_no,
      valid_till: s.valid_till,
      status: s.status,
      whatsapp_reminder: 1,
      must_change_pin: 0,
      joined_at: s.joined_at,
    };
    await db.collection('students').insertOne(doc);
    studentIds.push(doc);
  }

  for (let i = 1; i <= 24; i++) {
    const owner = studentIds.find((s) => s.locker_no === i);
    await db.collection('lockers').updateOne(
      { locker_no: i },
      {
        $set: {
          locker_no: i,
          student_id: owner ? owner.id : null,
          status: owner ? 'occupied' : 'available',
        },
      },
      { upsert: true }
    );
  }

  const seedPayments = [
    [studentIds[0], 850, 700, 0, 0, 150, 'Online', 'paid', 'Monthly · Shift wise', 'Morning', 1, 'UPI Renewal', `${currentMonthPrefix}-02T09:15:00`],
    [studentIds[1], 1350, 1200, 0, 0, 150, 'Online', 'paid', 'Monthly · Full day', 'Full Day', 1, 'UPI Renewal', `${currentMonthPrefix}-03T10:30:00`],
    [studentIds[2], 2350, 1900, 0, 0, 450, 'Online', 'paid', '3 mahine ya zyada', 'Evening', 3, 'Quarterly UPI', `${currentMonthPrefix}-04T15:10:00`],
    [studentIds[3], 700, 700, 0, 0, 0, 'Cash', 'paid', 'Monthly · Shift wise', 'Morning', 1, 'Counter Cash', `${currentMonthPrefix}-05T08:40:00`],
    [studentIds[4], 1350, 1200, 0, 0, 150, 'Cash', 'paid', 'Monthly · Full day', 'Full Day', 1, 'Counter Cash', `${currentMonthPrefix}-06T11:20:00`],
    [studentIds[5], 1250, 700, 100, 300, 150, 'Cash', 'pending', 'Monthly · Shift wise', 'Evening', 1, 'Counter par cash dunga', `${todayStr}T11:00:00`],
    [studentIds[6], 700, 700, 0, 0, 0, 'Online', 'paid', 'Monthly · Shift wise', 'Morning', 1, 'UPI Transfer', `${currentMonthPrefix}-08T07:50:00`],
    [studentIds[8], 1100, 700, 100, 300, 0, 'Cash', 'pending', 'Monthly · Shift wise', 'Evening', 1, 'Counter par cash dunga', `${todayStr}T13:15:00`],
    [studentIds[9], 1350, 1200, 0, 0, 150, 'Online', 'paid', 'Monthly · Full day', 'Full Day', 1, 'UPI Renewal', `${currentMonthPrefix}-10T09:05:00`],
    [studentIds[10], 1100, 700, 100, 300, 0, 'Cash', 'paid', 'Monthly · Shift wise', 'Morning', 1, 'New Admission Cash', `${currentMonthPrefix}-11T08:20:00`],
    [studentIds[11], 1250, 700, 100, 300, 150, 'Online', 'paid', 'Monthly · Shift wise', 'Evening', 1, 'New Admission UPI', `${currentMonthPrefix}-12T14:40:00`],
  ];

  for (const [stu, amt, base, reg, dep, lock, mode, status, plan, shift, months, note, ts] of seedPayments) {
    const id = await getNextSeq('payments');
    await db.collection('payments').insertOne({
      id,
      student_id: stu.id,
      student_name: stu.name,
      amount: amt,
      base_fee: base,
      registration_fee: reg,
      security_deposit: dep,
      locker_fee: lock,
      mode,
      status,
      plan_label: plan,
      shift,
      months,
      utr_number: null,
      razorpay_order_id: null,
      razorpay_payment_id: null,
      youpi_order_id: null,
      youpi_payment_id: null,
      note,
      created_at: ts,
      paid_at: status === 'paid' ? ts : null,
    });
  }

  const insertAtt = async (stu, dStr, timeStr) => {
    const id = await getNextSeq('attendance');
    await db.collection('attendance').updateOne(
      { student_id: stu.id, date: dStr },
      {
        $setOnInsert: {
          id,
          student_id: stu.id,
          date: dStr,
          check_in_time: timeStr,
          check_in_at: null,
          check_out_time: null,
          check_out_at: null,
          duration_minutes: 0,
          seat_used: stu.seat_no,
          method: 'QR',
        },
      },
      { upsert: true }
    );
  };

  for (let offset = 1; offset <= 10; offset++) {
    const d = addDays(today, -offset);
    if (d.getMonth() === today.getMonth()) {
      const dStr = formatDate(d);
      await insertAtt(studentIds[0], dStr, '06:22 AM');
      if (offset % 2 === 0) await insertAtt(studentIds[1], dStr, '07:10 AM');
      if (offset % 2 === 1) await insertAtt(studentIds[2], dStr, '02:18 PM');
      await insertAtt(studentIds[6], dStr, '06:45 AM');
    }
  }

  const todayAttendees = [
    [studentIds[0], '06:18 AM'],
    [studentIds[1], '06:55 AM'],
    [studentIds[3], '07:05 AM'],
    [studentIds[4], '07:30 AM'],
    [studentIds[6], '06:40 AM'],
    [studentIds[9], '08:12 AM'],
    [studentIds[10], '08:35 AM'],
  ];
  for (const [stu, t] of todayAttendees) {
    await insertAtt(stu, todayStr, t);
  }

  console.log('MongoDB schema created and seeded with initial Urban Library data.');
}

const isDirectRun =
  process.argv[1] && process.argv[1].replace(/\\/g, '/').endsWith('/server/migrate.js');

if (isDirectRun) {
  runMigrationAndSeed()
    .then(async () => {
      await closeDb();
      process.exit(0);
    })
    .catch(async (err) => {
      console.error('Migration failed:', err);
      await closeDb();
      process.exit(1);
    });
}

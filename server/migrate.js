import pg from 'pg';
import { loadLocalEnv, formatDate } from './db.js';
import { hashPin, isHashedPin } from './auth.js';

loadLocalEnv();

const { Client } = pg;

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
  // Use direct (unpooled) connection for schema migrations per Neon Postgres best practices
  const directUrl = process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL;
  if (!directUrl) {
    throw new Error('DATABASE_URL_UNPOOLED or DATABASE_URL is required for migration.');
  }

  const client = new Client({ connectionString: directUrl });
  await client.connect();

  try {
    await client.query(`
      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS students (
        id SERIAL PRIMARY KEY,
        name TEXT NOT NULL,
        phone TEXT NOT NULL UNIQUE,
        pin TEXT NOT NULL DEFAULT '1234',
        exam_goal TEXT DEFAULT 'Competitive Exam',
        plan_type TEXT NOT NULL DEFAULT 'monthly_shift',
        shift TEXT NOT NULL DEFAULT 'Morning',
        seat_no INTEGER,
        locker_no INTEGER,
        valid_till TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'active',
        whatsapp_reminder INTEGER NOT NULL DEFAULT 1,
        must_change_pin INTEGER NOT NULL DEFAULT 0,
        joined_at TEXT NOT NULL
      );

      ALTER TABLE students ADD COLUMN IF NOT EXISTS must_change_pin INTEGER NOT NULL DEFAULT 0;

      CREATE TABLE IF NOT EXISTS login_attempts (
        key TEXT PRIMARY KEY,
        attempts INTEGER NOT NULL DEFAULT 0,
        locked_until BIGINT
      );

      CREATE TABLE IF NOT EXISTS lockers (
        locker_no INTEGER PRIMARY KEY,
        student_id INTEGER REFERENCES students(id) ON DELETE SET NULL,
        status TEXT NOT NULL DEFAULT 'available'
      );

      CREATE TABLE IF NOT EXISTS payments (
        id SERIAL PRIMARY KEY,
        student_id INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
        student_name TEXT NOT NULL,
        amount INTEGER NOT NULL,
        base_fee INTEGER NOT NULL DEFAULT 0,
        registration_fee INTEGER NOT NULL DEFAULT 0,
        security_deposit INTEGER NOT NULL DEFAULT 0,
        locker_fee INTEGER NOT NULL DEFAULT 0,
        mode TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'paid',
        plan_label TEXT NOT NULL,
        shift TEXT NOT NULL,
        months INTEGER NOT NULL DEFAULT 1,
        utr_number TEXT,
        note TEXT DEFAULT '',
        created_at TEXT NOT NULL,
        paid_at TEXT
      );

      ALTER TABLE payments ADD COLUMN IF NOT EXISTS utr_number TEXT;
      ALTER TABLE payments ADD COLUMN IF NOT EXISTS razorpay_order_id TEXT;
      ALTER TABLE payments ADD COLUMN IF NOT EXISTS razorpay_payment_id TEXT;
      ALTER TABLE payments ADD COLUMN IF NOT EXISTS youpi_order_id TEXT;
      ALTER TABLE payments ADD COLUMN IF NOT EXISTS youpi_payment_id TEXT;

      CREATE TABLE IF NOT EXISTS razorpay_orders (
        order_id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        student_id INTEGER REFERENCES students(id) ON DELETE SET NULL,
        amount INTEGER NOT NULL,
        payload TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'created',
        payment_id TEXT,
        created_at TEXT NOT NULL,
        paid_at TEXT
      );

      CREATE TABLE IF NOT EXISTS youpi_orders (
        order_id TEXT PRIMARY KEY,
        youpi_payment_id TEXT,
        kind TEXT NOT NULL,
        student_id INTEGER REFERENCES students(id) ON DELETE SET NULL,
        amount INTEGER NOT NULL,
        payload TEXT NOT NULL,
        checkout_url TEXT,
        status TEXT NOT NULL DEFAULT 'created',
        settlement_state TEXT,
        utr_number TEXT,
        created_at TEXT NOT NULL,
        paid_at TEXT
      );

      CREATE TABLE IF NOT EXISTS attendance (
        id SERIAL PRIMARY KEY,
        student_id INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
        date TEXT NOT NULL,
        check_in_time TEXT NOT NULL,
        check_in_at TEXT,
        check_out_time TEXT,
        check_out_at TEXT,
        duration_minutes INTEGER NOT NULL DEFAULT 0,
        seat_used INTEGER,
        method TEXT NOT NULL DEFAULT 'QR',
        UNIQUE(student_id, date)
      );

      ALTER TABLE attendance ADD COLUMN IF NOT EXISTS check_in_at TEXT;
      ALTER TABLE attendance ADD COLUMN IF NOT EXISTS check_out_time TEXT;
      ALTER TABLE attendance ADD COLUMN IF NOT EXISTS check_out_at TEXT;
      ALTER TABLE attendance ADD COLUMN IF NOT EXISTS duration_minutes INTEGER NOT NULL DEFAULT 0;

      CREATE INDEX IF NOT EXISTS idx_students_status_valid ON students (status, valid_till);
      CREATE INDEX IF NOT EXISTS idx_payments_student_id ON payments (student_id);
      CREATE INDEX IF NOT EXISTS idx_payments_status ON payments (status);
      CREATE INDEX IF NOT EXISTS idx_attendance_date ON attendance (date);
      CREATE UNIQUE INDEX IF NOT EXISTS idx_payments_utr_unique
        ON payments (utr_number)
        WHERE utr_number IS NOT NULL AND status != 'rejected';
      CREATE INDEX IF NOT EXISTS idx_payments_rp_order ON payments (razorpay_order_id);
      CREATE UNIQUE INDEX IF NOT EXISTS idx_payments_rp_payment_unique
        ON payments (razorpay_payment_id)
        WHERE razorpay_payment_id IS NOT NULL;
      CREATE INDEX IF NOT EXISTS idx_payments_youpi_order ON payments (youpi_order_id);
      CREATE UNIQUE INDEX IF NOT EXISTS idx_payments_youpi_payment_unique
        ON payments (youpi_payment_id)
        WHERE youpi_payment_id IS NOT NULL;
      CREATE INDEX IF NOT EXISTS idx_youpi_orders_payment_id ON youpi_orders (youpi_payment_id);
    `);

    // Upgrade any existing plaintext student PINs to scrypt hashes
    const { rows: stuPinRows } = await client.query('SELECT id, pin FROM students');
    for (const row of stuPinRows) {
      if (!isHashedPin(row.pin)) {
        await client.query('UPDATE students SET pin = $1 WHERE id = $2', [
          hashPin(row.pin || '1234'),
          row.id,
        ]);
      }
    }

    for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) {
      await client.query(
        'INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO NOTHING',
        [k, v]
      );
    }

    const { rows: lockerRows } = await client.query('SELECT COUNT(*)::int AS c FROM lockers');
    if (lockerRows[0].c === 0) {
      const { rows: totalRow } = await client.query(
        "SELECT value FROM settings WHERE key = 'total_lockers'"
      );
      const totalLockers = Number(totalRow[0]?.value || 24);
      for (let i = 1; i <= totalLockers; i++) {
        await client.query(
          "INSERT INTO lockers (locker_no, student_id, status) VALUES ($1, NULL, 'available') ON CONFLICT (locker_no) DO NOTHING",
          [i]
        );
      }
    }

    console.log('Neon Postgres schema verified.');
  } finally {
    await client.end();
  }
}

export async function runMigrationAndSeed() {
  await ensureSchema();
  if (process.env.SEED_DEMO !== '1') return;

  const directUrl = process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL;
  const client = new Client({ connectionString: directUrl });
  await client.connect();

  try {
    const { rows: countRows } = await client.query('SELECT COUNT(*)::int AS c FROM students');
    if (countRows[0].c > 0) {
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
      const { rows } = await client.query(
        `INSERT INTO students (name, phone, pin, exam_goal, plan_type, shift, seat_no, locker_no, valid_till, status, whatsapp_reminder, joined_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 1, $11)
         RETURNING id`,
        [
          s.name,
          s.phone,
          hashPin(s.pin),
          s.exam_goal,
          s.plan_type,
          s.shift,
          s.seat_no,
          s.locker_no,
          s.valid_till,
          s.status,
          s.joined_at,
        ]
      );
      studentIds.push({ id: rows[0].id, ...s });
    }

    for (let i = 1; i <= 24; i++) {
      const owner = studentIds.find((s) => s.locker_no === i);
      await client.query(
        `INSERT INTO lockers (locker_no, student_id, status)
         VALUES ($1, $2, $3)
         ON CONFLICT (locker_no) DO NOTHING`,
        [i, owner ? owner.id : null, owner ? 'occupied' : 'available']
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
      await client.query(
        `INSERT INTO payments (student_id, student_name, amount, base_fee, registration_fee, security_deposit, locker_fee, mode, status, plan_label, shift, months, note, created_at, paid_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)`,
        [
          stu.id,
          stu.name,
          amt,
          base,
          reg,
          dep,
          lock,
          mode,
          status,
          plan,
          shift,
          months,
          note,
          ts,
          status === 'paid' ? ts : null,
        ]
      );
    }

    for (let offset = 1; offset <= 10; offset++) {
      const d = addDays(today, -offset);
      if (d.getMonth() === today.getMonth()) {
        const dStr = formatDate(d);
        await client.query(
          `INSERT INTO attendance (student_id, date, check_in_time, seat_used, method)
           VALUES ($1, $2, $3, $4, $5) ON CONFLICT (student_id, date) DO NOTHING`,
          [studentIds[0].id, dStr, '06:22 AM', studentIds[0].seat_no, 'QR']
        );
        if (offset % 2 === 0) {
          await client.query(
            `INSERT INTO attendance (student_id, date, check_in_time, seat_used, method)
             VALUES ($1, $2, $3, $4, $5) ON CONFLICT (student_id, date) DO NOTHING`,
            [studentIds[1].id, dStr, '07:10 AM', studentIds[1].seat_no, 'QR']
          );
        }
        if (offset % 2 === 1) {
          await client.query(
            `INSERT INTO attendance (student_id, date, check_in_time, seat_used, method)
             VALUES ($1, $2, $3, $4, $5) ON CONFLICT (student_id, date) DO NOTHING`,
            [studentIds[2].id, dStr, '02:18 PM', studentIds[2].seat_no, 'QR']
          );
        }
        await client.query(
          `INSERT INTO attendance (student_id, date, check_in_time, seat_used, method)
           VALUES ($1, $2, $3, $4, $5) ON CONFLICT (student_id, date) DO NOTHING`,
          [studentIds[6].id, dStr, '06:45 AM', studentIds[6].seat_no, 'QR']
        );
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
      await client.query(
        `INSERT INTO attendance (student_id, date, check_in_time, seat_used, method)
         VALUES ($1, $2, $3, $4, $5) ON CONFLICT (student_id, date) DO NOTHING`,
        [stu.id, todayStr, t, stu.seat_no, 'QR']
      );
    }

    console.log('Neon Postgres schema created and seeded with initial Urban Library data.');
  } finally {
    await client.end();
  }
}

const isDirectRun =
  process.argv[1] && process.argv[1].replace(/\\/g, '/').endsWith('/server/migrate.js');

if (isDirectRun) {
  runMigrationAndSeed()
    .then(() => process.exit(0))
    .catch((err) => {
      console.error('Migration failed:', err);
      process.exit(1);
    });
}

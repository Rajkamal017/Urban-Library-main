import { loadLocalEnv, getDb, closeDb } from './db.js';

loadLocalEnv();

export async function clearDemoRecords() {
  const db = await getDb();

  await Promise.all([
    db.collection('attendance').deleteMany({}),
    db.collection('payments').deleteMany({}),
    db.collection('razorpay_orders').deleteMany({}),
    db.collection('youpi_orders').deleteMany({}),
    db.collection('students').deleteMany({}),
    db.collection('counters').updateMany(
      { _id: { $in: ['students', 'payments', 'attendance'] } },
      { $set: { seq: 0 } }
    ),
    db.collection('lockers').updateMany({}, { $set: { student_id: null, status: 'available' } }),
  ]);

  console.log('Cleared demo students, payments, and attendance; all lockers reset to available.');
}

const isDirectRun =
  process.argv[1] && process.argv[1].replace(/\\/g, '/').endsWith('/server/reset-clean.js');

if (isDirectRun) {
  clearDemoRecords()
    .then(async () => {
      await closeDb();
      process.exit(0);
    })
    .catch(async (err) => {
      console.error('Reset failed:', err);
      await closeDb();
      process.exit(1);
    });
}

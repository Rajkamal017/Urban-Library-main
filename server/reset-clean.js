import pg from 'pg';
import { loadLocalEnv } from './db.js';

loadLocalEnv();

const { Client } = pg;

export async function clearDemoRecords() {
  const directUrl = process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL;
  if (!directUrl) {
    throw new Error('DATABASE_URL_UNPOOLED or DATABASE_URL is required.');
  }

  const client = new Client({ connectionString: directUrl });
  await client.connect();
  try {
    await client.query('BEGIN');
    await client.query('TRUNCATE TABLE attendance, payments, students RESTART IDENTITY CASCADE');
    await client.query("UPDATE lockers SET student_id = NULL, status = 'available'");
    await client.query('COMMIT');
    console.log('Cleared demo students, payments, and attendance; all lockers reset to available.');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    await client.end();
  }
}

const isDirectRun =
  process.argv[1] && process.argv[1].replace(/\\/g, '/').endsWith('/server/reset-clean.js');

if (isDirectRun) {
  clearDemoRecords()
    .then(() => process.exit(0))
    .catch((err) => {
      console.error('Reset failed:', err);
      process.exit(1);
    });
}

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MongoClient } from 'mongodb';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

console.log("Changes made by dev2");
console.log("Changes made by dev3");

export function loadLocalEnv() {
  for (const filename of ['.env.local', '.env']) {
    const filePath = path.join(rootDir, filename);
    if (fs.existsSync(filePath) && typeof process.loadEnvFile === 'function') {
      process.loadEnvFile(filePath);
    }
  }
}

loadLocalEnv();

let clientPromise = null;
let cachedClient = null;
let cachedDb = null;

function resolveMongoConfig() {
  const uri = String(process.env.MONGODB_URI || process.env.MONGO_URL || '').trim();
  if (!uri) {
    throw new Error('MONGODB_URI is not set. Check .env.local.');
  }
  const explicitDb = String(process.env.MONGODB_DB_NAME || '').trim();
  return { uri, explicitDb };
}

export async function connectDb() {
  if (cachedDb) return cachedDb;
  if (!clientPromise) {
    const { uri, explicitDb } = resolveMongoConfig();
    const client = new MongoClient(uri, {
      maxPoolSize: 10,
      serverSelectionTimeoutMS: 20000,
    });
    clientPromise = client
      .connect()
      .then((connected) => {
        cachedClient = connected;
        cachedDb = explicitDb ? connected.db(explicitDb) : connected.db();
        return cachedDb;
      })
      .catch((err) => {
        clientPromise = null;
        throw err;
      });
  }
  return clientPromise;
}

export async function getDb() {
  return connectDb();
}

export async function closeDb() {
  if (cachedClient) {
    await cachedClient.close();
    cachedClient = null;
    cachedDb = null;
    clientPromise = null;
  }
}

export async function getNextSeq(name) {
  const db = await getDb();
  const res = await db.collection('counters').findOneAndUpdate(
    { _id: name },
    { $inc: { seq: 1 } },
    { upsert: true, returnDocument: 'after' }
  );
  return Number(res.seq);
}

export function stripMongoId(doc) {
  if (!doc) return null;
  const { _id, ...rest } = doc;
  return rest;
}

const IST_DATE_FORMATTER = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Kolkata',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

export function formatDate(d) {
  return IST_DATE_FORMATTER.format(d);
}

export function getTodayStr() {
  return formatDate(new Date());
}

export function formatTimeNow() {
  return new Date()
    .toLocaleTimeString('en-IN', {
      timeZone: 'Asia/Kolkata',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    })
    .toUpperCase();
}

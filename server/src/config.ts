import crypto from 'node:crypto';
import dotenv from 'dotenv';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, '../../.env') });

const nodeEnv = process.env.NODE_ENV ?? 'development';
const isProd = nodeEnv === 'production';

// Rule 13.6: Demo picker MUST be impossible to turn on in production
const rawDemoMode = (process.env.DEMO_MODE ?? 'true').toLowerCase() === 'true';
const demoMode = isProd ? false : rawDemoMode;

// Separate local-dev keys (replaced by KMS-managed secrets in Phase 9)
function loadKey(envName: string, fallbackLabel: string): Buffer {
  const val = process.env[envName];
  if (val && val.length > 0 && !val.startsWith('replace-with-')) {
    const buf = Buffer.from(val, 'base64');
    if (buf.length === 32) return buf;
    return crypto.createHash('sha256').update(val).digest();
  }
  if (isProd) {
    throw new Error(`Missing required production key: ${envName}`);
  }
  return crypto.createHash('sha256').update(`muse-mbt-dev-only-${fallbackLabel}`).digest();
}

export const config = {
  nodeEnv,
  isProd,
  demoMode,
  port: Number(process.env.PORT ?? 4000),
  host: process.env.HOST ?? '127.0.0.1',
  databaseUrl:
    process.env.DATABASE_URL ??
    'postgres://muse_app:muse_local_dev_pw_only@127.0.0.1:5432/muse_mbt_crm',
  appOrigin: process.env.APP_ORIGIN ?? 'http://localhost:5173',
  allowedOrigins: (process.env.ALLOWED_ORIGINS ?? 'http://localhost:5173,http://127.0.0.1:5173,http://localhost:4000,http://127.0.0.1:4000')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
  sessionIdleMinutes: 30, // Rule 13.6
  sessionCookieName: 'muse_session',
  encryptionKey: loadKey('ENCRYPTION_KEY_BASE64', 'enc-v1'),
  hmacKey: loadKey('HMAC_FINGERPRINT_KEY_BASE64', 'hmac-v1'),
  keyVersion: process.env.ENCRYPTION_KEY_VERSION ?? 'v1',
};

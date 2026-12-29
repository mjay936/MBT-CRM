import crypto from 'node:crypto';
import { config } from '../config.js';

/**
 * Encrypts sensitive fields (SSN, EIN, client logins) with AES-256-GCM.
 * Format: "<keyVersion>:<iv_b64>:<tag_b64>:<ciphertext_b64>"
 * Key is loaded from environment (kept separate from the database).
 */
export function encryptField(plaintext: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', config.encryptionKey, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${config.keyVersion}:${iv.toString('base64')}:${tag.toString('base64')}:${encrypted.toString('base64')}`;
}

export function decryptField(payload: string): string {
  const parts = payload.split(':');
  if (parts.length !== 4) {
    throw new Error('Malformed encrypted payload');
  }
  const [, ivB64, tagB64, dataB64] = parts;
  const iv = Buffer.from(ivB64, 'base64');
  const tag = Buffer.from(tagB64, 'base64');
  const data = Buffer.from(dataB64, 'base64');
  const decipher = crypto.createDecipheriv('aes-256-gcm', config.encryptionKey, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
}

/** Keyed HMAC-SHA256 fingerprint for duplicate tax ID checks without revealing raw values */
export function keyedFingerprint(normalizedValue: string): string {
  return crypto.createHmac('sha256', config.hmacKey).update(normalizedValue).digest('hex');
}

/** One-way SHA-256 hash for opaque session and signing tokens stored in the database */
export function hashToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken).digest('hex');
}

export function generateOpaqueToken(bytes = 32): string {
  return crypto.randomBytes(bytes).toString('base64url');
}

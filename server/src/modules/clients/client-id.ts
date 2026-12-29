import crypto from 'node:crypto';
import type { Queryable } from '../../db/pool.js';

const ALL_LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ'; // Excludes ambiguous I and O
const DIGITS = '0123456789';

function pickRandom(pool: string, count: number): string {
  let out = '';
  for (let i = 0; i < count; i++) {
    out += pool[crypto.randomInt(0, pool.length)];
  }
  return out;
}

/**
 * Generates a permanent random 4-letter + 4-digit Client ID (Rule 2.5 & accepted #10).
 * - Contains NO letters from the client's normalized name (if very long name leaves < 4 letters,
 *   excludes letters from the primary/first words so generation never stalls).
 * - Contains NO digits from the tax ID (if provided).
 * - Checked unique against both `clients` and `retired_client_ids`.
 */
export async function generateUniqueClientPublicId(
  db: Queryable,
  clientName: string,
  taxIdDigits?: string | null
): Promise<string> {
  const fullLetters = new Set(
    clientName
      .toUpperCase()
      .replace(/[^A-Z]/g, '')
      .split('')
  );
  let allowedLetters = [...ALL_LETTERS].filter((ch) => !fullLetters.has(ch)).join('');

  if (allowedLetters.length < 4) {
    // Fallback per accepted #10: exclude letters of the first/core word
    const firstWord = clientName.trim().split(/\s+/)[0] ?? '';
    const coreLetters = new Set(
      firstWord
        .toUpperCase()
        .replace(/[^A-Z]/g, '')
        .split('')
    );
    allowedLetters = [...ALL_LETTERS].filter((ch) => !coreLetters.has(ch)).join('');
  }
  if (allowedLetters.length < 4) {
    allowedLetters = ALL_LETTERS;
  }

  const taxDigits = new Set((taxIdDigits ?? '').replace(/\D/g, '').split(''));
  let allowedDigits = [...DIGITS].filter((d) => !taxDigits.has(d)).join('');
  // A valid 9-digit SSN/EIN might use 7-9 distinct digits; always allow at least 1 digit
  if (allowedDigits.length === 0) {
    allowedDigits = DIGITS;
  }

  for (let attempt = 0; attempt < 50; attempt++) {
    const candidate = pickRandom(allowedLetters, 4) + pickRandom(allowedDigits, 4);
    const exists = await db.query(
      `SELECT 1 FROM clients WHERE public_id = $1
       UNION ALL
       SELECT 1 FROM retired_client_ids WHERE public_id = $1
       LIMIT 1`,
      [candidate]
    );
    if (exists.rows.length === 0) return candidate;
  }

  throw new Error('Could not generate a unique client ID. Please try again.');
}

export function normalizeTaxId(raw: string): string {
  return raw.replace(/\D/g, '');
}

export function maskTaxId(type: 'individual' | 'business', last4: string | null): string | null {
  if (!last4) return null;
  return type === 'individual' ? `***-**-${last4}` : `**-***${last4}`;
}

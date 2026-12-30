/**
 * Whole-cent deterministic tax math helpers (Section 14.1).
 * All money values are integer cents; rates are in basis points (100 bp = 1.00%).
 */

export interface TaxBracket {
  upToCents: number | null;
  rateBp: number;
}

export interface BracketBreakdownRow {
  upToCents: number | null;
  rateBp: number;
  taxableInBracketCents: number;
  taxCents: number;
}

export interface ProgressiveTaxResult {
  totalCents: number;
  marginalRateBp: number;
  effectiveRateBp: number;
  breakdown: BracketBreakdownRow[];
}

/**
 * Compute basis-point percentage of an integer cent amount, rounded half-up to nearest cent.
 * Supports fractional basis points (e.g. 662.5 bp for 6.625%).
 */
export function percentBpOfCents(amountCents: number, basisPoints: number): number {
  if (!Number.isFinite(amountCents) || !Number.isFinite(basisPoints) || amountCents <= 0 || basisPoints <= 0) {
    return 0;
  }
  return Math.round((Math.trunc(amountCents) * basisPoints) / 10000);
}

/**
 * Compute progressive bracket tax in whole cents.
 */
export function calculateProgressiveBracketTax(
  taxableCents: number,
  brackets: TaxBracket[]
): ProgressiveTaxResult {
  const cleanTaxable = Math.max(0, Math.trunc(taxableCents));
  if (cleanTaxable === 0 || brackets.length === 0) {
    return {
      totalCents: 0,
      marginalRateBp: brackets[0]?.rateBp ?? 0,
      effectiveRateBp: 0,
      breakdown: [],
    };
  }

  let prevCap = 0;
  let totalCents = 0;
  let marginalRateBp = brackets[0].rateBp;
  const breakdown: BracketBreakdownRow[] = [];

  for (const b of brackets) {
    const cap = b.upToCents === null ? Infinity : Math.max(prevCap, Math.trunc(b.upToCents));
    if (cleanTaxable <= prevCap) break;

    const taxableInBracketCents = Math.min(cleanTaxable, cap) - prevCap;
    const taxCents = percentBpOfCents(taxableInBracketCents, b.rateBp);

    totalCents += taxCents;
    marginalRateBp = b.rateBp;
    breakdown.push({
      upToCents: b.upToCents,
      rateBp: b.rateBp,
      taxableInBracketCents,
      taxCents,
    });

    prevCap = cap;
    if (cleanTaxable <= cap) break;
  }

  const effectiveRateBp = Math.round((totalCents * 10000) / cleanTaxable);
  return {
    totalCents,
    marginalRateBp,
    effectiveRateBp,
    breakdown,
  };
}

/**
 * Compute the portion of current wages subject to an annual wage-base cap (e.g. Social Security, FUTA, SUTA).
 */
export function applyWageBaseCap(
  ytdWagesCents: number,
  currentWagesCents: number,
  capCents: number
): number {
  const ytd = Math.max(0, Math.trunc(ytdWagesCents));
  const current = Math.max(0, Math.trunc(currentWagesCents));
  const cap = Math.max(0, Math.trunc(capCents));
  if (ytd >= cap || current === 0) return 0;
  return Math.min(current, cap - ytd);
}

/**
 * Linear phase-out reduction in cents.
 * Returns the remaining allowed amount after phase-out between startCents and endCents.
 */
export function calculatePhaseOutRemaining(
  incomeCents: number,
  startCents: number,
  endCents: number,
  fullAmountCents: number
): number {
  const income = Math.trunc(incomeCents);
  const start = Math.trunc(startCents);
  const end = Math.trunc(endCents);
  const full = Math.max(0, Math.trunc(fullAmountCents));

  if (income <= start) return full;
  if (income >= end || end <= start) return 0;

  const span = end - start;
  const excess = income - start;
  const reduction = Math.round((full * excess) / span);
  return Math.max(0, full - reduction);
}

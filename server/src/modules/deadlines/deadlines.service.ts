import { todayInFirmTz } from '@muse/shared';
import type { Queryable } from '../../db/pool.js';

function daysInMonthUtc(year: number, month1To12: number): number {
  return new Date(Date.UTC(year, month1To12, 0)).getUTCDate();
}

function makeIsoDate(year: number, month1To12: number, day: number): string {
  const safeDay = Math.min(day, daysInMonthUtc(year, month1To12));
  return `${year}-${String(month1To12).padStart(2, '0')}-${String(safeDay).padStart(2, '0')}`;
}

export function addMonthsIso(iso: string, months: number): string {
  const [y, m, d] = iso.split('-').map(Number);
  const total = (m - 1) + months;
  const ny = y + Math.floor(total / 12);
  const nm = ((total % 12) + 12) % 12 + 1;
  return makeIsoDate(ny, nm, d);
}

/** Adjusts a date forward past weekends and federal holidays (Section 13.2). */
export function adjustForWeekendAndHoliday(
  iso: string,
  holidayMap: Map<string, string>
): { adjusted: string; reason: string | null } {
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d, 12, 0, 0));
  const reasons: string[] = [];

  for (let i = 0; i < 14; i++) {
    const curIso = dt.toISOString().slice(0, 10);
    const dow = dt.getUTCDay(); // 0=Sun, 6=Sat
    const holiday = holidayMap.get(curIso);
    if (dow === 6) {
      if (!reasons.includes('Saturday')) reasons.push('Saturday');
      dt.setUTCDate(dt.getUTCDate() + 1);
      continue;
    }
    if (dow === 0) {
      if (!reasons.includes('Sunday')) reasons.push('Sunday');
      dt.setUTCDate(dt.getUTCDate() + 1);
      continue;
    }
    if (holiday) {
      if (!reasons.includes(holiday)) reasons.push(holiday);
      dt.setUTCDate(dt.getUTCDate() + 1);
      continue;
    }
    return {
      adjusted: curIso,
      reason: reasons.length > 0 ? `Moved from ${iso} (${reasons.join(', ')})` : null,
    };
  }
  return { adjusted: iso, reason: null };
}

export interface ComputedDueDate {
  periodLabel: string;
  originalDueOn: string | null;
  adjustedDueOn: string | null;
  holidayAdjustedReason: string | null;
  extensionMonths: number;
}

/**
 * Calculates deadline date(s) from fiscal year-end (NOT always Dec 31 — Section 13.2 & 13.8).
 * Returns `null` originalDueOn for unconfirmed state rules (never guess unconfirmed state dates).
 */
export function computeRuleDueDates(
  calcKind: string,
  taxYear: number,
  yearEndMonth: number,
  yearEndDay: number,
  extensionMonths: number,
  holidayMap: Map<string, string>
): ComputedDueDate[] {
  const adj = (orig: string, periodLabel: string, ext = extensionMonths): ComputedDueDate => {
    const { adjusted, reason } = adjustForWeekendAndHoliday(orig, holidayMap);
    return { periodLabel, originalDueOn: orig, adjustedDueOn: adjusted, holidayAdjustedReason: reason, extensionMonths: ext };
  };

  const monthAfter = (monthsToAdd: number, day: number): string => {
    const total = (yearEndMonth - 1) + monthsToAdd;
    const ny = taxYear + Math.floor(total / 12);
    const nm = (total % 12) + 1;
    return makeIsoDate(ny, nm, day);
  };

  void yearEndDay;

  switch (calcKind) {
    case 'federal_1040':
      // 15th day of 4th month after year-end (Apr 15 for calendar year)
      return [adj(monthAfter(4, 15), `TY ${taxYear}`)];
    case 'federal_1120':
      // IRS Form 1120: June 30 FYE is 15th day of 3rd month (Sep 15) + 7-mo extension; others 4th month + 6-mo
      if (yearEndMonth === 6) {
        return [adj(monthAfter(3, 15), `FYE Jun ${taxYear}`, 7)];
      }
      return [adj(monthAfter(4, 15), yearEndMonth === 12 ? `TY ${taxYear}` : `FY${taxYear}`, 6)];
    case 'federal_1120s':
    case 'federal_1065':
      // 15th day of 3rd month after fiscal year-end (Mar 15 for Dec 31 FYE)
      return [adj(monthAfter(3, 15), yearEndMonth === 12 ? `TY ${taxYear}` : `FY${taxYear}`)];
    case 'federal_941_q1':
      return [adj(`${taxYear}-04-30`, `Q1 ${taxYear}`, 0)];
    case 'federal_941_q2':
      return [adj(`${taxYear}-07-31`, `Q2 ${taxYear}`, 0)];
    case 'federal_941_q3':
      return [adj(`${taxYear}-10-31`, `Q3 ${taxYear}`, 0)];
    case 'federal_941_q4':
      return [adj(`${taxYear + 1}-01-31`, `Q4 ${taxYear}`, 0)];
    case 'federal_940':
      return [adj(`${taxYear + 1}-01-31`, `TY ${taxYear}`, 0)];
    case 'federal_w2_1099':
      return [adj(`${taxYear + 1}-01-31`, `TY ${taxYear}`, 0)];
    case 'federal_1040_es':
      return [
        adj(`${taxYear}-04-15`, `Q1 ES ${taxYear}`, 0),
        adj(`${taxYear}-06-15`, `Q2 ES ${taxYear}`, 0),
        adj(`${taxYear}-09-15`, `Q3 ES ${taxYear}`, 0),
        adj(`${taxYear + 1}-01-15`, `Q4 ES ${taxYear}`, 0),
      ];
    case 'state_annual_fye_plus_3m15d':
      return [adj(monthAfter(3, 15), yearEndMonth === 12 ? `TY ${taxYear}` : `FY${taxYear}`)];
    case 'state_annual_fye_plus_4m15d':
      return [adj(monthAfter(4, 15), yearEndMonth === 12 ? `TY ${taxYear}` : `FY${taxYear}`)];
    case 'state_quarterly_20':
      return [
        adj(`${taxYear}-04-20`, `Q1 ${taxYear}`, 0),
        adj(`${taxYear}-07-20`, `Q2 ${taxYear}`, 0),
        adj(`${taxYear}-10-20`, `Q3 ${taxYear}`, 0),
        adj(`${taxYear + 1}-01-20`, `Q4 ${taxYear}`, 0),
      ];
    case 'state_monthly_20':
      return [
        adj(`${taxYear + 1}-01-20`, `Dec ${taxYear}`, 0),
      ];
    case 'unconfirmed':
    default:
      return [{
        periodLabel: `TY ${taxYear}`,
        originalDueOn: null,
        adjustedDueOn: null,
        holidayAdjustedReason: null,
        extensionMonths: 0,
      }];
  }
}

export async function loadHolidayMap(db: Queryable, authority = 'FEDERAL'): Promise<Map<string, string>> {
  const res = await db.query<{ holiday_date: string; name: string }>(
    `SELECT holiday_date::text AS holiday_date, name FROM holidays WHERE authority = $1::text`,
    [authority]
  );
  const map = new Map<string, string>();
  for (const r of res.rows) {
    map.set(String(r.holiday_date).slice(0, 10), String(r.name));
  }
  return map;
}

function normalizeReturnType(raw: string | null): string | null {
  if (!raw) return null;
  const s = raw.trim().toUpperCase();
  if (s.includes('1120-S') || s.includes('1120S')) return '1120-S';
  if (s.includes('1120')) return '1120';
  if (s.includes('1065')) return '1065';
  if (s.includes('1040')) return '1040';
  return raw.trim();
}

export function ruleMatchesClient(
  rule: { authority: string; applies_to_return_types: string[]; applies_to_taxes: string[] },
  client: { tax_return_type: string | null; status: string },
  clientStates: Array<{ state: string; taxes: string[] }>
): boolean {
  const returnType = normalizeReturnType(client.tax_return_type);
  const allTaxes = new Set<string>();
  for (const fs of clientStates) {
    for (const t of fs.taxes ?? []) allTaxes.add(t);
  }

  if (rule.authority === 'FEDERAL') {
    if (rule.applies_to_return_types.length > 0) {
      return Boolean(returnType && rule.applies_to_return_types.includes(returnType));
    }
    if (rule.applies_to_taxes.length > 0) {
      return rule.applies_to_taxes.some((t) => allTaxes.has(t));
    }
    return false;
  }

  // State rule — Rule 2.8: client sees ONLY federal + their own filing states
  const matchingState = clientStates.find((fs) => fs.state.toUpperCase() === rule.authority.toUpperCase());
  if (!matchingState) return false;
  if (rule.applies_to_taxes.length === 0) return true;
  return rule.applies_to_taxes.some((t) => (matchingState.taxes ?? []).includes(t));
}

export async function generateDeadlinesForClient(
  db: Queryable,
  clientId: string,
  opts?: { taxYears?: number[]; actorId?: string | null }
): Promise<{ created: number; updated: number }> {
  const cRes = await db.query<Record<string, unknown>>(
    `SELECT id, tax_return_type, year_end_month, year_end_day, lead_id, status FROM clients WHERE id = $1::uuid AND deleted_at IS NULL`,
    [clientId]
  );
  if (cRes.rows.length === 0) return { created: 0, updated: 0 };
  const c = cRes.rows[0];
  if (['terminated', 'archived'].includes(String(c.status))) return { created: 0, updated: 0 };

  const fsRes = await db.query<{ state: string; taxes: string[] }>(
    `SELECT state, taxes FROM client_filing_states WHERE client_id = $1::uuid AND (ends_on IS NULL OR ends_on >= CURRENT_DATE)`,
    [clientId]
  );
  const clientStates = fsRes.rows.map((r) => ({ state: String(r.state), taxes: (r.taxes ?? []) as string[] }));
  const years = opts?.taxYears ?? [2026];

  const rulesRes = await db.query<Record<string, unknown>>(
    `SELECT * FROM deadline_rules WHERE tax_year = ANY($1::int[])`,
    [years]
  );
  const holidayMap = await loadHolidayMap(db, 'FEDERAL');

  let created = 0;
  let updated = 0;

  for (const r of rulesRes.rows) {
    const rule = {
      id: String(r.id),
      authority: String(r.authority),
      applies_to_return_types: (r.applies_to_return_types ?? []) as string[],
      applies_to_taxes: (r.applies_to_taxes ?? []) as string[],
      calc_kind: String(r.calc_kind),
      extension_months: Number(r.extension_months ?? 0),
      tax_year: Number(r.tax_year),
      confirmed: Boolean(r.confirmed),
    };
    if (!ruleMatchesClient(rule, { tax_return_type: c.tax_return_type ? String(c.tax_return_type) : null, status: String(c.status) }, clientStates)) {
      continue;
    }

    const dates = computeRuleDueDates(
      rule.calc_kind,
      rule.tax_year,
      Number(c.year_end_month ?? 12),
      Number(c.year_end_day ?? 31),
      rule.extension_months,
      holidayMap
    );

    for (const d of dates) {
      const existing = await db.query<{ id: string; status: string }>(
        `SELECT id, status FROM client_deadlines
         WHERE client_id = $1::uuid AND rule_id = $2::uuid AND tax_year = $3::int AND period_label = $4::text`,
        [clientId, rule.id, rule.tax_year, d.periodLabel]
      );
      if (existing.rows.length === 0) {
        await db.query(
          `INSERT INTO client_deadlines (
             client_id, rule_id, tax_year, period_label,
             original_due_on, adjusted_due_on, date_confirmed, holiday_adjusted_reason,
             status, assignee_id, created_by, updated_by
           ) VALUES ($1::uuid, $2::uuid, $3::int, $4::text, $5::date, $6::date, $7::bool, $8::text, 'not_started', $9::uuid, $10::uuid, $10::uuid)`,
          [
            clientId,
            rule.id,
            rule.tax_year,
            d.periodLabel,
            d.originalDueOn,
            d.adjustedDueOn,
            rule.confirmed && d.originalDueOn !== null,
            d.holidayAdjustedReason,
            c.lead_id ? String(c.lead_id) : null,
            opts?.actorId ?? null,
          ]
        );
        created++;
      } else if (existing.rows[0].status !== 'filed' && existing.rows[0].status !== 'extension_filed') {
        // Rule changes never alter filed deadlines (Section 13.2)
        await db.query(
          `UPDATE client_deadlines
           SET original_due_on = $2::date,
               adjusted_due_on = $3::date,
               date_confirmed = $4::bool,
               holiday_adjusted_reason = $5::text,
               updated_at = now(),
               updated_by = $6::uuid,
               version = version + 1
           WHERE id = $1::uuid`,
          [
            existing.rows[0].id,
            d.originalDueOn,
            d.adjustedDueOn,
            rule.confirmed && d.originalDueOn !== null,
            d.holidayAdjustedReason,
            opts?.actorId ?? null,
          ]
        );
        updated++;
      }
    }
  }

  return { created, updated };
}

export async function regenerateAllClientDeadlines(
  db: Queryable,
  opts?: { taxYears?: number[]; actorId?: string | null }
): Promise<{ clientsProcessed: number; created: number; updated: number }> {
  const res = await db.query<{ id: string }>(
    `SELECT id FROM clients WHERE deleted_at IS NULL AND status NOT IN ('terminated', 'archived')`
  );
  let created = 0;
  let updated = 0;
  for (const row of res.rows) {
    const out = await generateDeadlinesForClient(db, String(row.id), opts);
    created += out.created;
    updated += out.updated;
  }
  return { clientsProcessed: res.rows.length, created, updated };
}

export function isDeadlineMissingProjectSoon(
  adjustedDueOn: string | null,
  status: string,
  projectId: string | null,
  today = todayInFirmTz()
): boolean {
  if (!adjustedDueOn || projectId || status === 'filed' || status === 'not_required') return false;
  const t = new Date(`${today}T12:00:00Z`).getTime();
  const d = new Date(`${adjustedDueOn}T12:00:00Z`).getTime();
  const diffDays = Math.round((d - t) / (1000 * 60 * 60 * 24));
  return diffDays <= 30;
}

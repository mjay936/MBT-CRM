import { pool } from '../../db/pool.js';
import { forbiddenError, notFoundError, validationError } from '../../lib/errors.js';
import type { AuthContext } from '../access/access.service.js';
import { writeActivity } from '../clients/clients.service.js';
import { writeAuditLog } from '../settings/audit.service.js';
import { applyWageBaseCap, percentBpOfCents } from '../tax-rules/tax-math.js';

export type PayrollTaxPeriodKind =
  | 'monthly_deposit'
  | 'quarterly_941'
  | 'quarterly_state'
  | 'annual_940';

export type PayrollTaxFilingStatus =
  | 'draft'
  | 'ready_to_verify'
  | 'verified'
  | 'filed'
  | 'cancelled';

export interface ClientPayrollTaxProfileDTO {
  id: string;
  clientId: string;
  federalDepositSchedule: 'monthly' | 'semi_weekly';
  futaRateBp: number;
  sutaState: string;
  sutaRateBp: number;
  sutaWageBaseCents: number;
  stateWithholdingRateBp: number;
  notes: string | null;
  version: number;
}

export interface PayrollTaxLineCalcInput {
  employeeLabel: string;
  grossCents: number;
  ytdGrossCents?: number;
  preTaxDeductionsCents?: number;
  postTaxDeductionsCents?: number;
  fitwRateBp?: number;
}

export interface PayrollTaxLineCalcResult {
  employeeLabel: string;
  grossCents: number;
  fitwCents: number;
  ssEmployeeCents: number;
  ssEmployerCents: number;
  medicareEmployeeCents: number;
  medicareEmployerCents: number;
  additionalMedicareCents: number;
  stateWithholdingCents: number;
  futaCents: number;
  sutaCents: number;
  employeeTaxesCents: number;
  employerTaxesCents: number;
  deductionsCents: number;
  netCents: number;
}

export interface PayrollTaxFilingDTO {
  id: string;
  clientId: string;
  clientName: string;
  clientPublicId: string;
  taxYear: number;
  periodKind: PayrollTaxPeriodKind;
  periodKey: string;
  jurisdiction: string;
  runCount: number;
  grossWagesCents: number;
  fitwCents: number;
  ssEmployeeCents: number;
  ssEmployerCents: number;
  medicareEmployeeCents: number;
  medicareEmployerCents: number;
  futaCents: number;
  sutaCents: number;
  stateWithholdingCents: number;
  totalLiabilityCents: number;
  depositedCents: number;
  balanceDueCents: number;
  nextDayAlert: boolean;
  dueOn: string;
  status: PayrollTaxFilingStatus;
  preparerId: string;
  preparerName: string;
  verifierId: string;
  verifierName: string;
  verifiedAt: string | null;
  filedAt: string | null;
  confirmationRef: string | null;
  simulated: boolean;
  cancelledReason: string | null;
  version: number;
}

function mapProfileRow(r: Record<string, unknown>): ClientPayrollTaxProfileDTO {
  return {
    id: String(r.id),
    clientId: String(r.client_id),
    federalDepositSchedule: r.federal_deposit_schedule as 'monthly' | 'semi_weekly',
    futaRateBp: Number(r.futa_rate_bp ?? 60),
    sutaState: String(r.suta_state ?? 'NJ'),
    sutaRateBp: Number(r.suta_rate_bp ?? 240),
    sutaWageBaseCents: Number(r.suta_wage_base_cents ?? 4230000),
    stateWithholdingRateBp: Number(r.state_withholding_rate_bp ?? 300),
    notes: r.notes ? String(r.notes) : null,
    version: Number(r.version ?? 1),
  };
}

export function mapFilingRow(r: Record<string, unknown>): PayrollTaxFilingDTO {
  return {
    id: String(r.id),
    clientId: String(r.client_id),
    clientName: String(r.client_name ?? ''),
    clientPublicId: String(r.client_public_id ?? ''),
    taxYear: Number(r.tax_year),
    periodKind: r.period_kind as PayrollTaxPeriodKind,
    periodKey: String(r.period_key),
    jurisdiction: String(r.jurisdiction),
    runCount: Number(r.run_count ?? 0),
    grossWagesCents: Number(r.gross_wages_cents ?? 0),
    fitwCents: Number(r.fitw_cents ?? 0),
    ssEmployeeCents: Number(r.ss_employee_cents ?? 0),
    ssEmployerCents: Number(r.ss_employer_cents ?? 0),
    medicareEmployeeCents: Number(r.medicare_employee_cents ?? 0),
    medicareEmployerCents: Number(r.medicare_employer_cents ?? 0),
    futaCents: Number(r.futa_cents ?? 0),
    sutaCents: Number(r.suta_cents ?? 0),
    stateWithholdingCents: Number(r.state_withholding_cents ?? 0),
    totalLiabilityCents: Number(r.total_liability_cents ?? 0),
    depositedCents: Number(r.deposited_cents ?? 0),
    balanceDueCents: Number(r.balance_due_cents ?? 0),
    nextDayAlert: Boolean(r.next_day_alert),
    dueOn: String(r.due_on).slice(0, 10),
    status: r.status as PayrollTaxFilingStatus,
    preparerId: String(r.preparer_id),
    preparerName: String(r.preparer_name ?? ''),
    verifierId: String(r.verifier_id),
    verifierName: String(r.verifier_name ?? ''),
    verifiedAt: r.verified_at ? new Date(String(r.verified_at)).toISOString() : null,
    filedAt: r.filed_at ? new Date(String(r.filed_at)).toISOString() : null,
    confirmationRef: r.confirmation_ref ? String(r.confirmation_ref) : null,
    simulated: Boolean(r.simulated ?? true),
    cancelledReason: r.cancelled_reason ? String(r.cancelled_reason) : null,
    version: Number(r.version ?? 1),
  };
}

export async function getOrCreatePayrollTaxProfile(clientId: string): Promise<ClientPayrollTaxProfileDTO> {
  const existing = await pool.query<Record<string, unknown>>(
    `SELECT * FROM client_payroll_tax_profiles WHERE client_id = $1::uuid`,
    [clientId]
  );
  if (existing.rows.length > 0) {
    return mapProfileRow(existing.rows[0]);
  }
  const inserted = await pool.query<Record<string, unknown>>(
    `INSERT INTO client_payroll_tax_profiles (client_id)
     VALUES ($1::uuid)
     ON CONFLICT (client_id) DO UPDATE SET client_id = EXCLUDED.client_id
     RETURNING *`,
    [clientId]
  );
  return mapProfileRow(inserted.rows[0]);
}

export async function upsertPayrollTaxProfile(
  ctx: AuthContext,
  clientId: string,
  input: {
    federalDepositSchedule: 'monthly' | 'semi_weekly';
    futaRateBp: number;
    sutaState: string;
    sutaRateBp: number;
    sutaWageBaseCents: number;
    stateWithholdingRateBp: number;
    notes?: string | null;
  }
): Promise<ClientPayrollTaxProfileDTO> {
  const res = await pool.query<Record<string, unknown>>(
    `INSERT INTO client_payroll_tax_profiles (
       client_id, federal_deposit_schedule, futa_rate_bp, suta_state, suta_rate_bp,
       suta_wage_base_cents, state_withholding_rate_bp, notes, created_by, updated_by
     ) VALUES ($1::uuid, $2, $3, $4, $5, $6, $7, $8, $9::uuid, $9::uuid)
     ON CONFLICT (client_id) DO UPDATE SET
       federal_deposit_schedule = EXCLUDED.federal_deposit_schedule,
       futa_rate_bp = EXCLUDED.futa_rate_bp,
       suta_state = EXCLUDED.suta_state,
       suta_rate_bp = EXCLUDED.suta_rate_bp,
       suta_wage_base_cents = EXCLUDED.suta_wage_base_cents,
       state_withholding_rate_bp = EXCLUDED.state_withholding_rate_bp,
       notes = EXCLUDED.notes,
       updated_at = now(),
       updated_by = $9::uuid,
       version = client_payroll_tax_profiles.version + 1
     RETURNING *`,
    [
      clientId,
      input.federalDepositSchedule,
      input.futaRateBp,
      input.sutaState.toUpperCase(),
      input.sutaRateBp,
      input.sutaWageBaseCents,
      input.stateWithholdingRateBp,
      input.notes ?? null,
      ctx.user.id,
    ]
  );
  await writeAuditLog(pool, {
    actorId: ctx.user.id,
    action: 'payroll_tax_profile.updated',
    recordType: 'client',
    recordId: clientId,
    newValues: input,
  });
  return mapProfileRow(res.rows[0]);
}

async function getFedPayrollConstants(taxYear: number): Promise<{
  ssWageBaseCents: number;
  ssEmployeeRateBp: number;
  ssEmployerRateBp: number;
  medicareEmployeeRateBp: number;
  medicareEmployerRateBp: number;
  additionalMedicareRateBp: number;
  additionalMedicareThresholdCents: number;
  futaWageBaseCents: number;
  rulesConfirmed: boolean;
}> {
  const res = await pool.query<Record<string, unknown>>(
    `SELECT rule_key, rules_json, confirmed_at
     FROM tax_year_rules
     WHERE tax_year = $1 AND jurisdiction = 'FED' AND domain = 'payroll'`,
    [taxYear]
  );

  let ssWageBaseCents = 18_450_000;
  let ssEmployeeRateBp = 620;
  let ssEmployerRateBp = 620;
  let medicareEmployeeRateBp = 145;
  let medicareEmployerRateBp = 145;
  let additionalMedicareRateBp = 90;
  let additionalMedicareThresholdCents = 20_000_000;
  let futaWageBaseCents = 700_000;
  let rulesConfirmed = res.rows.length > 0;

  for (const row of res.rows) {
    if (!row.confirmed_at) rulesConfirmed = false;
    const j = (row.rules_json as Record<string, unknown>) ?? {};
    if (row.rule_key === 'fica_ss_wage_base') {
      ssWageBaseCents = Number(j.ssWageBaseCents ?? ssWageBaseCents);
      ssEmployeeRateBp = Number(j.ssEmployeeRateBp ?? ssEmployeeRateBp);
      ssEmployerRateBp = Number(j.ssEmployerRateBp ?? ssEmployerRateBp);
      medicareEmployeeRateBp = Number(j.medicareEmployeeRateBp ?? medicareEmployeeRateBp);
      medicareEmployerRateBp = Number(j.medicareEmployerRateBp ?? medicareEmployerRateBp);
      additionalMedicareRateBp = Number(j.additionalMedicareRateBp ?? additionalMedicareRateBp);
      additionalMedicareThresholdCents = Number(j.additionalMedicareThresholdCents ?? additionalMedicareThresholdCents);
    } else if (row.rule_key === 'futa_wage_base') {
      futaWageBaseCents = Number(j.wageBaseCents ?? futaWageBaseCents);
    }
  }

  return {
    ssWageBaseCents,
    ssEmployeeRateBp,
    ssEmployerRateBp,
    medicareEmployeeRateBp,
    medicareEmployerRateBp,
    additionalMedicareRateBp,
    additionalMedicareThresholdCents,
    futaWageBaseCents,
    rulesConfirmed,
  };
}

export async function calculatePayrollRunTaxesPreview(input: {
  clientId: string;
  taxYear: number;
  lines: PayrollTaxLineCalcInput[];
}): Promise<{
  rulesConfirmed: boolean;
  profile: ClientPayrollTaxProfileDTO;
  lines: PayrollTaxLineCalcResult[];
  totals: {
    grossCents: number;
    fitwCents: number;
    ssEmployeeCents: number;
    ssEmployerCents: number;
    medicareEmployeeCents: number;
    medicareEmployerCents: number;
    additionalMedicareCents: number;
    stateWithholdingCents: number;
    futaCents: number;
    sutaCents: number;
    employeeTaxesCents: number;
    employerTaxesCents: number;
    deductionsCents: number;
    netCents: number;
    totalTaxLiabilityCents: number;
  };
}> {
  const profile = await getOrCreatePayrollTaxProfile(input.clientId);
  const fed = await getFedPayrollConstants(input.taxYear);

  const computedLines: PayrollTaxLineCalcResult[] = input.lines.map((line) => {
    const grossCents = Math.max(0, Math.trunc(line.grossCents));
    const ytd = Math.max(0, Math.trunc(line.ytdGrossCents ?? 0));
    const preTax = Math.min(grossCents, Math.max(0, Math.trunc(line.preTaxDeductionsCents ?? 0)));
    const postTax = Math.max(0, Math.trunc(line.postTaxDeductionsCents ?? 0));
    const deductionsCents = preTax + postTax;

    const ficaTaxableCurrent = Math.max(0, grossCents - preTax);
    const fitwTaxableCurrent = ficaTaxableCurrent;

    const fitwRateBp = line.fitwRateBp ?? 1200; // 12% starter default
    const fitwCents = percentBpOfCents(fitwTaxableCurrent, fitwRateBp);

    const ssTaxable = applyWageBaseCap(ytd, ficaTaxableCurrent, fed.ssWageBaseCents);
    const ssEmployeeCents = percentBpOfCents(ssTaxable, fed.ssEmployeeRateBp);
    const ssEmployerCents = percentBpOfCents(ssTaxable, fed.ssEmployerRateBp);

    const medicareEmployeeCents = percentBpOfCents(ficaTaxableCurrent, fed.medicareEmployeeRateBp);
    const medicareEmployerCents = percentBpOfCents(ficaTaxableCurrent, fed.medicareEmployerRateBp);

    // Additional Medicare (0.9%) applies to employee wages above $200,000 YTD
    const ytdAfter = ytd + ficaTaxableCurrent;
    const addMedTaxable =
      ytdAfter > fed.additionalMedicareThresholdCents
        ? Math.min(ficaTaxableCurrent, ytdAfter - fed.additionalMedicareThresholdCents)
        : 0;
    const additionalMedicareCents = percentBpOfCents(addMedTaxable, fed.additionalMedicareRateBp);

    const stateWithholdingCents = percentBpOfCents(fitwTaxableCurrent, profile.stateWithholdingRateBp);

    const futaTaxable = applyWageBaseCap(ytd, ficaTaxableCurrent, fed.futaWageBaseCents);
    const futaCents = percentBpOfCents(futaTaxable, profile.futaRateBp);

    const sutaTaxable = applyWageBaseCap(ytd, ficaTaxableCurrent, profile.sutaWageBaseCents);
    const sutaCents = percentBpOfCents(sutaTaxable, profile.sutaRateBp);

    const employeeTaxesCents =
      fitwCents + ssEmployeeCents + medicareEmployeeCents + additionalMedicareCents + stateWithholdingCents;
    const employerTaxesCents = ssEmployerCents + medicareEmployerCents + futaCents + sutaCents;
    const netCents = grossCents - employeeTaxesCents - deductionsCents;

    return {
      employeeLabel: line.employeeLabel,
      grossCents,
      fitwCents,
      ssEmployeeCents,
      ssEmployerCents,
      medicareEmployeeCents,
      medicareEmployerCents,
      additionalMedicareCents,
      stateWithholdingCents,
      futaCents,
      sutaCents,
      employeeTaxesCents,
      employerTaxesCents,
      deductionsCents,
      netCents,
    };
  });

  const totals = computedLines.reduce(
    (acc, l) => ({
      grossCents: acc.grossCents + l.grossCents,
      fitwCents: acc.fitwCents + l.fitwCents,
      ssEmployeeCents: acc.ssEmployeeCents + l.ssEmployeeCents,
      ssEmployerCents: acc.ssEmployerCents + l.ssEmployerCents,
      medicareEmployeeCents: acc.medicareEmployeeCents + l.medicareEmployeeCents,
      medicareEmployerCents: acc.medicareEmployerCents + l.medicareEmployerCents,
      additionalMedicareCents: acc.additionalMedicareCents + l.additionalMedicareCents,
      stateWithholdingCents: acc.stateWithholdingCents + l.stateWithholdingCents,
      futaCents: acc.futaCents + l.futaCents,
      sutaCents: acc.sutaCents + l.sutaCents,
      employeeTaxesCents: acc.employeeTaxesCents + l.employeeTaxesCents,
      employerTaxesCents: acc.employerTaxesCents + l.employerTaxesCents,
      deductionsCents: acc.deductionsCents + l.deductionsCents,
      netCents: acc.netCents + l.netCents,
      totalTaxLiabilityCents: acc.totalTaxLiabilityCents + l.employeeTaxesCents + l.employerTaxesCents,
    }),
    {
      grossCents: 0,
      fitwCents: 0,
      ssEmployeeCents: 0,
      ssEmployerCents: 0,
      medicareEmployeeCents: 0,
      medicareEmployerCents: 0,
      additionalMedicareCents: 0,
      stateWithholdingCents: 0,
      futaCents: 0,
      sutaCents: 0,
      employeeTaxesCents: 0,
      employerTaxesCents: 0,
      deductionsCents: 0,
      netCents: 0,
      totalTaxLiabilityCents: 0,
    }
  );

  return { rulesConfirmed: fed.rulesConfirmed, profile, lines: computedLines, totals };
}

function resolvePeriodDates(
  taxYear: number,
  periodKind: PayrollTaxPeriodKind,
  periodKey: string
): { startDate: string; endDate: string; dueOn: string } {
  if (periodKind === 'monthly_deposit') {
    const m = /^(\d{4})-(\d{2})$/.exec(periodKey);
    if (!m || Number(m[1]) !== taxYear) {
      throw validationError('Monthly deposit periodKey must match YYYY-MM for the selected taxYear.');
    }
    const month = Number(m[2]);
    if (month < 1 || month > 12) throw validationError('Invalid month in periodKey.');
    const lastDay = new Date(Date.UTC(taxYear, month, 0)).getUTCDate();
    const nextMonth = month === 12 ? 1 : month + 1;
    const nextYear = month === 12 ? taxYear + 1 : taxYear;
    return {
      startDate: `${taxYear}-${String(month).padStart(2, '0')}-01`,
      endDate: `${taxYear}-${String(month).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`,
      dueOn: `${nextYear}-${String(nextMonth).padStart(2, '0')}-15`,
    };
  }
  if (periodKind === 'quarterly_941' || periodKind === 'quarterly_state') {
    const m = /^(\d{4})-Q([1-4])$/.exec(periodKey);
    if (!m || Number(m[1]) !== taxYear) {
      throw validationError('Quarterly periodKey must match YYYY-Q1..Q4 for the selected taxYear.');
    }
    const q = Number(m[2]);
    const startMonth = (q - 1) * 3 + 1;
    const endMonth = q * 3;
    const endLastDay = new Date(Date.UTC(taxYear, endMonth, 0)).getUTCDate();
    const dueDates: Record<number, string> = {
      1: `${taxYear}-04-30`,
      2: `${taxYear}-07-31`,
      3: `${taxYear}-10-31`,
      4: `${taxYear + 1}-01-31`,
    };
    return {
      startDate: `${taxYear}-${String(startMonth).padStart(2, '0')}-01`,
      endDate: `${taxYear}-${String(endMonth).padStart(2, '0')}-${String(endLastDay).padStart(2, '0')}`,
      dueOn: dueDates[q],
    };
  }
  // annual_940
  if (periodKey !== String(taxYear)) {
    throw validationError('Annual Form 940 periodKey must equal the taxYear (e.g. "2026").');
  }
  return {
    startDate: `${taxYear}-01-01`,
    endDate: `${taxYear}-12-31`,
    dueOn: `${taxYear + 1}-01-31`,
  };
}

export async function generatePayrollTaxFiling(
  ctx: AuthContext,
  input: {
    clientId: string;
    taxYear: number;
    periodKind: PayrollTaxPeriodKind;
    periodKey: string;
    jurisdiction?: string;
    preparerId: string;
    verifierId: string;
  }
): Promise<PayrollTaxFilingDTO> {
  if (input.preparerId === input.verifierId) {
    throw validationError('Rule 2.10: The payroll preparer can never verify the same filing.');
  }

  const profile = await getOrCreatePayrollTaxProfile(input.clientId);
  const jurisdiction =
    input.jurisdiction?.trim().toUpperCase() ||
    (input.periodKind === 'quarterly_state' ? profile.sutaState : 'FED');

  const { startDate, endDate, dueOn } = resolvePeriodDates(input.taxYear, input.periodKind, input.periodKey);

  // Aggregate only verified or released payroll runs in the period
  const aggRes = await pool.query<Record<string, unknown>>(
    `SELECT COUNT(*)::int AS run_count,
            COALESCE(SUM(gross_cents), 0)::bigint AS gross_cents,
            COALESCE(SUM(employee_taxes_cents), 0)::bigint AS employee_taxes_cents,
            COALESCE(SUM(employer_taxes_cents), 0)::bigint AS employer_taxes_cents
     FROM payroll_runs
     WHERE client_id = $1::uuid
       AND status IN ('verified', 'released')
       AND pay_date BETWEEN $2::date AND $3::date`,
    [input.clientId, startDate, endDate]
  );

  const row = aggRes.rows[0];
  const runCount = Number(row.run_count ?? 0);
  const grossWagesCents = Number(row.gross_cents ?? 0);

  // Compute component breakdown in whole cents
  const ssEmployeeCents = percentBpOfCents(grossWagesCents, 620);
  const ssEmployerCents = percentBpOfCents(grossWagesCents, 620);
  const medicareEmployeeCents = percentBpOfCents(grossWagesCents, 145);
  const medicareEmployerCents = percentBpOfCents(grossWagesCents, 145);
  const fitwCents = Math.max(
    0,
    Number(row.employee_taxes_cents ?? 0) - ssEmployeeCents - medicareEmployeeCents - percentBpOfCents(grossWagesCents, profile.stateWithholdingRateBp)
  );
  const stateWithholdingCents = percentBpOfCents(grossWagesCents, profile.stateWithholdingRateBp);
  const futaCents = input.periodKind === 'annual_940' ? percentBpOfCents(grossWagesCents, profile.futaRateBp) : 0;
  const sutaCents = input.periodKind === 'quarterly_state' ? percentBpOfCents(grossWagesCents, profile.sutaRateBp) : 0;

  let totalLiabilityCents = 0;
  if (input.periodKind === 'quarterly_state') {
    totalLiabilityCents = stateWithholdingCents + sutaCents;
  } else if (input.periodKind === 'annual_940') {
    totalLiabilityCents = futaCents;
  } else {
    // monthly_deposit & quarterly_941: FITW + EE/ER FICA
    totalLiabilityCents = fitwCents + ssEmployeeCents + ssEmployerCents + medicareEmployeeCents + medicareEmployerCents;
  }

  const nextDayAlert = totalLiabilityCents >= 10_000_000; // $100,000 next-day deposit rule

  const upsertRes = await pool.query<Record<string, unknown>>(
    `INSERT INTO payroll_tax_filings (
       client_id, tax_year, period_kind, period_key, jurisdiction,
       run_count, gross_wages_cents, fitw_cents, ss_employee_cents, ss_employer_cents,
       medicare_employee_cents, medicare_employer_cents, futa_cents, suta_cents, state_withholding_cents,
       total_liability_cents, deposited_cents, balance_due_cents, next_day_alert,
       due_on, status, preparer_id, verifier_id, created_by, updated_by
     ) VALUES (
       $1::uuid, $2, $3, $4, $5,
       $6, $7, $8, $9, $10,
       $11, $12, $13, $14, $15,
       $16, 0, $16, $17,
       $18::date, 'draft', $19::uuid, $20::uuid, $21::uuid, $21::uuid
     )
     ON CONFLICT (client_id, tax_year, period_kind, period_key, jurisdiction) DO UPDATE SET
       run_count = EXCLUDED.run_count,
       gross_wages_cents = EXCLUDED.gross_wages_cents,
       fitw_cents = EXCLUDED.fitw_cents,
       ss_employee_cents = EXCLUDED.ss_employee_cents,
       ss_employer_cents = EXCLUDED.ss_employer_cents,
       medicare_employee_cents = EXCLUDED.medicare_employee_cents,
       medicare_employer_cents = EXCLUDED.medicare_employer_cents,
       futa_cents = EXCLUDED.futa_cents,
       suta_cents = EXCLUDED.suta_cents,
       state_withholding_cents = EXCLUDED.state_withholding_cents,
       total_liability_cents = EXCLUDED.total_liability_cents,
       balance_due_cents = EXCLUDED.total_liability_cents - payroll_tax_filings.deposited_cents,
       next_day_alert = EXCLUDED.next_day_alert,
       due_on = EXCLUDED.due_on,
       preparer_id = EXCLUDED.preparer_id,
       verifier_id = EXCLUDED.verifier_id,
       status = CASE WHEN payroll_tax_filings.status = 'filed' THEN 'filed' ELSE 'draft' END,
       verified_at = CASE WHEN payroll_tax_filings.status = 'filed' THEN payroll_tax_filings.verified_at ELSE NULL END,
       updated_at = now(),
       updated_by = $21::uuid,
       version = payroll_tax_filings.version + 1
     RETURNING id`,
    [
      input.clientId,
      input.taxYear,
      input.periodKind,
      input.periodKey,
      jurisdiction,
      runCount,
      grossWagesCents,
      fitwCents,
      ssEmployeeCents,
      ssEmployerCents,
      medicareEmployeeCents,
      medicareEmployerCents,
      futaCents,
      sutaCents,
      stateWithholdingCents,
      totalLiabilityCents,
      nextDayAlert,
      dueOn,
      input.preparerId,
      input.verifierId,
      ctx.user.id,
    ]
  );

  const filingId = String(upsertRes.rows[0].id);
  await writeAuditLog(pool, {
    actorId: ctx.user.id,
    action: 'payroll_tax_filing.generated',
    recordType: 'payroll_tax_filing',
    recordId: filingId,
    newValues: { clientId: input.clientId, periodKind: input.periodKind, periodKey: input.periodKey, totalLiabilityCents },
  });

  return loadPayrollTaxFilingById(filingId);
}

export async function loadPayrollTaxFilingById(id: string): Promise<PayrollTaxFilingDTO> {
  const res = await pool.query<Record<string, unknown>>(
    `SELECT f.*,
            c.display_name AS client_name, c.public_id AS client_public_id,
            p.name AS preparer_name,
            v.name AS verifier_name
     FROM payroll_tax_filings f
     JOIN clients c ON c.id = f.client_id
     JOIN staff p ON p.id = f.preparer_id
     JOIN staff v ON v.id = f.verifier_id
     WHERE f.id = $1::uuid`,
    [id]
  );
  if (res.rows.length === 0) throw notFoundError('Payroll tax filing not found.');
  return mapFilingRow(res.rows[0]);
}

export async function transitionPayrollTaxFiling(
  ctx: AuthContext,
  id: string,
  input: {
    action: 'send_for_verification' | 'verify' | 'return' | 'file' | 'cancel';
    reason?: string;
    confirmationRef?: string;
  }
): Promise<PayrollTaxFilingDTO> {
  const existing = await loadPayrollTaxFilingById(id);

  if (input.action === 'send_for_verification') {
    if (existing.status !== 'draft') {
      throw validationError('Only draft filings can be sent for verification.');
    }
    await pool.query(
      `UPDATE payroll_tax_filings
       SET status = 'ready_to_verify', updated_at = now(), updated_by = $1::uuid, version = version + 1
       WHERE id = $2::uuid`,
      [ctx.user.id, id]
    );
  } else if (input.action === 'verify') {
    if (existing.status !== 'ready_to_verify') {
      throw validationError('Filing must be ready to verify before verification.');
    }
    // Rule 2.10: Preparer can NEVER verify the same filing
    if (ctx.user.id === existing.preparerId) {
      throw forbiddenError('Rule 2.10: The preparer can never verify the same payroll tax filing.');
    }
    if (ctx.user.id !== existing.verifierId && !['administrator', 'partner'].includes(ctx.user.role)) {
      throw forbiddenError('Only the named verifier (or an Administrator/Partner) may verify this filing.');
    }
    await pool.query(
      `UPDATE payroll_tax_filings
       SET status = 'verified', verified_at = now(), updated_at = now(), updated_by = $1::uuid, version = version + 1
       WHERE id = $2::uuid`,
      [ctx.user.id, id]
    );
  } else if (input.action === 'return') {
    if (existing.status !== 'ready_to_verify' && existing.status !== 'verified') {
      throw validationError('Only submitted or verified filings can be returned.');
    }
    if (!input.reason?.trim()) {
      throw validationError('Please provide a reason for returning this filing.');
    }
    await pool.query(
      `UPDATE payroll_tax_filings
       SET status = 'draft', verified_at = NULL, updated_at = now(), updated_by = $1::uuid, version = version + 1
       WHERE id = $2::uuid`,
      [ctx.user.id, id]
    );
  } else if (input.action === 'file') {
    if (existing.status !== 'verified') {
      throw validationError('Filing must be verified before simulated e-file & deposit.');
    }
    const conf =
      input.confirmationRef?.trim() ||
      `SIM-${existing.jurisdiction}-${existing.periodKey}-${Date.now().toString().slice(-6)}`;
    await pool.query(
      `UPDATE payroll_tax_filings
       SET status = 'filed',
           filed_at = now(),
           deposited_cents = total_liability_cents,
           balance_due_cents = 0,
           confirmation_ref = $1,
           simulated = true,
           updated_at = now(),
           updated_by = $2::uuid,
           version = version + 1
       WHERE id = $3::uuid`,
      [conf, ctx.user.id, id]
    );
    await writeActivity(pool, {
      clientId: existing.clientId,
      actorId: ctx.user.id,
      kind: 'payroll_tax_filed',
      recordType: 'payroll_tax_filing',
      recordId: id,
      summary: `Simulated payroll tax filing (${existing.periodKind} ${existing.periodKey}, ${existing.jurisdiction}) — Ref ${conf}.`,
    });
  } else if (input.action === 'cancel') {
    if (existing.status === 'filed') {
      throw validationError('A filed return cannot be cancelled.');
    }
    if (!input.reason?.trim()) {
      throw validationError('Please provide a reason to cancel this filing.');
    }
    await pool.query(
      `UPDATE payroll_tax_filings
       SET status = 'cancelled', cancelled_reason = $1, updated_at = now(), updated_by = $2::uuid, version = version + 1
       WHERE id = $3::uuid`,
      [input.reason.trim(), ctx.user.id, id]
    );
  }

  await writeAuditLog(pool, {
    actorId: ctx.user.id,
    action: `payroll_tax_filing.${input.action}`,
    recordType: 'payroll_tax_filing',
    recordId: id,
    reason: input.reason,
  });

  return loadPayrollTaxFilingById(id);
}

export async function reconcileAnnual941Vs940(clientId: string, taxYear: number): Promise<{
  taxYear: number;
  quarterly941Count: number;
  sum941GrossWagesCents: number;
  sum941TotalLiabilityCents: number;
  annual940GrossWagesCents: number | null;
  varianceGrossCents: number;
  reconciled: boolean;
}> {
  const qRes = await pool.query<Record<string, unknown>>(
    `SELECT COUNT(*)::int AS cnt,
            COALESCE(SUM(gross_wages_cents), 0)::bigint AS gross,
            COALESCE(SUM(total_liability_cents), 0)::bigint AS liab
     FROM payroll_tax_filings
     WHERE client_id = $1::uuid AND tax_year = $2 AND period_kind = 'quarterly_941' AND status <> 'cancelled'`,
    [clientId, taxYear]
  );
  const aRes = await pool.query<Record<string, unknown>>(
    `SELECT gross_wages_cents FROM payroll_tax_filings
     WHERE client_id = $1::uuid AND tax_year = $2 AND period_kind = 'annual_940' AND status <> 'cancelled'
     LIMIT 1`,
    [clientId, taxYear]
  );

  const qRow = qRes.rows[0];
  const sum941Gross = Number(qRow.gross ?? 0);
  const annual940Gross = aRes.rows[0] ? Number(aRes.rows[0].gross_wages_cents ?? 0) : null;
  const varianceGrossCents = annual940Gross === null ? 0 : sum941Gross - annual940Gross;

  return {
    taxYear,
    quarterly941Count: Number(qRow.cnt ?? 0),
    sum941GrossWagesCents: sum941Gross,
    sum941TotalLiabilityCents: Number(qRow.liab ?? 0),
    annual940GrossWagesCents: annual940Gross,
    varianceGrossCents,
    reconciled: annual940Gross !== null && varianceGrossCents === 0,
  };
}

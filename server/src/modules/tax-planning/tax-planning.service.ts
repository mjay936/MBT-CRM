import { pool } from '../../db/pool.js';
import { forbiddenError, notFoundError } from '../../lib/errors.js';
import type { AuthContext } from '../access/access.service.js';
import { buildClientScopeSql, writeActivity } from '../clients/clients.service.js';
import { writeAuditLog } from '../settings/audit.service.js';
import {
  applyWageBaseCap,
  calculatePhaseOutRemaining,
  calculateProgressiveBracketTax,
  percentBpOfCents,
  type TaxBracket,
} from '../tax-rules/tax-math.js';

export type EntityStructure = 'sole_prop' | 's_corp' | 'c_corp';
export type TaxPlanStatus = 'draft' | 'in_review' | 'presented' | 'active' | 'archived';

export interface TaxPlanDTO {
  id: string;
  clientId: string;
  clientName: string;
  clientPublicId: string;
  taxYear: number;
  title: string;
  filingStatus: 'single' | 'mfj';
  status: TaxPlanStatus;
  priorYearTaxCents: number;
  priorYearAgiCents: number;
  notes: string | null;
  scenarios: TaxScenarioDTO[];
  vouchers: EstimatedVoucherDTO[];
}

export interface TaxScenarioDTO {
  id: string;
  taxPlanId: string;
  name: string;
  isBaseline: boolean;
  w2WagesCents: number;
  businessNetIncomeCents: number;
  capitalGainsLtCents: number;
  itemizedDeductionsCents: number;
  entityStructure: EntityStructure;
  reasonableCompCents: number;
  section179Cents: number;
  retirementContribCents: number;
  ptetElectionCents: number;
  rothConversionCents: number;
  hsaContribCents: number;
  stateRateBp: number;
  qbiDeductionCents: number;
  taxableIncomeCents: number;
  federalIncomeTaxCents: number;
  seOrPayrollTaxCents: number;
  niitTaxCents: number;
  stateTaxCents: number;
  totalTaxCents: number;
  effectiveRateBp: number;
  marginalRateBp: number;
  savingsVsBaselineCents: number;
  safeHarborCents: number;
  linkedProjectId: string | null;
}

export interface EstimatedVoucherDTO {
  id: string;
  taxPlanId: string;
  jurisdiction: string;
  quarter: 'Q1' | 'Q2' | 'Q3' | 'Q4' | 'YE_BAL';
  dueOn: string;
  recommendedCents: number;
  paidCents: number;
  paidOn: string | null;
  confirmationRef: string | null;
  status: 'scheduled' | 'paid' | 'waived';
}

function mapPlanBase(r: Record<string, unknown>): Omit<TaxPlanDTO, 'scenarios' | 'vouchers'> {
  return {
    id: String(r.id),
    clientId: String(r.client_id),
    clientName: String(r.client_name ?? ''),
    clientPublicId: String(r.client_public_id ?? ''),
    taxYear: Number(r.tax_year),
    title: String(r.title),
    filingStatus: r.filing_status as 'single' | 'mfj',
    status: r.status as TaxPlanStatus,
    priorYearTaxCents: Number(r.prior_year_tax_cents ?? 0),
    priorYearAgiCents: Number(r.prior_year_agi_cents ?? 0),
    notes: r.notes ? String(r.notes) : null,
  };
}

function mapScenario(r: Record<string, unknown>): TaxScenarioDTO {
  return {
    id: String(r.id),
    taxPlanId: String(r.tax_plan_id),
    name: String(r.name),
    isBaseline: Boolean(r.is_baseline),
    w2WagesCents: Number(r.w2_wages_cents ?? 0),
    businessNetIncomeCents: Number(r.business_net_income_cents ?? 0),
    capitalGainsLtCents: Number(r.capital_gains_lt_cents ?? 0),
    itemizedDeductionsCents: Number(r.itemized_deductions_cents ?? 0),
    entityStructure: r.entity_structure as EntityStructure,
    reasonableCompCents: Number(r.reasonable_comp_cents ?? 0),
    section179Cents: Number(r.section_179_cents ?? 0),
    retirementContribCents: Number(r.retirement_contrib_cents ?? 0),
    ptetElectionCents: Number(r.ptet_election_cents ?? 0),
    rothConversionCents: Number(r.roth_conversion_cents ?? 0),
    hsaContribCents: Number(r.hsa_contrib_cents ?? 0),
    stateRateBp: Number(r.state_rate_bp ?? 500),
    qbiDeductionCents: Number(r.qbi_deduction_cents ?? 0),
    taxableIncomeCents: Number(r.taxable_income_cents ?? 0),
    federalIncomeTaxCents: Number(r.federal_income_tax_cents ?? 0),
    seOrPayrollTaxCents: Number(r.se_or_payroll_tax_cents ?? 0),
    niitTaxCents: Number(r.niit_tax_cents ?? 0),
    stateTaxCents: Number(r.state_tax_cents ?? 0),
    totalTaxCents: Number(r.total_tax_cents ?? 0),
    effectiveRateBp: Number(r.effective_rate_bp ?? 0),
    marginalRateBp: Number(r.marginal_rate_bp ?? 0),
    savingsVsBaselineCents: Number(r.savings_vs_baseline_cents ?? 0),
    safeHarborCents: Number(r.safe_harbor_cents ?? 0),
    linkedProjectId: r.linked_project_id ? String(r.linked_project_id) : null,
  };
}

function mapVoucher(r: Record<string, unknown>): EstimatedVoucherDTO {
  return {
    id: String(r.id),
    taxPlanId: String(r.tax_plan_id),
    jurisdiction: String(r.jurisdiction),
    quarter: r.quarter as EstimatedVoucherDTO['quarter'],
    dueOn: String(r.due_on).slice(0, 10),
    recommendedCents: Number(r.recommended_cents ?? 0),
    paidCents: Number(r.paid_cents ?? 0),
    paidOn: r.paid_on ? String(r.paid_on).slice(0, 10) : null,
    confirmationRef: r.confirmation_ref ? String(r.confirmation_ref) : null,
    status: r.status as EstimatedVoucherDTO['status'],
  };
}

async function getTaxYearBrackets(taxYear: number, filingStatus: 'single' | 'mfj'): Promise<{
  standardDeductionCents: number;
  brackets: TaxBracket[];
  qbiStartCents: number;
  qbiEndCents: number;
}> {
  const ruleKey = filingStatus === 'mfj' ? 'federal_brackets_mfj' : 'federal_brackets_single';
  const res = await pool.query<Record<string, unknown>>(
    `SELECT rule_key, rules_json FROM tax_year_rules
     WHERE tax_year = $1 AND jurisdiction = 'FED' AND domain = 'income_tax' AND rule_key IN ($2, 'qbi_199a')`,
    [taxYear, ruleKey]
  );

  let standardDeductionCents = filingStatus === 'mfj' ? 3_220_000 : 1_610_000;
  let brackets: TaxBracket[] =
    filingStatus === 'mfj'
      ? [
          { upToCents: 2_480_000, rateBp: 1000 },
          { upToCents: 10_080_000, rateBp: 1200 },
          { upToCents: 21_140_000, rateBp: 2200 },
          { upToCents: 40_355_000, rateBp: 2400 },
          { upToCents: 51_245_000, rateBp: 3200 },
          { upToCents: 76_870_000, rateBp: 3500 },
          { upToCents: null, rateBp: 3700 },
        ]
      : [
          { upToCents: 1_240_000, rateBp: 1000 },
          { upToCents: 5_040_000, rateBp: 1200 },
          { upToCents: 10_570_000, rateBp: 2200 },
          { upToCents: 20_177_500, rateBp: 2400 },
          { upToCents: 25_622_500, rateBp: 3200 },
          { upToCents: 64_060_000, rateBp: 3500 },
          { upToCents: null, rateBp: 3700 },
        ];
  let qbiStartCents = filingStatus === 'mfj' ? 40_350_000 : 20_175_000;
  let qbiEndCents = filingStatus === 'mfj' ? 50_350_000 : 25_175_000;

  for (const r of res.rows) {
    const j = (r.rules_json as Record<string, unknown>) ?? {};
    if (r.rule_key === ruleKey) {
      standardDeductionCents = Number(j.standardDeductionCents ?? standardDeductionCents);
      if (Array.isArray(j.brackets)) brackets = j.brackets as TaxBracket[];
    } else if (r.rule_key === 'qbi_199a') {
      qbiStartCents = Number(
        filingStatus === 'mfj' ? (j.mfjStartCents ?? qbiStartCents) : (j.singleStartCents ?? qbiStartCents)
      );
      qbiEndCents = Number(
        filingStatus === 'mfj' ? (j.mfjEndCents ?? qbiEndCents) : (j.singleEndCents ?? qbiEndCents)
      );
    }
  }

  return { standardDeductionCents, brackets, qbiStartCents, qbiEndCents };
}

export async function computeScenarioValues(params: {
  taxYear: number;
  filingStatus: 'single' | 'mfj';
  priorYearTaxCents: number;
  priorYearAgiCents: number;
  w2WagesCents: number;
  businessNetIncomeCents: number;
  capitalGainsLtCents: number;
  itemizedDeductionsCents: number;
  entityStructure: EntityStructure;
  reasonableCompCents: number;
  section179Cents: number;
  retirementContribCents: number;
  ptetElectionCents: number;
  rothConversionCents: number;
  hsaContribCents: number;
  stateRateBp: number;
}): Promise<{
  qbiDeductionCents: number;
  taxableIncomeCents: number;
  federalIncomeTaxCents: number;
  seOrPayrollTaxCents: number;
  niitTaxCents: number;
  stateTaxCents: number;
  totalTaxCents: number;
  effectiveRateBp: number;
  marginalRateBp: number;
  safeHarborCents: number;
}> {
  const rules = await getTaxYearBrackets(params.taxYear, params.filingStatus);
  const ssCap = 18_450_000; // 2026 SS wage base

  const adjustedBizCents = Math.max(
    0,
    params.businessNetIncomeCents - params.section179Cents - params.ptetElectionCents
  );

  let seOrPayrollTaxCents = 0;
  let seDeductionCents = 0;
  let passThroughBizCents = 0;
  let cCorpTaxCents = 0;

  if (params.entityStructure === 'sole_prop') {
    const seBase = percentBpOfCents(adjustedBizCents, 9235); // 92.35%
    const ssTaxable = applyWageBaseCap(params.w2WagesCents, seBase, ssCap);
    seOrPayrollTaxCents = percentBpOfCents(ssTaxable, 1240) + percentBpOfCents(seBase, 290);
    seDeductionCents = Math.round(seOrPayrollTaxCents / 2);
    passThroughBizCents = adjustedBizCents;
  } else if (params.entityStructure === 's_corp') {
    const comp = Math.min(adjustedBizCents, Math.max(0, params.reasonableCompCents));
    const ssTaxable = applyWageBaseCap(params.w2WagesCents, comp, ssCap);
    // Combined EE+ER FICA on reasonable compensation (12.4% SS + 2.9% Medicare)
    seOrPayrollTaxCents = percentBpOfCents(ssTaxable, 1240) + percentBpOfCents(comp, 290);
    passThroughBizCents = adjustedBizCents; // W-2 comp + K-1 pass-through flow to 1040
  } else {
    // c_corp: 21% flat corporate tax on adjustedBizCents
    cCorpTaxCents = percentBpOfCents(adjustedBizCents, 2100);
    passThroughBizCents = 0;
  }

  const agiOrdinaryCents = Math.max(
    0,
    params.w2WagesCents +
      passThroughBizCents +
      params.rothConversionCents -
      seDeductionCents -
      params.retirementContribCents -
      params.hsaContribCents
  );
  const totalAgiCents = agiOrdinaryCents + Math.max(0, params.capitalGainsLtCents);

  const deductionCents = Math.max(rules.standardDeductionCents, params.itemizedDeductionsCents);
  const taxableOrdinaryBeforeQbi = Math.max(0, agiOrdinaryCents - deductionCents);

  // §199A QBI deduction (20% of qualified business income for sole_prop / s_corp)
  let qbiDeductionCents = 0;
  if (params.entityStructure !== 'c_corp' && adjustedBizCents > 0) {
    const qbiBase = Math.max(
      0,
      adjustedBizCents -
        (params.entityStructure === 's_corp' ? Math.min(adjustedBizCents, params.reasonableCompCents) : 0) -
        seDeductionCents -
        params.retirementContribCents
    );
    const fullQbi = percentBpOfCents(qbiBase, 2000);
    const phasedQbi = calculatePhaseOutRemaining(
      taxableOrdinaryBeforeQbi,
      rules.qbiStartCents,
      rules.qbiEndCents,
      fullQbi
    );
    qbiDeductionCents = Math.min(phasedQbi, percentBpOfCents(taxableOrdinaryBeforeQbi, 2000));
  }

  const taxableOrdinaryCents = Math.max(0, taxableOrdinaryBeforeQbi - qbiDeductionCents);
  const fedProg = calculateProgressiveBracketTax(taxableOrdinaryCents, rules.brackets);

  // Long-term capital gains (15% starter, 20% over $518k/$583k)
  const ltcg = Math.max(0, params.capitalGainsLtCents);
  const ltcg20Threshold = params.filingStatus === 'mfj' ? 58_375_000 : 51_890_000;
  const ltcgRateBp = totalAgiCents > ltcg20Threshold ? 2000 : 1500;
  const ltcgTaxCents = percentBpOfCents(ltcg, ltcgRateBp);

  // NIIT 3.8% on investment income above $200k/$250k
  const niitThreshold = params.filingStatus === 'mfj' ? 25_000_000 : 20_000_000;
  const niitExcess = Math.max(0, totalAgiCents - niitThreshold);
  const niitTaxCents = percentBpOfCents(Math.min(ltcg, niitExcess), 380);

  const federalIncomeTaxCents = fedProg.totalCents + ltcgTaxCents + cCorpTaxCents;
  const stateTaxCents = percentBpOfCents(totalAgiCents, params.stateRateBp);
  const totalTaxCents = federalIncomeTaxCents + seOrPayrollTaxCents + niitTaxCents + stateTaxCents;
  const taxableIncomeCents = taxableOrdinaryCents + ltcg;
  const effectiveRateBp = totalAgiCents > 0 ? Math.round((totalTaxCents * 10000) / totalAgiCents) : 0;

  // Safe Harbor: 90% of current year OR 100%/110% of prior year
  const current90 = percentBpOfCents(totalTaxCents, 9000);
  const priorRule =
    params.priorYearTaxCents > 0
      ? percentBpOfCents(params.priorYearTaxCents, params.priorYearAgiCents > 15_000_000 ? 11000 : 10000)
      : current90;
  const safeHarborCents = Math.min(current90, priorRule);

  return {
    qbiDeductionCents,
    taxableIncomeCents,
    federalIncomeTaxCents,
    seOrPayrollTaxCents,
    niitTaxCents,
    stateTaxCents,
    totalTaxCents,
    effectiveRateBp,
    marginalRateBp: fedProg.marginalRateBp,
    safeHarborCents,
  };
}

async function recomputeSavingsVsBaseline(planId: string): Promise<void> {
  const res = await pool.query<Record<string, unknown>>(
    `SELECT id, is_baseline, total_tax_cents FROM tax_scenarios WHERE tax_plan_id = $1::uuid ORDER BY is_baseline DESC, created_at ASC`,
    [planId]
  );
  if (res.rows.length === 0) return;
  const baseline = res.rows.find((r) => Boolean(r.is_baseline)) ?? res.rows[0];
  const baseTax = Number(baseline.total_tax_cents ?? 0);
  for (const r of res.rows) {
    const savings = baseTax - Number(r.total_tax_cents ?? 0);
    await pool.query(`UPDATE tax_scenarios SET savings_vs_baseline_cents = $1 WHERE id = $2::uuid`, [
      savings,
      r.id,
    ]);
  }
}

export async function listTaxPlans(ctx: AuthContext, clientId?: string): Promise<TaxPlanDTO[]> {
  const scope = buildClientScopeSql(ctx, 1, 'c');
  const clauses = [scope.sql, 'c.deleted_at IS NULL'];
  const params: unknown[] = [...scope.params];
  if (clientId) {
    params.push(clientId);
    clauses.push(`tp.client_id = $${params.length}::uuid`);
  }

  const plansRes = await pool.query<Record<string, unknown>>(
    `SELECT tp.*, c.display_name AS client_name, c.public_id AS client_public_id
     FROM tax_plans tp
     JOIN clients c ON c.id = tp.client_id
     WHERE ${clauses.join(' AND ')}
     ORDER BY tp.tax_year DESC, tp.created_at DESC`,
    params
  );

  const out: TaxPlanDTO[] = [];
  for (const row of plansRes.rows) {
    const base = mapPlanBase(row);
    const [scenRes, vouchRes] = await Promise.all([
      pool.query<Record<string, unknown>>(
        `SELECT * FROM tax_scenarios WHERE tax_plan_id = $1::uuid ORDER BY is_baseline DESC, created_at ASC`,
        [base.id]
      ),
      pool.query<Record<string, unknown>>(
        `SELECT * FROM estimated_tax_vouchers WHERE tax_plan_id = $1::uuid ORDER BY due_on ASC`,
        [base.id]
      ),
    ]);
    out.push({
      ...base,
      scenarios: scenRes.rows.map(mapScenario),
      vouchers: vouchRes.rows.map(mapVoucher),
    });
  }
  return out;
}

export async function loadTaxPlanById(ctx: AuthContext, planId: string): Promise<TaxPlanDTO> {
  const scope = buildClientScopeSql(ctx, 2, 'c');
  const res = await pool.query<Record<string, unknown>>(
    `SELECT tp.*, c.display_name AS client_name, c.public_id AS client_public_id
     FROM tax_plans tp
     JOIN clients c ON c.id = tp.client_id
     WHERE tp.id = $1::uuid AND c.deleted_at IS NULL AND ${scope.sql}`,
    [planId, ...scope.params]
  );
  if (res.rows.length === 0) throw notFoundError('Tax plan not found.');
  const base = mapPlanBase(res.rows[0]);
  const [scenRes, vouchRes] = await Promise.all([
    pool.query<Record<string, unknown>>(
      `SELECT * FROM tax_scenarios WHERE tax_plan_id = $1::uuid ORDER BY is_baseline DESC, created_at ASC`,
      [base.id]
    ),
    pool.query<Record<string, unknown>>(
      `SELECT * FROM estimated_tax_vouchers WHERE tax_plan_id = $1::uuid ORDER BY due_on ASC`,
      [base.id]
    ),
  ]);
  return {
    ...base,
    scenarios: scenRes.rows.map(mapScenario),
    vouchers: vouchRes.rows.map(mapVoucher),
  };
}

export async function createTaxPlan(
  ctx: AuthContext,
  input: {
    clientId: string;
    taxYear: number;
    title: string;
    filingStatus: 'single' | 'mfj';
    priorYearTaxCents?: number;
    priorYearAgiCents?: number;
    notes?: string | null;
    baseline?: {
      w2WagesCents: number;
      businessNetIncomeCents: number;
      capitalGainsLtCents?: number;
      itemizedDeductionsCents?: number;
      entityStructure?: EntityStructure;
      stateRateBp?: number;
    };
  }
): Promise<TaxPlanDTO> {
  const res = await pool.query<Record<string, unknown>>(
    `INSERT INTO tax_plans (
       client_id, tax_year, title, filing_status, prior_year_tax_cents, prior_year_agi_cents, notes, created_by, updated_by
     ) VALUES ($1::uuid, $2, $3, $4, $5, $6, $7, $8::uuid, $8::uuid)
     RETURNING id`,
    [
      input.clientId,
      input.taxYear,
      input.title.trim(),
      input.filingStatus,
      input.priorYearTaxCents ?? 0,
      input.priorYearAgiCents ?? 0,
      input.notes ?? null,
      ctx.user.id,
    ]
  );
  const planId = String(res.rows[0].id);

  // Create initial Baseline scenario
  await addTaxScenario(ctx, planId, {
    name: 'Baseline (Current Trajectory)',
    isBaseline: true,
    w2WagesCents: input.baseline?.w2WagesCents ?? 0,
    businessNetIncomeCents: input.baseline?.businessNetIncomeCents ?? 0,
    capitalGainsLtCents: input.baseline?.capitalGainsLtCents ?? 0,
    itemizedDeductionsCents: input.baseline?.itemizedDeductionsCents ?? 0,
    entityStructure: input.baseline?.entityStructure ?? 'sole_prop',
    stateRateBp: input.baseline?.stateRateBp ?? 500,
  });

  await writeAuditLog(pool, {
    actorId: ctx.user.id,
    action: 'tax_plan.created',
    recordType: 'tax_plan',
    recordId: planId,
    newValues: { clientId: input.clientId, taxYear: input.taxYear, title: input.title },
  });

  return loadTaxPlanById(ctx, planId);
}

export async function addTaxScenario(
  ctx: AuthContext,
  planId: string,
  input: {
    name: string;
    isBaseline?: boolean;
    w2WagesCents: number;
    businessNetIncomeCents: number;
    capitalGainsLtCents?: number;
    itemizedDeductionsCents?: number;
    entityStructure?: EntityStructure;
    reasonableCompCents?: number;
    section179Cents?: number;
    retirementContribCents?: number;
    ptetElectionCents?: number;
    rothConversionCents?: number;
    hsaContribCents?: number;
    stateRateBp?: number;
  }
): Promise<TaxScenarioDTO> {
  const planRes = await pool.query<Record<string, unknown>>(
    `SELECT * FROM tax_plans WHERE id = $1::uuid`,
    [planId]
  );
  if (planRes.rows.length === 0) throw notFoundError('Tax plan not found.');
  const plan = planRes.rows[0];

  const computed = await computeScenarioValues({
    taxYear: Number(plan.tax_year),
    filingStatus: plan.filing_status as 'single' | 'mfj',
    priorYearTaxCents: Number(plan.prior_year_tax_cents ?? 0),
    priorYearAgiCents: Number(plan.prior_year_agi_cents ?? 0),
    w2WagesCents: input.w2WagesCents,
    businessNetIncomeCents: input.businessNetIncomeCents,
    capitalGainsLtCents: input.capitalGainsLtCents ?? 0,
    itemizedDeductionsCents: input.itemizedDeductionsCents ?? 0,
    entityStructure: input.entityStructure ?? 'sole_prop',
    reasonableCompCents: input.reasonableCompCents ?? 0,
    section179Cents: input.section179Cents ?? 0,
    retirementContribCents: input.retirementContribCents ?? 0,
    ptetElectionCents: input.ptetElectionCents ?? 0,
    rothConversionCents: input.rothConversionCents ?? 0,
    hsaContribCents: input.hsaContribCents ?? 0,
    stateRateBp: input.stateRateBp ?? 500,
  });

  const ins = await pool.query<Record<string, unknown>>(
    `INSERT INTO tax_scenarios (
       tax_plan_id, name, is_baseline,
       w2_wages_cents, business_net_income_cents, capital_gains_lt_cents, itemized_deductions_cents,
       entity_structure, reasonable_comp_cents, section_179_cents, retirement_contrib_cents,
       ptet_election_cents, roth_conversion_cents, hsa_contrib_cents, state_rate_bp,
       qbi_deduction_cents, taxable_income_cents, federal_income_tax_cents, se_or_payroll_tax_cents,
       niit_tax_cents, state_tax_cents, total_tax_cents, effective_rate_bp, marginal_rate_bp, safe_harbor_cents,
       created_by, updated_by
     ) VALUES (
       $1::uuid, $2, $3,
       $4, $5, $6, $7,
       $8, $9, $10, $11,
       $12, $13, $14, $15,
       $16, $17, $18, $19,
       $20, $21, $22, $23, $24, $25,
       $26::uuid, $26::uuid
     )
     RETURNING *`,
    [
      planId,
      input.name.trim(),
      Boolean(input.isBaseline),
      input.w2WagesCents,
      input.businessNetIncomeCents,
      input.capitalGainsLtCents ?? 0,
      input.itemizedDeductionsCents ?? 0,
      input.entityStructure ?? 'sole_prop',
      input.reasonableCompCents ?? 0,
      input.section179Cents ?? 0,
      input.retirementContribCents ?? 0,
      input.ptetElectionCents ?? 0,
      input.rothConversionCents ?? 0,
      input.hsaContribCents ?? 0,
      input.stateRateBp ?? 500,
      computed.qbiDeductionCents,
      computed.taxableIncomeCents,
      computed.federalIncomeTaxCents,
      computed.seOrPayrollTaxCents,
      computed.niitTaxCents,
      computed.stateTaxCents,
      computed.totalTaxCents,
      computed.effectiveRateBp,
      computed.marginalRateBp,
      computed.safeHarborCents,
      ctx.user.id,
    ]
  );

  await recomputeSavingsVsBaseline(planId);
  const reloaded = await pool.query<Record<string, unknown>>(`SELECT * FROM tax_scenarios WHERE id = $1::uuid`, [
    ins.rows[0].id,
  ]);
  return mapScenario(reloaded.rows[0]);
}

export async function generateEstimatedVouchers(
  ctx: AuthContext,
  planId: string,
  scenarioId: string
): Promise<EstimatedVoucherDTO[]> {
  const sRes = await pool.query<Record<string, unknown>>(
    `SELECT s.*, tp.tax_year FROM tax_scenarios s JOIN tax_plans tp ON tp.id = s.tax_plan_id WHERE s.id = $1::uuid AND s.tax_plan_id = $2::uuid`,
    [scenarioId, planId]
  );
  if (sRes.rows.length === 0) throw notFoundError('Tax scenario not found.');
  const scen = sRes.rows[0];
  const taxYear = Number(scen.tax_year);
  const safeHarbor = Number(scen.safe_harbor_cents ?? 0);
  const totalTax = Number(scen.total_tax_cents ?? 0);

  const qAmount = Math.round(safeHarbor / 4);
  const q4Amount = safeHarbor - qAmount * 3;
  const yeBal = Math.max(0, totalTax - safeHarbor);

  const vouchers: Array<{ quarter: EstimatedVoucherDTO['quarter']; dueOn: string; amount: number }> = [
    { quarter: 'Q1', dueOn: `${taxYear}-04-15`, amount: qAmount },
    { quarter: 'Q2', dueOn: `${taxYear}-06-15`, amount: qAmount },
    { quarter: 'Q3', dueOn: `${taxYear}-09-15`, amount: qAmount },
    { quarter: 'Q4', dueOn: `${taxYear + 1}-01-15`, amount: q4Amount },
    { quarter: 'YE_BAL', dueOn: `${taxYear + 1}-04-15`, amount: yeBal },
  ];

  for (const v of vouchers) {
    await pool.query(
      `INSERT INTO estimated_tax_vouchers (
         tax_plan_id, jurisdiction, quarter, due_on, recommended_cents, created_by, updated_by
       ) VALUES ($1::uuid, 'FED', $2, $3::date, $4, $5::uuid, $5::uuid)
       ON CONFLICT (tax_plan_id, jurisdiction, quarter) DO UPDATE SET
         due_on = EXCLUDED.due_on,
         recommended_cents = EXCLUDED.recommended_cents,
         updated_at = now(),
         updated_by = $5::uuid,
         version = estimated_tax_vouchers.version + 1`,
      [planId, v.quarter, v.dueOn, v.amount, ctx.user.id]
    );
  }

  const out = await pool.query<Record<string, unknown>>(
    `SELECT * FROM estimated_tax_vouchers WHERE tax_plan_id = $1::uuid ORDER BY due_on ASC`,
    [planId]
  );
  return out.rows.map(mapVoucher);
}

export async function recordVoucherPayment(
  ctx: AuthContext,
  voucherId: string,
  input: { paidCents: number; paidOn: string; confirmationRef: string }
): Promise<EstimatedVoucherDTO> {
  const res = await pool.query<Record<string, unknown>>(
    `UPDATE estimated_tax_vouchers v
     SET paid_cents = $1, paid_on = $2::date, confirmation_ref = $3, status = 'paid',
         updated_at = now(), updated_by = $4::uuid, version = v.version + 1
     FROM tax_plans tp
     WHERE v.id = $5::uuid AND tp.id = v.tax_plan_id
     RETURNING v.*, tp.client_id`,
    [input.paidCents, input.paidOn, input.confirmationRef.trim(), ctx.user.id, voucherId]
  );
  if (res.rows.length === 0) throw notFoundError('Estimated tax voucher not found.');
  const row = res.rows[0];

  await writeActivity(pool, {
    clientId: String(row.client_id),
    actorId: ctx.user.id,
    kind: 'tax_payment_recorded',
    recordType: 'estimated_tax_voucher',
    recordId: voucherId,
    summary: `Recorded ${row.jurisdiction} ${row.quarter} tax payment ($${(input.paidCents / 100).toFixed(2)}) — Ref ${input.confirmationRef.trim()}.`,
  });

  await writeAuditLog(pool, {
    actorId: ctx.user.id,
    action: 'estimated_tax_voucher.paid',
    recordType: 'estimated_tax_voucher',
    recordId: voucherId,
    newValues: input,
  });

  return mapVoucher(row);
}

export async function pushScenarioToProject(
  ctx: AuthContext,
  planId: string,
  scenarioId: string
): Promise<{ projectId: string; alreadyExisted: boolean }> {
  if (!['administrator', 'partner', 'lead', 'finance'].includes(ctx.user.role)) {
    throw forbiddenError('Only Lead, Partner, Finance, or Administrator can create projects from a tax plan.');
  }
  const sRes = await pool.query<Record<string, unknown>>(
    `SELECT s.*, tp.client_id, tp.tax_year, tp.title, c.lead_id
     FROM tax_scenarios s
     JOIN tax_plans tp ON tp.id = s.tax_plan_id
     JOIN clients c ON c.id = tp.client_id
     WHERE s.id = $1::uuid AND s.tax_plan_id = $2::uuid`,
    [scenarioId, planId]
  );
  if (sRes.rows.length === 0) throw notFoundError('Tax scenario not found.');
  const s = sRes.rows[0];

  if (s.linked_project_id) {
    return { projectId: String(s.linked_project_id), alreadyExisted: true };
  }

  const taxYear = Number(s.tax_year);
  const assigneeId = String(s.lead_id ?? ctx.user.id);
  const projName = `Tax Plan Action – ${String(s.title)} (${String(s.name)})`.slice(0, 120);

  const pRes = await pool.query<{ id: string }>(
    `INSERT INTO projects (
       name, client_id, service_name, period_label, client_due_on, internal_due_on,
       assignee_id, status, priority, created_by, updated_by
     ) VALUES ($1, $2::uuid, 'Tax Planning & Advisory', $3, $4::date, $5::date, $6::uuid, 'not_started', 'normal', $7::uuid, $7::uuid)
     RETURNING id`,
    [projName, s.client_id, String(taxYear), `${taxYear}-12-31`, `${taxYear}-12-15`, assigneeId, ctx.user.id]
  );
  const projectId = pRes.rows[0].id;

  const secRes = await pool.query<{ id: string }>(
    `INSERT INTO project_sections (project_id, title, sort_order, created_by, updated_by)
     VALUES ($1::uuid, 'Tax Plan Execution Steps', 1, $2::uuid, $2::uuid) RETURNING id`,
    [projectId, ctx.user.id]
  );
  const sectionId = secRes.rows[0].id;

  const tasks: string[] = [];
  if (s.entity_structure === 's_corp') tasks.push('Verify S-Corp election (Form 2553) & set Reasonable Compensation payroll');
  if (Number(s.retirement_contrib_cents) > 0) tasks.push('Adopt/fund retirement plan contribution before statutory deadline');
  if (Number(s.section_179_cents) > 0) tasks.push('Collect §179 / Bonus Depreciation equipment invoices & placed-in-service dates');
  if (Number(s.ptet_election_cents) > 0) tasks.push('Submit state PTET election & pay pass-through entity tax before year-end');
  if (Number(s.roth_conversion_cents) > 0) tasks.push('Execute Roth conversion before Dec 31');
  tasks.push('Generate & review Q1–Q4 Safe Harbor estimated tax vouchers');

  for (let i = 0; i < tasks.length; i++) {
    await pool.query(
      `INSERT INTO tasks (project_id, section_id, title, assignee_id, due_on, sort_order, created_by, updated_by)
       VALUES ($1::uuid, $2::uuid, $3, $4::uuid, $5::date, $6, $7::uuid, $7::uuid)`,
      [projectId, sectionId, tasks[i], assigneeId, `${taxYear}-12-15`, i + 1, ctx.user.id]
    );
  }

  await pool.query(`UPDATE tax_scenarios SET linked_project_id = $1::uuid WHERE id = $2::uuid`, [
    projectId,
    scenarioId,
  ]);

  return { projectId, alreadyExisted: false };
}

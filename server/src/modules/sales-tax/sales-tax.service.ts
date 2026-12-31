import { pool } from '../../db/pool.js';
import { forbiddenError, notFoundError, validationError } from '../../lib/errors.js';
import type { AuthContext } from '../access/access.service.js';
import { buildClientScopeSql, writeActivity } from '../clients/clients.service.js';
import { writeAuditLog } from '../settings/audit.service.js';
import { percentBpOfCents } from '../tax-rules/tax-math.js';

export type SalesTaxFilingFrequency = 'monthly' | 'quarterly' | 'semi_annual' | 'annual';
export type SalesTaxNexusStatus = 'below' | 'approaching' | 'triggered' | 'registered';
export type SalesTaxFilingStatus = 'draft' | 'in_review' | 'approved' | 'filed' | 'cancelled';

export interface SalesTaxProfileDTO {
  id: string;
  clientId: string;
  clientName: string;
  state: string;
  permitNumber: string | null;
  filingFrequency: SalesTaxFilingFrequency;
  dueDayOfMonth: number;
  combinedRateBp: number;
  vendorDiscountBp: number;
  vendorDiscountCapCents: number;
  active: boolean;
}

export interface SalesTaxNexusDTO {
  id: string;
  clientId: string;
  clientName: string;
  state: string;
  rolling12mSalesCents: number;
  rolling12mTxns: number;
  salesThresholdCents: number;
  txnThreshold: number;
  status: SalesTaxNexusStatus;
  asOfDate: string;
}

export interface SalesTaxFilingDTO {
  id: string;
  clientId: string;
  clientName: string;
  clientPublicId: string;
  state: string;
  taxYear: number;
  periodKey: string;
  isZeroReturn: boolean;
  grossSalesCents: number;
  marketplaceSalesCents: number;
  exemptSalesCents: number;
  taxableSalesCents: number;
  expectedTaxCents: number;
  collectedTaxCents: number;
  varianceCents: number;
  vendorDiscountCents: number;
  priorCreditsCents: number;
  penaltyInterestCents: number;
  netRemittanceCents: number;
  exemptionCertOnFile: boolean;
  ruleConfirmed: boolean;
  dueOn: string;
  status: SalesTaxFilingStatus;
  filedAt: string | null;
  confirmationRef: string | null;
  simulated: boolean;
  notes: string | null;
  version: number;
}

function buildSalesTaxScopeSql(ctx: AuthContext, startIdx: number): { sql: string; params: unknown[] } {
  if (ctx.user.role === 'administrator' || ctx.user.role === 'finance') {
    return { sql: 'TRUE', params: [] };
  }
  return buildClientScopeSql(ctx, startIdx, 'c');
}

function mapProfile(r: Record<string, unknown>): SalesTaxProfileDTO {
  return {
    id: String(r.id),
    clientId: String(r.client_id),
    clientName: String(r.client_name ?? ''),
    state: String(r.state),
    permitNumber: r.permit_number ? String(r.permit_number) : null,
    filingFrequency: r.filing_frequency as SalesTaxFilingFrequency,
    dueDayOfMonth: Number(r.due_day_of_month ?? 20),
    combinedRateBp: Number(r.combined_rate_bp ?? 0),
    vendorDiscountBp: Number(r.vendor_discount_bp ?? 0),
    vendorDiscountCapCents: Number(r.vendor_discount_cap_cents ?? 0),
    active: Boolean(r.active),
  };
}

function mapNexus(r: Record<string, unknown>): SalesTaxNexusDTO {
  return {
    id: String(r.id),
    clientId: String(r.client_id),
    clientName: String(r.client_name ?? ''),
    state: String(r.state),
    rolling12mSalesCents: Number(r.rolling_12m_sales_cents ?? 0),
    rolling12mTxns: Number(r.rolling_12m_txns ?? 0),
    salesThresholdCents: Number(r.sales_threshold_cents ?? 10_000_000),
    txnThreshold: Number(r.txn_threshold ?? 200),
    status: r.status as SalesTaxNexusStatus,
    asOfDate: String(r.as_of_date).slice(0, 10),
  };
}

function mapFiling(r: Record<string, unknown>): SalesTaxFilingDTO {
  return {
    id: String(r.id),
    clientId: String(r.client_id),
    clientName: String(r.client_name ?? ''),
    clientPublicId: String(r.client_public_id ?? ''),
    state: String(r.state),
    taxYear: Number(r.tax_year),
    periodKey: String(r.period_key),
    isZeroReturn: Boolean(r.is_zero_return),
    grossSalesCents: Number(r.gross_sales_cents ?? 0),
    marketplaceSalesCents: Number(r.marketplace_sales_cents ?? 0),
    exemptSalesCents: Number(r.exempt_sales_cents ?? 0),
    taxableSalesCents: Number(r.taxable_sales_cents ?? 0),
    expectedTaxCents: Number(r.expected_tax_cents ?? 0),
    collectedTaxCents: Number(r.collected_tax_cents ?? 0),
    varianceCents: Number(r.variance_cents ?? 0),
    vendorDiscountCents: Number(r.vendor_discount_cents ?? 0),
    priorCreditsCents: Number(r.prior_credits_cents ?? 0),
    penaltyInterestCents: Number(r.penalty_interest_cents ?? 0),
    netRemittanceCents: Number(r.net_remittance_cents ?? 0),
    exemptionCertOnFile: Boolean(r.exemption_cert_on_file),
    ruleConfirmed: Boolean(r.rule_confirmed),
    dueOn: String(r.due_on).slice(0, 10),
    status: r.status as SalesTaxFilingStatus,
    filedAt: r.filed_at ? new Date(String(r.filed_at)).toISOString() : null,
    confirmationRef: r.confirmation_ref ? String(r.confirmation_ref) : null,
    simulated: Boolean(r.simulated ?? true),
    notes: r.notes ? String(r.notes) : null,
    version: Number(r.version ?? 1),
  };
}

export async function listSalesTaxProfiles(ctx: AuthContext, clientId?: string): Promise<SalesTaxProfileDTO[]> {
  const scope = buildSalesTaxScopeSql(ctx, 1);
  const clauses = [scope.sql, 'c.deleted_at IS NULL'];
  const params = [...scope.params];
  if (clientId) {
    params.push(clientId);
    clauses.push(`p.client_id = $${params.length}::uuid`);
  }
  const res = await pool.query<Record<string, unknown>>(
    `SELECT p.*, c.display_name AS client_name
     FROM client_sales_tax_profiles p
     JOIN clients c ON c.id = p.client_id
     WHERE ${clauses.join(' AND ')}
     ORDER BY c.display_name ASC, p.state ASC`,
    params
  );
  return res.rows.map(mapProfile);
}

export async function upsertSalesTaxProfile(
  ctx: AuthContext,
  input: {
    clientId: string;
    state: string;
    permitNumber?: string | null;
    filingFrequency: SalesTaxFilingFrequency;
    dueDayOfMonth: number;
    combinedRateBp: number;
    vendorDiscountBp: number;
    vendorDiscountCapCents: number;
    active?: boolean;
  }
): Promise<SalesTaxProfileDTO> {
  const state = input.state.trim().toUpperCase();
  const res = await pool.query<Record<string, unknown>>(
    `INSERT INTO client_sales_tax_profiles (
       client_id, state, permit_number, filing_frequency, due_day_of_month,
       combined_rate_bp, vendor_discount_bp, vendor_discount_cap_cents, active, created_by, updated_by
     ) VALUES ($1::uuid, $2, $3, $4, $5, $6, $7, $8, $9, $10::uuid, $10::uuid)
     ON CONFLICT (client_id, state) DO UPDATE SET
       permit_number = EXCLUDED.permit_number,
       filing_frequency = EXCLUDED.filing_frequency,
       due_day_of_month = EXCLUDED.due_day_of_month,
       combined_rate_bp = EXCLUDED.combined_rate_bp,
       vendor_discount_bp = EXCLUDED.vendor_discount_bp,
       vendor_discount_cap_cents = EXCLUDED.vendor_discount_cap_cents,
       active = EXCLUDED.active,
       updated_at = now(),
       updated_by = $10::uuid,
       version = client_sales_tax_profiles.version + 1
     RETURNING id`,
    [
      input.clientId,
      state,
      input.permitNumber ?? null,
      input.filingFrequency,
      input.dueDayOfMonth,
      input.combinedRateBp,
      input.vendorDiscountBp,
      input.vendorDiscountCapCents,
      input.active ?? true,
      ctx.user.id,
    ]
  );

  // If nexus snapshot exists, mark as registered
  await pool.query(
    `UPDATE sales_tax_nexus_snapshots SET status = 'registered', updated_at = now() WHERE client_id = $1::uuid AND state = $2`,
    [input.clientId, state]
  );

  await writeAuditLog(pool, {
    actorId: ctx.user.id,
    action: 'sales_tax_profile.upserted',
    recordType: 'client',
    recordId: input.clientId,
    newValues: { state, filingFrequency: input.filingFrequency, combinedRateBp: input.combinedRateBp },
  });

  const rows = await pool.query<Record<string, unknown>>(
    `SELECT p.*, c.display_name AS client_name
     FROM client_sales_tax_profiles p
     JOIN clients c ON c.id = p.client_id
     WHERE p.id = $1::uuid`,
    [res.rows[0].id]
  );
  return mapProfile(rows.rows[0]);
}

export async function listNexusSnapshots(ctx: AuthContext, clientId?: string): Promise<SalesTaxNexusDTO[]> {
  const scope = buildSalesTaxScopeSql(ctx, 1);
  const clauses = [scope.sql, 'c.deleted_at IS NULL'];
  const params = [...scope.params];
  if (clientId) {
    params.push(clientId);
    clauses.push(`n.client_id = $${params.length}::uuid`);
  }
  const res = await pool.query<Record<string, unknown>>(
    `SELECT n.*, c.display_name AS client_name
     FROM sales_tax_nexus_snapshots n
     JOIN clients c ON c.id = n.client_id
     WHERE ${clauses.join(' AND ')}
     ORDER BY CASE n.status WHEN 'triggered' THEN 0 WHEN 'approaching' THEN 1 WHEN 'registered' THEN 2 ELSE 3 END, c.display_name ASC, n.state ASC`,
    params
  );
  return res.rows.map(mapNexus);
}

export async function upsertNexusSnapshot(
  ctx: AuthContext,
  input: {
    clientId: string;
    state: string;
    rolling12mSalesCents: number;
    rolling12mTxns: number;
    salesThresholdCents?: number;
    txnThreshold?: number;
  }
): Promise<SalesTaxNexusDTO> {
  const state = input.state.trim().toUpperCase();
  const salesThreshold = input.salesThresholdCents ?? 10_000_000;
  const txnThreshold = input.txnThreshold ?? 200;

  const regRes = await pool.query(
    `SELECT 1 FROM client_sales_tax_profiles WHERE client_id = $1::uuid AND state = $2 AND active = true`,
    [input.clientId, state]
  );

  let status: SalesTaxNexusStatus = 'below';
  if (regRes.rows.length > 0) {
    status = 'registered';
  } else if (input.rolling12mSalesCents >= salesThreshold || input.rolling12mTxns >= txnThreshold) {
    status = 'triggered';
  } else if (
    input.rolling12mSalesCents >= Math.round(salesThreshold * 0.8) ||
    input.rolling12mTxns >= Math.round(txnThreshold * 0.8)
  ) {
    status = 'approaching';
  }

  const res = await pool.query<Record<string, unknown>>(
    `INSERT INTO sales_tax_nexus_snapshots (
       client_id, state, rolling_12m_sales_cents, rolling_12m_txns,
       sales_threshold_cents, txn_threshold, status, as_of_date, created_by, updated_by
     ) VALUES ($1::uuid, $2, $3, $4, $5, $6, $7, CURRENT_DATE, $8::uuid, $8::uuid)
     ON CONFLICT (client_id, state) DO UPDATE SET
       rolling_12m_sales_cents = EXCLUDED.rolling_12m_sales_cents,
       rolling_12m_txns = EXCLUDED.rolling_12m_txns,
       sales_threshold_cents = EXCLUDED.sales_threshold_cents,
       txn_threshold = EXCLUDED.txn_threshold,
       status = EXCLUDED.status,
       as_of_date = CURRENT_DATE,
       updated_at = now(),
       updated_by = $8::uuid,
       version = sales_tax_nexus_snapshots.version + 1
     RETURNING id`,
    [
      input.clientId,
      state,
      input.rolling12mSalesCents,
      input.rolling12mTxns,
      salesThreshold,
      txnThreshold,
      status,
      ctx.user.id,
    ]
  );

  const rows = await pool.query<Record<string, unknown>>(
    `SELECT n.*, c.display_name AS client_name
     FROM sales_tax_nexus_snapshots n
     JOIN clients c ON c.id = n.client_id
     WHERE n.id = $1::uuid`,
    [res.rows[0].id]
  );
  return mapNexus(rows.rows[0]);
}

export async function listSalesTaxFilings(
  ctx: AuthContext,
  filters: { clientId?: string; state?: string; status?: SalesTaxFilingStatus }
): Promise<SalesTaxFilingDTO[]> {
  const scope = buildSalesTaxScopeSql(ctx, 1);
  const clauses = [scope.sql, 'c.deleted_at IS NULL'];
  const params = [...scope.params];

  if (filters.clientId) {
    params.push(filters.clientId);
    clauses.push(`f.client_id = $${params.length}::uuid`);
  }
  if (filters.state) {
    params.push(filters.state.toUpperCase());
    clauses.push(`f.state = $${params.length}`);
  }
  if (filters.status) {
    params.push(filters.status);
    clauses.push(`f.status = $${params.length}`);
  }

  const res = await pool.query<Record<string, unknown>>(
    `SELECT f.*,
            c.display_name AS client_name, c.public_id AS client_public_id,
            EXISTS(
              SELECT 1 FROM tax_year_rules tr
              WHERE tr.tax_year = f.tax_year AND tr.jurisdiction = f.state
                AND tr.domain = 'sales_tax' AND tr.confirmed_at IS NOT NULL
            ) AS rule_confirmed
     FROM sales_tax_filings f
     JOIN clients c ON c.id = f.client_id
     WHERE ${clauses.join(' AND ')}
     ORDER BY f.due_on ASC, f.created_at DESC`,
    params
  );
  return res.rows.map(mapFiling);
}

async function loadFilingById(id: string): Promise<SalesTaxFilingDTO> {
  const res = await pool.query<Record<string, unknown>>(
    `SELECT f.*,
            c.display_name AS client_name, c.public_id AS client_public_id,
            EXISTS(
              SELECT 1 FROM tax_year_rules tr
              WHERE tr.tax_year = f.tax_year AND tr.jurisdiction = f.state
                AND tr.domain = 'sales_tax' AND tr.confirmed_at IS NOT NULL
            ) AS rule_confirmed
     FROM sales_tax_filings f
     JOIN clients c ON c.id = f.client_id
     WHERE f.id = $1::uuid`,
    [id]
  );
  if (res.rows.length === 0) throw notFoundError('Sales tax worksheet not found.');
  return mapFiling(res.rows[0]);
}

export async function saveSalesTaxWorksheet(
  ctx: AuthContext,
  input: {
    clientId: string;
    state: string;
    taxYear: number;
    periodKey: string;
    dueOn: string;
    isZeroReturn?: boolean;
    grossSalesCents: number;
    marketplaceSalesCents?: number;
    exemptSalesCents?: number;
    collectedTaxCents: number;
    priorCreditsCents?: number;
    penaltyInterestCents?: number;
    notes?: string | null;
  }
): Promise<SalesTaxFilingDTO> {
  const state = input.state.trim().toUpperCase();
  const isZeroReturn = Boolean(input.isZeroReturn);

  // Check profile for combined rate & vendor discount
  const profRes = await pool.query<Record<string, unknown>>(
    `SELECT * FROM client_sales_tax_profiles WHERE client_id = $1::uuid AND state = $2`,
    [input.clientId, state]
  );
  const combinedRateBp = profRes.rows[0] ? Number(profRes.rows[0].combined_rate_bp) : 662.5;
  const vendorDiscountBp = profRes.rows[0] ? Number(profRes.rows[0].vendor_discount_bp) : 0;
  const vendorDiscountCapCents = profRes.rows[0] ? Number(profRes.rows[0].vendor_discount_cap_cents) : 0;

  const grossSalesCents = isZeroReturn ? 0 : Math.max(0, Math.trunc(input.grossSalesCents));
  const marketplaceSalesCents = isZeroReturn ? 0 : Math.max(0, Math.trunc(input.marketplaceSalesCents ?? 0));
  const exemptSalesCents = isZeroReturn ? 0 : Math.max(0, Math.trunc(input.exemptSalesCents ?? 0));
  if (marketplaceSalesCents + exemptSalesCents > grossSalesCents) {
    throw validationError('Marketplace + exempt sales cannot exceed gross sales.');
  }

  const taxableSalesCents = grossSalesCents - marketplaceSalesCents - exemptSalesCents;
  const expectedTaxCents = percentBpOfCents(taxableSalesCents, combinedRateBp);
  const collectedTaxCents = isZeroReturn ? 0 : Math.max(0, Math.trunc(input.collectedTaxCents));
  const varianceCents = collectedTaxCents - expectedTaxCents;

  const rawDiscount = percentBpOfCents(expectedTaxCents, vendorDiscountBp);
  const vendorDiscountCents =
    vendorDiscountCapCents > 0 ? Math.min(rawDiscount, vendorDiscountCapCents) : rawDiscount;
  const priorCreditsCents = isZeroReturn ? 0 : Math.max(0, Math.trunc(input.priorCreditsCents ?? 0));
  const penaltyInterestCents = isZeroReturn ? 0 : Math.max(0, Math.trunc(input.penaltyInterestCents ?? 0));

  const netRemittanceCents = Math.max(
    0,
    expectedTaxCents - vendorDiscountCents - priorCreditsCents + penaltyInterestCents
  );

  // Check if exemption certificate is on file when exempt sales > 0
  let exemptionCertOnFile = true;
  if (exemptSalesCents > 0) {
    const docRes = await pool.query(
      `SELECT 1 FROM documents
       WHERE client_id = $1::uuid AND deleted_at IS NULL
         AND (display_name ILIKE '%exempt%' OR display_name ILIKE '%resale%')
       LIMIT 1`,
      [input.clientId]
    );
    exemptionCertOnFile = docRes.rows.length > 0;
  }

  const initialStatus: SalesTaxFilingStatus = isZeroReturn ? 'approved' : 'draft';

  const res = await pool.query<Record<string, unknown>>(
    `INSERT INTO sales_tax_filings (
       client_id, state, tax_year, period_key, is_zero_return,
       gross_sales_cents, marketplace_sales_cents, exempt_sales_cents, taxable_sales_cents,
       expected_tax_cents, collected_tax_cents, variance_cents,
       vendor_discount_cents, prior_credits_cents, penalty_interest_cents, net_remittance_cents,
       exemption_cert_on_file, due_on, status, notes, created_by, updated_by
     ) VALUES (
       $1::uuid, $2, $3, $4, $5,
       $6, $7, $8, $9,
       $10, $11, $12,
       $13, $14, $15, $16,
       $17, $18::date, $19, $20, $21::uuid, $21::uuid
     )
     ON CONFLICT (client_id, state, period_key) DO UPDATE SET
       is_zero_return = EXCLUDED.is_zero_return,
       gross_sales_cents = EXCLUDED.gross_sales_cents,
       marketplace_sales_cents = EXCLUDED.marketplace_sales_cents,
       exempt_sales_cents = EXCLUDED.exempt_sales_cents,
       taxable_sales_cents = EXCLUDED.taxable_sales_cents,
       expected_tax_cents = EXCLUDED.expected_tax_cents,
       collected_tax_cents = EXCLUDED.collected_tax_cents,
       variance_cents = EXCLUDED.variance_cents,
       vendor_discount_cents = EXCLUDED.vendor_discount_cents,
       prior_credits_cents = EXCLUDED.prior_credits_cents,
       penalty_interest_cents = EXCLUDED.penalty_interest_cents,
       net_remittance_cents = EXCLUDED.net_remittance_cents,
       exemption_cert_on_file = EXCLUDED.exemption_cert_on_file,
       due_on = EXCLUDED.due_on,
       notes = EXCLUDED.notes,
       status = CASE WHEN sales_tax_filings.status = 'filed' THEN 'filed' ELSE EXCLUDED.status END,
       updated_at = now(),
       updated_by = $21::uuid,
       version = sales_tax_filings.version + 1
     RETURNING id`,
    [
      input.clientId,
      state,
      input.taxYear,
      input.periodKey.trim(),
      isZeroReturn,
      grossSalesCents,
      marketplaceSalesCents,
      exemptSalesCents,
      taxableSalesCents,
      expectedTaxCents,
      collectedTaxCents,
      varianceCents,
      vendorDiscountCents,
      priorCreditsCents,
      penaltyInterestCents,
      netRemittanceCents,
      exemptionCertOnFile,
      input.dueOn,
      initialStatus,
      input.notes ?? null,
      ctx.user.id,
    ]
  );

  const filingId = String(res.rows[0].id);
  await writeAuditLog(pool, {
    actorId: ctx.user.id,
    action: isZeroReturn ? 'sales_tax.zero_return_created' : 'sales_tax.worksheet_saved',
    recordType: 'sales_tax_filing',
    recordId: filingId,
    newValues: { state, periodKey: input.periodKey, netRemittanceCents },
  });

  return loadFilingById(filingId);
}

export async function transitionSalesTaxFiling(
  ctx: AuthContext,
  id: string,
  input: {
    action: 'submit_review' | 'approve' | 'return' | 'file' | 'cancel';
    reason?: string;
    confirmationRef?: string;
  }
): Promise<SalesTaxFilingDTO> {
  const existing = await loadFilingById(id);

  if (input.action === 'submit_review') {
    if (existing.status !== 'draft') throw validationError('Only draft worksheets can be submitted for review.');
    await pool.query(
      `UPDATE sales_tax_filings SET status = 'in_review', updated_at = now(), updated_by = $1::uuid, version = version + 1 WHERE id = $2::uuid`,
      [ctx.user.id, id]
    );
  } else if (input.action === 'approve') {
    if (!['administrator', 'partner', 'lead', 'finance'].includes(ctx.user.role)) {
      throw forbiddenError('Only a Lead, Partner, Finance, or Administrator can approve sales tax filings.');
    }
    if (existing.status !== 'in_review' && existing.status !== 'draft') {
      throw validationError('Worksheet must be draft or in review to approve.');
    }
    await pool.query(
      `UPDATE sales_tax_filings SET status = 'approved', updated_at = now(), updated_by = $1::uuid, version = version + 1 WHERE id = $2::uuid`,
      [ctx.user.id, id]
    );
  } else if (input.action === 'return') {
    if (!input.reason?.trim()) throw validationError('Please provide a reason for returning this worksheet.');
    await pool.query(
      `UPDATE sales_tax_filings SET status = 'draft', notes = COALESCE($1, notes), updated_at = now(), updated_by = $2::uuid, version = version + 1 WHERE id = $3::uuid`,
      [input.reason.trim(), ctx.user.id, id]
    );
  } else if (input.action === 'file') {
    if (existing.status !== 'approved') {
      throw validationError('Worksheet must be approved before simulated state filing.');
    }
    const conf =
      input.confirmationRef?.trim() ||
      `SIM-ST-${existing.state}-${existing.periodKey}-${Date.now().toString().slice(-6)}`;

    await pool.query(
      `UPDATE sales_tax_filings
       SET status = 'filed', filed_at = now(), confirmation_ref = $1, simulated = true,
           updated_at = now(), updated_by = $2::uuid, version = version + 1
       WHERE id = $3::uuid`,
      [conf, ctx.user.id, id]
    );

    // Auto-mark matching state sales tax deadline as Filed (if present)
    await pool.query(
      `UPDATE client_deadlines cd
       SET status = 'filed', filed_on = CURRENT_DATE, updated_at = now(), updated_by = $1::uuid
       FROM deadline_rules dr
       WHERE cd.rule_id = dr.id
         AND cd.client_id = $2::uuid
         AND dr.authority = $3
         AND cd.adjusted_due_on = $4::date
         AND cd.status <> 'filed'`,
      [ctx.user.id, existing.clientId, existing.state, existing.dueOn]
    );

    await writeActivity(pool, {
      clientId: existing.clientId,
      actorId: ctx.user.id,
      kind: 'sales_tax_filed',
      recordType: 'sales_tax_filing',
      recordId: id,
      summary: `Simulated ${existing.state} sales tax filing (${existing.periodKey}) — Ref ${conf}.`,
    });
  } else if (input.action === 'cancel') {
    if (existing.status === 'filed') throw validationError('A filed sales tax return cannot be cancelled.');
    if (!input.reason?.trim()) throw validationError('Please provide a reason to cancel.');
    await pool.query(
      `UPDATE sales_tax_filings SET status = 'cancelled', notes = $1, updated_at = now(), updated_by = $2::uuid, version = version + 1 WHERE id = $3::uuid`,
      [input.reason.trim(), ctx.user.id, id]
    );
  }

  await writeAuditLog(pool, {
    actorId: ctx.user.id,
    action: `sales_tax.${input.action}`,
    recordType: 'sales_tax_filing',
    recordId: id,
    reason: input.reason,
  });

  return loadFilingById(id);
}

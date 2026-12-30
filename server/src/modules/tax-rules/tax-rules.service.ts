import { pool } from '../../db/pool.js';
import { notFoundError, validationError } from '../../lib/errors.js';
import type { AuthContext } from '../access/access.service.js';
import { writeAuditLog } from '../settings/audit.service.js';
import {
  calculateProgressiveBracketTax,
  type ProgressiveTaxResult,
  type TaxBracket,
} from './tax-math.js';

export type TaxRuleDomain = 'payroll' | 'sales_tax' | 'income_tax' | 'deadlines';

export interface TaxYearRuleDTO {
  id: string;
  taxYear: number;
  jurisdiction: string;
  domain: TaxRuleDomain;
  ruleKey: string;
  title: string;
  rulesJson: Record<string, unknown>;
  sourceUrl: string | null;
  confirmed: boolean;
  confirmedBy: string | null;
  confirmedByName: string | null;
  confirmedAt: string | null;
  notes: string | null;
  version: number;
  updatedAt: string;
}

function mapRuleRow(r: Record<string, unknown>): TaxYearRuleDTO {
  return {
    id: String(r.id),
    taxYear: Number(r.tax_year),
    jurisdiction: String(r.jurisdiction),
    domain: String(r.domain) as TaxRuleDomain,
    ruleKey: String(r.rule_key),
    title: String(r.title),
    rulesJson: (r.rules_json as Record<string, unknown>) ?? {},
    sourceUrl: r.source_url ? String(r.source_url) : null,
    confirmed: r.confirmed_at !== null && r.confirmed_at !== undefined,
    confirmedBy: r.confirmed_by ? String(r.confirmed_by) : null,
    confirmedByName: r.confirmed_by_name ? String(r.confirmed_by_name) : null,
    confirmedAt: r.confirmed_at ? new Date(String(r.confirmed_at)).toISOString() : null,
    notes: r.notes ? String(r.notes) : null,
    version: Number(r.version ?? 1),
    updatedAt: new Date(String(r.updated_at)).toISOString(),
  };
}

export async function listTaxYearRules(filters: {
  taxYear?: number;
  jurisdiction?: string;
  domain?: TaxRuleDomain;
  confirmedOnly?: boolean;
}): Promise<TaxYearRuleDTO[]> {
  const clauses: string[] = [];
  const params: unknown[] = [];

  if (filters.taxYear !== undefined) {
    params.push(filters.taxYear);
    clauses.push(`tax_year = $${params.length}`);
  }
  if (filters.jurisdiction) {
    params.push(filters.jurisdiction.toUpperCase());
    clauses.push(`jurisdiction = $${params.length}`);
  }
  if (filters.domain) {
    params.push(filters.domain);
    clauses.push(`domain = $${params.length}`);
  }
  if (filters.confirmedOnly) {
    clauses.push(`confirmed_at IS NOT NULL`);
  }

  const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const res = await pool.query<Record<string, unknown>>(
    `SELECT * FROM tax_year_rules
     ${where}
     ORDER BY tax_year DESC, CASE WHEN jurisdiction = 'FED' THEN 0 ELSE 1 END, jurisdiction ASC, domain ASC, rule_key ASC`,
    params
  );
  return res.rows.map(mapRuleRow);
}

export async function upsertTaxYearRule(
  ctx: AuthContext,
  input: {
    taxYear: number;
    jurisdiction: string;
    domain: TaxRuleDomain;
    ruleKey: string;
    title: string;
    rulesJson: Record<string, unknown>;
    sourceUrl?: string | null;
    notes?: string | null;
  }
): Promise<TaxYearRuleDTO> {
  const jurisdiction = input.jurisdiction.trim().toUpperCase();
  const ruleKey = input.ruleKey.trim();

  const existing = await pool.query<Record<string, unknown>>(
    `SELECT * FROM tax_year_rules WHERE tax_year = $1 AND jurisdiction = $2 AND domain = $3 AND rule_key = $4`,
    [input.taxYear, jurisdiction, input.domain, ruleKey]
  );

  let row: Record<string, unknown>;
  if (existing.rows.length > 0) {
    const prev = existing.rows[0];
    // Changing a rule clears prior confirmation so a tax pro must re-verify it.
    const res = await pool.query<Record<string, unknown>>(
      `UPDATE tax_year_rules
       SET title = $1,
           rules_json = $2::jsonb,
           source_url = $3,
           notes = $4,
           confirmed_by = NULL,
           confirmed_by_name = NULL,
           confirmed_at = NULL,
           updated_at = now(),
           updated_by = $5,
           version = version + 1
       WHERE id = $6
       RETURNING *`,
      [
        input.title.trim(),
        JSON.stringify(input.rulesJson),
        input.sourceUrl ?? null,
        input.notes ?? null,
        ctx.user.id,
        prev.id,
      ]
    );
    row = res.rows[0];
    await writeAuditLog(pool, {
      actorId: ctx.user.id,
      action: 'tax_rule.updated',
      recordType: 'tax_year_rule',
      recordId: String(row.id),
      oldValues: { title: prev.title, rulesJson: prev.rules_json, version: prev.version },
      newValues: { title: row.title, rulesJson: row.rules_json, version: row.version },
    });
  } else {
    const res = await pool.query<Record<string, unknown>>(
      `INSERT INTO tax_year_rules (
         tax_year, jurisdiction, domain, rule_key, title, rules_json, source_url, notes, created_by, updated_by
       ) VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9, $9)
       RETURNING *`,
      [
        input.taxYear,
        jurisdiction,
        input.domain,
        ruleKey,
        input.title.trim(),
        JSON.stringify(input.rulesJson),
        input.sourceUrl ?? null,
        input.notes ?? null,
        ctx.user.id,
      ]
    );
    row = res.rows[0];
    await writeAuditLog(pool, {
      actorId: ctx.user.id,
      action: 'tax_rule.created',
      recordType: 'tax_year_rule',
      recordId: String(row.id),
      newValues: { taxYear: input.taxYear, jurisdiction, domain: input.domain, ruleKey },
    });
  }

  return mapRuleRow(row);
}

export async function confirmTaxYearRule(
  ctx: AuthContext,
  id: string,
  input: { sourceUrl?: string | null; notes?: string | null }
): Promise<TaxYearRuleDTO> {
  const existing = await pool.query<Record<string, unknown>>(
    `SELECT * FROM tax_year_rules WHERE id = $1`,
    [id]
  );
  if (existing.rows.length === 0) {
    throw notFoundError('Tax rule not found.');
  }
  const prev = existing.rows[0];
  const res = await pool.query<Record<string, unknown>>(
    `UPDATE tax_year_rules
     SET confirmed_by = $1,
         confirmed_by_name = $2,
         confirmed_at = now(),
         source_url = COALESCE($3, source_url),
         notes = COALESCE($4, notes),
         updated_at = now(),
         updated_by = $1,
         version = version + 1
     WHERE id = $5
     RETURNING *`,
    [ctx.user.id, ctx.user.name, input.sourceUrl ?? null, input.notes ?? null, id]
  );
  const row = res.rows[0];
  await writeAuditLog(pool, {
    actorId: ctx.user.id,
    action: 'tax_rule.confirmed',
    recordType: 'tax_year_rule',
    recordId: id,
    oldValues: { confirmedAt: prev.confirmed_at },
    newValues: { confirmedByName: ctx.user.name, sourceUrl: row.source_url },
  });
  return mapRuleRow(row);
}

export async function previewIncomeTaxFromRule(input: {
  taxYear: number;
  filingStatus: 'single' | 'mfj';
  grossIncomeCents: number;
  applyStandardDeduction?: boolean;
}): Promise<{
  ruleId: string;
  ruleConfirmed: boolean;
  standardDeductionCents: number;
  taxableIncomeCents: number;
  result: ProgressiveTaxResult;
}> {
  const ruleKey = input.filingStatus === 'mfj' ? 'federal_brackets_mfj' : 'federal_brackets_single';
  const res = await pool.query<Record<string, unknown>>(
    `SELECT * FROM tax_year_rules WHERE tax_year = $1 AND jurisdiction = 'FED' AND domain = 'income_tax' AND rule_key = $2`,
    [input.taxYear, ruleKey]
  );
  if (res.rows.length === 0) {
    throw validationError(`No Federal bracket rule found for ${input.taxYear} (${input.filingStatus}).`);
  }
  const rule = mapRuleRow(res.rows[0]);
  const rulesJson = rule.rulesJson as {
    standardDeductionCents?: number;
    brackets?: TaxBracket[];
  };
  const stdDed = Number(rulesJson.standardDeductionCents ?? 0);
  const brackets = Array.isArray(rulesJson.brackets) ? rulesJson.brackets : [];
  const taxableIncomeCents = input.applyStandardDeduction === false
    ? Math.max(0, Math.trunc(input.grossIncomeCents))
    : Math.max(0, Math.trunc(input.grossIncomeCents) - stdDed);

  return {
    ruleId: rule.id,
    ruleConfirmed: rule.confirmed,
    standardDeductionCents: stdDed,
    taxableIncomeCents,
    result: calculateProgressiveBracketTax(taxableIncomeCents, brackets),
  };
}

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { pool } from '../../db/pool.js';
import { forbiddenError } from '../../lib/errors.js';
import { requireAuth, type AuthContext } from '../access/access.service.js';
import { buildClientScopeSql } from '../clients/clients.service.js';
import {
  calculatePayrollRunTaxesPreview,
  generatePayrollTaxFiling,
  getOrCreatePayrollTaxProfile,
  mapFilingRow,
  reconcileAnnual941Vs940,
  transitionPayrollTaxFiling,
  upsertPayrollTaxProfile,
} from './payroll-tax.service.js';

function buildFilingAccessSql(ctx: AuthContext, startIdx: number): { sql: string; params: unknown[] } {
  if (ctx.user.role === 'administrator' || ctx.user.role === 'finance') {
    return { sql: 'TRUE', params: [] };
  }
  if (ctx.user.role === 'associate') {
    return {
      sql: `(f.preparer_id = $${startIdx}::uuid OR f.verifier_id = $${startIdx}::uuid)`,
      params: [ctx.user.id],
    };
  }
  return buildClientScopeSql(ctx, startIdx, 'c');
}

export async function registerPayrollTaxRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/payroll/tax-profiles/:clientId', async (request) => {
    const ctx = requireAuth(request.auth);
    const { clientId } = z.object({ clientId: z.string().uuid() }).parse(request.params);
    if (ctx.user.role === 'associate') {
      throw forbiddenError();
    }
    return getOrCreatePayrollTaxProfile(clientId);
  });

  app.put('/api/payroll/tax-profiles/:clientId', async (request) => {
    const ctx = requireAuth(request.auth);
    if (!['administrator', 'partner', 'lead', 'finance'].includes(ctx.user.role)) {
      throw forbiddenError();
    }
    const { clientId } = z.object({ clientId: z.string().uuid() }).parse(request.params);
    const body = z
      .object({
        federalDepositSchedule: z.enum(['monthly', 'semi_weekly']),
        futaRateBp: z.number().int().min(0).max(600),
        sutaState: z.string().trim().regex(/^[A-Za-z]{2}$/),
        sutaRateBp: z.number().int().min(0).max(1200),
        sutaWageBaseCents: z.number().int().min(0),
        stateWithholdingRateBp: z.number().int().min(0).max(1500),
        notes: z.string().trim().max(500).nullable().optional(),
      })
      .parse(request.body);
    return upsertPayrollTaxProfile(ctx, clientId, body);
  });

  app.post('/api/payroll/tax-calculate-preview', async (request) => {
    requireAuth(request.auth);
    const body = z
      .object({
        clientId: z.string().uuid(),
        taxYear: z.number().int().min(2020).max(2035),
        lines: z
          .array(
            z.object({
              employeeLabel: z.string().trim().min(1).max(120),
              grossCents: z.number().int().min(0),
              ytdGrossCents: z.number().int().min(0).optional(),
              preTaxDeductionsCents: z.number().int().min(0).optional(),
              postTaxDeductionsCents: z.number().int().min(0).optional(),
              fitwRateBp: z.number().int().min(0).max(5000).optional(),
            })
          )
          .min(1)
          .max(200),
      })
      .parse(request.body);

    return calculatePayrollRunTaxesPreview(body);
  });

  app.get('/api/payroll/tax-filings', async (request) => {
    const ctx = requireAuth(request.auth);
    const q = z
      .object({
        clientId: z.string().uuid().optional(),
        taxYear: z.coerce.number().int().min(2020).max(2035).optional(),
        periodKind: z.enum(['monthly_deposit', 'quarterly_941', 'quarterly_state', 'annual_940']).optional(),
      })
      .parse(request.query);

    const scope = buildFilingAccessSql(ctx, 1);
    const clauses: string[] = [scope.sql];
    const params: unknown[] = [...scope.params];

    if (q.clientId) {
      params.push(q.clientId);
      clauses.push(`f.client_id = $${params.length}::uuid`);
    }
    if (q.taxYear) {
      params.push(q.taxYear);
      clauses.push(`f.tax_year = $${params.length}`);
    }
    if (q.periodKind) {
      params.push(q.periodKind);
      clauses.push(`f.period_kind = $${params.length}`);
    }

    const res = await pool.query<Record<string, unknown>>(
      `SELECT f.*,
              c.display_name AS client_name, c.public_id AS client_public_id,
              p.name AS preparer_name,
              v.name AS verifier_name
       FROM payroll_tax_filings f
       JOIN clients c ON c.id = f.client_id
       JOIN staff p ON p.id = f.preparer_id
       JOIN staff v ON v.id = f.verifier_id
       WHERE ${clauses.join(' AND ')}
       ORDER BY f.due_on ASC, f.created_at DESC`,
      params
    );
    return { items: res.rows.map(mapFilingRow) };
  });

  app.post('/api/payroll/tax-filings/generate', async (request, reply) => {
    const ctx = requireAuth(request.auth);
    if (!['administrator', 'partner', 'lead', 'finance'].includes(ctx.user.role)) {
      throw forbiddenError();
    }
    const body = z
      .object({
        clientId: z.string().uuid(),
        taxYear: z.number().int().min(2020).max(2035),
        periodKind: z.enum(['monthly_deposit', 'quarterly_941', 'quarterly_state', 'annual_940']),
        periodKey: z.string().trim().min(4).max(20),
        jurisdiction: z.string().trim().regex(/^(FED|[A-Za-z]{2})$/).optional(),
        preparerId: z.string().uuid(),
        verifierId: z.string().uuid(),
      })
      .parse(request.body);

    const filing = await generatePayrollTaxFiling(ctx, body);
    return reply.status(201).send(filing);
  });

  app.post('/api/payroll/tax-filings/:id/transition', async (request) => {
    const ctx = requireAuth(request.auth);
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    const body = z
      .object({
        action: z.enum(['send_for_verification', 'verify', 'return', 'file', 'cancel']),
        reason: z.string().trim().max(500).optional(),
        confirmationRef: z.string().trim().max(120).optional(),
      })
      .parse(request.body);

    return transitionPayrollTaxFiling(ctx, id, body);
  });

  app.get('/api/payroll/tax-reconcile/:clientId/:taxYear', async (request) => {
    requireAuth(request.auth);
    const params = z
      .object({
        clientId: z.string().uuid(),
        taxYear: z.coerce.number().int().min(2020).max(2035),
      })
      .parse(request.params);

    return reconcileAnnual941Vs940(params.clientId, params.taxYear);
  });
}

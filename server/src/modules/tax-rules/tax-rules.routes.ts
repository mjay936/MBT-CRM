import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { forbiddenError } from '../../lib/errors.js';
import { requireAuth } from '../access/access.service.js';
import {
  confirmTaxYearRule,
  listTaxYearRules,
  previewIncomeTaxFromRule,
  upsertTaxYearRule,
} from './tax-rules.service.js';

export async function registerTaxRuleRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/tax-rules', async (request) => {
    requireAuth(request.auth);
    const q = z
      .object({
        taxYear: z.coerce.number().int().min(2020).max(2035).optional(),
        jurisdiction: z.string().trim().min(2).max(3).optional(),
        domain: z.enum(['payroll', 'sales_tax', 'income_tax', 'deadlines']).optional(),
        confirmedOnly: z.enum(['true', 'false']).optional(),
      })
      .parse(request.query);

    const items = await listTaxYearRules({
      taxYear: q.taxYear,
      jurisdiction: q.jurisdiction,
      domain: q.domain,
      confirmedOnly: q.confirmedOnly === 'true',
    });
    return { items };
  });

  app.post('/api/tax-rules', async (request, reply) => {
    const ctx = requireAuth(request.auth);
    if (!['administrator', 'partner'].includes(ctx.user.role)) {
      throw forbiddenError('Only Administrators and Partners can create or edit tax year rules.');
    }
    const body = z
      .object({
        taxYear: z.number().int().min(2020).max(2035),
        jurisdiction: z.string().trim().regex(/^(FED|[A-Za-z]{2})$/, 'Use FED or a 2-letter state code.'),
        domain: z.enum(['payroll', 'sales_tax', 'income_tax', 'deadlines']),
        ruleKey: z.string().trim().min(1).max(120),
        title: z.string().trim().min(1).max(200),
        rulesJson: z.record(z.unknown()),
        sourceUrl: z.string().trim().max(500).nullable().optional(),
        notes: z.string().trim().max(1000).nullable().optional(),
      })
      .parse(request.body);

    const rule = await upsertTaxYearRule(ctx, body);
    return reply.status(201).send(rule);
  });

  app.post('/api/tax-rules/:id/confirm', async (request) => {
    const ctx = requireAuth(request.auth);
    if (!['administrator', 'partner'].includes(ctx.user.role)) {
      throw forbiddenError('Only Administrators and Partners can confirm tax year rules.');
    }
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    const body = z
      .object({
        sourceUrl: z.string().trim().max(500).nullable().optional(),
        notes: z.string().trim().max(1000).nullable().optional(),
      })
      .parse(request.body ?? {});
    return confirmTaxYearRule(ctx, id, body);
  });

  app.post('/api/tax-rules/calculate-preview', async (request) => {
    requireAuth(request.auth);
    const body = z
      .object({
        taxYear: z.number().int().min(2020).max(2035),
        filingStatus: z.enum(['single', 'mfj']),
        grossIncomeCents: z.number().int().min(0),
        applyStandardDeduction: z.boolean().optional(),
      })
      .parse(request.body);

    return previewIncomeTaxFromRule(body);
  });
}

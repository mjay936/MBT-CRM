import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { forbiddenError } from '../../lib/errors.js';
import { requireAuth } from '../access/access.service.js';
import {
  listNexusSnapshots,
  listSalesTaxFilings,
  listSalesTaxProfiles,
  saveSalesTaxWorksheet,
  transitionSalesTaxFiling,
  upsertNexusSnapshot,
  upsertSalesTaxProfile,
} from './sales-tax.service.js';

export async function registerSalesTaxRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/sales-tax/profiles', async (request) => {
    const ctx = requireAuth(request.auth);
    const q = z.object({ clientId: z.string().uuid().optional() }).parse(request.query);
    return { items: await listSalesTaxProfiles(ctx, q.clientId) };
  });

  app.post('/api/sales-tax/profiles', async (request, reply) => {
    const ctx = requireAuth(request.auth);
    if (!['administrator', 'partner', 'lead', 'finance'].includes(ctx.user.role)) {
      throw forbiddenError();
    }
    const body = z
      .object({
        clientId: z.string().uuid(),
        state: z.string().trim().regex(/^[A-Za-z]{2}$/),
        permitNumber: z.string().trim().max(80).nullable().optional(),
        filingFrequency: z.enum(['monthly', 'quarterly', 'semi_annual', 'annual']),
        dueDayOfMonth: z.number().int().min(1).max(31).default(20),
        combinedRateBp: z.number().min(0).max(2000),
        vendorDiscountBp: z.number().int().min(0).max(500).default(0),
        vendorDiscountCapCents: z.number().int().min(0).default(0),
        active: z.boolean().optional(),
      })
      .parse(request.body);
    return reply.status(201).send(await upsertSalesTaxProfile(ctx, body));
  });

  app.get('/api/sales-tax/nexus', async (request) => {
    const ctx = requireAuth(request.auth);
    const q = z.object({ clientId: z.string().uuid().optional() }).parse(request.query);
    return { items: await listNexusSnapshots(ctx, q.clientId) };
  });

  app.post('/api/sales-tax/nexus', async (request, reply) => {
    const ctx = requireAuth(request.auth);
    if (!['administrator', 'partner', 'lead', 'finance'].includes(ctx.user.role)) {
      throw forbiddenError();
    }
    const body = z
      .object({
        clientId: z.string().uuid(),
        state: z.string().trim().regex(/^[A-Za-z]{2}$/),
        rolling12mSalesCents: z.number().int().min(0),
        rolling12mTxns: z.number().int().min(0),
        salesThresholdCents: z.number().int().positive().optional(),
        txnThreshold: z.number().int().positive().optional(),
      })
      .parse(request.body);
    return reply.status(201).send(await upsertNexusSnapshot(ctx, body));
  });

  app.get('/api/sales-tax/filings', async (request) => {
    const ctx = requireAuth(request.auth);
    const q = z
      .object({
        clientId: z.string().uuid().optional(),
        state: z.string().trim().max(2).optional(),
        status: z.enum(['draft', 'in_review', 'approved', 'filed', 'cancelled']).optional(),
      })
      .parse(request.query);
    return { items: await listSalesTaxFilings(ctx, q) };
  });

  app.post('/api/sales-tax/filings', async (request, reply) => {
    const ctx = requireAuth(request.auth);
    const body = z
      .object({
        clientId: z.string().uuid(),
        state: z.string().trim().regex(/^[A-Za-z]{2}$/),
        taxYear: z.number().int().min(2020).max(2035),
        periodKey: z.string().trim().min(4).max(20),
        dueOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        isZeroReturn: z.boolean().optional(),
        grossSalesCents: z.number().int().min(0),
        marketplaceSalesCents: z.number().int().min(0).optional(),
        exemptSalesCents: z.number().int().min(0).optional(),
        collectedTaxCents: z.number().int().min(0),
        priorCreditsCents: z.number().int().min(0).optional(),
        penaltyInterestCents: z.number().int().min(0).optional(),
        notes: z.string().trim().max(1000).nullable().optional(),
      })
      .parse(request.body);
    return reply.status(201).send(await saveSalesTaxWorksheet(ctx, body));
  });

  app.post('/api/sales-tax/filings/:id/transition', async (request) => {
    const ctx = requireAuth(request.auth);
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    const body = z
      .object({
        action: z.enum(['submit_review', 'approve', 'return', 'file', 'cancel']),
        reason: z.string().trim().max(500).optional(),
        confirmationRef: z.string().trim().max(120).optional(),
      })
      .parse(request.body);
    return transitionSalesTaxFiling(ctx, id, body);
  });
}

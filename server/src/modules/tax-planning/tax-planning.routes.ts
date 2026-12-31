import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireAuth } from '../access/access.service.js';
import {
  addTaxScenario,
  createTaxPlan,
  generateEstimatedVouchers,
  listTaxPlans,
  loadTaxPlanById,
  pushScenarioToProject,
  recordVoucherPayment,
} from './tax-planning.service.js';

export async function registerTaxPlanningRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/tax-plans', async (request) => {
    const ctx = requireAuth(request.auth);
    const q = z.object({ clientId: z.string().uuid().optional() }).parse(request.query);
    return { items: await listTaxPlans(ctx, q.clientId) };
  });

  app.get('/api/tax-plans/:id', async (request) => {
    const ctx = requireAuth(request.auth);
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    return loadTaxPlanById(ctx, id);
  });

  app.post('/api/tax-plans', async (request, reply) => {
    const ctx = requireAuth(request.auth);
    const body = z
      .object({
        clientId: z.string().uuid(),
        taxYear: z.number().int().min(2020).max(2035),
        title: z.string().trim().min(1).max(200),
        filingStatus: z.enum(['single', 'mfj']),
        priorYearTaxCents: z.number().int().min(0).optional(),
        priorYearAgiCents: z.number().int().min(0).optional(),
        notes: z.string().trim().max(2000).nullable().optional(),
        baseline: z
          .object({
            w2WagesCents: z.number().int().min(0),
            businessNetIncomeCents: z.number().int(),
            capitalGainsLtCents: z.number().int().optional(),
            itemizedDeductionsCents: z.number().int().min(0).optional(),
            entityStructure: z.enum(['sole_prop', 's_corp', 'c_corp']).optional(),
            stateRateBp: z.number().int().min(0).max(1500).optional(),
          })
          .optional(),
      })
      .parse(request.body);
    return reply.status(201).send(await createTaxPlan(ctx, body));
  });

  app.post('/api/tax-plans/:id/scenarios', async (request, reply) => {
    const ctx = requireAuth(request.auth);
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    const body = z
      .object({
        name: z.string().trim().min(1).max(120),
        isBaseline: z.boolean().optional(),
        w2WagesCents: z.number().int().min(0),
        businessNetIncomeCents: z.number().int(),
        capitalGainsLtCents: z.number().int().optional(),
        itemizedDeductionsCents: z.number().int().min(0).optional(),
        entityStructure: z.enum(['sole_prop', 's_corp', 'c_corp']).optional(),
        reasonableCompCents: z.number().int().min(0).optional(),
        section179Cents: z.number().int().min(0).optional(),
        retirementContribCents: z.number().int().min(0).optional(),
        ptetElectionCents: z.number().int().min(0).optional(),
        rothConversionCents: z.number().int().min(0).optional(),
        hsaContribCents: z.number().int().min(0).optional(),
        stateRateBp: z.number().int().min(0).max(1500).optional(),
      })
      .parse(request.body);
    return reply.status(201).send(await addTaxScenario(ctx, id, body));
  });

  app.post('/api/tax-plans/:id/scenarios/:scenarioId/push-project', async (request) => {
    const ctx = requireAuth(request.auth);
    const { id, scenarioId } = z
      .object({ id: z.string().uuid(), scenarioId: z.string().uuid() })
      .parse(request.params);
    return pushScenarioToProject(ctx, id, scenarioId);
  });

  app.post('/api/tax-plans/:id/scenarios/:scenarioId/vouchers', async (request, reply) => {
    const ctx = requireAuth(request.auth);
    const { id, scenarioId } = z
      .object({ id: z.string().uuid(), scenarioId: z.string().uuid() })
      .parse(request.params);
    return reply.status(201).send({ items: await generateEstimatedVouchers(ctx, id, scenarioId) });
  });

  app.post('/api/tax-vouchers/:voucherId/pay', async (request) => {
    const ctx = requireAuth(request.auth);
    const { voucherId } = z.object({ voucherId: z.string().uuid() }).parse(request.params);
    const body = z
      .object({
        paidCents: z.number().int().min(0),
        paidOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        confirmationRef: z.string().trim().min(1).max(120),
      })
      .parse(request.body);
    return recordVoucherPayment(ctx, voucherId, body);
  });
}

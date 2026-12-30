import {
  BILLING_FREQUENCIES,
  PAYMENT_METHODS,
  todayInFirmTz,
  type BillingFrequency,
  type CatalogTicketDTO,
  type CreditMemoDTO,
  type InvoiceDetailDTO,
  type InvoiceLineDTO,
  type InvoiceStatus,
  type InvoiceSummaryDTO,
  type PaymentDTO,
  type PaymentMethod,
  type ProposalAddonDTO,
  type ProposalDetailDTO,
  type ProposalPackageDTO,
  type ProposalStatus,
  type ProposalSummaryDTO,
  type ReadyToBillItemDTO,
  type RecurringBillingDTO,
  type ServiceCatalogDTO,
} from '@muse/shared';
import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { pool, withTransaction, type Queryable } from '../../db/pool.js';
import { forbiddenError, notFoundError, validationError } from '../../lib/errors.js';
import { requireAdmin, requireAuth, type AuthContext } from '../access/access.service.js';
import { buildClientScopeSql, writeActivity } from '../clients/clients.service.js';
import { writeAuditLog } from '../settings/audit.service.js';
import { addDaysIso } from '../work/repeat.js';
import { createNotification } from '../work/work.service.js';
import {
  applySignedProposal,
  assertBillingRole,
  buildBillingClientScopeSql,
  checkWorkBillingEligibility,
  generateNextInvoiceNumber,
  hashSigningToken,
  processRecurringBilling,
} from './billing.service.js';

const FREQ_ENUM = z.enum(BILLING_FREQUENCIES as unknown as [BillingFrequency, ...BillingFrequency[]]);
const PAY_METHOD_ENUM = z.enum(PAYMENT_METHODS as unknown as [PaymentMethod, ...PaymentMethod[]]);

function isLead(ctx: AuthContext): boolean {
  return ctx.user.role === 'lead';
}

function assertProposalViewer(ctx: AuthContext): void {
  if (!['administrator', 'partner', 'finance', 'lead'].includes(ctx.user.role)) {
    throw forbiddenError("You don't have access to this page.");
  }
}

async function loadProposalDetail(db: Queryable, ctx: AuthContext, proposalId: string): Promise<ProposalDetailDTO> {
  assertProposalViewer(ctx);
  const scope = ctx.user.role === 'administrator'
    ? { sql: 'TRUE', params: [] as unknown[] }
    : ctx.user.role === 'finance'
      ? { sql: 'c.activated_at IS NOT NULL', params: [] as unknown[] }
      : buildClientScopeSql(ctx, 2, 'c');

  const res = await db.query<Record<string, unknown>>(
    `SELECT p.*, c.display_name AS client_name, c.public_id AS client_public_id
     FROM proposals p
     JOIN clients c ON c.id = p.client_id
     WHERE p.id = $1::uuid AND c.deleted_at IS NULL AND ${scope.sql}`,
    [proposalId, ...scope.params]
  );
  if (res.rows.length === 0) throw notFoundError();
  const r = res.rows[0];

  const pkgRes = await db.query<Record<string, unknown>>(
    `SELECT * FROM proposal_packages WHERE proposal_id = $1::uuid ORDER BY sort_order ASC`,
    [proposalId]
  );
  const itemRes = await db.query<Record<string, unknown>>(
    `SELECT pi.*, s.name AS service_name
     FROM proposal_items pi
     JOIN services s ON s.id = pi.service_id
     WHERE pi.proposal_id = $1::uuid
     ORDER BY s.name ASC`,
    [proposalId]
  );

  // Rule 2.15 & 6.3: Leads NEVER receive any price, discount %, subtotal, tax, or total!
  const hideAmounts = isLead(ctx);

  const packages: ProposalPackageDTO[] = pkgRes.rows.map((pkg) => {
    const pkgItems = itemRes.rows.filter((i) => String(i.package_id ?? '') === String(pkg.id) && !i.is_addon);
    const sub = pkgItems.reduce((s, i) => s + Number(i.price_cents ?? 0), 0);
    return {
      id: String(pkg.id),
      name: String(pkg.name),
      recommended: Boolean(pkg.recommended),
      selected: Boolean(pkg.selected),
      services: pkgItems.map((i) => ({
        serviceId: String(i.service_id),
        serviceName: String(i.service_name),
        billingFrequency: i.billing_frequency as BillingFrequency,
        ...(hideAmounts ? {} : { priceCents: Number(i.price_cents ?? 0) }),
      })),
      ...(hideAmounts ? {} : { subtotalCents: sub }),
    };
  });

  const addons: ProposalAddonDTO[] = itemRes.rows
    .filter((i) => Boolean(i.is_addon))
    .map((i) => ({
      id: String(i.id),
      serviceId: String(i.service_id),
      serviceName: String(i.service_name),
      billingFrequency: i.billing_frequency as BillingFrequency,
      selected: Boolean(i.selected),
      ...(hideAmounts ? {} : { priceCents: Number(i.price_cents ?? 0) }),
    }));

  const selectedPkg = packages.find((p) => p.selected);
  const selectedNames = Array.from(
    new Set([
      ...(selectedPkg ? selectedPkg.services.map((s) => s.serviceName) : []),
      ...addons.filter((a) => a.selected).map((a) => a.serviceName),
      ...itemRes.rows.filter((i) => i.selected).map((i) => String(i.service_name)),
    ])
  );

  const base: ProposalDetailDTO = {
    id: String(r.id),
    clientId: String(r.client_id),
    clientName: String(r.client_name),
    clientPublicId: String(r.client_public_id),
    title: String(r.title),
    status: r.status as ProposalStatus,
    startDate: String(r.start_date).slice(0, 10),
    signerName: r.signer_name ? String(r.signer_name) : null,
    signerEmail: r.signer_email ? String(r.signer_email) : null,
    sentAt: r.sent_at ? new Date(String(r.sent_at)).toISOString() : null,
    expiresAt: r.expires_at ? new Date(String(r.expires_at)).toISOString() : null,
    signedAt: r.signed_at ? new Date(String(r.signed_at)).toISOString() : null,
    selectedPackageName: selectedPkg?.name ?? null,
    serviceNames: selectedNames,
    version: Number(r.version),
    introMessage: r.intro_message ? String(r.intro_message) : null,
    allowedPaymentMethods: (r.allowed_payment_methods ?? []) as PaymentMethod[],
    invoiceTiming: String(r.invoice_timing ?? 'upon_signing'),
    engagementTerms: String(r.engagement_terms ?? ''),
    packages,
    addons,
    signingTokenPreview: hideAmounts ? null : (r.signing_token_preview ? String(r.signing_token_preview) : null),
    missingActivationItems: [],
    previousVersionId: r.previous_version_id ? String(r.previous_version_id) : null,
    signedAgreementDocId: r.signed_agreement_doc_id ? String(r.signed_agreement_doc_id) : null,
    updatedAt: new Date(String(r.updated_at)).toISOString(),
  };

  if (!hideAmounts) {
    base.subtotalCents = Number(r.subtotal_cents ?? 0);
    base.discountPercentBp = Number(r.discount_percent_bp ?? 0);
    base.extraDiscountBp = Number(r.extra_discount_bp ?? 0);
    base.discountCents = Number(r.discount_cents ?? 0);
    base.taxCents = Number(r.tax_cents ?? 0);
    base.totalCents = Number(r.total_cents ?? 0);
  }

  return base;
}

async function computeInvoiceStatusAndTotals(
  db: Queryable,
  invoiceId: string
): Promise<InvoiceStatus | null> {
  const res = await db.query<Record<string, unknown>>(`SELECT * FROM invoices WHERE id = $1::uuid`, [invoiceId]);
  if (res.rows.length === 0) return null;
  const inv = res.rows[0];
  if (inv.status === 'void' || inv.status === 'draft' || inv.status === 'held_approval') {
    return inv.status as InvoiceStatus;
  }
  const total = Number(inv.total_cents);
  const settled = Number(inv.paid_cents) + Number(inv.credit_cents);
  const today = todayInFirmTz();
  const due = String(inv.due_date).slice(0, 10);

  let nextStatus: InvoiceStatus = 'sent';
  if (settled >= total && total > 0) nextStatus = 'paid';
  else if (settled > 0) nextStatus = 'partly_paid';
  else if (due < today) nextStatus = 'overdue';

  if (nextStatus !== inv.status) {
    await db.query(`UPDATE invoices SET status = $2::text, updated_at = now() WHERE id = $1::uuid`, [invoiceId, nextStatus]);
  }
  return nextStatus;
}

async function loadInvoiceDetail(db: Queryable, ctx: AuthContext, invoiceId: string): Promise<InvoiceDetailDTO> {
  const scope = buildBillingClientScopeSql(ctx, 2, 'c');
  const res = await db.query<Record<string, unknown>>(
    `SELECT i.*, c.display_name AS client_name, c.public_id AS client_public_id
     FROM invoices i
     JOIN clients c ON c.id = i.client_id
     WHERE i.id = $1::uuid AND c.deleted_at IS NULL AND ${scope.sql}`,
    [invoiceId, ...scope.params]
  );
  if (res.rows.length === 0) throw notFoundError();
  const r = res.rows[0];

  const linesRes = await db.query<Record<string, unknown>>(
    `SELECT * FROM invoice_lines WHERE invoice_id = $1::uuid ORDER BY sort_order ASC`,
    [invoiceId]
  );
  const allocRes = await db.query<Record<string, unknown>>(
    `SELECT pa.amount_cents, p.id AS payment_id, p.payment_date, p.method, p.reference, p.voided_at
     FROM payment_allocations pa
     JOIN payments p ON p.id = pa.payment_id
     WHERE pa.invoice_id = $1::uuid
     ORDER BY p.payment_date DESC`,
    [invoiceId]
  );
  const credRes = await db.query<Record<string, unknown>>(
    `SELECT id, kind, amount_cents, reason, status, created_at FROM credit_memos WHERE invoice_id = $1::uuid ORDER BY created_at DESC`,
    [invoiceId]
  );

  const total = Number(r.total_cents);
  const paid = Number(r.paid_cents);
  const credit = Number(r.credit_cents);
  const balance = r.status === 'void' ? 0 : Math.max(0, total - paid - credit);

  const lines: InvoiceLineDTO[] = linesRes.rows.map((l) => ({
    id: String(l.id),
    serviceId: l.service_id ? String(l.service_id) : null,
    serviceName: String(l.service_name),
    description: String(l.description),
    periodLabel: l.period_label ? String(l.period_label) : null,
    quantity: Number(l.quantity),
    unitPriceCents: Number(l.unit_price_cents),
    discountCents: Number(l.discount_cents),
    lineTotalCents: Number(l.line_total_cents),
    taxCents: Number(l.tax_cents),
    projectId: l.project_id ? String(l.project_id) : null,
    payrollRunId: l.payroll_run_id ? String(l.payroll_run_id) : null,
  }));

  return {
    id: String(r.id),
    invoiceNumber: String(r.invoice_number),
    clientId: String(r.client_id),
    clientName: String(r.client_name),
    clientPublicId: String(r.client_public_id),
    issueDate: String(r.issue_date).slice(0, 10),
    dueDate: String(r.due_date).slice(0, 10),
    status: r.status as InvoiceStatus,
    subtotalCents: Number(r.subtotal_cents),
    discountPercentBp: Number(r.discount_percent_bp ?? 0),
    discountCents: Number(r.discount_cents),
    taxCents: Number(r.tax_cents),
    totalCents: total,
    paidCents: paid,
    creditCents: credit,
    balanceCents: balance,
    sentAt: r.sent_at ? new Date(String(r.sent_at)).toISOString() : null,
    voidReason: r.void_reason ? String(r.void_reason) : null,
    notes: r.notes ? String(r.notes) : null,
    version: Number(r.version),
    lines,
    allocations: allocRes.rows.map((a) => ({
      paymentId: String(a.payment_id),
      paymentDate: String(a.payment_date).slice(0, 10),
      method: a.method as PaymentMethod,
      reference: a.reference ? String(a.reference) : null,
      amountCents: Number(a.amount_cents),
      voidedAt: a.voided_at ? new Date(String(a.voided_at)).toISOString() : null,
    })),
    credits: credRes.rows.map((c) => ({
      id: String(c.id),
      kind: c.kind as 'credit_memo' | 'refund',
      amountCents: Number(c.amount_cents),
      reason: String(c.reason),
      status: String(c.status),
      createdAt: new Date(String(c.created_at)).toISOString(),
    })),
  };
}

export async function registerBillingRoutes(app: FastifyInstance): Promise<void> {
  // =========================================================================
  // 1. Services & Prices + Catalog Tickets (Section 10.12, Rule 2.11 & 2.14)
  // =========================================================================
  app.get('/api/services', async (request) => {
    const ctx = requireAuth(request.auth);
    assertBillingRole(ctx);

    const res = await pool.query<Record<string, unknown>>(
      `SELECT s.*, t.name AS template_name,
              (SELECT COUNT(DISTINCT cs.client_id)::int FROM client_services cs WHERE cs.service_id = s.id AND cs.active = true) AS client_count
       FROM services s
       LEFT JOIN templates t ON t.id = s.template_id
       ORDER BY s.category ASC, s.name ASC`
    );

    const items: ServiceCatalogDTO[] = res.rows.map((r) => {
      const priceCents = r.price_cents !== null && r.price_cents !== undefined ? Number(r.price_cents) : null;
      return {
        id: String(r.id),
        name: String(r.name),
        category: String(r.category),
        billingFrequency: r.billing_frequency as BillingFrequency,
        priceCents,
        priceState: priceCents === null ? 'needs_price' : priceCents === 0 ? 'zero' : 'priced',
        priceConfirmed: Boolean(r.price_confirmed),
        templateId: r.template_id ? String(r.template_id) : null,
        templateName: r.template_name ? String(r.template_name) : null,
        active: Boolean(r.active),
        clientCount: Number(r.client_count ?? 0),
        version: Number(r.version),
      };
    });

    return { items };
  });

  app.post('/api/services', async (request, reply) => {
    const ctx = requireAdmin(request.auth);
    const body = z.object({
      name: z.string().trim().min(2).max(120),
      category: z.string().trim().min(2).max(80),
      billingFrequency: FREQ_ENUM,
      priceCents: z.number().int().min(0).nullable().optional(),
      priceConfirmed: z.boolean().optional(),
      templateId: z.string().uuid().nullable().optional(),
    }).parse(request.body);

    const res = await pool.query<{ id: string }>(
      `INSERT INTO services (name, category, billing_frequency, price_cents, price_confirmed, template_id, active, created_by, updated_by)
       VALUES ($1::text, $2::text, $3::text, $4::int, $5::bool, $6::uuid, true, $7::uuid, $7::uuid)
       RETURNING id`,
      [body.name, body.category, body.billingFrequency, body.priceCents ?? null, body.priceConfirmed ?? false, body.templateId ?? null, ctx.user.id]
    );
    await writeAuditLog(pool, {
      actorId: ctx.user.id,
      action: 'service.created',
      recordType: 'service',
      recordId: res.rows[0].id,
      newValues: { name: body.name, priceCents: body.priceCents ?? null },
    });
    return reply.status(201).send({ id: res.rows[0].id });
  });

  app.patch('/api/services/:id', async (request) => {
    const ctx = requireAdmin(request.auth);
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    const body = z.object({
      priceCents: z.number().int().min(0).nullable().optional(),
      priceConfirmed: z.boolean().optional(),
      billingFrequency: FREQ_ENUM.optional(),
      active: z.boolean().optional(),
      templateId: z.string().uuid().nullable().optional(),
    }).parse(request.body);

    const curRes = await pool.query<Record<string, unknown>>(`SELECT * FROM services WHERE id = $1::uuid`, [id]);
    if (curRes.rows.length === 0) throw notFoundError();
    const cur = curRes.rows[0];

    await pool.query(
      `UPDATE services
       SET price_cents = $2::int,
           price_confirmed = $3::bool,
           billing_frequency = $4::text,
           active = $5::bool,
           template_id = $6::uuid,
           updated_at = now(),
           updated_by = $7::uuid,
           version = version + 1
       WHERE id = $1::uuid`,
      [
        id,
        body.priceCents !== undefined ? body.priceCents : (cur.price_cents !== null ? Number(cur.price_cents) : null),
        body.priceConfirmed ?? Boolean(cur.price_confirmed),
        body.billingFrequency ?? String(cur.billing_frequency),
        body.active ?? Boolean(cur.active),
        body.templateId !== undefined ? body.templateId : (cur.template_id ? String(cur.template_id) : null),
        ctx.user.id,
      ]
    );

    await writeAuditLog(pool, {
      actorId: ctx.user.id,
      action: 'service.updated',
      recordType: 'service',
      recordId: id,
      oldValues: { priceCents: cur.price_cents },
      newValues: { priceCents: body.priceCents },
    });

    return { ok: true };
  });

  app.get('/api/catalog-tickets', async (request) => {
    const ctx = requireAuth(request.auth);
    assertBillingRole(ctx);
    const res = await pool.query<Record<string, unknown>>(
      `SELECT ct.*, rq.name AS requested_by_name, rb.name AS resolved_by_name
       FROM catalog_tickets ct
       JOIN staff rq ON rq.id = ct.requested_by
       LEFT JOIN staff rb ON rb.id = ct.resolved_by
       ORDER BY ct.status = 'open' DESC, ct.created_at DESC`
    );
    const items: CatalogTicketDTO[] = res.rows.map((r) => ({
      id: String(r.id),
      requestedName: String(r.requested_name),
      reason: String(r.reason),
      status: r.status as 'open' | 'resolved' | 'declined',
      requestedByName: String(r.requested_by_name),
      resolvedByName: r.resolved_by_name ? String(r.resolved_by_name) : null,
      resolvedServiceId: r.resolved_service_id ? String(r.resolved_service_id) : null,
      resolutionNote: r.resolution_note ? String(r.resolution_note) : null,
      createdAt: new Date(String(r.created_at)).toISOString(),
    }));
    return { items };
  });

  // Rule 2.11: Any staff member can request a missing service via catalog ticket
  app.post('/api/catalog-tickets', async (request, reply) => {
    const ctx = requireAuth(request.auth);
    const body = z.object({
      requestedName: z.string().trim().min(2).max(120),
      reason: z.string().trim().min(3).max(500),
    }).parse(request.body);

    const res = await pool.query<{ id: string }>(
      `INSERT INTO catalog_tickets (requested_name, reason, status, requested_by)
       VALUES ($1::text, $2::text, 'open', $3::uuid)
       RETURNING id`,
      [body.requestedName, body.reason, ctx.user.id]
    );
    return reply.status(201).send({ id: res.rows[0].id });
  });

  app.post('/api/catalog-tickets/:id/resolve', async (request) => {
    const ctx = requireAdmin(request.auth);
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    const body = z.object({
      decision: z.enum(['resolved', 'declined']),
      resolutionNote: z.string().trim().max(500).optional(),
      serviceId: z.string().uuid().optional(),
    }).parse(request.body);

    const cur = await pool.query<{ requested_by: string; requested_name: string }>(
      `SELECT requested_by, requested_name FROM catalog_tickets WHERE id = $1::uuid`,
      [id]
    );
    if (cur.rows.length === 0) throw notFoundError();

    await pool.query(
      `UPDATE catalog_tickets
       SET status = $2::text, resolved_by = $3::uuid, resolved_service_id = $4::uuid, resolution_note = $5::text, updated_at = now(), version = version + 1
       WHERE id = $1::uuid`,
      [id, body.decision, ctx.user.id, body.serviceId ?? null, body.resolutionNote ?? null]
    );

    await createNotification(pool, {
      staffId: cur.rows[0].requested_by,
      actorId: ctx.user.id,
      kind: 'catalog_ticket',
      text: `Service request "${cur.rows[0].requested_name}" was ${body.decision}.`,
      recordType: 'service',
      recordId: body.serviceId ?? id,
    });

    return { ok: true };
  });

  // =========================================================================
  // 2. Proposals & Agreement Signing (Section 10.3–10.6, 13.7, Rule 2.15/2.16)
  // =========================================================================
  app.get('/api/proposals', async (request) => {
    const ctx = requireAuth(request.auth);
    assertProposalViewer(ctx);
    const hideAmounts = isLead(ctx);

    const scope = ctx.user.role === 'administrator'
      ? { sql: 'TRUE', params: [] as unknown[] }
      : ctx.user.role === 'finance'
        ? { sql: 'c.activated_at IS NOT NULL', params: [] as unknown[] }
        : buildClientScopeSql(ctx, 1, 'c');

    const res = await pool.query<Record<string, unknown>>(
      `SELECT p.*, c.display_name AS client_name, c.public_id AS client_public_id
       FROM proposals p
       JOIN clients c ON c.id = p.client_id
       WHERE c.deleted_at IS NULL AND ${scope.sql}
       ORDER BY p.created_at DESC`,
      scope.params
    );

    const items: ProposalSummaryDTO[] = [];
    for (const r of res.rows) {
      const pid = String(r.id);
      const pkgRes = await pool.query<{ name: string; selected: boolean }>(
        `SELECT name, selected FROM proposal_packages WHERE proposal_id = $1::uuid`,
        [pid]
      );
      const svcRes = await pool.query<{ name: string }>(
        `SELECT DISTINCT s.name FROM proposal_items pi JOIN services s ON s.id = pi.service_id WHERE pi.proposal_id = $1::uuid AND pi.selected = true`,
        [pid]
      );
      const selectedPkg = pkgRes.rows.find((p) => p.selected)?.name ?? null;
      const item: ProposalSummaryDTO = {
        id: pid,
        clientId: String(r.client_id),
        clientName: String(r.client_name),
        clientPublicId: String(r.client_public_id),
        title: String(r.title),
        status: r.status as ProposalStatus,
        startDate: String(r.start_date).slice(0, 10),
        signerName: r.signer_name ? String(r.signer_name) : null,
        signerEmail: r.signer_email ? String(r.signer_email) : null,
        sentAt: r.sent_at ? new Date(String(r.sent_at)).toISOString() : null,
        expiresAt: r.expires_at ? new Date(String(r.expires_at)).toISOString() : null,
        signedAt: r.signed_at ? new Date(String(r.signed_at)).toISOString() : null,
        selectedPackageName: selectedPkg,
        serviceNames: svcRes.rows.map((s) => String(s.name)),
        version: Number(r.version),
      };
      if (!hideAmounts) {
        item.subtotalCents = Number(r.subtotal_cents ?? 0);
        item.discountPercentBp = Number(r.discount_percent_bp ?? 0);
        item.discountCents = Number(r.discount_cents ?? 0);
        item.taxCents = Number(r.tax_cents ?? 0);
        item.totalCents = Number(r.total_cents ?? 0);
      }
      items.push(item);
    }

    return { items };
  });

  app.get('/api/proposals/:id', async (request) => {
    const ctx = requireAuth(request.auth);
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    return loadProposalDetail(pool, ctx, id);
  });

  app.post('/api/proposals', async (request, reply) => {
    const ctx = requireAuth(request.auth);
    assertBillingRole(ctx);
    const body = z.object({
      clientId: z.string().uuid(),
      title: z.string().trim().min(2).max(160),
      startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      signerName: z.string().trim().max(120).nullable().optional(),
      signerEmail: z.string().trim().email().nullable().optional(),
      introMessage: z.string().trim().max(2000).nullable().optional(),
      allowedPaymentMethods: z.array(PAY_METHOD_ENUM).min(1).default(['check', 'wire']),
      engagementTerms: z.string().trim().max(10000).default('Standard accounting engagement terms (simulated).'),
      discountPercentBp: z.number().int().min(0).max(10000).default(0),
      extraDiscountBp: z.number().int().min(0).max(10000).default(0),
      taxCents: z.number().int().min(0).default(0),
      packages: z.array(z.object({
        name: z.string().trim().min(1).max(80),
        recommended: z.boolean().default(false),
        selected: z.boolean().default(false),
        services: z.array(z.object({
          serviceId: z.string().uuid(),
          billingFrequency: FREQ_ENUM,
          priceCents: z.number().int().min(0),
        })),
      })).max(3).default([]),
      addons: z.array(z.object({
        serviceId: z.string().uuid(),
        billingFrequency: FREQ_ENUM,
        priceCents: z.number().int().min(0),
        selected: z.boolean().default(false),
      })).default([]),
    }).parse(request.body);

    // Rule 10.4: A service cannot be in both a package and an add-on
    const pkgServiceIds = new Set(body.packages.flatMap((p) => p.services.map((s) => s.serviceId)));
    for (const a of body.addons) {
      if (pkgServiceIds.has(a.serviceId)) {
        throw validationError('A service cannot appear in both a package and an add-on.');
      }
    }

    const totalDiscountBp = Math.min(10000, body.discountPercentBp + body.extraDiscountBp);
    const selectedPkg = body.packages.find((p) => p.selected) ?? body.packages[0];
    const subtotalCents =
      (selectedPkg ? selectedPkg.services.reduce((s, i) => s + i.priceCents, 0) : 0) +
      body.addons.filter((a) => a.selected).reduce((s, i) => s + i.priceCents, 0);
    const discountCents = Math.round((subtotalCents * totalDiscountBp) / 10000);
    const totalCents = Math.max(0, subtotalCents - discountCents + body.taxCents);

    const createdId = await withTransaction(async (client) => {
      const scope = buildBillingClientScopeSql(ctx, 2, 'c');
      const cRes = await client.query<{ id: string }>(
        `SELECT c.id FROM clients c WHERE c.id = $1::uuid AND c.deleted_at IS NULL AND ${scope.sql}`,
        [body.clientId, ...scope.params]
      );
      if (cRes.rows.length === 0) throw notFoundError();

      const pRes = await client.query<{ id: string }>(
        `INSERT INTO proposals (
           client_id, title, status, start_date, signer_name, signer_email, intro_message,
           allowed_payment_methods, engagement_terms,
           subtotal_cents, discount_percent_bp, extra_discount_bp, discount_cents, tax_cents, total_cents,
           created_by, updated_by
         ) VALUES (
           $1::uuid, $2::text, 'draft', $3::date, $4::text, $5::text, $6::text,
           $7::text[], $8::text,
           $9::int, $10::int, $11::int, $12::int, $13::int, $14::int,
           $15::uuid, $15::uuid
         ) RETURNING id`,
        [
          body.clientId,
          body.title,
          body.startDate,
          body.signerName ?? null,
          body.signerEmail ?? null,
          body.introMessage ?? null,
          body.allowedPaymentMethods,
          body.engagementTerms,
          subtotalCents,
          totalDiscountBp,
          body.extraDiscountBp,
          discountCents,
          body.taxCents,
          totalCents,
          ctx.user.id,
        ]
      );
      const pid = pRes.rows[0].id;

      for (let i = 0; i < body.packages.length; i++) {
        const pkg = body.packages[i];
        const isSel = selectedPkg === pkg;
        const pkgIns = await client.query<{ id: string }>(
          `INSERT INTO proposal_packages (proposal_id, name, recommended, selected, sort_order)
           VALUES ($1::uuid, $2::text, $3::bool, $4::bool, $5::int) RETURNING id`,
          [pid, pkg.name, pkg.recommended, isSel, i]
        );
        for (const s of pkg.services) {
          await client.query(
            `INSERT INTO proposal_items (proposal_id, package_id, service_id, billing_frequency, price_cents, is_addon, selected)
             VALUES ($1::uuid, $2::uuid, $3::uuid, $4::text, $5::int, false, $6::bool)`,
            [pid, pkgIns.rows[0].id, s.serviceId, s.billingFrequency, s.priceCents, isSel]
          );
        }
      }

      for (const a of body.addons) {
        await client.query(
          `INSERT INTO proposal_items (proposal_id, package_id, service_id, billing_frequency, price_cents, is_addon, selected)
           VALUES ($1::uuid, NULL, $2::uuid, $3::text, $4::int, true, $5::bool)`,
          [pid, a.serviceId, a.billingFrequency, a.priceCents, a.selected]
        );
      }

      return pid;
    });

    return reply.status(201).send(await loadProposalDetail(pool, ctx, createdId));
  });

  // Send proposal (Rule 2.16: <= 10.00% applies directly; > 10.00% including stacked requires second approver!)
  app.post('/api/proposals/:id/send', async (request) => {
    const ctx = requireAuth(request.auth);
    assertBillingRole(ctx);
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);

    const out = await withTransaction(async (client) => {
      const curRes = await client.query<Record<string, unknown>>(
        `SELECT p.*, c.display_name AS client_name, c.partner_id
         FROM proposals p JOIN clients c ON c.id = p.client_id
         WHERE p.id = $1::uuid FOR UPDATE OF p`,
        [id]
      );
      if (curRes.rows.length === 0) throw notFoundError();
      const p = curRes.rows[0];
      if (!['draft', 'ready_to_send', 'waiting_approval'].includes(String(p.status))) {
        throw validationError('Only Draft or Ready-to-send proposals can be sent.');
      }

      const discountBp = Number(p.discount_percent_bp ?? 0);
      if (discountBp > 1000 && String(p.status) !== 'ready_to_send') {
        // Needs second approver in approvals queue
        await client.query(
          `UPDATE proposals SET status = 'waiting_approval', updated_at = now(), updated_by = $2::uuid, version = version + 1 WHERE id = $1::uuid`,
          [id, ctx.user.id]
        );
        const existingAp = await client.query(
          `SELECT 1 FROM approvals WHERE kind = 'proposal_discount' AND record_id = $1::text AND status = 'pending'`,
          [id]
        );
        if (existingAp.rows.length === 0) {
          await client.query(
            `INSERT INTO approvals (kind, record_type, record_id, client_id, requested_by, reason, status, meta, created_by, updated_by)
             VALUES ('proposal_discount', 'proposal', $1::text, $2::uuid, $3::uuid, $4::text, 'pending', $5::jsonb, $3::uuid, $3::uuid)`,
            [
              id,
              p.client_id,
              ctx.user.id,
              `Proposal discount ${(discountBp / 100).toFixed(2)}% exceeds 10%.`,
              JSON.stringify({ discountPercentBp: discountBp, amountCents: Number(p.discount_cents ?? 0) }),
            ]
          );
        }
        return { status: 'waiting_approval', signingPath: null };
      }

      // Generate 72-hour single-use signing token
      const rawToken = crypto.randomBytes(24).toString('hex');
      const tokenHash = hashSigningToken(rawToken);
      const expiresAt = new Date(Date.now() + 72 * 60 * 60 * 1000).toISOString();

      await client.query(
        `UPDATE proposals
         SET status = 'sent',
             signing_token_hash = $2::text,
             signing_token_preview = $3::text,
             sent_at = now(),
             expires_at = $4::timestamptz,
             updated_at = now(),
             updated_by = $5::uuid,
             version = version + 1
         WHERE id = $1::uuid`,
        [id, tokenHash, rawToken, expiresAt, ctx.user.id]
      );

      await writeActivity(client, {
        clientId: String(p.client_id),
        actorId: ctx.user.id,
        kind: 'agreement',
        summary: `Simulated signing invitation sent for "${p.title}" (expires in 72 hours, not sent externally).`,
        recordType: 'proposal',
        recordId: id,
      });

      return { status: 'sent', signingPath: `/sign/${rawToken}` };
    });

    return out;
  });

  app.post('/api/proposals/:id/withdraw', async (request) => {
    const ctx = requireAuth(request.auth);
    assertBillingRole(ctx);
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    await pool.query(
      `UPDATE proposals
       SET status = 'withdrawn', withdrawn_at = now(), signing_token_hash = NULL, signing_token_preview = NULL,
           updated_at = now(), updated_by = $2::uuid, version = version + 1
       WHERE id = $1::uuid AND status IN ('sent', 'waiting_approval', 'ready_to_send', 'draft')`,
      [id, ctx.user.id]
    );
    return { ok: true };
  });

  // Public single-use agreement signing endpoints (Section 13.7 — NO auth required!)
  app.get('/api/sign/:token', async (request) => {
    const { token } = z.object({ token: z.string().min(10).max(128) }).parse(request.params);
    const hash = hashSigningToken(token);

    const res = await pool.query<Record<string, unknown>>(
      `SELECT p.*, c.display_name AS client_name
       FROM proposals p
       JOIN clients c ON c.id = p.client_id
       WHERE p.signing_token_hash = $1::text`,
      [hash]
    );
    if (res.rows.length === 0) {
      throw notFoundError('This link is no longer active. Please contact your accountant.');
    }
    const p = res.rows[0];
    if (
      p.status !== 'sent' ||
      p.withdrawn_at ||
      p.signed_at ||
      (p.expires_at && new Date(String(p.expires_at)).getTime() < Date.now())
    ) {
      throw forbiddenError('This link is no longer active. Please contact your accountant.');
    }

    const firmRes = await pool.query<{ value: { name?: string } }>(`SELECT value FROM settings WHERE key = 'firm_profile'`);
    const firmName = firmRes.rows[0]?.value?.name ?? 'MUSE MBT Accounting LLP';

    const itemsRes = await pool.query<{ name: string; billing_frequency: string; price_cents: number }>(
      `SELECT s.name, pi.billing_frequency, pi.price_cents
       FROM proposal_items pi JOIN services s ON s.id = pi.service_id
       WHERE pi.proposal_id = $1::uuid AND pi.selected = true`,
      [p.id]
    );

    return {
      firmName,
      clientName: String(p.client_name),
      title: String(p.title),
      startDate: String(p.start_date).slice(0, 10),
      expiresAt: p.expires_at ? new Date(String(p.expires_at)).toISOString() : null,
      engagementTerms: String(p.engagement_terms),
      subtotalCents: Number(p.subtotal_cents),
      discountCents: Number(p.discount_cents),
      taxCents: Number(p.tax_cents),
      totalCents: Number(p.total_cents),
      services: itemsRes.rows.map((i) => ({
        name: String(i.name),
        billingFrequency: String(i.billing_frequency),
        priceCents: Number(i.price_cents),
      })),
      notice: 'Simulated signing. Not legally binding.',
    };
  });

  app.post('/api/sign/:token', async (request) => {
    const { token } = z.object({ token: z.string().min(10).max(128) }).parse(request.params);
    const body = z.object({
      agreed: z.literal(true, { errorMap: () => ({ message: 'Tick "I have read and agree" to continue.' }) }),
      signerName: z.string().trim().min(2, 'Type your full name to sign.').max(120),
    }).parse(request.body);

    const hash = hashSigningToken(token);
    return withTransaction(async (client) => {
      const res = await client.query<Record<string, unknown>>(
        `SELECT * FROM proposals WHERE signing_token_hash = $1::text FOR UPDATE`,
        [hash]
      );
      if (res.rows.length === 0) {
        throw notFoundError('This link is no longer active. Please contact your accountant.');
      }
      const p = res.rows[0];
      if (
        p.status !== 'sent' ||
        p.withdrawn_at ||
        p.signed_at ||
        (p.expires_at && new Date(String(p.expires_at)).getTime() < Date.now())
      ) {
        throw forbiddenError('This link is no longer active. Please contact your accountant.');
      }

      const fingerprint = crypto
        .createHash('sha256')
        .update(`${p.id}:${p.version}:${p.total_cents}:${p.engagement_terms}`)
        .digest('hex');

      // Single-use: invalidate token hash immediately after signing
      await client.query(`UPDATE proposals SET signing_token_hash = NULL WHERE id = $1::uuid`, [p.id]);

      const applied = await applySignedProposal(client, String(p.id), {
        signerName: body.signerName,
        fingerprint,
      });

      return { ok: true, ...applied, notice: 'Simulated signing. Not legally binding.' };
    });
  });

  // =========================================================================
  // 3. Ready to Bill & Shared Check (Section 10.2 & 10.8)
  // =========================================================================
  app.post('/api/billing/check', async (request) => {
    const ctx = requireAuth(request.auth);
    assertBillingRole(ctx);
    const body = z.object({
      clientId: z.string().uuid(),
      serviceId: z.string().uuid().nullable().optional(),
      serviceName: z.string().trim().default(''),
      periodLabel: z.string().trim().min(1),
      isExtraCharge: z.boolean().optional(),
    }).parse(request.body);
    return checkWorkBillingEligibility(pool, {
      clientId: body.clientId,
      serviceId: body.serviceId ?? null,
      serviceName: body.serviceName,
      periodLabel: body.periodLabel,
      sourceType: 'manual',
      isExtraCharge: body.isExtraCharge,
    });
  });

  app.get('/api/billing/ready', async (request) => {
    const ctx = requireAuth(request.auth);
    const scope = buildBillingClientScopeSql(ctx, 1, 'c');

    const projRes = await pool.query<Record<string, unknown>>(
      `SELECT p.id, p.name, p.client_id, p.service_name, p.period_label, p.status, p.completed_at, p.client_due_on,
              c.display_name AS client_name, c.public_id AS client_public_id,
              s.id AS service_id
       FROM projects p
       JOIN clients c ON c.id = p.client_id
       LEFT JOIN services s ON LOWER(s.name) = LOWER(p.service_name)
       WHERE p.deleted_at IS NULL AND c.deleted_at IS NULL AND p.status = 'completed' AND ${scope.sql}
       ORDER BY p.completed_at DESC NULLS LAST`,
      scope.params
    );

    const items: ReadyToBillItemDTO[] = [];
    for (const r of projRes.rows) {
      const period = String(r.period_label || (r.client_due_on ? String(r.client_due_on).slice(0, 7) : 'One-time'));
      const check = await checkWorkBillingEligibility(pool, {
        clientId: String(r.client_id),
        serviceId: r.service_id ? String(r.service_id) : null,
        serviceName: String(r.service_name ?? ''),
        periodLabel: period,
        sourceType: 'project',
        sourceStatus: String(r.status),
      });
      if (check.result === 'already_billed') continue;
      items.push({
        sourceType: 'project',
        sourceId: String(r.id),
        clientId: String(r.client_id),
        clientName: String(r.client_name),
        clientPublicId: String(r.client_public_id),
        title: String(r.name),
        serviceId: r.service_id ? String(r.service_id) : null,
        serviceName: String(r.service_name ?? 'Uncataloged'),
        periodLabel: period,
        finishedAt: r.completed_at ? new Date(String(r.completed_at)).toISOString() : new Date().toISOString(),
        result: check.result,
        priceCents: check.priceCents,
        reason: check.reason,
        existingInvoiceId: check.existingInvoiceId,
        existingInvoiceNumber: check.existingInvoiceNumber,
      });
    }

    // Payroll runs that are released + verified (Rule 2.17)
    const payRes = await pool.query<Record<string, unknown>>(
      `SELECT pr.id, pr.client_id, pr.pay_date, pr.status, pr.verified_at, pr.released_at,
              c.display_name AS client_name, c.public_id AS client_public_id,
              s.id AS service_id, s.name AS service_name
       FROM payroll_runs pr
       JOIN clients c ON c.id = pr.client_id
       LEFT JOIN services s ON LOWER(s.name) = 'payroll services'
       WHERE c.deleted_at IS NULL AND pr.status = 'released' AND pr.verified_at IS NOT NULL AND ${scope.sql}
       ORDER BY pr.pay_date DESC`,
      scope.params
    );
    for (const r of payRes.rows) {
      const period = `PR-${String(r.pay_date).slice(0, 10)}`;
      const check = await checkWorkBillingEligibility(pool, {
        clientId: String(r.client_id),
        serviceId: r.service_id ? String(r.service_id) : null,
        serviceName: String(r.service_name ?? 'Payroll Services'),
        periodLabel: period,
        sourceType: 'payroll_run',
        sourceStatus: String(r.status),
        payrollVerifiedAt: r.verified_at ? String(r.verified_at) : null,
      });
      if (check.result === 'already_billed') continue;
      items.push({
        sourceType: 'payroll_run',
        sourceId: String(r.id),
        clientId: String(r.client_id),
        clientName: String(r.client_name),
        clientPublicId: String(r.client_public_id),
        title: `Payroll run (${String(r.pay_date).slice(0, 10)})`,
        serviceId: r.service_id ? String(r.service_id) : null,
        serviceName: String(r.service_name ?? 'Payroll Services'),
        periodLabel: period,
        finishedAt: r.released_at ? new Date(String(r.released_at)).toISOString() : new Date().toISOString(),
        result: check.result,
        priceCents: check.priceCents,
        reason: check.reason,
        existingInvoiceId: check.existingInvoiceId,
        existingInvoiceNumber: check.existingInvoiceNumber,
      });
    }

    return { items };
  });

  app.post('/api/billing/ready/create-invoices', async (request, reply) => {
    const ctx = requireAuth(request.auth);
    assertBillingRole(ctx);
    const body = z.object({
      items: z.array(z.object({
        sourceType: z.enum(['project', 'payroll_run']),
        sourceId: z.string().uuid(),
      })).min(1),
    }).parse(request.body);

    const createdInvoices = await withTransaction(async (client) => {
      const grouped = new Map<string, Array<{
        sourceType: 'project' | 'payroll_run';
        sourceId: string;
        serviceId: string;
        serviceName: string;
        periodLabel: string;
        title: string;
        priceCents: number;
      }>>();

      for (const item of body.items) {
        if (item.sourceType === 'project') {
          const pRes = await client.query<Record<string, unknown>>(
            `SELECT p.id, p.name, p.client_id, p.service_name, p.period_label, p.status, p.client_due_on, s.id AS service_id
             FROM projects p LEFT JOIN services s ON LOWER(s.name) = LOWER(p.service_name)
             WHERE p.id = $1::uuid AND p.deleted_at IS NULL FOR UPDATE OF p`,
            [item.sourceId]
          );
          if (pRes.rows.length === 0) throw notFoundError();
          const r = pRes.rows[0];
          const period = String(r.period_label || (r.client_due_on ? String(r.client_due_on).slice(0, 7) : 'One-time'));
          const check = await checkWorkBillingEligibility(client, {
            clientId: String(r.client_id),
            serviceId: r.service_id ? String(r.service_id) : null,
            serviceName: String(r.service_name ?? ''),
            periodLabel: period,
            sourceType: 'project',
            sourceStatus: String(r.status),
          });
          if (check.result !== 'ready_to_bill' || !check.priceCents || !r.service_id) {
            throw validationError(check.reason);
          }
          const cid = String(r.client_id);
          const list = grouped.get(cid) ?? [];
          list.push({
            sourceType: 'project',
            sourceId: String(r.id),
            serviceId: String(r.service_id),
            serviceName: String(r.service_name),
            periodLabel: period,
            title: String(r.name),
            priceCents: check.priceCents,
          });
          grouped.set(cid, list);
        } else {
          const prRes = await client.query<Record<string, unknown>>(
            `SELECT pr.id, pr.client_id, pr.pay_date, pr.status, pr.verified_at, s.id AS service_id, s.name AS service_name
             FROM payroll_runs pr LEFT JOIN services s ON LOWER(s.name) = 'payroll services'
             WHERE pr.id = $1::uuid FOR UPDATE OF pr`,
            [item.sourceId]
          );
          if (prRes.rows.length === 0) throw notFoundError();
          const r = prRes.rows[0];
          const period = `PR-${String(r.pay_date).slice(0, 10)}`;
          const check = await checkWorkBillingEligibility(client, {
            clientId: String(r.client_id),
            serviceId: r.service_id ? String(r.service_id) : null,
            serviceName: String(r.service_name ?? 'Payroll Services'),
            periodLabel: period,
            sourceType: 'payroll_run',
            sourceStatus: String(r.status),
            payrollVerifiedAt: r.verified_at ? String(r.verified_at) : null,
          });
          if (check.result !== 'ready_to_bill' || !check.priceCents || !r.service_id) {
            throw validationError(check.reason);
          }
          const cid = String(r.client_id);
          const list = grouped.get(cid) ?? [];
          list.push({
            sourceType: 'payroll_run',
            sourceId: String(r.id),
            serviceId: String(r.service_id),
            serviceName: String(r.service_name ?? 'Payroll Services'),
            periodLabel: period,
            title: `Payroll run (${String(r.pay_date).slice(0, 10)})`,
            priceCents: check.priceCents,
          });
          grouped.set(cid, list);
        }
      }

      const today = todayInFirmTz();
      const due = addDaysIso(today, 15);
      const created: Array<{ id: string; invoiceNumber: string }> = [];

      for (const [cid, lines] of grouped.entries()) {
        const invNum = await generateNextInvoiceNumber(client);
        const subtotal = lines.reduce((s, l) => s + l.priceCents, 0);
        const invRes = await client.query<{ id: string }>(
          `INSERT INTO invoices (
             invoice_number, client_id, issue_date, due_date, status,
             subtotal_cents, discount_percent_bp, discount_cents, tax_cents, total_cents,
             created_by, updated_by
           ) VALUES ($1::text, $2::uuid, $3::date, $4::date, 'draft', $5::int, 0, 0, 0, $5::int, $6::uuid, $6::uuid)
           RETURNING id`,
          [invNum, cid, today, due, subtotal, ctx.user.id]
        );
        const invId = invRes.rows[0].id;

        for (let i = 0; i < lines.length; i++) {
          const l = lines[i];
          await client.query(
            `INSERT INTO invoice_lines (
               invoice_id, service_id, service_name, description, period_label,
               quantity, unit_price_cents, discount_cents, line_total_cents, tax_cents,
               project_id, payroll_run_id, sort_order
             ) VALUES ($1::uuid, $2::uuid, $3::text, $4::text, $5::text, 1, $6::int, 0, $6::int, 0, $7::uuid, $8::uuid, $9::int)`,
            [
              invId,
              l.serviceId,
              l.serviceName,
              l.title,
              l.periodLabel,
              l.priceCents,
              l.sourceType === 'project' ? l.sourceId : null,
              l.sourceType === 'payroll_run' ? l.sourceId : null,
              i,
            ]
          );
          await client.query(
            `INSERT INTO billed_work_locks (client_id, service_id, period_label, invoice_id, project_id, payroll_run_id)
             VALUES ($1::uuid, $2::uuid, $3::text, $4::uuid, $5::uuid, $6::uuid)`,
            [
              cid,
              l.serviceId,
              l.periodLabel,
              invId,
              l.sourceType === 'project' ? l.sourceId : null,
              l.sourceType === 'payroll_run' ? l.sourceId : null,
            ]
          );
        }

        created.push({ id: invId, invoiceNumber: invNum });
      }

      return created;
    });

    return reply.status(201).send({ invoices: createdInvoices });
  });

  // =========================================================================
  // 4. Invoices (Section 10.7, Rule 2.16, 2.19, 2.21)
  // =========================================================================
  app.get('/api/invoices', async (request) => {
    const ctx = requireAuth(request.auth);
    const q = z.object({
      clientId: z.string().uuid().optional(),
      status: z.string().optional(),
      search: z.string().trim().max(120).optional(),
    }).parse(request.query);

    const scope = buildBillingClientScopeSql(ctx, 1, 'c');
    const params: unknown[] = [...scope.params];
    const where: string[] = ['c.deleted_at IS NULL', scope.sql];

    if (q.clientId) {
      params.push(q.clientId);
      where.push(`i.client_id = $${params.length}::uuid`);
    }
    if (q.status) {
      params.push(q.status);
      where.push(`i.status = $${params.length}::text`);
    }
    if (q.search) {
      params.push(`%${q.search}%`);
      const p = `$${params.length}::text`;
      where.push(`(i.invoice_number ILIKE ${p} OR c.display_name ILIKE ${p} OR c.public_id ILIKE ${p})`);
    }

    const res = await pool.query<Record<string, unknown>>(
      `SELECT i.*, c.display_name AS client_name, c.public_id AS client_public_id
       FROM invoices i
       JOIN clients c ON c.id = i.client_id
       WHERE ${where.join(' AND ')}
       ORDER BY i.issue_date DESC, i.invoice_number DESC`,
      params
    );

    const items: InvoiceSummaryDTO[] = res.rows.map((r) => {
      const total = Number(r.total_cents);
      const paid = Number(r.paid_cents);
      const credit = Number(r.credit_cents);
      return {
        id: String(r.id),
        invoiceNumber: String(r.invoice_number),
        clientId: String(r.client_id),
        clientName: String(r.client_name),
        clientPublicId: String(r.client_public_id),
        issueDate: String(r.issue_date).slice(0, 10),
        dueDate: String(r.due_date).slice(0, 10),
        status: r.status as InvoiceStatus,
        subtotalCents: Number(r.subtotal_cents),
        discountCents: Number(r.discount_cents),
        taxCents: Number(r.tax_cents),
        totalCents: total,
        paidCents: paid,
        creditCents: credit,
        balanceCents: r.status === 'void' ? 0 : Math.max(0, total - paid - credit),
        sentAt: r.sent_at ? new Date(String(r.sent_at)).toISOString() : null,
        voidReason: r.void_reason ? String(r.void_reason) : null,
        version: Number(r.version),
      };
    });

    return { items };
  });

  app.get('/api/invoices/:id', async (request) => {
    const ctx = requireAuth(request.auth);
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    return loadInvoiceDetail(pool, ctx, id);
  });

  app.post('/api/invoices', async (request, reply) => {
    const ctx = requireAuth(request.auth);
    assertBillingRole(ctx);
    const body = z.object({
      clientId: z.string().uuid(),
      issueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      discountPercentBp: z.number().int().min(0).max(10000).default(0),
      taxCents: z.number().int().min(0).default(0),
      notes: z.string().trim().max(2000).nullable().optional(),
      lines: z.array(z.object({
        serviceId: z.string().uuid().nullable().optional(),
        serviceName: z.string().trim().min(1).max(120),
        description: z.string().trim().min(1).max(300),
        periodLabel: z.string().trim().max(60).nullable().optional(),
        quantity: z.number().int().min(1).default(1),
        unitPriceCents: z.number().int().min(0),
      })).min(1),
    }).parse(request.body);

    const today = todayInFirmTz();
    const issueDate = body.issueDate ?? today;
    const dueDate = body.dueDate ?? addDaysIso(issueDate, 15);

    const invId = await withTransaction(async (client) => {
      const scope = buildBillingClientScopeSql(ctx, 2, 'c');
      const cRes = await client.query<{ id: string }>(
        `SELECT c.id FROM clients c WHERE c.id = $1::uuid AND c.deleted_at IS NULL AND ${scope.sql}`,
        [body.clientId, ...scope.params]
      );
      if (cRes.rows.length === 0) throw notFoundError();

      // Run shared check on any line specifying serviceId + periodLabel
      for (const l of body.lines) {
        if (l.serviceId && l.periodLabel) {
          const check = await checkWorkBillingEligibility(client, {
            clientId: body.clientId,
            serviceId: l.serviceId,
            serviceName: l.serviceName,
            periodLabel: l.periodLabel,
            sourceType: 'manual',
          });
          if (check.result === 'already_billed') {
            throw validationError(check.reason);
          }
        }
      }

      const subtotalCents = body.lines.reduce((s, l) => s + l.quantity * l.unitPriceCents, 0);
      const discountCents = Math.round((subtotalCents * body.discountPercentBp) / 10000);
      const totalCents = Math.max(0, subtotalCents - discountCents + body.taxCents);
      const status: InvoiceStatus = body.discountPercentBp > 1000 ? 'held_approval' : 'draft';
      const invNum = await generateNextInvoiceNumber(client);

      const ins = await client.query<{ id: string }>(
        `INSERT INTO invoices (
           invoice_number, client_id, issue_date, due_date, status,
           subtotal_cents, discount_percent_bp, discount_cents, tax_cents, total_cents,
           notes, created_by, updated_by
         ) VALUES ($1::text, $2::uuid, $3::date, $4::date, $5::text, $6::int, $7::int, $8::int, $9::int, $10::int, $11::text, $12::uuid, $12::uuid)
         RETURNING id`,
        [invNum, body.clientId, issueDate, dueDate, status, subtotalCents, body.discountPercentBp, discountCents, body.taxCents, totalCents, body.notes ?? null, ctx.user.id]
      );
      const id = ins.rows[0].id;

      for (let i = 0; i < body.lines.length; i++) {
        const l = body.lines[i];
        const lineSub = l.quantity * l.unitPriceCents;
        await client.query(
          `INSERT INTO invoice_lines (
             invoice_id, service_id, service_name, description, period_label,
             quantity, unit_price_cents, discount_cents, line_total_cents, tax_cents, sort_order
           ) VALUES ($1::uuid, $2::uuid, $3::text, $4::text, $5::text, $6::int, $7::int, 0, $8::int, 0, $9::int)`,
          [id, l.serviceId ?? null, l.serviceName, l.description, l.periodLabel ?? null, l.quantity, l.unitPriceCents, lineSub, i]
        );
        if (l.serviceId && l.periodLabel) {
          await client.query(
            `INSERT INTO billed_work_locks (client_id, service_id, period_label, invoice_id)
             VALUES ($1::uuid, $2::uuid, $3::text, $4::uuid)`,
            [body.clientId, l.serviceId, l.periodLabel, id]
          );
        }
      }

      if (status === 'held_approval') {
        await client.query(
          `INSERT INTO approvals (kind, record_type, record_id, client_id, requested_by, reason, status, meta, created_by, updated_by)
           VALUES ('invoice_discount', 'invoice', $1::uuid, $2::uuid, $3::uuid, $4::text, 'pending', $5::jsonb, $3::uuid, $3::uuid)`,
          [
            id,
            body.clientId,
            ctx.user.id,
            `Invoice ${invNum} discount ${(body.discountPercentBp / 100).toFixed(2)}% exceeds 10%.`,
            JSON.stringify({ invoiceNumber: invNum, discountPercentBp: body.discountPercentBp, amountCents: discountCents }),
          ]
        );
      }

      return id;
    });

    return reply.status(201).send(await loadInvoiceDetail(pool, ctx, invId));
  });

  app.post('/api/invoices/:id/send', async (request) => {
    const ctx = requireAuth(request.auth);
    assertBillingRole(ctx);
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);

    const inv = await loadInvoiceDetail(pool, ctx, id);
    if (inv.status === 'held_approval') {
      throw validationError('This invoice is held for discount approval and cannot be sent yet.');
    }
    if (inv.status !== 'draft') {
      throw validationError('Only Draft invoices can be sent.');
    }

    await pool.query(
      `UPDATE invoices SET status = 'sent', sent_at = now(), updated_at = now(), updated_by = $2::uuid, version = version + 1 WHERE id = $1::uuid`,
      [id, ctx.user.id]
    );
    await writeActivity(pool, {
      clientId: inv.clientId,
      actorId: ctx.user.id,
      kind: 'billing',
      summary: `Invoice ${inv.invoiceNumber} sent (simulated, not sent externally).`,
      recordType: 'invoice',
      recordId: id,
      hasAmount: true,
    });
    return loadInvoiceDetail(pool, ctx, id);
  });

  // Rule 2.16: Voiding an invoice requires a second approver!
  app.post('/api/invoices/:id/void', async (request) => {
    const ctx = requireAuth(request.auth);
    assertBillingRole(ctx);
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    const body = z.object({ reason: z.string().trim().min(3, 'Enter a reason to void this invoice.').max(500) }).parse(request.body);

    const inv = await loadInvoiceDetail(pool, ctx, id);
    if (inv.status === 'void') throw validationError('Invoice is already void.');
    if (inv.paidCents > 0) throw validationError('Void the payment(s) first before voiding this invoice.');

    await pool.query(
      `INSERT INTO approvals (kind, record_type, record_id, client_id, requested_by, reason, status, meta, created_by, updated_by)
       VALUES ('invoice_void', 'invoice', $1::uuid, $2::uuid, $3::uuid, $4::text, 'pending', $5::jsonb, $3::uuid, $3::uuid)`,
      [id, inv.clientId, ctx.user.id, body.reason, JSON.stringify({ invoiceNumber: inv.invoiceNumber, amountCents: inv.totalCents })]
    );

    return { ok: true, pendingApproval: true };
  });

  // =========================================================================
  // 5. Recurring Billing (Section 10.9)
  // =========================================================================
  app.get('/api/recurring-billing', async (request) => {
    const ctx = requireAuth(request.auth);
    const scope = buildBillingClientScopeSql(ctx, 1, 'c');
    const res = await pool.query<Record<string, unknown>>(
      `SELECT r.*, c.display_name AS client_name, c.public_id AS client_public_id,
              s.name AS service_name, i.invoice_number AS last_invoice_number
       FROM recurring_billing_schedules r
       JOIN clients c ON c.id = r.client_id
       JOIN services s ON s.id = r.service_id
       LEFT JOIN invoices i ON i.id = r.last_invoice_id
       WHERE c.deleted_at IS NULL AND ${scope.sql}
       ORDER BY r.status = 'active' DESC, r.next_bill_date ASC`,
      scope.params
    );
    const items: RecurringBillingDTO[] = res.rows.map((r) => ({
      id: String(r.id),
      clientId: String(r.client_id),
      clientName: String(r.client_name),
      clientPublicId: String(r.client_public_id),
      serviceId: String(r.service_id),
      serviceName: String(r.service_name),
      frequency: r.frequency as BillingFrequency,
      amountCents: Number(r.amount_cents),
      discountPercentBp: Number(r.discount_percent_bp ?? 0),
      nextBillDate: String(r.next_bill_date).slice(0, 10),
      sendMode: r.send_mode as 'send_automatically' | 'keep_as_draft',
      status: r.status as 'active' | 'paused' | 'ended',
      lastInvoiceId: r.last_invoice_id ? String(r.last_invoice_id) : null,
      lastInvoiceNumber: r.last_invoice_number ? String(r.last_invoice_number) : null,
      version: Number(r.version),
    }));
    return { items };
  });

  app.patch('/api/recurring-billing/:id', async (request) => {
    const ctx = requireAuth(request.auth);
    assertBillingRole(ctx);
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    const body = z.object({
      action: z.enum(['pause', 'resume', 'skip', 'end', 'update']),
      reason: z.string().trim().min(3, 'Enter a reason for this recurring billing change.').max(500),
      amountCents: z.number().int().min(0).optional(),
      sendMode: z.enum(['send_automatically', 'keep_as_draft']).optional(),
    }).parse(request.body);

    const cur = await pool.query<Record<string, unknown>>(`SELECT * FROM recurring_billing_schedules WHERE id = $1::uuid`, [id]);
    if (cur.rows.length === 0) throw notFoundError();
    const r = cur.rows[0];

    let nextStatus = String(r.status);
    let nextDate = String(r.next_bill_date).slice(0, 10);
    if (body.action === 'pause') nextStatus = 'paused';
    if (body.action === 'resume') nextStatus = 'active';
    if (body.action === 'end') nextStatus = 'ended';
    if (body.action === 'skip') {
      const months = r.frequency === 'yearly' ? 12 : r.frequency === 'quarterly' ? 3 : 1;
      const [y, m, d] = nextDate.split('-').map(Number);
      nextDate = new Date(Date.UTC(y, m - 1 + months, d, 12, 0, 0)).toISOString().slice(0, 10);
    }

    await pool.query(
      `UPDATE recurring_billing_schedules
       SET status = $2::text,
           status_reason = $3::text,
           next_bill_date = $4::date,
           amount_cents = COALESCE($5::int, amount_cents),
           send_mode = COALESCE($6::text, send_mode),
           updated_at = now(),
           updated_by = $7::uuid,
           version = version + 1
       WHERE id = $1::uuid`,
      [id, nextStatus, body.reason, nextDate, body.amountCents ?? null, body.sendMode ?? null, ctx.user.id]
    );

    await writeAuditLog(pool, {
      actorId: ctx.user.id,
      action: `recurring_billing.${body.action}`,
      recordType: 'recurring_billing_schedule',
      recordId: id,
      reason: body.reason,
    });

    return { ok: true };
  });

  app.post('/api/recurring-billing/run', async (request) => {
    const ctx = requireAuth(request.auth);
    assertBillingRole(ctx);
    return processRecurringBilling(pool, todayInFirmTz());
  });

  // =========================================================================
  // 6. Payments & Credits (Section 10.10, Rule 2.16)
  // =========================================================================
  app.get('/api/payments', async (request) => {
    const ctx = requireAuth(request.auth);
    const scope = buildBillingClientScopeSql(ctx, 1, 'c');
    const res = await pool.query<Record<string, unknown>>(
      `SELECT p.*, c.display_name AS client_name, c.public_id AS client_public_id
       FROM payments p
       JOIN clients c ON c.id = p.client_id
       WHERE c.deleted_at IS NULL AND ${scope.sql}
       ORDER BY p.payment_date DESC, p.created_at DESC`,
      scope.params
    );

    const items: PaymentDTO[] = [];
    for (const r of res.rows) {
      const aRes = await pool.query<{ invoice_id: string; invoice_number: string; amount_cents: number }>(
        `SELECT pa.invoice_id, i.invoice_number, pa.amount_cents
         FROM payment_allocations pa JOIN invoices i ON i.id = pa.invoice_id
         WHERE pa.payment_id = $1::uuid`,
        [r.id]
      );
      items.push({
        id: String(r.id),
        clientId: String(r.client_id),
        clientName: String(r.client_name),
        clientPublicId: String(r.client_public_id),
        method: r.method as PaymentMethod,
        amountCents: Number(r.amount_cents),
        paymentDate: String(r.payment_date).slice(0, 10),
        reference: r.reference ? String(r.reference) : null,
        note: r.note ? String(r.note) : null,
        voidedAt: r.voided_at ? new Date(String(r.voided_at)).toISOString() : null,
        voidReason: r.void_reason ? String(r.void_reason) : null,
        allocations: aRes.rows.map((a) => ({
          invoiceId: String(a.invoice_id),
          invoiceNumber: String(a.invoice_number),
          amountCents: Number(a.amount_cents),
        })),
        createdAt: new Date(String(r.created_at)).toISOString(),
      });
    }
    return { items };
  });

  app.post('/api/payments', async (request, reply) => {
    const ctx = requireAuth(request.auth);
    assertBillingRole(ctx);
    const body = z.object({
      clientId: z.string().uuid(),
      method: PAY_METHOD_ENUM,
      paymentDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      reference: z.string().trim().max(120).nullable().optional(),
      note: z.string().trim().max(500).nullable().optional(),
      allocations: z.array(z.object({
        invoiceId: z.string().uuid(),
        amountCents: z.number().int().positive(),
      })).min(1),
    }).parse(request.body);

    const today = todayInFirmTz();
    if (body.paymentDate > today) {
      throw validationError('Payment date cannot be in the future.');
    }

    const totalAmount = body.allocations.reduce((s, a) => s + a.amountCents, 0);

    const out = await withTransaction(async (client) => {
      // 7-day duplicate warning check
      let duplicateWarning: string | null = null;
      if (body.reference) {
        const dupRes = await client.query<{ id: string }>(
          `SELECT id FROM payments
           WHERE client_id = $1::uuid AND amount_cents = $2::int AND reference = $3::text
             AND voided_at IS NULL AND payment_date >= ($4::date - 7)
           LIMIT 1`,
          [body.clientId, totalAmount, body.reference, body.paymentDate]
        );
        if (dupRes.rows.length > 0) {
          duplicateWarning = 'A payment with the same client, amount, and reference was recorded within the last 7 days.';
        }
      }

      const pRes = await client.query<{ id: string }>(
        `INSERT INTO payments (client_id, method, amount_cents, payment_date, reference, note, created_by, updated_by)
         VALUES ($1::uuid, $2::text, $3::int, $4::date, $5::text, $6::text, $7::uuid, $7::uuid)
         RETURNING id`,
        [body.clientId, body.method, totalAmount, body.paymentDate, body.reference ?? null, body.note ?? null, ctx.user.id]
      );
      const paymentId = pRes.rows[0].id;

      for (const alloc of body.allocations) {
        const invRes = await client.query<Record<string, unknown>>(
          `SELECT id, client_id, status, total_cents, paid_cents, credit_cents FROM invoices WHERE id = $1::uuid FOR UPDATE`,
          [alloc.invoiceId]
        );
        if (invRes.rows.length === 0 || String(invRes.rows[0].client_id) !== body.clientId) {
          throw validationError('Invoice does not belong to this client.');
        }
        const inv = invRes.rows[0];
        if (inv.status === 'void' || inv.status === 'draft' || inv.status === 'held_approval') {
          throw validationError('Payments can only be applied to sent or overdue invoices.');
        }
        const balance = Number(inv.total_cents) - Number(inv.paid_cents) - Number(inv.credit_cents);
        if (alloc.amountCents > balance) {
          throw validationError('Payment allocation cannot exceed the remaining invoice balance.');
        }

        await client.query(
          `INSERT INTO payment_allocations (payment_id, invoice_id, amount_cents) VALUES ($1::uuid, $2::uuid, $3::int)`,
          [paymentId, alloc.invoiceId, alloc.amountCents]
        );
        await client.query(
          `UPDATE invoices SET paid_cents = paid_cents + $2::int, updated_at = now(), updated_by = $3::uuid, version = version + 1 WHERE id = $1::uuid`,
          [alloc.invoiceId, alloc.amountCents, ctx.user.id]
        );
        await computeInvoiceStatusAndTotals(client, alloc.invoiceId);
      }

      await writeAuditLog(client, {
        actorId: ctx.user.id,
        action: 'payment.recorded',
        recordType: 'payment',
        recordId: paymentId,
        newValues: { clientId: body.clientId, amountCents: totalAmount, method: body.method },
      });

      return { id: paymentId, duplicateWarning };
    });

    return reply.status(201).send(out);
  });

  app.post('/api/payments/:id/void', async (request) => {
    const ctx = requireAuth(request.auth);
    assertBillingRole(ctx);
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    const body = z.object({ reason: z.string().trim().min(3).max(500) }).parse(request.body);

    const cur = await pool.query<{ client_id: string; amount_cents: number; voided_at: string | null }>(
      `SELECT client_id, amount_cents, voided_at FROM payments WHERE id = $1::uuid`,
      [id]
    );
    if (cur.rows.length === 0) throw notFoundError();
    if (cur.rows[0].voided_at) throw validationError('Payment is already void.');

    await pool.query(
      `INSERT INTO approvals (kind, record_type, record_id, client_id, requested_by, reason, status, meta, created_by, updated_by)
       VALUES ('payment_void', 'payment', $1::uuid, $2::uuid, $3::uuid, $4::text, 'pending', $5::jsonb, $3::uuid, $3::uuid)`,
      [id, cur.rows[0].client_id, ctx.user.id, body.reason, JSON.stringify({ amountCents: Number(cur.rows[0].amount_cents) })]
    );

    return { ok: true, pendingApproval: true };
  });

  app.get('/api/credits', async (request) => {
    const ctx = requireAuth(request.auth);
    const scope = buildBillingClientScopeSql(ctx, 1, 'c');
    const res = await pool.query<Record<string, unknown>>(
      `SELECT cm.*, c.display_name AS client_name, c.public_id AS client_public_id,
              i.invoice_number, rq.name AS requested_by_name, ab.name AS approved_by_name
       FROM credit_memos cm
       JOIN clients c ON c.id = cm.client_id
       LEFT JOIN invoices i ON i.id = cm.invoice_id
       JOIN staff rq ON rq.id = cm.requested_by
       LEFT JOIN staff ab ON ab.id = cm.approved_by
       WHERE c.deleted_at IS NULL AND ${scope.sql}
       ORDER BY cm.created_at DESC`,
      scope.params
    );
    const items: CreditMemoDTO[] = res.rows.map((r) => ({
      id: String(r.id),
      clientId: String(r.client_id),
      clientName: String(r.client_name),
      clientPublicId: String(r.client_public_id),
      invoiceId: r.invoice_id ? String(r.invoice_id) : null,
      invoiceNumber: r.invoice_number ? String(r.invoice_number) : null,
      paymentId: r.payment_id ? String(r.payment_id) : null,
      kind: r.kind as 'credit_memo' | 'refund',
      amountCents: Number(r.amount_cents),
      reason: String(r.reason),
      status: r.status as 'pending_approval' | 'applied' | 'rejected',
      requestedByName: String(r.requested_by_name),
      approvedByName: r.approved_by_name ? String(r.approved_by_name) : null,
      createdAt: new Date(String(r.created_at)).toISOString(),
    }));
    return { items };
  });

  // Rule 2.16: Every credit memo and refund needs a second approver!
  app.post('/api/credits', async (request, reply) => {
    const ctx = requireAuth(request.auth);
    assertBillingRole(ctx);
    const body = z.object({
      clientId: z.string().uuid(),
      invoiceId: z.string().uuid().nullable().optional(),
      paymentId: z.string().uuid().nullable().optional(),
      kind: z.enum(['credit_memo', 'refund']),
      amountCents: z.number().int().positive(),
      reason: z.string().trim().min(3).max(500),
    }).parse(request.body);

    const createdId = await withTransaction(async (client) => {
      if (body.kind === 'refund' && body.paymentId) {
        const pRes = await client.query<{ amount_cents: number }>(`SELECT amount_cents FROM payments WHERE id = $1::uuid`, [body.paymentId]);
        if (pRes.rows.length === 0) throw notFoundError();
        if (body.amountCents > Number(pRes.rows[0].amount_cents)) {
          throw validationError('Refund cannot exceed what was paid.');
        }
      }
      if (body.kind === 'credit_memo' && body.invoiceId) {
        const iRes = await client.query<{ total_cents: number; paid_cents: number; credit_cents: number }>(
          `SELECT total_cents, paid_cents, credit_cents FROM invoices WHERE id = $1::uuid`,
          [body.invoiceId]
        );
        if (iRes.rows.length === 0) throw notFoundError();
        const bal = Number(iRes.rows[0].total_cents) - Number(iRes.rows[0].paid_cents) - Number(iRes.rows[0].credit_cents);
        if (body.amountCents > bal) {
          throw validationError('Credit memo cannot exceed the remaining invoice balance.');
        }
      }

      const ins = await client.query<{ id: string }>(
        `INSERT INTO credit_memos (client_id, invoice_id, payment_id, kind, amount_cents, reason, status, requested_by)
         VALUES ($1::uuid, $2::uuid, $3::uuid, $4::text, $5::int, $6::text, 'pending_approval', $7::uuid)
         RETURNING id`,
        [body.clientId, body.invoiceId ?? null, body.paymentId ?? null, body.kind, body.amountCents, body.reason, ctx.user.id]
      );
      const cmId = ins.rows[0].id;

      await client.query(
        `INSERT INTO approvals (kind, record_type, record_id, client_id, requested_by, reason, status, meta, created_by, updated_by)
         VALUES ($1::text, 'credit_memo', $2::uuid, $3::uuid, $4::uuid, $5::text, 'pending', $6::jsonb, $4::uuid, $4::uuid)`,
        [body.kind, cmId, body.clientId, ctx.user.id, body.reason, JSON.stringify({ amountCents: body.amountCents })]
      );

      return cmId;
    });

    return reply.status(201).send({ id: createdId, status: 'pending_approval' });
  });
}

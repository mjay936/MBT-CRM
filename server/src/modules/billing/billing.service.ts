import {
  BILLING_FREQUENCY_LABELS,
  isBillingRole,
  todayInFirmTz,
  type BillingCheckResult,
  type BillingFrequency,
  type InvoiceStatus,
} from '@muse/shared';
import crypto from 'node:crypto';
import type { Queryable } from '../../db/pool.js';
import { forbiddenError, validationError } from '../../lib/errors.js';
import type { AuthContext } from '../access/access.service.js';
import { buildClientScopeSql, computeMissingForActivation, writeActivity } from '../clients/clients.service.js';
import { saveDemoObject } from '../documents/storage.js';
import { writeAuditLog } from '../settings/audit.service.js';
import { addDaysIso } from '../work/repeat.js';
import { createNotification } from '../work/work.service.js';

export function assertBillingRole(ctx: AuthContext): void {
  if (!isBillingRole(ctx.user.role)) {
    throw forbiddenError("You don't have access to this page.");
  }
}

export function buildBillingClientScopeSql(
  ctx: AuthContext,
  startIdx: number,
  alias = 'c'
): { sql: string; params: unknown[] } {
  assertBillingRole(ctx);
  if (ctx.user.role === 'administrator') {
    return { sql: 'TRUE', params: [] };
  }
  if (ctx.user.role === 'finance') {
    return { sql: `${alias}.activated_at IS NOT NULL`, params: [] };
  }
  return buildClientScopeSql(ctx, startIdx, alias);
}

export async function generateNextInvoiceNumber(db: Queryable): Promise<string> {
  const res = await db.query<{ seq: string }>(`SELECT nextval('invoice_number_seq')::text AS seq`);
  return `INV-${res.rows[0].seq}`;
}

export interface WorkBillingCheckInput {
  clientId: string;
  serviceId: string | null;
  serviceName: string;
  periodLabel: string;
  sourceType?: 'project' | 'payroll_run' | 'manual';
  sourceStatus?: string;
  payrollVerifiedAt?: string | null;
  isExtraCharge?: boolean;
}

export interface WorkBillingCheckOutput {
  result: BillingCheckResult;
  priceCents: number | null;
  reason: string;
  existingInvoiceId: string | null;
  existingInvoiceNumber: string | null;
}

/**
 * Shared "already covered or billed?" check (Section 10.1 & 10.2).
 * Every billing path (Ready to Bill, Manual Invoice, Recurring, Payroll, Extra Charge)
 * must pass through this function, and it is re-run inside the save transaction.
 */
export async function checkWorkBillingEligibility(
  db: Queryable,
  input: WorkBillingCheckInput
): Promise<WorkBillingCheckOutput> {
  // 1. Not finished check (Rule 2.17: payroll must be BOTH released AND verified)
  if (input.sourceType === 'project' && input.sourceStatus !== 'completed') {
    return {
      result: 'not_finished',
      priceCents: null,
      reason: 'Project is not completed yet.',
      existingInvoiceId: null,
      existingInvoiceNumber: null,
    };
  }
  if (input.sourceType === 'payroll_run') {
    if (input.sourceStatus !== 'released' || !input.payrollVerifiedAt) {
      return {
        result: 'not_finished',
        priceCents: null,
        reason: 'Payroll run must be both verified and released before billing.',
        existingInvoiceId: null,
        existingInvoiceNumber: null,
      };
    }
  }

  // Resolve service
  let serviceId = input.serviceId;
  let catalogPrice: number | null = null;
  if (serviceId) {
    const sRes = await db.query<{ id: string; price_cents: number | null }>(
      `SELECT id, price_cents FROM services WHERE id = $1::uuid`,
      [serviceId]
    );
    if (sRes.rows[0]) catalogPrice = sRes.rows[0].price_cents !== null ? Number(sRes.rows[0].price_cents) : null;
  } else if (input.serviceName) {
    const sRes = await db.query<{ id: string; price_cents: number | null }>(
      `SELECT id, price_cents FROM services WHERE LOWER(name) = LOWER($1::text) LIMIT 1`,
      [input.serviceName]
    );
    if (sRes.rows[0]) {
      serviceId = sRes.rows[0].id;
      catalogPrice = sRes.rows[0].price_cents !== null ? Number(sRes.rows[0].price_cents) : null;
    }
  }

  if (!serviceId) {
    return {
      result: 'needs_price',
      priceCents: null,
      reason: 'Service is not in the catalog yet.',
      existingInvoiceId: null,
      existingInvoiceNumber: null,
    };
  }

  // 2. Already billed? (Same client + service + period on a non-void invoice)
  const lockRes = await db.query<{ invoice_id: string; invoice_number: string }>(
    `SELECT bwl.invoice_id, i.invoice_number
     FROM billed_work_locks bwl
     JOIN invoices i ON i.id = bwl.invoice_id
     WHERE bwl.client_id = $1::uuid
       AND bwl.service_id = $2::uuid
       AND bwl.period_label = $3::text
       AND i.status <> 'void'
     LIMIT 1`,
    [input.clientId, serviceId, input.periodLabel]
  );
  if (lockRes.rows.length > 0) {
    return {
      result: 'already_billed',
      priceCents: null,
      reason: `Already billed on ${lockRes.rows[0].invoice_number}.`,
      existingInvoiceId: lockRes.rows[0].invoice_id,
      existingInvoiceNumber: lockRes.rows[0].invoice_number,
    };
  }

  // 3. Rule 2.17: Never bill both per-run and monthly payroll package
  if (input.sourceType === 'payroll_run') {
    const pkgRes = await db.query<{ id: string; billing_frequency: string }>(
      `SELECT cs.id, cs.billing_frequency
       FROM client_services cs
       JOIN services s ON s.id = cs.service_id
       WHERE cs.client_id = $1::uuid
         AND cs.active = true
         AND (s.name ILIKE '%payroll%' OR cs.billing_frequency = 'per_payroll')
         AND cs.billing_frequency = 'monthly'
       LIMIT 1`,
      [input.clientId]
    );
    if (pkgRes.rows.length > 0) {
      return {
        result: 'covered_by_package',
        priceCents: 0,
        reason: 'Covered by active monthly payroll package.',
        existingInvoiceId: null,
        existingInvoiceNumber: null,
      };
    }
  }

  // 4. Covered by an active package or recurring service?
  const csRes = await db.query<{
    id: string;
    billing_frequency: string;
    agreed_price_cents: number | null;
    discount_percent_bp: number;
    package_name: string | null;
  }>(
    `SELECT id, billing_frequency, agreed_price_cents, discount_percent_bp, package_name
     FROM client_services
     WHERE client_id = $1::uuid AND service_id = $2::uuid AND active = true
     ORDER BY created_at DESC LIMIT 1`,
    [input.clientId, serviceId]
  );
  const agreed = csRes.rows[0];

  if (input.isExtraCharge && agreed) {
    return {
      result: 'needs_approval',
      priceCents: agreed.agreed_price_cents ?? catalogPrice,
      reason: 'Extra charge on a service the client already has requires a billing approver.',
      existingInvoiceId: null,
      existingInvoiceNumber: null,
    };
  }

  if (agreed && ['monthly', 'quarterly', 'yearly'].includes(agreed.billing_frequency) && input.sourceType === 'project') {
    return {
      result: 'covered_by_package',
      priceCents: 0,
      reason: agreed.package_name
        ? `Covered by ${agreed.package_name} (${BILLING_FREQUENCY_LABELS[agreed.billing_frequency as BillingFrequency]}).`
        : `Covered by active ${BILLING_FREQUENCY_LABELS[agreed.billing_frequency as BillingFrequency]} service.`,
      existingInvoiceId: null,
      existingInvoiceNumber: null,
    };
  }

  // 5. Effective price
  const rawPrice = agreed?.agreed_price_cents !== null && agreed?.agreed_price_cents !== undefined
    ? Number(agreed.agreed_price_cents)
    : catalogPrice;

  if (rawPrice === null) {
    return {
      result: 'needs_price',
      priceCents: null,
      reason: 'Service has no agreed or catalog price yet.',
      existingInvoiceId: null,
      existingInvoiceNumber: null,
    };
  }

  if (rawPrice === 0) {
    return {
      result: 'no_charge',
      priceCents: 0,
      reason: 'Service is priced at $0 (no charge).',
      existingInvoiceId: null,
      existingInvoiceNumber: null,
    };
  }

  const effectivePrice = agreed && agreed.discount_percent_bp > 0
    ? Math.round((rawPrice * (10000 - agreed.discount_percent_bp)) / 10000)
    : rawPrice;

  return {
    result: 'ready_to_bill',
    priceCents: effectivePrice,
    reason: 'Ready to bill.',
    existingInvoiceId: null,
    existingInvoiceNumber: null,
  };
}

/**
 * Applies a signed proposal (Section 10.6) in exact order, idempotently.
 */
export async function applySignedProposal(
  client: Queryable,
  proposalId: string,
  opts: { signerName: string; fingerprint: string; actorId?: string | null }
): Promise<{
  status: 'signed' | 'signed_waiting_activation';
  missingActivationItems: string[];
  createdProjectIds: string[];
  createdScheduleIds: string[];
  docId: string;
}> {
  const pRes = await client.query<Record<string, unknown>>(
    `SELECT p.*, c.display_name AS client_name, c.partner_id, c.lead_id, c.status AS client_status, c.activated_at
     FROM proposals p
     JOIN clients c ON c.id = p.client_id
     WHERE p.id = $1::uuid
     FOR UPDATE OF p`,
    [proposalId]
  );
  if (pRes.rows.length === 0) throw validationError('Proposal not found.');
  const p = pRes.rows[0];

  // Idempotent guard (Section 10.6: signing twice or retrying never duplicates)
  if (p.applied_at) {
    return {
      status: p.status as 'signed' | 'signed_waiting_activation',
      missingActivationItems: [],
      createdProjectIds: [],
      createdScheduleIds: [],
      docId: String(p.signed_agreement_doc_id),
    };
  }

  const clientId = String(p.client_id);
  const year = new Date().getUTCFullYear();
  let docId = p.signed_agreement_doc_id ? String(p.signed_agreement_doc_id) : null;

  // Step 1: Save signed agreement PDF/text record to client's Engagement Letters folder
  if (!docId) {
    const agreementContent = Buffer.from(
      `MUSE MBT Accounting LLP — Signed Engagement Agreement (Simulated)\n` +
        `Proposal: ${p.title}\nClient: ${p.client_name}\nSigner: ${opts.signerName}\n` +
        `Signed At: ${new Date().toISOString()}\nFingerprint: ${opts.fingerprint}\n\n${p.engagement_terms}`,
      'utf8'
    );
    const filename = `Engagement letter - ${p.client_name} - ${year}.txt`;
    const saved = await saveDemoObject(agreementContent);
    const docRes = await client.query<{ id: string }>(
      `INSERT INTO documents (client_id, folder_year, doc_type, display_name, created_by, updated_by)
       VALUES ($1::uuid, $2::int, 'engagement_letter', $3::text, $4::uuid, $4::uuid)
       RETURNING id`,
      [clientId, year, filename, opts.actorId ?? null]
    );
    docId = docRes.rows[0].id;
    await client.query(
      `INSERT INTO document_versions (document_id, number, storage_key, original_name, mime_type, size_bytes, sha256, created_by)
       VALUES ($1::uuid, 1, $2::text, $3::text, 'text/plain', $4::int, $5::text, $6::uuid)`,
      [docId, saved.storageKey, filename, saved.sizeBytes, saved.sha256, opts.actorId ?? null]
    );
  }

  // Step 2: Check client activation (Rule 10.6: missing tax ID / fields / approval -> hold!)
  const cDetailRes = await client.query<Record<string, unknown>>(`SELECT * FROM clients WHERE id = $1::uuid`, [clientId]);
  const cRow = cDetailRes.rows[0];
  const missing = await computeMissingForActivation(client, cRow);
  const isActivated = String(cRow.status) === 'active' && missing.length === 0;

  if (!isActivated) {
    const missingLabels = missing.map((m) => m.label);
    if (String(cRow.status) !== 'active') {
      missingLabels.push('Client activation approval');
    }
    await client.query(
      `UPDATE proposals
       SET status = 'signed_waiting_activation',
           signed_at = COALESCE(signed_at, now()),
           signed_by_name = $2::text,
           signed_fingerprint = $3::text,
           signed_agreement_doc_id = $4::uuid,
           updated_at = now(),
           version = version + 1
       WHERE id = $1::uuid`,
      [proposalId, opts.signerName, opts.fingerprint, docId]
    );

    if (p.partner_id) {
      await createNotification(client, {
        staffId: String(p.partner_id),
        kind: 'proposal_waiting_activation',
        text: `${p.client_name} signed "${p.title}", waiting for activation (${missingLabels.slice(0, 3).join(', ')}).`,
        recordType: 'client',
        recordId: clientId,
      });
    }

    await writeActivity(client, {
      clientId,
      actorId: opts.actorId ?? null,
      kind: 'agreement',
      summary: `Agreement "${p.title}" signed by ${opts.signerName} — waiting for client activation.`,
      recordType: 'proposal',
      recordId: proposalId,
    });

    return {
      status: 'signed_waiting_activation',
      missingActivationItems: missingLabels,
      createdProjectIds: [],
      createdScheduleIds: [],
      docId,
    };
  }

  // Step 4–7: Client is Active -> turn on services, create first projects, recurring schedules, notify
  const itemsRes = await client.query<Record<string, unknown>>(
    `SELECT pi.*, s.name AS service_name, s.template_id, pp.name AS package_name
     FROM proposal_items pi
     JOIN services s ON s.id = pi.service_id
     LEFT JOIN proposal_packages pp ON pp.id = pi.package_id
     WHERE pi.proposal_id = $1::uuid AND pi.selected = true`,
    [proposalId]
  );

  const createdProjectIds: string[] = [];
  const createdScheduleIds: string[] = [];
  const discountBp = Number(p.discount_percent_bp ?? 0);
  const startDate = String(p.start_date).slice(0, 10);

  for (const item of itemsRes.rows) {
    const serviceId = String(item.service_id);
    const serviceName = String(item.service_name);
    const freq = String(item.billing_frequency);
    const priceCents = Number(item.price_cents ?? 0);

    // End any older active client_service for this client+service (Rule 2.18: new price going forward only)
    await client.query(
      `UPDATE client_services
       SET active = false, ends_on = $3::date, discount_percent_bp = 0, updated_at = now(), version = version + 1
       WHERE client_id = $1::uuid AND service_id = $2::uuid AND active = true`,
      [clientId, serviceId, startDate]
    );

    await client.query(
      `INSERT INTO client_services (
         client_id, service_id, billing_frequency, agreed_price_cents, discount_percent_bp,
         package_name, starts_on, active, proposal_id, created_by, updated_by
       ) VALUES ($1::uuid, $2::uuid, $3::text, $4::int, $5::int, $6::text, $7::date, true, $8::uuid, $9::uuid, $9::uuid)`,
      [
        clientId,
        serviceId,
        freq,
        priceCents,
        discountBp,
        item.package_name ? String(item.package_name) : null,
        startDate,
        proposalId,
        opts.actorId ?? null,
      ]
    );

    // Create first project (or Lead task if no template)
    const leadId = p.lead_id ? String(p.lead_id) : String(p.partner_id);
    const dueOn = addDaysIso(startDate, 21);
    const internalDueOn = addDaysIso(dueOn, -3);
    const projName = item.template_id
      ? `${serviceName} – ${startDate.slice(0, 7)}`
      : `Set up work for ${serviceName}`;

    const projRes = await client.query<{ id: string }>(
      `INSERT INTO projects (
         name, client_id, service_name, period_label, status,
         internal_due_on, client_due_on, assignee_id, priority, description,
         created_by, updated_by
       ) VALUES ($1::text, $2::uuid, $3::text, $4::text, 'not_started', $5::date, $6::date, $7::uuid, 'normal', $8::text, $9::uuid, $9::uuid)
       RETURNING id`,
      [
        projName.slice(0, 120),
        clientId,
        serviceName,
        startDate.slice(0, 7),
        internalDueOn,
        dueOn,
        leadId,
        `Created automatically from signed proposal "${p.title}".`,
        opts.actorId ?? leadId,
      ]
    );
    const projId = projRes.rows[0].id;
    createdProjectIds.push(projId);

    // If no template linked, create the Lead setup task (Section 10.6)
    if (!item.template_id) {
      const secRes = await client.query<{ id: string }>(
        `INSERT INTO project_sections (project_id, title, sort_order, created_by, updated_by)
         VALUES ($1::uuid, 'Setup', 0, $2::uuid, $2::uuid)
         RETURNING id`,
        [projId, leadId]
      );
      await client.query(
        `INSERT INTO tasks (project_id, section_id, title, assignee_id, due_on, required, status, sort_order, created_by, updated_by)
         VALUES ($1::uuid, $2::uuid, $3::text, $4::uuid, $5::date, true, 'open', 0, $4::uuid, $4::uuid)`,
        [projId, secRes.rows[0].id, `Set up work for ${serviceName}`, leadId, internalDueOn]
      );
    }

    // Create recurring billing schedule if recurring
    if (freq !== 'one_time') {
      const schRes = await client.query<{ id: string }>(
        `INSERT INTO recurring_billing_schedules (
           client_id, service_id, frequency, amount_cents, discount_percent_bp,
           next_bill_date, send_mode, status, proposal_id, created_by, updated_by
         ) VALUES ($1::uuid, $2::uuid, $3::text, $4::int, $5::int, $6::date, 'keep_as_draft', 'active', $7::uuid, $8::uuid, $8::uuid)
         RETURNING id`,
        [clientId, serviceId, freq, priceCents, discountBp, startDate, proposalId, opts.actorId ?? null]
      );
      createdScheduleIds.push(schRes.rows[0].id);
    }
  }

  await client.query(
    `UPDATE proposals
     SET status = 'signed',
         signed_at = COALESCE(signed_at, now()),
         signed_by_name = $2::text,
         signed_fingerprint = $3::text,
         signed_agreement_doc_id = $4::uuid,
         applied_at = now(),
         updated_at = now(),
         version = version + 1
     WHERE id = $1::uuid`,
    [proposalId, opts.signerName, opts.fingerprint, docId]
  );

  // Notify Partner, Lead (NEVER with amounts! Rule 10.6 & 2.15), and Finance
  if (p.partner_id) {
    await createNotification(client, {
      staffId: String(p.partner_id),
      kind: 'proposal_signed',
      text: `${p.client_name} signed "${p.title}". Services and initial work are set up.`,
      recordType: 'proposal',
      recordId: proposalId,
    });
  }
  if (p.lead_id && String(p.lead_id) !== String(p.partner_id)) {
    await createNotification(client, {
      staffId: String(p.lead_id),
      kind: 'proposal_signed',
      text: `${p.client_name} signed "${p.title}". Initial projects were created for your team.`,
      recordType: 'proposal',
      recordId: proposalId,
    });
  }
  const finRes = await client.query<{ id: string }>(`SELECT id FROM staff WHERE role = 'finance' AND active = true`);
  for (const f of finRes.rows) {
    await createNotification(client, {
      staffId: f.id,
      kind: 'proposal_signed',
      text: `${p.client_name} signed "${p.title}". Billing schedules are ready.`,
      recordType: 'proposal',
      recordId: proposalId,
    });
  }

  await writeActivity(client, {
    clientId,
    actorId: opts.actorId ?? null,
    kind: 'agreement',
    summary: `Agreement "${p.title}" signed by ${opts.signerName}. Services and initial projects started.`,
    recordType: 'proposal',
    recordId: proposalId,
  });

  await writeAuditLog(client, {
    actorId: opts.actorId ?? null,
    action: 'proposal.signed',
    recordType: 'proposal',
    recordId: proposalId,
    newValues: { signerName: opts.signerName, projectsCreated: createdProjectIds.length, schedulesCreated: createdScheduleIds.length },
  });

  return {
    status: 'signed',
    missingActivationItems: [],
    createdProjectIds,
    createdScheduleIds,
    docId,
  };
}

/**
 * Recurring billing scheduler (Section 10.9):
 * - Idempotent per (client_id, service_id, period_label) via billed_work_locks
 * - Pauses if client is not Active and notifies Finance
 * - Keeps invoice in draft by default
 */
export async function processRecurringBilling(
  db: Queryable,
  runForDay = todayInFirmTz()
): Promise<{ created: number; paused: number; skipped: number }> {
  const res = await db.query<Record<string, unknown>>(
    `SELECT r.*, c.display_name AS client_name, c.status AS client_status, s.name AS service_name
     FROM recurring_billing_schedules r
     JOIN clients c ON c.id = r.client_id
     JOIN services s ON s.id = r.service_id
     WHERE r.status = 'active' AND r.next_bill_date <= $1::date AND c.deleted_at IS NULL`,
    [runForDay]
  );

  let created = 0;
  let paused = 0;
  let skipped = 0;

  for (const r of res.rows) {
    const scheduleId = String(r.id);
    const clientId = String(r.client_id);
    const serviceId = String(r.service_id);
    const serviceName = String(r.service_name);
    const billDate = String(r.next_bill_date).slice(0, 10);
    const periodLabel = `REC-${billDate.slice(0, 7)}`;

    if (String(r.client_status) !== 'active') {
      await db.query(
        `UPDATE recurring_billing_schedules
         SET status = 'paused', status_reason = 'Client is no longer Active.', updated_at = now(), version = version + 1
         WHERE id = $1::uuid`,
        [scheduleId]
      );
      const finRes = await db.query<{ id: string }>(`SELECT id FROM staff WHERE role = 'finance' AND active = true`);
      for (const f of finRes.rows) {
        await createNotification(db, {
          staffId: f.id,
          kind: 'recurring_paused',
          text: `Recurring billing paused for ${r.client_name} (${serviceName}) because client is ${r.client_status}.`,
          recordType: 'client',
          recordId: clientId,
        });
      }
      paused++;
      continue;
    }

    const existingLock = await db.query<{ id: string }>(
      `SELECT bwl.id FROM billed_work_locks bwl JOIN invoices i ON i.id = bwl.invoice_id
       WHERE bwl.client_id = $1::uuid AND bwl.service_id = $2::uuid AND bwl.period_label = $3::text AND i.status <> 'void'`,
      [clientId, serviceId, periodLabel]
    );
    if (existingLock.rows.length > 0) {
      skipped++;
      continue;
    }

    const amountCents = Number(r.amount_cents ?? 0);
    const discountBp = Number(r.discount_percent_bp ?? 0);
    const discountCents = Math.round((amountCents * discountBp) / 10000);
    const totalCents = Math.max(0, amountCents - discountCents);
    const invNum = await generateNextInvoiceNumber(db);
    const dueDate = addDaysIso(billDate, 15);
    // Rule 10.9: held discount (>10%) keeps invoice in draft/held
    const invStatus: InvoiceStatus =
      discountBp > 1000 ? 'held_approval' : r.send_mode === 'send_automatically' ? 'sent' : 'draft';

    const invRes = await db.query<{ id: string }>(
      `INSERT INTO invoices (
         invoice_number, client_id, issue_date, due_date, status,
         subtotal_cents, discount_percent_bp, discount_cents, tax_cents, total_cents,
         sent_at, recurring_schedule_id, notes
       ) VALUES (
         $1::text, $2::uuid, $3::date, $4::date, $5::text,
         $6::int, $7::int, $8::int, 0, $9::int,
         CASE WHEN $5::text = 'sent' THEN now() ELSE NULL END,
         $10::uuid, 'Generated by recurring billing schedule.'
       ) RETURNING id`,
      [invNum, clientId, billDate, dueDate, invStatus, amountCents, discountBp, discountCents, totalCents, scheduleId]
    );
    const invId = invRes.rows[0].id;

    await db.query(
      `INSERT INTO invoice_lines (invoice_id, service_id, service_name, description, period_label, quantity, unit_price_cents, discount_cents, line_total_cents, tax_cents, sort_order)
       VALUES ($1::uuid, $2::uuid, $3::text, $4::text, $5::text, 1, $6::int, $7::int, $8::int, 0, 0)`,
      [invId, serviceId, serviceName, `${serviceName} (${periodLabel})`, periodLabel, amountCents, discountCents, totalCents]
    );

    await db.query(
      `INSERT INTO billed_work_locks (client_id, service_id, period_label, invoice_id)
       VALUES ($1::uuid, $2::uuid, $3::text, $4::uuid)
       ON CONFLICT (client_id, service_id, period_label) DO NOTHING`,
      [clientId, serviceId, periodLabel, invId]
    );

    // Advance next_bill_date
    const months = r.frequency === 'yearly' ? 12 : r.frequency === 'quarterly' ? 3 : 1;
    const [y, m, d] = billDate.split('-').map(Number);
    const nextDt = new Date(Date.UTC(y, m - 1 + months, d, 12, 0, 0)).toISOString().slice(0, 10);
    await db.query(
      `UPDATE recurring_billing_schedules
       SET next_bill_date = $2::date, last_invoice_id = $3::uuid, updated_at = now(), version = version + 1
       WHERE id = $1::uuid`,
      [scheduleId, nextDt, invId]
    );

    created++;
  }

  return { created, paused, skipped };
}

export function hashSigningToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

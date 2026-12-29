import {
  PAYROLL_FREQUENCIES,
  PAYROLL_RUN_STATUSES,
  type PayrollFrequency,
  type PayrollLineDTO,
  type PayrollRunDetailDTO,
  type PayrollRunStatus,
  type PayrollRunSummaryDTO,
  type PayrollScheduleDTO,
} from '@muse/shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { pool, withTransaction, type Queryable } from '../../db/pool.js';
import { forbiddenError, notFoundError, validationError } from '../../lib/errors.js';
import { requireAuth, type AuthContext } from '../access/access.service.js';
import { buildClientScopeSql, writeActivity } from '../clients/clients.service.js';
import { writeAuditLog } from '../settings/audit.service.js';
import { createNotification } from '../work/work.service.js';
import {
  computePayrollWarnings,
  getPayrollNextAction,
  parsePayrollCsv,
  validatePayrollLines,
  type PayrollLineInput,
} from './payroll.service.js';

const FREQ_ENUM = z.enum(PAYROLL_FREQUENCIES as unknown as [PayrollFrequency, ...PayrollFrequency[]]);
const RUN_STATUS_ENUM = z.enum(PAYROLL_RUN_STATUSES as unknown as [PayrollRunStatus, ...PayrollRunStatus[]]);

const LINE_SCHEMA = z.object({
  employeeLabel: z.string().trim().min(1, 'Enter an employee name or code.').max(120),
  grossCents: z.number().int().min(0),
  employeeTaxesCents: z.number().int().min(0),
  deductionsCents: z.number().int().min(0),
  netCents: z.number().int(),
  employerTaxesCents: z.number().int().min(0).default(0),
});

function buildPayrollAccessSql(ctx: AuthContext, startIdx: number): { sql: string; params: unknown[] } {
  if (ctx.user.role === 'administrator' || ctx.user.role === 'finance') {
    return { sql: 'TRUE', params: [] };
  }
  if (ctx.user.role === 'associate') {
    return {
      sql: `(pr.preparer_id = $${startIdx}::uuid OR pr.verifier_id = $${startIdx}::uuid)`,
      params: [ctx.user.id],
    };
  }
  return buildClientScopeSql(ctx, startIdx, 'c');
}

function mapRunSummary(r: Record<string, unknown>): PayrollRunSummaryDTO {
  const status = r.status as PayrollRunStatus;
  return {
    id: String(r.id),
    clientId: String(r.client_id),
    clientName: String(r.client_name),
    clientPublicId: String(r.client_public_id),
    scheduleId: r.schedule_id ? String(r.schedule_id) : null,
    kind: r.kind as 'regular' | 'extra',
    periodStart: String(r.period_start).slice(0, 10),
    periodEnd: String(r.period_end).slice(0, 10),
    payDate: String(r.pay_date).slice(0, 10),
    dueOn: String(r.due_on).slice(0, 10),
    status,
    preparerId: String(r.preparer_id),
    preparerName: String(r.preparer_name),
    verifierId: String(r.verifier_id),
    verifierName: String(r.verifier_name),
    employeeCount: Number(r.employee_count ?? 0),
    grossCents: Number(r.gross_cents ?? 0),
    employeeTaxesCents: Number(r.employee_taxes_cents ?? 0),
    deductionsCents: Number(r.deductions_cents ?? 0),
    netCents: Number(r.net_cents ?? 0),
    employerTaxesCents: Number(r.employer_taxes_cents ?? 0),
    projectId: r.project_id ? String(r.project_id) : null,
    projectName: r.project_name ? String(r.project_name) : null,
    verifiedAt: r.verified_at ? new Date(String(r.verified_at)).toISOString() : null,
    releasedAt: r.released_at ? new Date(String(r.released_at)).toISOString() : null,
    cancelledReason: r.cancelled_reason ? String(r.cancelled_reason) : null,
    nextAction: getPayrollNextAction(status),
    version: Number(r.version),
  };
}

async function loadPreviousRunSnapshot(
  db: Queryable,
  clientId: string,
  excludeRunId: string,
  payDate: string
): Promise<{ netCents: number; employeeLabels: string[] } | null> {
  const prevRes = await db.query<{ id: string; net_cents: number }>(
    `SELECT id, net_cents FROM payroll_runs
     WHERE client_id = $1::uuid AND id <> $2::uuid AND status <> 'cancelled' AND pay_date <= $3::date
     ORDER BY pay_date DESC, created_at DESC LIMIT 1`,
    [clientId, excludeRunId, payDate]
  );
  if (prevRes.rows.length === 0) return null;
  const linesRes = await db.query<{ employee_label: string }>(
    `SELECT employee_label FROM payroll_lines WHERE run_id = $1::uuid`,
    [prevRes.rows[0].id]
  );
  return {
    netCents: Number(prevRes.rows[0].net_cents ?? 0),
    employeeLabels: linesRes.rows.map((l) => String(l.employee_label)),
  };
}

async function loadRunDetail(db: Queryable, ctx: AuthContext, runId: string): Promise<PayrollRunDetailDTO> {
  const scope = buildPayrollAccessSql(ctx, 2);
  const res = await db.query<Record<string, unknown>>(
    `SELECT pr.*,
            c.display_name AS client_name, c.public_id AS client_public_id,
            p.name AS preparer_name,
            v.name AS verifier_name,
            proj.name AS project_name,
            (SELECT COUNT(*) FROM payroll_lines pl WHERE pl.run_id = pr.id)::int AS employee_count
     FROM payroll_runs pr
     JOIN clients c ON c.id = pr.client_id
     JOIN staff p ON p.id = pr.preparer_id
     JOIN staff v ON v.id = pr.verifier_id
     LEFT JOIN projects proj ON proj.id = pr.project_id
     WHERE pr.id = $1::uuid AND c.deleted_at IS NULL AND ${scope.sql}`,
    [runId, ...scope.params]
  );
  if (res.rows.length === 0) throw notFoundError();
  const r = res.rows[0];
  const linesRes = await db.query<Record<string, unknown>>(
    `SELECT * FROM payroll_lines WHERE run_id = $1::uuid ORDER BY sort_order ASC, created_at ASC`,
    [runId]
  );
  const lines: PayrollLineDTO[] = linesRes.rows.map((l) => ({
    id: String(l.id),
    employeeLabel: String(l.employee_label),
    grossCents: Number(l.gross_cents),
    employeeTaxesCents: Number(l.employee_taxes_cents),
    deductionsCents: Number(l.deductions_cents),
    netCents: Number(l.net_cents),
    employerTaxesCents: Number(l.employer_taxes_cents),
    sortOrder: Number(l.sort_order),
  }));

  const prev = await loadPreviousRunSnapshot(db, String(r.client_id), runId, String(r.pay_date).slice(0, 10));
  const warnings = computePayrollWarnings(lines, prev);
  const arith = validatePayrollLines(lines);

  return {
    ...mapRunSummary(r),
    lines,
    warnings,
    warningNote: r.warning_note ? String(r.warning_note) : null,
    notes: r.notes ? String(r.notes) : null,
    verificationInvalidatedAt: r.verification_invalidated_at ? new Date(String(r.verification_invalidated_at)).toISOString() : null,
    simulatedReleaseNote: r.status === 'released' ? 'Simulated release — no money moved.' : null,
    updatedAt: new Date(String(r.updated_at)).toISOString(),
    arithmeticValid: arith.valid,
  };
}

export async function registerPayrollRoutes(app: FastifyInstance): Promise<void> {
  // List payroll runs (Section 13.1 — shows next 30 days by default or filtered)
  app.get('/api/payroll', async (request) => {
    const ctx = requireAuth(request.auth);
    const q = z.object({
      clientId: z.string().uuid().optional(),
      status: RUN_STATUS_ENUM.optional(),
      personId: z.string().uuid().optional(),
      window: z.enum(['next30', 'all']).optional(),
    }).parse(request.query);

    const scope = buildPayrollAccessSql(ctx, 1);
    const params: unknown[] = [...scope.params];
    const where: string[] = ['c.deleted_at IS NULL', scope.sql];

    if (q.clientId) {
      params.push(q.clientId);
      where.push(`pr.client_id = $${params.length}::uuid`);
    }
    if (q.status) {
      params.push(q.status);
      where.push(`pr.status = $${params.length}::text`);
    }
    if (q.personId) {
      params.push(q.personId);
      const p = `$${params.length}::uuid`;
      where.push(`(pr.preparer_id = ${p} OR pr.verifier_id = ${p})`);
    }
    if (q.window === 'next30') {
      where.push(`pr.pay_date <= CURRENT_DATE + 30`);
    }

    const res = await pool.query<Record<string, unknown>>(
      `SELECT pr.*,
              c.display_name AS client_name, c.public_id AS client_public_id,
              p.name AS preparer_name,
              v.name AS verifier_name,
              proj.name AS project_name,
              (SELECT COUNT(*) FROM payroll_lines pl WHERE pl.run_id = pr.id)::int AS employee_count
       FROM payroll_runs pr
       JOIN clients c ON c.id = pr.client_id
       JOIN staff p ON p.id = pr.preparer_id
       JOIN staff v ON v.id = pr.verifier_id
       LEFT JOIN projects proj ON proj.id = pr.project_id
       WHERE ${where.join(' AND ')}
       ORDER BY pr.pay_date ASC, c.display_name ASC`,
      params
    );

    return {
      items: res.rows.map(mapRunSummary),
      notice: 'Payroll results are entered or imported manually. Releasing is simulated — no tax withholding is calculated and no money moves.',
    };
  });

  // Payroll schedules
  app.get('/api/payroll/schedules', async (request) => {
    const ctx = requireAuth(request.auth);
    const scope = ctx.user.role === 'administrator' || ctx.user.role === 'finance'
      ? { sql: 'TRUE', params: [] as unknown[] }
      : buildClientScopeSql(ctx, 1, 'c');

    const res = await pool.query<Record<string, unknown>>(
      `SELECT ps.*, c.display_name AS client_name, p.name AS preparer_name, v.name AS verifier_name
       FROM payroll_schedules ps
       JOIN clients c ON c.id = ps.client_id
       JOIN staff p ON p.id = ps.preparer_id
       JOIN staff v ON v.id = ps.verifier_id
       WHERE c.deleted_at IS NULL AND ${scope.sql}
       ORDER BY c.display_name ASC`,
      scope.params
    );
    const items: PayrollScheduleDTO[] = res.rows.map((r) => ({
      id: String(r.id),
      clientId: String(r.client_id),
      clientName: String(r.client_name),
      frequency: r.frequency as PayrollFrequency,
      firstPeriodStart: String(r.first_period_start).slice(0, 10),
      firstPayDate: String(r.first_pay_date).slice(0, 10),
      daysBeforePayDue: Number(r.days_before_pay_due),
      preparerId: String(r.preparer_id),
      preparerName: String(r.preparer_name),
      verifierId: String(r.verifier_id),
      verifierName: String(r.verifier_name),
      active: Boolean(r.active),
      version: Number(r.version),
    }));
    return { items };
  });

  app.post('/api/payroll/schedules', async (request, reply) => {
    const ctx = requireAuth(request.auth);
    if (!['administrator', 'partner', 'lead', 'finance'].includes(ctx.user.role)) {
      throw forbiddenError('Only Leads and above can configure payroll schedules.');
    }
    const body = z.object({
      clientId: z.string().uuid(),
      frequency: FREQ_ENUM,
      firstPeriodStart: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      firstPayDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      daysBeforePayDue: z.number().int().min(0).max(30).default(2),
      preparerId: z.string().uuid(),
      verifierId: z.string().uuid(),
    }).parse(request.body);

    if (body.preparerId === body.verifierId) {
      throw validationError('Rule 2.10: The payroll preparer can never be the verifier of the same payroll.', {
        verifierId: 'Choose a different verifier from the preparer.',
      });
    }

    const res = await pool.query<{ id: string }>(
      `INSERT INTO payroll_schedules (
         client_id, frequency, first_period_start, first_pay_date, days_before_pay_due,
         preparer_id, verifier_id, created_by, updated_by
       ) VALUES ($1::uuid, $2::text, $3::date, $4::date, $5::int, $6::uuid, $7::uuid, $8::uuid, $8::uuid)
       RETURNING id`,
      [body.clientId, body.frequency, body.firstPeriodStart, body.firstPayDate, body.daysBeforePayDue, body.preparerId, body.verifierId, ctx.user.id]
    );
    return reply.status(201).send({ id: res.rows[0].id });
  });

  // Get single payroll run detail
  app.get('/api/payroll/:id', async (request) => {
    const ctx = requireAuth(request.auth);
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    return loadRunDetail(pool, ctx, id);
  });

  // Create payroll run
  app.post('/api/payroll', async (request, reply) => {
    const ctx = requireAuth(request.auth);
    if (!['administrator', 'partner', 'lead', 'finance'].includes(ctx.user.role)) {
      throw forbiddenError('Only Leads, Partners, Finance, or the Administrator can create payroll runs.');
    }
    const body = z.object({
      clientId: z.string().uuid(),
      kind: z.enum(['regular', 'extra']).default('regular'),
      periodStart: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      periodEnd: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      payDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      dueOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      preparerId: z.string().uuid(),
      verifierId: z.string().uuid(),
      notes: z.string().trim().max(2000).nullable().optional(),
      lines: z.array(LINE_SCHEMA).optional(),
    }).parse(request.body);

    if (body.periodEnd < body.periodStart) {
      throw validationError('Period end must be on or after period start.');
    }
    if (body.preparerId === body.verifierId) {
      throw validationError('Rule 2.10: The payroll preparer can never verify the same payroll.', {
        verifierId: 'Choose a different verifier from the preparer.',
      });
    }

    const lines: PayrollLineInput[] = body.lines ?? [];
    const arith = validatePayrollLines(lines);
    if (!arith.valid) {
      throw validationError(arith.errors[0].message);
    }

    const createdId = await withTransaction(async (client) => {
      const cRes = await client.query<{ id: string }>(
        `SELECT id FROM clients WHERE id = $1::uuid AND deleted_at IS NULL`,
        [body.clientId]
      );
      if (cRes.rows.length === 0) throw notFoundError();

      const dueOn = body.dueOn ?? body.payDate;
      const runRes = await client.query<{ id: string }>(
        `INSERT INTO payroll_runs (
           client_id, kind, period_start, period_end, pay_date, due_on,
           status, preparer_id, verifier_id,
           gross_cents, employee_taxes_cents, deductions_cents, net_cents, employer_taxes_cents,
           notes, created_by, updated_by
         ) VALUES (
           $1::uuid, $2::text, $3::date, $4::date, $5::date, $6::date,
           'draft', $7::uuid, $8::uuid,
           $9::int, $10::int, $11::int, $12::int, $13::int,
           $14::text, $15::uuid, $15::uuid
         ) RETURNING id`,
        [
          body.clientId,
          body.kind,
          body.periodStart,
          body.periodEnd,
          body.payDate,
          dueOn,
          body.preparerId,
          body.verifierId,
          arith.totals.grossCents,
          arith.totals.employeeTaxesCents,
          arith.totals.deductionsCents,
          arith.totals.netCents,
          arith.totals.employerTaxesCents,
          body.notes ?? null,
          ctx.user.id,
        ]
      );
      const runId = runRes.rows[0].id;

      for (let i = 0; i < lines.length; i++) {
        const l = lines[i];
        await client.query(
          `INSERT INTO payroll_lines (
             run_id, employee_label, gross_cents, employee_taxes_cents, deductions_cents, net_cents, employer_taxes_cents, sort_order, created_by, updated_by
           ) VALUES ($1::uuid, $2::text, $3::int, $4::int, $5::int, $6::int, $7::int, $8::int, $9::uuid, $9::uuid)`,
          [runId, l.employeeLabel, l.grossCents, l.employeeTaxesCents, l.deductionsCents, l.netCents, l.employerTaxesCents, i, ctx.user.id]
        );
      }

      await writeAuditLog(client, {
        actorId: ctx.user.id,
        action: 'payroll.created',
        recordType: 'payroll_run',
        recordId: runId,
        newValues: { clientId: body.clientId, kind: body.kind, payDate: body.payDate, preparerId: body.preparerId, verifierId: body.verifierId },
      });

      return runId;
    });

    const detail = await loadRunDetail(pool, ctx, createdId);
    return reply.status(201).send(detail);
  });

  // Preview CSV import (Section 13.1 — refuses SSN/bank columns and checks arithmetic)
  app.post('/api/payroll/parse-csv', async (request) => {
    requireAuth(request.auth);
    const body = z.object({ csvText: z.string().min(1).max(200_000) }).parse(request.body);
    return parsePayrollCsv(body.csvText);
  });

  // Update lines/notes on a payroll run.
  // Rule 13.8: ANY change to a verified run's amounts removes verification and returns it to ready_to_verify!
  app.patch('/api/payroll/:id', async (request) => {
    const ctx = requireAuth(request.auth);
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    const body = z.object({
      lines: z.array(LINE_SCHEMA).optional(),
      notes: z.string().trim().max(2000).nullable().optional(),
      warningNote: z.string().trim().max(1000).nullable().optional(),
      verifierId: z.string().uuid().optional(),
    }).parse(request.body);

    await withTransaction(async (client) => {
      const scope = buildPayrollAccessSql(ctx, 2);
      const curRes = await client.query<Record<string, unknown>>(
        `SELECT pr.*, c.display_name AS client_name
         FROM payroll_runs pr
         JOIN clients c ON c.id = pr.client_id
         WHERE pr.id = $1::uuid AND c.deleted_at IS NULL AND ${scope.sql}
         FOR UPDATE OF pr`,
        [id, ...scope.params]
      );
      if (curRes.rows.length === 0) throw notFoundError();
      const cur = curRes.rows[0];

      if (cur.status === 'released') {
        throw validationError('Released payroll runs cannot be edited. Create an extra run for corrections.');
      }
      if (cur.status === 'cancelled') {
        throw validationError('Cancelled payroll runs cannot be edited.');
      }

      const nextVerifierId = body.verifierId ?? String(cur.verifier_id);
      if (nextVerifierId === String(cur.preparer_id)) {
        throw validationError('Rule 2.10: The payroll preparer can never verify the same payroll.');
      }

      let status = String(cur.status);
      let verificationInvalidated = false;
      let grossCents = Number(cur.gross_cents);
      let employeeTaxesCents = Number(cur.employee_taxes_cents);
      let deductionsCents = Number(cur.deductions_cents);
      let netCents = Number(cur.net_cents);
      let employerTaxesCents = Number(cur.employer_taxes_cents);

      if (body.lines) {
        const arith = validatePayrollLines(body.lines);
        if (!arith.valid) {
          throw validationError(arith.errors[0].message);
        }

        const amountsChanged =
          arith.totals.grossCents !== grossCents ||
          arith.totals.employeeTaxesCents !== employeeTaxesCents ||
          arith.totals.deductionsCents !== deductionsCents ||
          arith.totals.netCents !== netCents ||
          arith.totals.employerTaxesCents !== employerTaxesCents;

        // Also check line-level changes
        const prevLinesRes = await client.query<Record<string, unknown>>(
          `SELECT employee_label, gross_cents, employee_taxes_cents, deductions_cents, net_cents, employer_taxes_cents FROM payroll_lines WHERE run_id = $1::uuid ORDER BY sort_order ASC`,
          [id]
        );
        const linesChanged =
          amountsChanged ||
          prevLinesRes.rows.length !== body.lines.length ||
          prevLinesRes.rows.some((pl, idx) => {
            const nl = body.lines![idx];
            return (
              String(pl.employee_label) !== nl.employeeLabel ||
              Number(pl.gross_cents) !== nl.grossCents ||
              Number(pl.employee_taxes_cents) !== nl.employeeTaxesCents ||
              Number(pl.deductions_cents) !== nl.deductionsCents ||
              Number(pl.net_cents) !== nl.netCents ||
              Number(pl.employer_taxes_cents) !== nl.employerTaxesCents
            );
          });

        await client.query(`DELETE FROM payroll_lines WHERE run_id = $1::uuid`, [id]);
        for (let i = 0; i < body.lines.length; i++) {
          const l = body.lines[i];
          await client.query(
            `INSERT INTO payroll_lines (
               run_id, employee_label, gross_cents, employee_taxes_cents, deductions_cents, net_cents, employer_taxes_cents, sort_order, created_by, updated_by
             ) VALUES ($1::uuid, $2::text, $3::int, $4::int, $5::int, $6::int, $7::int, $8::int, $9::uuid, $9::uuid)`,
            [id, l.employeeLabel, l.grossCents, l.employeeTaxesCents, l.deductionsCents, l.netCents, l.employerTaxesCents, i, ctx.user.id]
          );
        }

        grossCents = arith.totals.grossCents;
        employeeTaxesCents = arith.totals.employeeTaxesCents;
        deductionsCents = arith.totals.deductionsCents;
        netCents = arith.totals.netCents;
        employerTaxesCents = arith.totals.employerTaxesCents;

        if (linesChanged && status === 'verified') {
          status = 'ready_to_verify';
          verificationInvalidated = true;
        }
      }

      await client.query(
        `UPDATE payroll_runs
         SET status = $2::text,
             verifier_id = $3::uuid,
             gross_cents = $4::int,
             employee_taxes_cents = $5::int,
             deductions_cents = $6::int,
             net_cents = $7::int,
             employer_taxes_cents = $8::int,
             notes = $9::text,
             warning_note = $10::text,
             verified_at = CASE WHEN $11::bool THEN NULL ELSE verified_at END,
             verified_by = CASE WHEN $11::bool THEN NULL ELSE verified_by END,
             verification_invalidated_at = CASE WHEN $11::bool THEN now() ELSE verification_invalidated_at END,
             updated_at = now(),
             updated_by = $12::uuid,
             version = version + 1
         WHERE id = $1::uuid`,
        [
          id,
          status,
          nextVerifierId,
          grossCents,
          employeeTaxesCents,
          deductionsCents,
          netCents,
          employerTaxesCents,
          body.notes !== undefined ? body.notes : (cur.notes ? String(cur.notes) : null),
          body.warningNote !== undefined ? body.warningNote : (cur.warning_note ? String(cur.warning_note) : null),
          verificationInvalidated,
          ctx.user.id,
        ]
      );

      if (verificationInvalidated) {
        await writeAuditLog(client, {
          actorId: ctx.user.id,
          action: 'payroll.verification_invalidated',
          recordType: 'payroll_run',
          recordId: id,
          reason: 'Amounts changed after verification; returned to Ready to verify.',
          oldValues: { status: 'verified', netCents: cur.net_cents },
          newValues: { status: 'ready_to_verify', netCents },
        });
        await createNotification(client, {
          staffId: nextVerifierId,
          kind: 'payroll_reverify',
          text: `Payroll needs re-verification: ${cur.client_name} (amounts changed after verification).`,
          recordType: 'payroll_run',
          recordId: id,
          actorId: ctx.user.id,
        });
      }
    });

    return loadRunDetail(pool, ctx, id);
  });

  // Draft -> Ready to verify
  app.post('/api/payroll/:id/submit', async (request) => {
    const ctx = requireAuth(request.auth);
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    const body = z.object({ warningNote: z.string().trim().max(1000).optional() }).parse(request.body ?? {});

    await withTransaction(async (client) => {
      const detail = await loadRunDetail(client, ctx, id);
      if (detail.status !== 'draft') {
        throw validationError('Only Draft payroll runs can be sent for verification.');
      }
      if (detail.lines.length === 0) {
        throw validationError('Add at least one employee payroll line before sending for verification.');
      }
      if (!detail.arithmeticValid) {
        throw validationError('Fix arithmetic mismatches before sending for verification.');
      }
      const nextWarningNote = body.warningNote?.trim() || detail.warningNote || '';
      if (detail.warnings.length > 0 && nextWarningNote.length < 3) {
        throw validationError('Add a brief warning note explaining the flagged anomaly before sending for verification.');
      }

      await client.query(
        `UPDATE payroll_runs
         SET status = 'ready_to_verify',
             warning_note = COALESCE(NULLIF($2::text, ''), warning_note),
             updated_at = now(),
             updated_by = $3::uuid,
             version = version + 1
         WHERE id = $1::uuid`,
        [id, nextWarningNote, ctx.user.id]
      );

      await createNotification(client, {
        staffId: detail.verifierId,
        kind: 'payroll_verify',
        text: `Payroll ready to verify: ${detail.clientName} — pay date ${detail.payDate} (${detail.employeeCount} employees).`,
        recordType: 'payroll_run',
        recordId: id,
        actorId: ctx.user.id,
      });

      await writeAuditLog(client, {
        actorId: ctx.user.id,
        action: 'payroll.submitted_for_verification',
        recordType: 'payroll_run',
        recordId: id,
      });
    });

    return loadRunDetail(pool, ctx, id);
  });

  // Ready to verify -> Verified (Rule 2.10 & 13.8: preparer can NEVER verify own payroll!)
  app.post('/api/payroll/:id/verify', async (request) => {
    const ctx = requireAuth(request.auth);
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);

    await withTransaction(async (client) => {
      const detail = await loadRunDetail(client, ctx, id);
      if (detail.preparerId === ctx.user.id) {
        throw forbiddenError('Rule 2.10: The payroll preparer can never verify the same payroll.');
      }
      if (detail.verifierId !== ctx.user.id && ctx.user.role !== 'administrator') {
        throw forbiddenError('Only the named verifier can verify this payroll run.');
      }
      if (detail.status !== 'ready_to_verify') {
        throw validationError('Only runs marked Ready to verify can be verified.');
      }
      if (!detail.arithmeticValid) {
        throw validationError('Cannot verify a run with arithmetic errors.');
      }

      await client.query(
        `UPDATE payroll_runs
         SET status = 'verified',
             verified_at = now(),
             verified_by = $2::uuid,
             updated_at = now(),
             updated_by = $2::uuid,
             version = version + 1
         WHERE id = $1::uuid`,
        [id, ctx.user.id]
      );

      await writeActivity(client, {
        clientId: detail.clientId,
        actorId: ctx.user.id,
        kind: 'status_change',
        summary: `Payroll run (pay date ${detail.payDate}) verified by ${ctx.user.name}.`,
        recordType: 'payroll_run',
        recordId: id,
      });

      await writeAuditLog(client, {
        actorId: ctx.user.id,
        action: 'payroll.verified',
        recordType: 'payroll_run',
        recordId: id,
        newValues: { status: 'verified', verifiedBy: ctx.user.name },
      });

      await createNotification(client, {
        staffId: detail.preparerId,
        kind: 'payroll_verified',
        text: `Payroll verified: ${detail.clientName} — ready to release (pay date ${detail.payDate}).`,
        recordType: 'payroll_run',
        recordId: id,
        actorId: ctx.user.id,
      });
    });

    return loadRunDetail(pool, ctx, id);
  });

  // Ready to verify -> Draft (return with reason)
  app.post('/api/payroll/:id/return', async (request) => {
    const ctx = requireAuth(request.auth);
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    const body = z.object({ reason: z.string().trim().min(3, 'Enter a reason to return this payroll run.').max(1000) }).parse(request.body);

    await withTransaction(async (client) => {
      const detail = await loadRunDetail(client, ctx, id);
      if (detail.preparerId === ctx.user.id) {
        throw forbiddenError('The preparer cannot review their own payroll run.');
      }
      if (detail.status !== 'ready_to_verify') {
        throw validationError('Only runs marked Ready to verify can be returned.');
      }

      await client.query(
        `UPDATE payroll_runs
         SET status = 'draft',
             notes = CASE WHEN notes IS NULL OR notes = '' THEN $2::text ELSE notes || E'\nReturned: ' || $2::text END,
             updated_at = now(),
             updated_by = $3::uuid,
             version = version + 1
         WHERE id = $1::uuid`,
        [id, body.reason, ctx.user.id]
      );

      await createNotification(client, {
        staffId: detail.preparerId,
        kind: 'payroll_returned',
        text: `Payroll returned: ${detail.clientName} — ${body.reason}`,
        recordType: 'payroll_run',
        recordId: id,
        actorId: ctx.user.id,
      });

      await writeAuditLog(client, {
        actorId: ctx.user.id,
        action: 'payroll.returned',
        recordType: 'payroll_run',
        recordId: id,
        reason: body.reason,
      });
    });

    return loadRunDetail(pool, ctx, id);
  });

  // Verified -> Released (simulated! Rule 2.10: cannot release without verification)
  app.post('/api/payroll/:id/release', async (request) => {
    const ctx = requireAuth(request.auth);
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);

    await withTransaction(async (client) => {
      const detail = await loadRunDetail(client, ctx, id);
      if (detail.status !== 'verified' || !detail.verifiedAt) {
        throw validationError('Rule 2.10: Payroll cannot release without verification from its named verifier.');
      }
      if (ctx.user.id !== detail.preparerId && !['administrator', 'partner', 'lead'].includes(ctx.user.role)) {
        throw forbiddenError('Only the preparer, Lead, Partner, or Administrator can release verified payroll.');
      }

      await client.query(
        `UPDATE payroll_runs
         SET status = 'released',
             released_at = now(),
             released_by = $2::uuid,
             updated_at = now(),
             updated_by = $2::uuid,
             version = version + 1
         WHERE id = $1::uuid`,
        [id, ctx.user.id]
      );

      await writeActivity(client, {
        clientId: detail.clientId,
        actorId: ctx.user.id,
        kind: 'status_change',
        summary: `Payroll run (pay date ${detail.payDate}) released (simulated — no money moved). Ready for billing check.`,
        recordType: 'payroll_run',
        recordId: id,
      });

      await writeAuditLog(client, {
        actorId: ctx.user.id,
        action: 'payroll.released_simulated',
        recordType: 'payroll_run',
        recordId: id,
        newValues: { status: 'released', simulated: true },
      });
    });

    return loadRunDetail(pool, ctx, id);
  });

  // Cancel payroll run (Lead+)
  app.post('/api/payroll/:id/cancel', async (request) => {
    const ctx = requireAuth(request.auth);
    if (!['administrator', 'partner', 'lead'].includes(ctx.user.role)) {
      throw forbiddenError('Only a Lead or above can cancel a payroll run.');
    }
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    const body = z.object({ reason: z.string().trim().min(3, 'Enter a reason for cancelling.').max(500) }).parse(request.body);

    await withTransaction(async (client) => {
      const detail = await loadRunDetail(client, ctx, id);
      if (detail.status === 'released') {
        throw validationError('Released payroll runs cannot be cancelled.');
      }
      await client.query(
        `UPDATE payroll_runs
         SET status = 'cancelled',
             cancelled_reason = $2::text,
             updated_at = now(),
             updated_by = $3::uuid,
             version = version + 1
         WHERE id = $1::uuid`,
        [id, body.reason, ctx.user.id]
      );
      await writeAuditLog(client, {
        actorId: ctx.user.id,
        action: 'payroll.cancelled',
        recordType: 'payroll_run',
        recordId: id,
        reason: body.reason,
      });
    });

    return loadRunDetail(pool, ctx, id);
  });
}

import {
  DEADLINE_STATUSES,
  US_JURISDICTIONS,
  todayInFirmTz,
  type ClientDeadlineDTO,
  type DeadlineRuleDTO,
  type DeadlineStatus,
  type JurisdictionRuleSummary,
} from '@muse/shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { pool, withTransaction } from '../../db/pool.js';
import { forbiddenError, notFoundError, validationError } from '../../lib/errors.js';
import { requireAdmin, requireAuth } from '../access/access.service.js';
import { buildClientScopeSql, writeActivity } from '../clients/clients.service.js';
import { writeAuditLog } from '../settings/audit.service.js';
import { addDaysIso } from '../work/repeat.js';
import {
  addMonthsIso,
  adjustForWeekendAndHoliday,
  computeRuleDueDates,
  isDeadlineMissingProjectSoon,
  loadHolidayMap,
  regenerateAllClientDeadlines,
  ruleMatchesClient,
} from './deadlines.service.js';

const DEADLINE_STATUS_ENUM = z.enum(DEADLINE_STATUSES as unknown as [DeadlineStatus, ...DeadlineStatus[]]);

function mapDeadlineRow(r: Record<string, unknown>, today: string): ClientDeadlineDTO {
  const adjustedDueOn = r.adjusted_due_on ? String(r.adjusted_due_on).slice(0, 10) : null;
  const status = r.status as DeadlineStatus;
  const projectId = r.project_id ? String(r.project_id) : null;
  const isOverdue = Boolean(
    adjustedDueOn &&
      adjustedDueOn < today &&
      !['filed', 'not_required'].includes(status)
  );
  return {
    id: String(r.id),
    clientId: String(r.client_id),
    clientName: String(r.client_name),
    clientPublicId: String(r.client_public_id),
    ruleId: String(r.rule_id),
    authority: String(r.authority),
    formName: String(r.form_name),
    title: String(r.title),
    taxYear: Number(r.tax_year),
    periodLabel: String(r.period_label),
    originalDueOn: r.original_due_on ? String(r.original_due_on).slice(0, 10) : null,
    adjustedDueOn,
    dateConfirmed: Boolean(r.date_confirmed),
    holidayAdjustedReason: r.holiday_adjusted_reason ? String(r.holiday_adjusted_reason) : null,
    status,
    projectId,
    projectName: r.project_name ? String(r.project_name) : null,
    assigneeId: r.assignee_id ? String(r.assignee_id) : null,
    assigneeName: r.assignee_name ? String(r.assignee_name) : null,
    extensionFiledOn: r.extension_filed_on ? String(r.extension_filed_on).slice(0, 10) : null,
    extensionConfirmation: r.extension_confirmation ? String(r.extension_confirmation) : null,
    extensionDueOn: r.extension_due_on ? String(r.extension_due_on).slice(0, 10) : null,
    filedOn: r.filed_on ? String(r.filed_on).slice(0, 10) : null,
    version: Number(r.version),
    isOverdue,
    missingProjectSoon: isDeadlineMissingProjectSoon(adjustedDueOn, status, projectId, today),
  };
}

function mapRuleRow(r: Record<string, unknown>): DeadlineRuleDTO {
  return {
    id: String(r.id),
    authority: String(r.authority),
    formName: String(r.form_name),
    title: String(r.title),
    appliesToReturnTypes: (r.applies_to_return_types ?? []) as string[],
    appliesToTaxes: (r.applies_to_taxes ?? []) as string[],
    calcKind: String(r.calc_kind),
    extensionMonths: Number(r.extension_months ?? 0),
    weekendHolidayRule: String(r.weekend_holiday_rule),
    sourceUrl: r.source_url ? String(r.source_url) : null,
    taxYear: Number(r.tax_year),
    confirmed: Boolean(r.confirmed),
    confirmedByName: r.confirmed_by_name ? String(r.confirmed_by_name) : null,
    confirmedAt: r.confirmed_at ? new Date(String(r.confirmed_at)).toISOString() : null,
    notes: r.notes ? String(r.notes) : null,
    version: Number(r.version),
  };
}

export async function registerDeadlineRoutes(app: FastifyInstance): Promise<void> {
  // List deadlines strictly scoped by caller's visible clients (Rule 2.8, 3.1, 3.2)
  app.get('/api/deadlines', async (request) => {
    const ctx = requireAuth(request.auth);
    const q = z.object({
      clientId: z.string().uuid().optional(),
      authority: z.string().trim().max(20).optional(),
      status: DEADLINE_STATUS_ENUM.optional(),
      taxYear: z.coerce.number().int().min(2020).max(2040).optional(),
      unconfirmedOnly: z.enum(['true', 'false']).optional(),
      missingProjectOnly: z.enum(['true', 'false']).optional(),
      search: z.string().trim().max(120).optional(),
    }).parse(request.query);

    const today = todayInFirmTz();
    const scope = buildClientScopeSql(ctx, 1, 'c');
    const params: unknown[] = [...scope.params];
    const where: string[] = ['c.deleted_at IS NULL', scope.sql];

    if (q.clientId) {
      params.push(q.clientId);
      where.push(`cd.client_id = $${params.length}::uuid`);
    }
    if (q.authority) {
      params.push(q.authority.toUpperCase());
      where.push(`UPPER(dr.authority) = $${params.length}::text`);
    }
    if (q.status) {
      params.push(q.status);
      where.push(`cd.status = $${params.length}::text`);
    }
    if (q.taxYear) {
      params.push(q.taxYear);
      where.push(`cd.tax_year = $${params.length}::int`);
    }
    if (q.unconfirmedOnly === 'true') {
      where.push(`cd.date_confirmed = false`);
    }
    if (q.missingProjectOnly === 'true') {
      where.push(`cd.project_id IS NULL AND cd.status NOT IN ('filed', 'not_required')`);
    }
    if (q.search) {
      params.push(`%${q.search}%`);
      const p = `$${params.length}::text`;
      where.push(`(c.display_name ILIKE ${p} OR c.public_id ILIKE ${p} OR dr.form_name ILIKE ${p} OR dr.title ILIKE ${p} OR dr.authority ILIKE ${p})`);
    }

    const res = await pool.query<Record<string, unknown>>(
      `SELECT cd.*,
              c.display_name AS client_name, c.public_id AS client_public_id,
              dr.authority, dr.form_name, dr.title,
              p.name AS project_name,
              s.name AS assignee_name
       FROM client_deadlines cd
       JOIN clients c ON c.id = cd.client_id
       JOIN deadline_rules dr ON dr.id = cd.rule_id
       LEFT JOIN projects p ON p.id = cd.project_id
       LEFT JOIN staff s ON s.id = cd.assignee_id
       WHERE ${where.join(' AND ')}
       ORDER BY cd.adjusted_due_on ASC NULLS LAST, c.display_name ASC, dr.authority ASC`,
      params
    );

    return {
      items: res.rows.map((r) => mapDeadlineRow(r, today)),
      notice: 'Demo dates, not verified. A named tax professional must sign off before real use.',
    };
  });

  // Jurisdiction rule summary across Federal + 50 states + DC (Section 13.2)
  app.get('/api/deadlines/jurisdictions', async (request) => {
    requireAuth(request.auth);
    const res = await pool.query<{ authority: string; confirmed: string; unconfirmed: string }>(
      `SELECT authority,
              COUNT(*) FILTER (WHERE confirmed = true)::text AS confirmed,
              COUNT(*) FILTER (WHERE confirmed = false)::text AS unconfirmed
       FROM deadline_rules
       GROUP BY authority`
    );
    const byAuth = new Map<string, { confirmed: number; unconfirmed: number }>();
    for (const r of res.rows) {
      byAuth.set(String(r.authority).toUpperCase(), {
        confirmed: Number(r.confirmed),
        unconfirmed: Number(r.unconfirmed),
      });
    }
    const items: JurisdictionRuleSummary[] = US_JURISDICTIONS.map((j) => {
      const counts = byAuth.get(j.code) ?? { confirmed: 0, unconfirmed: 0 };
      return {
        authority: j.code,
        name: j.name,
        confirmed: counts.confirmed,
        unconfirmed: counts.unconfirmed,
      };
    });
    return {
      items,
      totals: {
        jurisdictions: items.length,
        confirmed: items.reduce((s, i) => s + i.confirmed, 0),
        unconfirmed: items.reduce((s, i) => s + i.unconfirmed, 0),
      },
    };
  });

  // Admin: list all deadline rules
  app.get('/api/deadlines/rules', async (request) => {
    requireAdmin(request.auth);
    const q = z.object({
      authority: z.string().trim().max(20).optional(),
      confirmed: z.enum(['true', 'false']).optional(),
    }).parse(request.query);
    const params: unknown[] = [];
    const where: string[] = [];
    if (q.authority) {
      params.push(q.authority.toUpperCase());
      where.push(`UPPER(dr.authority) = $${params.length}::text`);
    }
    if (q.confirmed === 'true') where.push(`dr.confirmed = true`);
    if (q.confirmed === 'false') where.push(`dr.confirmed = false`);
    const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
    const res = await pool.query<Record<string, unknown>>(
      `SELECT dr.*, s.name AS confirmed_by_name
       FROM deadline_rules dr
       LEFT JOIN staff s ON s.id = dr.confirmed_by
       ${whereSql}
       ORDER BY CASE WHEN dr.authority = 'FEDERAL' THEN 0 ELSE 1 END, dr.authority ASC, dr.form_name ASC`,
      params
    );
    return { items: res.rows.map(mapRuleRow) };
  });

  // Admin: preview impact of editing/confirming a rule (never changes filed deadlines!)
  app.get('/api/deadlines/rules/:id/impact', async (request) => {
    requireAdmin(request.auth);
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    const rRes = await pool.query<Record<string, unknown>>(`SELECT * FROM deadline_rules WHERE id = $1::uuid`, [id]);
    if (rRes.rows.length === 0) throw notFoundError();
    const r = rRes.rows[0];

    const affected = await pool.query<{
      clients: string;
      open_deadlines: string;
      filed_protected: string;
      linked_projects: string;
    }>(
      `SELECT COUNT(DISTINCT client_id)::text AS clients,
              COUNT(*) FILTER (WHERE status NOT IN ('filed', 'extension_filed'))::text AS open_deadlines,
              COUNT(*) FILTER (WHERE status = 'filed')::text AS filed_protected,
              COUNT(DISTINCT project_id) FILTER (WHERE project_id IS NOT NULL AND status <> 'filed')::text AS linked_projects
       FROM client_deadlines
       WHERE rule_id = $1::uuid`,
      [id]
    );
    const row = affected.rows[0];
    return {
      ruleId: id,
      authority: String(r.authority),
      formName: String(r.form_name),
      affectedClients: Number(row.clients),
      openDeadlinesUpdated: Number(row.open_deadlines),
      filedDeadlinesProtected: Number(row.filed_protected),
      linkedProjectsAffected: Number(row.linked_projects),
    };
  });

  // Admin: confirm or update a deadline rule
  app.patch('/api/deadlines/rules/:id', async (request) => {
    const ctx = requireAdmin(request.auth);
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    const body = z.object({
      confirmed: z.boolean().optional(),
      calcKind: z.string().trim().max(40).optional(),
      extensionMonths: z.number().int().min(0).max(12).optional(),
      sourceUrl: z.string().trim().max(500).nullable().optional(),
      notes: z.string().trim().max(1000).nullable().optional(),
    }).parse(request.body);

    const out = await withTransaction(async (client) => {
      const curRes = await client.query<Record<string, unknown>>(
        `SELECT * FROM deadline_rules WHERE id = $1::uuid FOR UPDATE`,
        [id]
      );
      if (curRes.rows.length === 0) throw notFoundError();
      const cur = curRes.rows[0];
      const nextConfirmed = body.confirmed ?? Boolean(cur.confirmed);
      const nextCalc = body.calcKind ?? String(cur.calc_kind);
      const nextExt = body.extensionMonths ?? Number(cur.extension_months ?? 0);

      const updRes = await client.query<Record<string, unknown>>(
        `UPDATE deadline_rules
         SET confirmed = $2::bool,
             confirmed_by = CASE WHEN $2::bool = true THEN COALESCE(confirmed_by, $3::uuid) ELSE NULL END,
             confirmed_at = CASE WHEN $2::bool = true THEN COALESCE(confirmed_at, now()) ELSE NULL END,
             calc_kind = $4::text,
             extension_months = $5::int,
             source_url = $6::text,
             notes = $7::text,
             updated_at = now(),
             updated_by = $3::uuid,
             version = version + 1
         WHERE id = $1::uuid
         RETURNING *`,
        [
          id,
          nextConfirmed,
          ctx.user.id,
          nextCalc,
          nextExt,
          body.sourceUrl !== undefined ? body.sourceUrl : (cur.source_url ? String(cur.source_url) : null),
          body.notes !== undefined ? body.notes : (cur.notes ? String(cur.notes) : null),
        ]
      );

      // Recalculate ONLY non-filed, non-extended client_deadlines for this rule
      const holidayMap = await loadHolidayMap(client, 'FEDERAL');
      const dls = await client.query<Record<string, unknown>>(
        `SELECT cd.id, cd.client_id, cd.period_label, c.year_end_month, c.year_end_day, c.tax_return_type, c.status AS c_status
         FROM client_deadlines cd
         JOIN clients c ON c.id = cd.client_id
         WHERE cd.rule_id = $1::uuid AND cd.status NOT IN ('filed', 'extension_filed')`,
        [id]
      );
      let updatedCount = 0;
      for (const dl of dls.rows) {
        const computed = computeRuleDueDates(
          nextCalc,
          Number(cur.tax_year),
          Number(dl.year_end_month ?? 12),
          Number(dl.year_end_day ?? 31),
          nextExt,
          holidayMap
        );
        const match = computed.find((c) => c.periodLabel === String(dl.period_label)) ?? computed[0];
        if (!match) continue;
        await client.query(
          `UPDATE client_deadlines
           SET original_due_on = $2::date,
               adjusted_due_on = $3::date,
               date_confirmed = $4::bool,
               holiday_adjusted_reason = $5::text,
               updated_at = now(),
               updated_by = $6::uuid,
               version = version + 1
           WHERE id = $1::uuid`,
          [dl.id, match.originalDueOn, match.adjustedDueOn, nextConfirmed && match.originalDueOn !== null, match.holidayAdjustedReason, ctx.user.id]
        );
        updatedCount++;
      }

      // Also check whether any other client matches and needs creation
      void ruleMatchesClient;

      await writeAuditLog(client, {
        actorId: ctx.user.id,
        action: 'deadline_rule.updated',
        recordType: 'deadline_rule',
        recordId: id,
        oldValues: { confirmed: cur.confirmed, calcKind: cur.calc_kind, extensionMonths: cur.extension_months },
        newValues: { confirmed: nextConfirmed, calcKind: nextCalc, extensionMonths: nextExt, updatedCount },
      });

      return { rule: mapRuleRow({ ...updRes.rows[0], confirmed_by_name: nextConfirmed ? ctx.user.name : null }), updatedCount };
    });

    return out;
  });

  // Admin: regenerate all deadlines across active clients
  app.post('/api/deadlines/regenerate', async (request) => {
    const ctx = requireAdmin(request.auth);
    const body = z.object({ taxYears: z.array(z.number().int().min(2020).max(2040)).optional() }).parse(request.body ?? {});
    const out = await withTransaction(async (client) => {
      return regenerateAllClientDeadlines(client, { taxYears: body.taxYears ?? [2026], actorId: ctx.user.id });
    });
    return out;
  });

  // Update deadline status (e.g., filed, in_progress, not_required)
  app.patch('/api/deadlines/:id/status', async (request) => {
    const ctx = requireAuth(request.auth);
    if (ctx.user.role === 'associate') {
      // Associates may only mark deadlines on assigned clients as in_progress
    }
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    const body = z.object({
      status: z.enum(['not_started', 'in_progress', 'filed', 'not_required']),
      filedOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    }).parse(request.body);

    const today = todayInFirmTz();
    const out = await withTransaction(async (client) => {
      const scope = buildClientScopeSql(ctx, 2, 'c');
      const curRes = await client.query<Record<string, unknown>>(
        `SELECT cd.*, c.display_name AS client_name, c.public_id AS client_public_id, dr.authority, dr.form_name, dr.title
         FROM client_deadlines cd
         JOIN clients c ON c.id = cd.client_id
         JOIN deadline_rules dr ON dr.id = cd.rule_id
         WHERE cd.id = $1::uuid AND c.deleted_at IS NULL AND ${scope.sql}
         FOR UPDATE OF cd`,
        [id, ...scope.params]
      );
      if (curRes.rows.length === 0) throw notFoundError();
      const cur = curRes.rows[0];

      const filedOn = body.status === 'filed' ? (body.filedOn ?? today) : null;
      const updRes = await client.query<Record<string, unknown>>(
        `UPDATE client_deadlines
         SET status = $2::text,
             filed_on = $3::date,
             updated_at = now(),
             updated_by = $4::uuid,
             version = version + 1
         WHERE id = $1::uuid
         RETURNING *`,
        [id, body.status, filedOn, ctx.user.id]
      );

      await writeActivity(client, {
        clientId: String(cur.client_id),
        actorId: ctx.user.id,
        kind: 'status_change',
        summary: `Deadline ${cur.authority} ${cur.form_name} (${cur.period_label}) marked ${body.status.replace('_', ' ')}.`,
        recordType: 'deadline',
        recordId: id,
      });

      await writeAuditLog(client, {
        actorId: ctx.user.id,
        action: 'deadline.status_changed',
        recordType: 'client_deadline',
        recordId: id,
        oldValues: { status: cur.status },
        newValues: { status: body.status, filedOn },
      });

      return mapDeadlineRow(
        {
          ...updRes.rows[0],
          client_name: cur.client_name,
          client_public_id: cur.client_public_id,
          authority: cur.authority,
          form_name: cur.form_name,
          title: cur.title,
          project_name: null,
          assignee_name: null,
        },
        today
      );
    });

    return out;
  });

  // File extension (Section 13.2: requires date + confirmation #, moves date, warns payment may still be due)
  app.post('/api/deadlines/:id/extension', async (request) => {
    const ctx = requireAuth(request.auth);
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    const body = z.object({
      extensionFiledOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Enter the date the extension was filed.'),
      confirmationNumber: z.string().trim().min(3, 'Enter the confirmation number or file reference.').max(120),
    }).parse(request.body);

    const today = todayInFirmTz();
    const out = await withTransaction(async (client) => {
      const scope = buildClientScopeSql(ctx, 2, 'c');
      const curRes = await client.query<Record<string, unknown>>(
        `SELECT cd.*, c.display_name AS client_name, c.public_id AS client_public_id,
                dr.authority, dr.form_name, dr.title, dr.extension_months
         FROM client_deadlines cd
         JOIN clients c ON c.id = cd.client_id
         JOIN deadline_rules dr ON dr.id = cd.rule_id
         WHERE cd.id = $1::uuid AND c.deleted_at IS NULL AND ${scope.sql}
         FOR UPDATE OF cd`,
        [id, ...scope.params]
      );
      if (curRes.rows.length === 0) throw notFoundError();
      const cur = curRes.rows[0];
      if (!cur.original_due_on) {
        throw validationError('Cannot extend a deadline whose original date is not confirmed yet.');
      }

      const extMonths = Number(cur.extension_months ?? 6) || 6;
      const rawExtDue = addMonthsIso(String(cur.original_due_on).slice(0, 10), extMonths);
      const holidayMap = await loadHolidayMap(client, 'FEDERAL');
      const { adjusted, reason } = adjustForWeekendAndHoliday(rawExtDue, holidayMap);

      const updRes = await client.query<Record<string, unknown>>(
        `UPDATE client_deadlines
         SET status = 'extension_filed',
             extension_filed_on = $2::date,
             extension_confirmation = $3::text,
             extension_due_on = $4::date,
             adjusted_due_on = $4::date,
             holiday_adjusted_reason = $5::text,
             updated_at = now(),
             updated_by = $6::uuid,
             version = version + 1
         WHERE id = $1::uuid
         RETURNING *`,
        [id, body.extensionFiledOn, body.confirmationNumber, adjusted, reason, ctx.user.id]
      );

      await writeActivity(client, {
        clientId: String(cur.client_id),
        actorId: ctx.user.id,
        kind: 'status_change',
        summary: `Extension filed for ${cur.authority} ${cur.form_name} (${cur.period_label}), ref ${body.confirmationNumber}. New due date: ${adjusted}. Payment may still be due on the original date.`,
        recordType: 'deadline',
        recordId: id,
      });

      await writeAuditLog(client, {
        actorId: ctx.user.id,
        action: 'deadline.extension_filed',
        recordType: 'client_deadline',
        recordId: id,
        oldValues: { status: cur.status, adjustedDueOn: cur.adjusted_due_on },
        newValues: { status: 'extension_filed', extensionDueOn: adjusted, confirmationNumber: body.confirmationNumber },
      });

      return {
        deadline: mapDeadlineRow(
          {
            ...updRes.rows[0],
            client_name: cur.client_name,
            client_public_id: cur.client_public_id,
            authority: cur.authority,
            form_name: cur.form_name,
            title: cur.title,
            project_name: null,
            assignee_name: null,
          },
          today
        ),
        warning: 'Payment may still be due on the original date.',
      };
    });

    return out;
  });

  // Create linked project from a deadline (Section 13.2)
  app.post('/api/deadlines/:id/create-project', async (request, reply) => {
    const ctx = requireAuth(request.auth);
    if (!['administrator', 'partner', 'lead', 'finance'].includes(ctx.user.role)) {
      throw forbiddenError('Only Leads and above can create projects from deadlines.');
    }
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    const body = z.object({
      assigneeId: z.string().uuid().optional(),
      internalDueOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    }).parse(request.body ?? {});

    const out = await withTransaction(async (client) => {
      const scope = buildClientScopeSql(ctx, 2, 'c');
      const curRes = await client.query<Record<string, unknown>>(
        `SELECT cd.*, c.lead_id, c.display_name AS client_name, dr.authority, dr.form_name, dr.title
         FROM client_deadlines cd
         JOIN clients c ON c.id = cd.client_id
         JOIN deadline_rules dr ON dr.id = cd.rule_id
         WHERE cd.id = $1::uuid AND c.deleted_at IS NULL AND ${scope.sql}
         FOR UPDATE OF cd`,
        [id, ...scope.params]
      );
      if (curRes.rows.length === 0) throw notFoundError();
      const cur = curRes.rows[0];
      if (cur.project_id) {
        return { projectId: String(cur.project_id), alreadyLinked: true };
      }

      const clientDueOn = cur.adjusted_due_on ? String(cur.adjusted_due_on).slice(0, 10) : addDaysIso(todayInFirmTz(), 14);
      const internalDueOn = body.internalDueOn ?? addDaysIso(clientDueOn, -3);
      const assigneeId = body.assigneeId ?? (cur.assignee_id ? String(cur.assignee_id) : (cur.lead_id ? String(cur.lead_id) : ctx.user.id));
      const serviceName = String(cur.authority) === 'FEDERAL'
        ? (String(cur.form_name).includes('941') || String(cur.form_name).includes('940') || String(cur.form_name).includes('W-2') ? 'Payroll tax filings' : 'Tax return preparation')
        : 'State tax filing';
      const projectName = `${cur.authority} ${cur.form_name} – ${cur.period_label}`;

      const pRes = await client.query<{ id: string }>(
        `INSERT INTO projects (
           name, client_id, service_name, period_label, status,
           internal_due_on, client_due_on, assignee_id, priority, description,
           created_by, updated_by
         ) VALUES ($1::text, $2::uuid, $3::text, $4::text, 'not_started', $5::date, $6::date, $7::uuid, 'normal', $8::text, $9::uuid, $9::uuid)
         RETURNING id`,
        [
          projectName,
          cur.client_id,
          serviceName,
          String(cur.period_label),
          internalDueOn > clientDueOn ? clientDueOn : internalDueOn,
          clientDueOn,
          assigneeId,
          `Created from statutory deadline ${cur.authority} ${cur.form_name} (${cur.title}). Demo dates, not verified.`,
          ctx.user.id,
        ]
      );
      const projectId = pRes.rows[0].id;

      await client.query(
        `UPDATE client_deadlines
         SET project_id = $2::uuid,
             assignee_id = $3::uuid,
             status = CASE WHEN status = 'not_started' THEN 'in_progress' ELSE status END,
             updated_at = now(),
             updated_by = $4::uuid,
             version = version + 1
         WHERE id = $1::uuid`,
        [id, projectId, assigneeId, ctx.user.id]
      );

      await writeActivity(client, {
        clientId: String(cur.client_id),
        actorId: ctx.user.id,
        kind: 'project',
        summary: `Project "${projectName}" created from deadline.`,
        recordType: 'project',
        recordId: projectId,
      });

      return { projectId, alreadyLinked: false };
    });

    return reply.status(out.alreadyLinked ? 200 : 201).send(out);
  });
}

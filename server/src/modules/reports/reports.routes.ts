import {
  escapeCsvCell,
  todayInFirmTz,
  type ProfitabilityReport,
  type ReceivablesReport,
  type RevenueReport,
  type Role,
  type TeamWorkloadRow,
  type WaitingOnClientRow,
  type WorkPerformanceReport,
} from '@muse/shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { pool } from '../../db/pool.js';
import { forbiddenError, notFoundError, validationError } from '../../lib/errors.js';
import { requireAuth } from '../access/access.service.js';
import { assertBillingRole, buildBillingClientScopeSql } from '../billing/billing.service.js';
import { buildClientScopeSql } from '../clients/clients.service.js';
import { writeAuditLog } from '../settings/audit.service.js';
import { addDaysIso } from '../work/repeat.js';
import { buildProjectScopeSql } from '../work/work.service.js';

function getDateRange(from?: string, to?: string): { from: string; to: string; prevFrom: string; prevTo: string } {
  const today = todayInFirmTz();
  const end = to ?? today;
  const start = from ?? addDaysIso(end, -29);
  const startMs = new Date(`${start}T12:00:00Z`).getTime();
  const endMs = new Date(`${end}T12:00:00Z`).getTime();
  const spanDays = Math.max(1, Math.round((endMs - startMs) / (1000 * 60 * 60 * 24)) + 1);
  const prevTo = addDaysIso(start, -1);
  const prevFrom = addDaysIso(prevTo, -(spanDays - 1));
  return { from: start, to: end, prevFrom, prevTo };
}

export async function registerReportRoutes(app: FastifyInstance): Promise<void> {
  // 1. Work Performance (Section 11.1 — scoped, excludes Cancelled, zero hours)
  app.get('/api/reports/work', async (request) => {
    const ctx = requireAuth(request.auth);
    const q = z.object({
      from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    }).parse(request.query);
    const { from, to, prevFrom, prevTo } = getDateRange(q.from, q.to);
    const today = todayInFirmTz();
    const scope = buildProjectScopeSql(ctx, 1, 'p');

    const res = await pool.query<Record<string, unknown>>(
      `SELECT p.id, p.status, p.service_name, p.start_on, p.created_at, p.completed_at, p.internal_due_on, p.client_due_on,
              p.assignee_id, s.name AS assignee_name, s.role AS assignee_role,
              p.client_id, c.display_name AS client_name
       FROM projects p
       JOIN staff s ON s.id = p.assignee_id
       LEFT JOIN clients c ON c.id = p.client_id
       WHERE p.deleted_at IS NULL AND p.status <> 'cancelled' AND ${scope.sql}`,
      scope.params
    );

    let completed = 0;
    let prevCompleted = 0;
    let onTimeClient = 0;
    let onTimeInternal = 0;
    let withClientDue = 0;
    let withInternalDue = 0;
    let daysSum = 0;
    let overdueOpen = 0;

    const personMap = new Map<string, { staffId: string; name: string; role: Role; completed: number; onTimeClient: number; overdueOpen: number }>();
    const clientMap = new Map<string, { clientId: string; clientName: string; completed: number; onTimeClient: number; overdueOpen: number }>();
    const svcMap = new Map<string, { serviceName: string; completed: number; onTimeClient: number; daysSum: number }>();

    for (const r of res.rows) {
      const pid = String(r.assignee_id);
      if (!personMap.has(pid)) {
        personMap.set(pid, { staffId: pid, name: String(r.assignee_name), role: r.assignee_role as Role, completed: 0, onTimeClient: 0, overdueOpen: 0 });
      }
      const pEntry = personMap.get(pid)!;
      const cid = r.client_id ? String(r.client_id) : null;
      if (cid && !clientMap.has(cid)) {
        clientMap.set(cid, { clientId: cid, clientName: String(r.client_name ?? 'Client'), completed: 0, onTimeClient: 0, overdueOpen: 0 });
      }
      const svc = String(r.service_name ?? 'Internal');
      if (!svcMap.has(svc)) {
        svcMap.set(svc, { serviceName: svc, completed: 0, onTimeClient: 0, daysSum: 0 });
      }

      const compIso = r.completed_at ? todayInFirmTz(new Date(String(r.completed_at))) : null;
      const clientDue = r.client_due_on ? String(r.client_due_on).slice(0, 10) : null;
      const internalDue = r.internal_due_on ? String(r.internal_due_on).slice(0, 10) : null;

      if (r.status === 'completed' && compIso) {
        if (compIso >= from && compIso <= to) {
          completed++;
          pEntry.completed++;
          if (cid) clientMap.get(cid)!.completed++;
          svcMap.get(svc)!.completed++;

          const startIso = r.start_on ? String(r.start_on).slice(0, 10) : todayInFirmTz(new Date(String(r.created_at)));
          const durDays = Math.max(
            0,
            Math.round((new Date(`${compIso}T12:00:00Z`).getTime() - new Date(`${startIso}T12:00:00Z`).getTime()) / (1000 * 60 * 60 * 24))
          );
          daysSum += durDays;
          svcMap.get(svc)!.daysSum += durDays;

          if (clientDue) {
            withClientDue++;
            if (compIso <= clientDue) {
              onTimeClient++;
              pEntry.onTimeClient++;
              if (cid) clientMap.get(cid)!.onTimeClient++;
              svcMap.get(svc)!.onTimeClient++;
            }
          }
          if (internalDue) {
            withInternalDue++;
            if (compIso <= internalDue) onTimeInternal++;
          }
        } else if (compIso >= prevFrom && compIso <= prevTo) {
          prevCompleted++;
        }
      } else if (clientDue && clientDue < today) {
        overdueOpen++;
        pEntry.overdueOpen++;
        if (cid) clientMap.get(cid)!.overdueOpen++;
      }
    }

    const report: WorkPerformanceReport = {
      from,
      to,
      updatedAt: new Date().toISOString(),
      summary: {
        completed,
        prevCompleted,
        onTimeClientPct: withClientDue > 0 ? Math.round((onTimeClient / withClientDue) * 100) : 100,
        onTimeInternalPct: withInternalDue > 0 ? Math.round((onTimeInternal / withInternalDue) * 100) : 100,
        avgDaysToFinish: completed > 0 ? Math.round((daysSum / completed) * 10) / 10 : 0,
        overdueOpen,
      },
      byPerson: Array.from(personMap.values()).sort((a, b) => b.completed - a.completed || a.name.localeCompare(b.name)),
      byClient: Array.from(clientMap.values()).sort((a, b) => b.completed - a.completed || a.clientName.localeCompare(b.clientName)),
      byService: Array.from(svcMap.values())
        .map((s) => ({
          serviceName: s.serviceName,
          completed: s.completed,
          onTimeClient: s.onTimeClient,
          avgDays: s.completed > 0 ? Math.round((s.daysSum / s.completed) * 10) / 10 : 0,
        }))
        .sort((a, b) => b.completed - a.completed),
    };

    return report;
  });

  app.get('/api/reports/work/export', async (request, reply) => {
    const ctx = requireAuth(request.auth);
    const scope = buildProjectScopeSql(ctx, 1, 'p');
    const res = await pool.query<Record<string, unknown>>(
      `SELECT p.name, c.display_name AS client_name, p.service_name, p.status, s.name AS assignee_name, p.internal_due_on, p.client_due_on, p.completed_at
       FROM projects p
       JOIN staff s ON s.id = p.assignee_id
       LEFT JOIN clients c ON c.id = p.client_id
       WHERE p.deleted_at IS NULL AND p.status <> 'cancelled' AND ${scope.sql}
       ORDER BY p.client_due_on ASC NULLS LAST`,
      scope.params
    );

    await writeAuditLog(pool, {
      actorId: ctx.user.id,
      action: 'export.report_work',
      recordType: 'report',
      recordId: 'work_performance',
      newValues: { rowCount: res.rows.length },
      ip: request.ip,
    });

    const lines = [
      ['Project', 'Client', 'Service', 'Status', 'Assignee', 'Internal due', 'Client due', 'Completed'].map(escapeCsvCell).join(','),
      ...res.rows.map((r) =>
        [
          r.name,
          r.client_name ?? 'Internal',
          r.service_name ?? '',
          r.status,
          r.assignee_name,
          r.internal_due_on ? String(r.internal_due_on).slice(0, 10) : '',
          r.client_due_on ? String(r.client_due_on).slice(0, 10) : '',
          r.completed_at ? new Date(String(r.completed_at)).toISOString() : '',
        ]
          .map(escapeCsvCell)
          .join(',')
      ),
    ];
    reply
      .header('Content-Type', 'text/csv; charset=utf-8')
      .header('Content-Disposition', `attachment; filename="work-performance-${todayInFirmTz()}.csv"`)
      .send(lines.join('\r\n'));
  });

  // 2. Team Workload (Section 11.2 — never shows hours; locked tasks counted separately as Not ready yet)
  app.get('/api/reports/workload', async (request) => {
    const ctx = requireAuth(request.auth);
    if (ctx.user.role === 'associate') throw forbiddenError("You don't have access to this page.");

    const today = todayInFirmTz();
    const weekEnd = addDaysIso(today, 7);
    const nextWeekEnd = addDaysIso(today, 14);

    let staffWhere = 's.active = true';
    const params: unknown[] = [today, weekEnd, nextWeekEnd];
    if (ctx.user.role === 'lead') {
      params.push(ctx.user.id);
      staffWhere += ` AND (s.id = $${params.length}::uuid OR s.manager_id = $${params.length}::uuid)`;
    } else if (ctx.user.role === 'partner') {
      params.push(ctx.user.id);
      staffWhere += ` AND (s.id = $${params.length}::uuid OR s.manager_id = $${params.length}::uuid OR s.manager_id IN (SELECT id FROM staff WHERE manager_id = $${params.length}::uuid))`;
    }

    const res = await pool.query<Record<string, unknown>>(
      `SELECT s.id, s.name, s.role, s.open_task_limit,
              COUNT(t.id) FILTER (WHERE t.status = 'open' AND NOT EXISTS (
                SELECT 1 FROM task_links tl JOIN tasks bt ON bt.id = tl.waits_for_task_id WHERE tl.task_id = t.id AND bt.status <> 'done'
              ))::int AS open_tasks,
              COUNT(t.id) FILTER (WHERE t.status = 'open' AND EXISTS (
                SELECT 1 FROM task_links tl JOIN tasks bt ON bt.id = tl.waits_for_task_id WHERE tl.task_id = t.id AND bt.status <> 'done'
              ))::int AS not_ready_yet,
              COUNT(t.id) FILTER (WHERE t.status = 'open' AND t.due_on < $1::date AND NOT EXISTS (
                SELECT 1 FROM task_links tl JOIN tasks bt ON bt.id = tl.waits_for_task_id WHERE tl.task_id = t.id AND bt.status <> 'done'
              ))::int AS overdue_tasks,
              COUNT(t.id) FILTER (WHERE t.status = 'open' AND t.due_on BETWEEN $1::date AND $2::date AND NOT EXISTS (
                SELECT 1 FROM task_links tl JOIN tasks bt ON bt.id = tl.waits_for_task_id WHERE tl.task_id = t.id AND bt.status <> 'done'
              ))::int AS due_this_week,
              COUNT(t.id) FILTER (WHERE t.status = 'open' AND t.due_on > $2::date AND t.due_on <= $3::date AND NOT EXISTS (
                SELECT 1 FROM task_links tl JOIN tasks bt ON bt.id = tl.waits_for_task_id WHERE tl.task_id = t.id AND bt.status <> 'done'
              ))::int AS due_next_week,
              (SELECT COUNT(DISTINCT p2.id)::int FROM projects p2 WHERE p2.assignee_id = s.id AND p2.deleted_at IS NULL AND p2.status = 'waiting_on_client') AS waiting_on_clients
       FROM staff s
       LEFT JOIN tasks t ON t.assignee_id = s.id AND t.parent_task_id IS NULL
       LEFT JOIN projects p ON p.id = t.project_id AND p.deleted_at IS NULL AND p.status NOT IN ('completed', 'cancelled')
       WHERE ${staffWhere}
         AND (t.id IS NULL OR p.id IS NOT NULL)
       GROUP BY s.id
       ORDER BY open_tasks DESC, s.name ASC`,
      params
    );

    const items: TeamWorkloadRow[] = res.rows.map((r) => {
      const openTasks = Number(r.open_tasks ?? 0);
      const limit = Number(r.open_task_limit ?? 25);
      const loadStatus: TeamWorkloadRow['loadStatus'] =
        openTasks > limit ? 'over_limit' : openTasks >= Math.ceil(limit * 0.8) ? 'near_limit' : 'normal';
      return {
        staffId: String(r.id),
        name: String(r.name),
        role: r.role as Role,
        openTasks,
        overdueTasks: Number(r.overdue_tasks ?? 0),
        dueThisWeek: Number(r.due_this_week ?? 0),
        dueNextWeek: Number(r.due_next_week ?? 0),
        waitingOnClients: Number(r.waiting_on_clients ?? 0),
        notReadyYet: Number(r.not_ready_yet ?? 0),
        openTaskLimit: limit,
        loadStatus,
      };
    });

    return { updatedAt: new Date().toISOString(), items };
  });

  app.post('/api/reports/workload/reassign', async (request) => {
    const ctx = requireAuth(request.auth);
    if (!['administrator', 'partner', 'lead', 'finance'].includes(ctx.user.role)) {
      throw forbiddenError();
    }
    const body = z.object({
      fromStaffId: z.string().uuid(),
      toStaffId: z.string().uuid(),
    }).parse(request.body);

    const targetRes = await pool.query<{ id: string; manager_id: string | null; role: Role; active: boolean }>(
      `SELECT id, manager_id, role, active FROM staff WHERE id = $1::uuid`,
      [body.toStaffId]
    );
    if (targetRes.rows.length === 0 || !targetRes.rows[0].active) {
      throw validationError('Choose an active team member.');
    }
    const target = targetRes.rows[0];

    // Rule 11.9: A Lead cannot reassign work to another Lead's Associate!
    if (ctx.user.role === 'lead') {
      const fromRes = await pool.query<{ manager_id: string | null }>(`SELECT manager_id FROM staff WHERE id = $1::uuid`, [body.fromStaffId]);
      const fromOk = body.fromStaffId === ctx.user.id || fromRes.rows[0]?.manager_id === ctx.user.id;
      const toOk =
        target.id === ctx.user.id ||
        target.manager_id === ctx.user.id ||
        target.role === 'lead'; // Lead can transfer Lead-to-Lead, never to another Lead's Associate
      if (!fromOk || !toOk) {
        throw forbiddenError("You can only reassign work within your own team or to another Team Lead.");
      }
    }

    const upd = await pool.query(
      `UPDATE tasks t
       SET assignee_id = $2::uuid, updated_at = now(), updated_by = $3::uuid, version = version + 1
       FROM projects p
       WHERE t.project_id = p.id AND p.deleted_at IS NULL AND p.status NOT IN ('completed', 'cancelled')
         AND t.assignee_id = $1::uuid AND t.status = 'open'`,
      [body.fromStaffId, body.toStaffId, ctx.user.id]
    );

    await writeAuditLog(pool, {
      actorId: ctx.user.id,
      action: 'workload.reassigned',
      recordType: 'staff',
      recordId: body.toStaffId,
      newValues: { fromStaffId: body.fromStaffId, toStaffId: body.toStaffId, tasksMoved: upd.rowCount ?? 0 },
    });

    return { ok: true, tasksMoved: upd.rowCount ?? 0 };
  });

  // 3. Waiting on Clients (Section 11.3 — all except Finance)
  app.get('/api/reports/waiting', async (request) => {
    const ctx = requireAuth(request.auth);
    if (ctx.user.role === 'finance') throw forbiddenError("You don't have access to this page.");

    const scope = buildClientScopeSql(ctx, 1, 'c');
    const res = await pool.query<Record<string, unknown>>(
      `SELECT dri.id, dri.item_name, dri.status, dri.due_on, dri.project_id, dri.created_at,
              dr.client_id, c.display_name AS client_name, c.public_id AS client_public_id,
              s.name AS assignee_name,
              (SELECT MAX(rl.sent_at) FROM reminder_logs rl WHERE rl.client_id = c.id) AS last_reminder_at
       FROM document_request_items dri
       JOIN document_requests dr ON dr.id = dri.request_id
       JOIN clients c ON c.id = dr.client_id
       LEFT JOIN staff s ON s.id = c.lead_id
       WHERE c.deleted_at IS NULL AND ${scope.sql}
         AND dri.status IN ('not_sent', 'requested', 'received', 'rejected')
       ORDER BY dri.due_on ASC NULLS LAST`,
      scope.params
    );

    const byClient = new Map<string, WaitingOnClientRow>();
    for (const r of res.rows) {
      const cid = String(r.client_id);
      if (!byClient.has(cid)) {
        byClient.set(cid, {
          clientId: cid,
          clientName: String(r.client_name),
          clientPublicId: String(r.client_public_id),
          missingItems: 0,
          projectsHeldUp: 0,
          oldestRequestAt: null,
          lastReminderAt: r.last_reminder_at ? new Date(String(r.last_reminder_at)).toISOString() : null,
          nextReminderNote: 'Weekdays 9:00 AM ET (simulated)',
          assigneeName: r.assignee_name ? String(r.assignee_name) : null,
          nearestDueOn: r.due_on ? String(r.due_on).slice(0, 10) : null,
          items: [],
        });
      }
      const row = byClient.get(cid)!;
      row.missingItems++;
      row.items.push({
        id: String(r.id),
        itemName: String(r.item_name),
        status: String(r.status),
        dueOn: r.due_on ? String(r.due_on).slice(0, 10) : null,
        projectId: r.project_id ? String(r.project_id) : null,
      });
      const createdIso = new Date(String(r.created_at)).toISOString();
      if (!row.oldestRequestAt || createdIso < row.oldestRequestAt) row.oldestRequestAt = createdIso;
      const dueIso = r.due_on ? String(r.due_on).slice(0, 10) : null;
      if (dueIso && (!row.nearestDueOn || dueIso < row.nearestDueOn)) row.nearestDueOn = dueIso;
    }

    for (const row of byClient.values()) {
      row.projectsHeldUp = new Set(row.items.map((i) => i.projectId).filter(Boolean)).size;
    }

    const items = Array.from(byClient.values()).sort((a, b) =>
      (a.nearestDueOn ?? '9999-12-31').localeCompare(b.nearestDueOn ?? '9999-12-31')
    );
    return { updatedAt: new Date().toISOString(), items };
  });

  // 4. Revenue (Section 11.4, Rule 2.21 — billing roles only, sales tax excluded, services sum to total)
  app.get('/api/reports/revenue', async (request) => {
    const ctx = requireAuth(request.auth);
    const scope = buildBillingClientScopeSql(ctx, 1, 'c');
    const q = z.object({
      from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    }).parse(request.query);
    const { from, to, prevFrom, prevTo } = getDateRange(q.from, q.to);

    const invRes = await pool.query<Record<string, unknown>>(
      `SELECT i.id, i.client_id, c.display_name AS client_name, i.issue_date,
              i.subtotal_cents, i.discount_cents, i.tax_cents, i.total_cents, i.created_by,
              st.name AS created_by_name
       FROM invoices i
       JOIN clients c ON c.id = i.client_id
       LEFT JOIN staff st ON st.id = i.created_by
       WHERE i.status <> 'void' AND c.deleted_at IS NULL AND ${scope.sql}`,
      scope.params
    );

    let totalRevenueCents = 0;
    let prevTotalRevenueCents = 0;
    let salesTaxExcludedCents = 0;
    const byClient = new Map<string, { clientId: string; clientName: string; revenueCents: number }>();
    const byEmployee = new Map<string, { staffId: string | null; staffName: string; revenueCents: number }>();
    const byService = new Map<string, { serviceName: string; revenueCents: number }>();

    for (const inv of invRes.rows) {
      const issue = String(inv.issue_date).slice(0, 10);
      // Rule 2.21: Revenue excludes sales tax! (total_cents - tax_cents = subtotal - discount)
      const netRev = Math.max(0, Number(inv.total_cents) - Number(inv.tax_cents));

      if (issue >= prevFrom && issue <= prevTo) {
        prevTotalRevenueCents += netRev;
      }
      if (issue < from || issue > to) continue;

      totalRevenueCents += netRev;
      salesTaxExcludedCents += Number(inv.tax_cents);

      const cid = String(inv.client_id);
      if (!byClient.has(cid)) byClient.set(cid, { clientId: cid, clientName: String(inv.client_name), revenueCents: 0 });
      byClient.get(cid)!.revenueCents += netRev;

      const empId = inv.created_by ? String(inv.created_by) : 'system';
      if (!byEmployee.has(empId)) {
        byEmployee.set(empId, { staffId: inv.created_by ? String(inv.created_by) : null, staffName: inv.created_by_name ? String(inv.created_by_name) : 'System', revenueCents: 0 });
      }
      byEmployee.get(empId)!.revenueCents += netRev;

      // Allocate invoice net revenue proportionally across its line items so byService sums EXACTLY to totalRevenueCents
      const linesRes = await pool.query<{ service_name: string; line_total_cents: number }>(
        `SELECT service_name, line_total_cents FROM invoice_lines WHERE invoice_id = $1::uuid ORDER BY sort_order ASC`,
        [inv.id]
      );
      const lineSum = linesRes.rows.reduce((s, l) => s + Number(l.line_total_cents), 0);
      let remaining = netRev;
      linesRes.rows.forEach((l, idx) => {
        const svc = String(l.service_name);
        if (!byService.has(svc)) byService.set(svc, { serviceName: svc, revenueCents: 0 });
        const share = idx === linesRes.rows.length - 1
          ? remaining
          : lineSum > 0
            ? Math.round((netRev * Number(l.line_total_cents)) / lineSum)
            : 0;
        remaining -= share;
        byService.get(svc)!.revenueCents += share;
      });
      if (linesRes.rows.length === 0) {
        if (!byService.has('General')) byService.set('General', { serviceName: 'General', revenueCents: 0 });
        byService.get('General')!.revenueCents += netRev;
      }
    }

    const report: RevenueReport = {
      from,
      to,
      updatedAt: new Date().toISOString(),
      totalRevenueCents,
      prevTotalRevenueCents,
      salesTaxExcludedCents,
      creditsAndRefundsNote: 'Sales tax is excluded. Voided invoices are excluded; credit memos reduce net collectible balance.',
      byService: Array.from(byService.values()).sort((a, b) => b.revenueCents - a.revenueCents),
      byClient: Array.from(byClient.values()).sort((a, b) => b.revenueCents - a.revenueCents),
      byEmployee: Array.from(byEmployee.values()).sort((a, b) => b.revenueCents - a.revenueCents),
    };
    return report;
  });

  app.get('/api/reports/revenue/export', async (request, reply) => {
    const ctx = requireAuth(request.auth);
    const scope = buildBillingClientScopeSql(ctx, 1, 'c');
    const res = await pool.query<Record<string, unknown>>(
      `SELECT i.invoice_number, c.display_name AS client_name, i.issue_date, (i.total_cents - i.tax_cents) AS net_cents, i.tax_cents, i.status
       FROM invoices i JOIN clients c ON c.id = i.client_id
       WHERE i.status <> 'void' AND c.deleted_at IS NULL AND ${scope.sql}
       ORDER BY i.issue_date DESC`,
      scope.params
    );
    await writeAuditLog(pool, {
      actorId: ctx.user.id,
      action: 'export.report_revenue',
      recordType: 'report',
      recordId: 'revenue',
      newValues: { rowCount: res.rows.length },
      ip: request.ip,
    });
    const lines = [
      ['Invoice #', 'Client', 'Issue date', 'Revenue (excl. tax)', 'Sales tax', 'Status'].map(escapeCsvCell).join(','),
      ...res.rows.map((r) =>
        [
          r.invoice_number,
          r.client_name,
          String(r.issue_date).slice(0, 10),
          (Number(r.net_cents) / 100).toFixed(2),
          (Number(r.tax_cents) / 100).toFixed(2),
          r.status,
        ]
          .map(escapeCsvCell)
          .join(',')
      ),
    ];
    reply
      .header('Content-Type', 'text/csv; charset=utf-8')
      .header('Content-Disposition', `attachment; filename="revenue-${todayInFirmTz()}.csv"`)
      .send(lines.join('\r\n'));
  });

  // 5. Accounts Receivable (Section 11.5 — billing roles only, aging buckets sum to total)
  app.get('/api/reports/receivables', async (request) => {
    const ctx = requireAuth(request.auth);
    const scope = buildBillingClientScopeSql(ctx, 1, 'c');
    const today = todayInFirmTz();
    const todayMs = new Date(`${today}T12:00:00Z`).getTime();

    const res = await pool.query<Record<string, unknown>>(
      `SELECT i.client_id, c.display_name AS client_name, c.public_id AS client_public_id,
              i.due_date, (i.total_cents - i.paid_cents - i.credit_cents) AS balance_cents
       FROM invoices i
       JOIN clients c ON c.id = i.client_id
       WHERE i.status IN ('sent', 'partly_paid', 'overdue')
         AND (i.total_cents - i.paid_cents - i.credit_cents) > 0
         AND c.deleted_at IS NULL AND ${scope.sql}`,
      scope.params
    );

    const totals = { notDueCents: 0, days1To30Cents: 0, days31To60Cents: 0, days61To90Cents: 0, over90Cents: 0, totalCents: 0 };
    const byClient = new Map<string, ReceivablesReport['byClient'][number]>();

    for (const r of res.rows) {
      const bal = Number(r.balance_cents);
      const dueIso = String(r.due_date).slice(0, 10);
      const daysPast = Math.round((todayMs - new Date(`${dueIso}T12:00:00Z`).getTime()) / (1000 * 60 * 60 * 24));
      const cid = String(r.client_id);
      if (!byClient.has(cid)) {
        byClient.set(cid, {
          clientId: cid,
          clientName: String(r.client_name),
          clientPublicId: String(r.client_public_id),
          notDueCents: 0,
          days1To30Cents: 0,
          days31To60Cents: 0,
          days61To90Cents: 0,
          over90Cents: 0,
          totalCents: 0,
        });
      }
      const cRow = byClient.get(cid)!;
      if (daysPast <= 0) {
        totals.notDueCents += bal;
        cRow.notDueCents += bal;
      } else if (daysPast <= 30) {
        totals.days1To30Cents += bal;
        cRow.days1To30Cents += bal;
      } else if (daysPast <= 60) {
        totals.days31To60Cents += bal;
        cRow.days31To60Cents += bal;
      } else if (daysPast <= 90) {
        totals.days61To90Cents += bal;
        cRow.days61To90Cents += bal;
      } else {
        totals.over90Cents += bal;
        cRow.over90Cents += bal;
      }
      totals.totalCents += bal;
      cRow.totalCents += bal;
    }

    const report: ReceivablesReport = {
      updatedAt: new Date().toISOString(),
      totals,
      byClient: Array.from(byClient.values()).sort((a, b) => b.totalCents - a.totalCents),
    };
    return report;
  });

  // 6. Profitability / Billed compared with collected (Section 11.6 — billing roles only, no staff cost/hours!)
  app.get('/api/reports/profitability', async (request) => {
    const ctx = requireAuth(request.auth);
    const scope = buildBillingClientScopeSql(ctx, 1, 'c');
    const q = z.object({
      from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    }).parse(request.query);
    const { from, to } = getDateRange(q.from, q.to);

    const res = await pool.query<Record<string, unknown>>(
      `SELECT i.id, i.client_id, c.display_name AS client_name, c.partner_id, p.name AS partner_name,
              (i.total_cents - i.tax_cents) AS billed_cents, i.paid_cents
       FROM invoices i
       JOIN clients c ON c.id = i.client_id
       JOIN staff p ON p.id = c.partner_id
       WHERE i.status <> 'void' AND i.issue_date BETWEEN $1::date AND $2::date
         AND c.deleted_at IS NULL AND ${scope.sql}`,
      [from, to, ...scope.params]
    );
    void assertBillingRole;

    let totalBilledCents = 0;
    let totalCollectedCents = 0;
    const byClient = new Map<string, { clientId: string; clientName: string; billedCents: number; collectedCents: number }>();
    const byPartner = new Map<string, { partnerId: string; partnerName: string; billedCents: number; collectedCents: number }>();
    const byService = new Map<string, { serviceName: string; billedCents: number; collectedCents: number }>();

    for (const r of res.rows) {
      const billed = Math.max(0, Number(r.billed_cents));
      const collected = Math.min(billed, Number(r.paid_cents));
      totalBilledCents += billed;
      totalCollectedCents += collected;

      const cid = String(r.client_id);
      if (!byClient.has(cid)) byClient.set(cid, { clientId: cid, clientName: String(r.client_name), billedCents: 0, collectedCents: 0 });
      byClient.get(cid)!.billedCents += billed;
      byClient.get(cid)!.collectedCents += collected;

      const pid = String(r.partner_id);
      if (!byPartner.has(pid)) byPartner.set(pid, { partnerId: pid, partnerName: String(r.partner_name), billedCents: 0, collectedCents: 0 });
      byPartner.get(pid)!.billedCents += billed;
      byPartner.get(pid)!.collectedCents += collected;

      const linesRes = await pool.query<{ service_name: string; line_total_cents: number }>(
        `SELECT service_name, line_total_cents FROM invoice_lines WHERE invoice_id = $1::uuid`,
        [r.id]
      );
      const lSum = linesRes.rows.reduce((s, l) => s + Number(l.line_total_cents), 0);
      let remB = billed;
      let remC = collected;
      linesRes.rows.forEach((l, idx) => {
        const svc = String(l.service_name);
        if (!byService.has(svc)) byService.set(svc, { serviceName: svc, billedCents: 0, collectedCents: 0 });
        const bShare = idx === linesRes.rows.length - 1 ? remB : lSum > 0 ? Math.round((billed * Number(l.line_total_cents)) / lSum) : 0;
        const cShare = idx === linesRes.rows.length - 1 ? remC : lSum > 0 ? Math.round((collected * Number(l.line_total_cents)) / lSum) : 0;
        remB -= bShare;
        remC -= cShare;
        byService.get(svc)!.billedCents += bShare;
        byService.get(svc)!.collectedCents += cShare;
      });
    }

    const withStats = <T extends { billedCents: number; collectedCents: number }>(rows: T[]) =>
      rows.map((r) => ({
        ...r,
        diffCents: r.billedCents - r.collectedCents,
        collectedPct: r.billedCents > 0 ? Math.round((r.collectedCents / r.billedCents) * 100) : 0,
      }));

    const report: ProfitabilityReport = {
      from,
      to,
      updatedAt: new Date().toISOString(),
      label: 'Billed compared with collected',
      totalBilledCents,
      totalCollectedCents,
      collectedPct: totalBilledCents > 0 ? Math.round((totalCollectedCents / totalBilledCents) * 100) : 0,
      byClient: withStats(Array.from(byClient.values())).sort((a, b) => b.billedCents - a.billedCents),
      byService: withStats(Array.from(byService.values())).sort((a, b) => b.billedCents - a.billedCents),
      byPartner: withStats(Array.from(byPartner.values())).sort((a, b) => b.billedCents - a.billedCents),
    };
    return report;
  });

  // Unused import guard
  void notFoundError;
}

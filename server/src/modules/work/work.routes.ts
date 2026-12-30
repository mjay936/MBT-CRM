import {
  ALLOWED_PROJECT_STATUS_MOVES,
  PROJECT_STATUS_LABELS,
  todayInFirmTz,
  type ApprovalItem,
  type NotificationItem,
  type ProjectListItem,
  type ProjectPriority,
  type ProjectStatus,
  type RepeatUnit,
  type TaskItem,
  type TemplateDetail,
  type TemplateSummary,
} from '@muse/shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { pool, withTransaction } from '../../db/pool.js';
import {
  conflictError,
  forbiddenError,
  notFoundError,
  validationError,
} from '../../lib/errors.js';
import { redactBillingFields, requireAuth, type AuthContext } from '../access/access.service.js';
import { buildClientScopeSql, writeActivity } from '../clients/clients.service.js';
import { canManageUnassignedInbox } from '../documents/documents.service.js';
import { formatConflictMessage, writeAuditLog } from '../settings/audit.service.js';
import { addDaysIso } from './repeat.js';
import {
  buildProjectScopeSql,
  createNotification,
  getProjectDetail,
  instantiateTemplateIntoProject,
  wouldCreateTaskCycle,
} from './work.service.js';

async function assertProjectInScope(ctx: AuthContext, projectId: string, db = pool) {
  const scope = buildProjectScopeSql(ctx, 2, 'p');
  const res = await db.query<Record<string, unknown>>(
    `SELECT p.* FROM projects p WHERE p.id = $1::uuid AND p.deleted_at IS NULL AND ${scope.sql}`,
    [projectId, ...scope.params]
  );
  if (res.rows.length === 0) throw notFoundError();
  return res.rows[0];
}

function canEditTemplates(ctx: AuthContext): boolean {
  return ['administrator', 'partner'].includes(ctx.user.role) || ctx.effectivePermissions.edit_templates === 'edit';
}

function canCreateProjects(ctx: AuthContext): boolean {
  return ['administrator', 'partner', 'lead', 'finance'].includes(ctx.user.role);
}

async function listProjectsForQuery(
  ctx: AuthContext,
  opts: {
    q?: string;
    clientId?: string;
    status?: string;
    assigneeId?: string;
    reviewerId?: string;
    dueWindow?: string;
    whosNext?: boolean;
    limit?: number;
    offset?: number;
    sortBy?: string;
    sortDir?: 'asc' | 'desc';
  }
): Promise<{ items: ProjectListItem[]; total: number }> {
  const today = todayInFirmTz();
  const scope = buildProjectScopeSql(ctx, 1, 'p');
  const params: unknown[] = [...scope.params];
  const where: string[] = ['p.deleted_at IS NULL', scope.sql];

  if (opts.q) {
    params.push(`%${opts.q}%`);
    const p = `$${params.length}`;
    where.push(`(p.name ILIKE ${p} OR COALESCE(c.display_name, '') ILIKE ${p} OR COALESCE(c.public_id, '') ILIKE ${p})`);
  }
  if (opts.clientId) {
    params.push(opts.clientId);
    where.push(`p.client_id = $${params.length}`);
  }
  if (opts.status) {
    const list = opts.status.split(',').filter(Boolean);
    if (list.length > 0) {
      params.push(list);
      where.push(`p.status = ANY($${params.length}::text[])`);
    }
  }
  if (opts.assigneeId) {
    params.push(opts.assigneeId === 'me' ? ctx.user.id : opts.assigneeId);
    where.push(`p.assignee_id = $${params.length}`);
  }
  if (opts.reviewerId) {
    params.push(opts.reviewerId === 'me' ? ctx.user.id : opts.reviewerId);
    where.push(`p.reviewer_id = $${params.length}`);
  }
  if (opts.dueWindow === 'overdue') {
    params.push(today);
    where.push(`p.client_due_on < $${params.length}::date AND p.status NOT IN ('completed', 'cancelled')`);
  } else if (opts.dueWindow === 'today') {
    params.push(today);
    where.push(`p.client_due_on = $${params.length}::date AND p.status NOT IN ('completed', 'cancelled')`);
  } else if (opts.dueWindow === 'this_week' || opts.dueWindow === 'next_14') {
    params.push(today, addDaysIso(today, opts.dueWindow === 'this_week' ? 7 : 14));
    where.push(`p.client_due_on BETWEEN $${params.length - 1}::date AND $${params.length}::date AND p.status NOT IN ('completed', 'cancelled')`);
  }

  const whereSql = `WHERE ${where.join(' AND ')}`;
  const countRes = await pool.query<{ total: string }>(
    `SELECT COUNT(*)::text AS total FROM projects p LEFT JOIN clients c ON c.id = p.client_id ${whereSql}`,
    params
  );

  const sortCol =
    opts.sortBy === 'name'
      ? 'lower(p.name)'
      : opts.sortBy === 'status'
        ? 'p.status'
        : opts.sortBy === 'client'
          ? 'lower(COALESCE(c.display_name, \'\'))'
          : 'p.client_due_on';
  const dir = opts.sortDir === 'desc' ? 'DESC' : 'ASC';

  const limit = opts.limit ?? 50;
  const offset = opts.offset ?? 0;
  const res = await pool.query<Record<string, unknown>>(
    `SELECT p.*,
            c.display_name AS client_name, c.public_id AS client_public_id,
            a.name AS assignee_name,
            r.name AS reviewer_name,
            (SELECT COUNT(*)::int FROM tasks t WHERE t.project_id = p.id AND t.parent_task_id IS NULL) AS total_tasks,
            (SELECT COUNT(*)::int FROM tasks t WHERE t.project_id = p.id AND t.parent_task_id IS NULL AND t.status = 'done') AS done_tasks,
            (SELECT COUNT(*)::int FROM review_notes rn WHERE rn.project_id = p.id AND rn.kind = 'must_fix' AND rn.state <> 'resolved') AS open_must_fix,
            (SELECT s.name FROM tasks t JOIN staff s ON s.id = t.assignee_id
             WHERE t.project_id = p.id AND t.parent_task_id IS NULL AND t.status = 'open'
               AND NOT EXISTS (
                 SELECT 1 FROM task_links tl JOIN tasks bt ON bt.id = tl.waits_for_task_id
                 WHERE tl.task_id = t.id AND bt.status <> 'done'
               )
             ORDER BY t.sort_order LIMIT 1) AS next_assignee_name,
            (SELECT t.title FROM tasks t
             WHERE t.project_id = p.id AND t.parent_task_id IS NULL AND t.status = 'open'
               AND NOT EXISTS (
                 SELECT 1 FROM task_links tl JOIN tasks bt ON bt.id = tl.waits_for_task_id
                 WHERE tl.task_id = t.id AND bt.status <> 'done'
               )
             ORDER BY t.sort_order LIMIT 1) AS next_step_title
     FROM projects p
     LEFT JOIN clients c ON c.id = p.client_id
     JOIN staff a ON a.id = p.assignee_id
     LEFT JOIN staff r ON r.id = p.reviewer_id
     ${whereSql}
     ORDER BY ${sortCol} ${dir} NULLS LAST, p.created_at DESC
     LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    [...params, limit, offset]
  );

  let items: ProjectListItem[] = res.rows.map((r) => {
    const due = r.client_due_on ? String(r.client_due_on).slice(0, 10) : null;
    const status = r.status as ProjectStatus;
    return {
      id: String(r.id),
      name: String(r.name),
      clientId: r.client_id ? String(r.client_id) : null,
      clientName: r.client_name ? String(r.client_name) : null,
      clientPublicId: r.client_public_id ? String(r.client_public_id) : null,
      serviceName: r.service_name ? String(r.service_name) : null,
      periodLabel: r.period_label ? String(r.period_label) : null,
      status,
      priority: r.priority as ProjectPriority,
      assigneeId: String(r.assignee_id),
      assigneeName: String(r.assignee_name),
      nextAssigneeName: r.next_assignee_name ? String(r.next_assignee_name) : null,
      nextStepTitle: r.next_step_title ? String(r.next_step_title) : null,
      reviewerId: r.reviewer_id ? String(r.reviewer_id) : null,
      reviewerName: r.reviewer_name ? String(r.reviewer_name) : null,
      internalDueOn: r.internal_due_on ? String(r.internal_due_on).slice(0, 10) : null,
      clientDueOn: due,
      isOverdue: Boolean(due && due < today && status !== 'completed' && status !== 'cancelled'),
      doneTasks: Number(r.done_tasks ?? 0),
      totalTasks: Number(r.total_tasks ?? 0),
      openMustFixCount: Number(r.open_must_fix ?? 0),
      repeats: Boolean(r.repeat_schedule_id),
      tags: [],
      updatedAt: new Date(String(r.updated_at)).toISOString(),
    };
  });

  if (opts.whosNext) {
    items = items.filter((i) => i.nextAssigneeName === ctx.user.name);
  }

  return { items: redactBillingFields(ctx.user.role, items), total: opts.whosNext ? items.length : Number(countRes.rows[0].total) };
}

export async function registerWorkRoutes(app: FastifyInstance): Promise<void> {
  // ---- Today (Section 6.9) ----
  app.get('/api/today', async (request) => {
    const ctx = requireAuth(request.auth);
    const { scope: rawScope } = z.object({ scope: z.enum(['me', 'team', 'firm']).default('me') }).parse(request.query);
    const effectiveScope =
      rawScope === 'firm' && ['administrator', 'finance'].includes(ctx.user.role)
        ? 'firm'
        : rawScope === 'team' && ['administrator', 'partner', 'lead', 'finance'].includes(ctx.user.role)
          ? 'team'
          : 'me';

    const today = todayInFirmTz();
    const weekEnd = addDaysIso(today, 7);
    const twoWeeks = addDaysIso(today, 14);

    // Build task assignee filter based on Me / My team / Firm
    const taskWhere: string[] = [`p.deleted_at IS NULL`, `p.status NOT IN ('completed', 'cancelled')`, `t.status = 'open'`, `t.parent_task_id IS NULL`];
    const taskParams: unknown[] = [];
    if (effectiveScope === 'me') {
      taskParams.push(ctx.user.id);
      taskWhere.push(`t.assignee_id = $${taskParams.length}`);
    } else if (effectiveScope === 'team') {
      taskParams.push(ctx.user.id);
      taskWhere.push(`(t.assignee_id = $${taskParams.length} OR t.assignee_id IN (SELECT id FROM staff WHERE manager_id = $${taskParams.length}))`);
    }

    const tasksRes = await pool.query<Record<string, unknown>>(
      `SELECT t.*, p.name AS project_name, p.client_id, c.display_name AS client_name, a.name AS assignee_name
       FROM tasks t
       JOIN projects p ON p.id = t.project_id
       LEFT JOIN clients c ON c.id = p.client_id
       JOIN staff a ON a.id = t.assignee_id
       WHERE ${taskWhere.join(' AND ')}
       ORDER BY t.due_on ASC NULLS LAST, t.sort_order ASC
       LIMIT 100`,
      taskParams
    );

    const taskIds = tasksRes.rows.map((r) => String(r.id));
    const lockMap = new Map<string, { taskId: string; title: string; assigneeName: string }[]>();
    if (taskIds.length > 0) {
      const locks = await pool.query<Record<string, unknown>>(
        `SELECT tl.task_id, bt.id AS blocker_id, bt.title AS blocker_title, s.name AS blocker_assignee
         FROM task_links tl
         JOIN tasks bt ON bt.id = tl.waits_for_task_id
         JOIN staff s ON s.id = bt.assignee_id
         WHERE tl.task_id = ANY($1::uuid[]) AND bt.status <> 'done'`,
        [taskIds]
      );
      for (const l of locks.rows) {
        const key = String(l.task_id);
        const arr = lockMap.get(key) ?? [];
        arr.push({ taskId: String(l.blocker_id), title: String(l.blocker_title), assigneeName: String(l.blocker_assignee) });
        lockMap.set(key, arr);
      }
    }

    const mappedTasks: TaskItem[] = tasksRes.rows.map((t) => {
      const tid = String(t.id);
      const blockedBy = lockMap.get(tid) ?? [];
      return {
        id: tid,
        projectId: String(t.project_id),
        projectName: String(t.project_name),
        clientId: t.client_id ? String(t.client_id) : null,
        clientName: t.client_name ? String(t.client_name) : null,
        sectionId: String(t.section_id),
        parentTaskId: null,
        title: String(t.title),
        instructions: null,
        assigneeId: String(t.assignee_id),
        assigneeName: String(t.assignee_name),
        required: Boolean(t.required),
        dueOn: t.due_on ? String(t.due_on).slice(0, 10) : null,
        dueSetByHand: Boolean(t.due_set_by_hand),
        status: 'open',
        doneAt: null,
        doneByName: null,
        sortOrder: Number(t.sort_order),
        waitsForIds: [],
        blockedBy,
        isLocked: blockedBy.length > 0,
        checklist: [],
        subtasks: [],
      };
    });

    const overdue = mappedTasks.filter((t) => t.dueOn && t.dueOn < today);
    const dueToday = mappedTasks.filter((t) => t.dueOn === today);
    const thisWeek = mappedTasks.filter((t) => t.dueOn && t.dueOn > today && t.dueOn <= weekEnd);
    const later = mappedTasks.filter((t) => !t.dueOn || t.dueOn > weekEnd);

    const projList = await listProjectsForQuery(ctx, { limit: 100 });
    const waitingOnClients = projList.items.filter((p) => p.status === 'waiting_on_client');
    const waitingForMyReview = projList.items.filter(
      (p) => p.status === 'in_review' && (effectiveScope === 'firm' || p.reviewerId === ctx.user.id)
    );
    const comingUp = projList.items
      .filter((p) => p.clientDueOn && p.clientDueOn >= today && p.clientDueOn <= twoWeeks && p.status !== 'completed' && p.status !== 'cancelled')
      .slice(0, 10);

    const needsAttention = [
      ...projList.items
        .filter((p) => p.isOverdue)
        .map((p) => ({ id: `od-${p.id}`, kind: 'overdue' as const, title: p.name, clientName: p.clientName, projectId: p.id, dueOn: p.clientDueOn })),
      ...projList.items
        .filter((p) => p.openMustFixCount > 0)
        .map((p) => ({ id: `mf-${p.id}`, kind: 'must_fix' as const, title: `${p.openMustFixCount} open Must fix note(s) on ${p.name}`, clientName: p.clientName, projectId: p.id, dueOn: p.clientDueOn })),
    ].slice(0, 10);

    const approvalsRes =
      ctx.user.role === 'associate'
        ? { rows: [] }
        : await pool.query<Record<string, unknown>>(
            `SELECT a.*, c.display_name AS client_name, rq.name AS requested_by_name
             FROM approvals a
             LEFT JOIN clients c ON c.id = a.client_id
             JOIN staff rq ON rq.id = a.requested_by
             WHERE a.status = 'pending'
             ORDER BY a.created_at ASC
             LIMIT 5`
          );

    return {
      scope: effectiveScope,
      summary: {
        overdue: overdue.length,
        dueToday: dueToday.length,
        waitingOnClients: waitingOnClients.length,
        waitingForMyReview: waitingForMyReview.length,
      },
      needsAttention,
      myTasks: { overdue, today: dueToday, thisWeek, later },
      approvals: approvalsRes.rows.map((r) => ({
        id: String(r.id),
        kind: r.kind,
        recordType: String(r.record_type),
        recordId: String(r.record_id),
        clientId: r.client_id ? String(r.client_id) : null,
        clientName: r.client_name ? String(r.client_name) : null,
        requestedBy: String(r.requested_by),
        requestedByName: String(r.requested_by_name),
        reason: String(r.reason),
        status: r.status,
        decidedBy: null,
        decidedByName: null,
        decisionReason: null,
        decidedAt: null,
        createdAt: new Date(String(r.created_at)).toISOString(),
        meta: (r.meta as Record<string, unknown>) ?? {},
      })),
      comingUp,
    };
  });

  // ---- Badge counts for sidebar (Section 6.4) ----
  app.get('/api/badges', async (request) => {
    const ctx = requireAuth(request.auth);
    const today = todayInFirmTz();
    const todayRes = await pool.query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt
       FROM tasks t JOIN projects p ON p.id = t.project_id
       WHERE p.deleted_at IS NULL AND p.status NOT IN ('completed','cancelled')
         AND t.status = 'open' AND t.parent_task_id IS NULL AND t.assignee_id = $1
         AND t.due_on <= $2::date`,
      [ctx.user.id, today]
    );
    const approvalsRes =
      ctx.user.role === 'associate'
        ? { rows: [{ cnt: '0' }] }
        : await pool.query<{ cnt: string }>(
            `SELECT COUNT(*)::text AS cnt FROM approvals WHERE status = 'pending' AND requested_by <> $1`,
            [ctx.user.id]
          );
    const notifRes = await pool.query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt FROM notifications WHERE staff_id = $1 AND read_at IS NULL`,
      [ctx.user.id]
    );
    const cScope = buildClientScopeSql(ctx, 1, 'c');
    const msgRes = await pool.query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt
       FROM messages m JOIN clients c ON c.id = m.client_id
       WHERE m.deleted_at IS NULL AND c.deleted_at IS NULL
         AND m.direction = 'in' AND m.read_at IS NULL
         AND ${cScope.sql}`,
      cScope.params
    );
    const unassignedRes = canManageUnassignedInbox(ctx)
      ? await pool.query<{ cnt: string }>(
          `SELECT COUNT(*)::text AS cnt FROM messages
           WHERE deleted_at IS NULL AND client_id IS NULL AND not_client_related = false`
        )
      : { rows: [{ cnt: '0' }] };
    return {
      today: Number(todayRes.rows[0].cnt),
      approvals: Number(approvalsRes.rows[0].cnt),
      messages: Number(msgRes.rows[0].cnt),
      unassigned: Number(unassignedRes.rows[0].cnt),
      notifications: Number(notifRes.rows[0].cnt),
    };
  });

  // ---- Approvals Queue (Section 6.10 — requester can NEVER approve own item!) ----
  app.get('/api/approvals', async (request) => {
    const ctx = requireAuth(request.auth);
    if (ctx.user.role === 'associate') throw forbiddenError();

    const kindFilter =
      ctx.user.role === 'lead'
        ? `AND a.kind IN ('transfer_request')`
        : ctx.user.role === 'administrator'
          ? ''
          : ctx.user.role === 'finance'
            ? `AND a.kind IN ('proposal_discount', 'invoice_discount', 'invoice_void', 'payment_void', 'credit_memo', 'refund', 'extra_charge')`
            : `AND a.kind IN ('client_activation', 'transfer_request', 'template_suggestion', 'proposal_discount', 'invoice_discount', 'invoice_void', 'payment_void', 'credit_memo', 'refund', 'extra_charge')`;

    const res = await pool.query<Record<string, unknown>>(
      `SELECT a.*, c.display_name AS client_name, rq.name AS requested_by_name, db.name AS decided_by_name
       FROM approvals a
       LEFT JOIN clients c ON c.id = a.client_id
       JOIN staff rq ON rq.id = a.requested_by
       LEFT JOIN staff db ON db.id = a.decided_by
       WHERE 1=1 ${kindFilter}
       ORDER BY a.status = 'pending' DESC, a.created_at ASC`
    );
    const showAmounts = ['administrator', 'partner', 'finance'].includes(ctx.user.role);
    const items: ApprovalItem[] = res.rows.map((r) => {
      const rawMeta = { ...((r.meta as Record<string, unknown>) ?? {}) };
      if (!showAmounts) {
        delete rawMeta.amountCents;
        delete rawMeta.discountPercentBp;
      }
      return {
        id: String(r.id),
        kind: r.kind as ApprovalItem['kind'],
        recordType: String(r.record_type),
        recordId: String(r.record_id),
        clientId: r.client_id ? String(r.client_id) : null,
        clientName: r.client_name ? String(r.client_name) : null,
        requestedBy: String(r.requested_by),
        requestedByName: String(r.requested_by_name),
        reason: String(r.reason),
        status: r.status as ApprovalItem['status'],
        decidedBy: r.decided_by ? String(r.decided_by) : null,
        decidedByName: r.decided_by_name ? String(r.decided_by_name) : null,
        decisionReason: r.decision_reason ? String(r.decision_reason) : null,
        decidedAt: r.decided_at ? new Date(String(r.decided_at)).toISOString() : null,
        createdAt: new Date(String(r.created_at)).toISOString(),
        meta: rawMeta,
      };
    });
    return { items };
  });

  app.post('/api/approvals/:id/decide', async (request) => {
    const ctx = requireAuth(request.auth);
    if (ctx.user.role === 'associate') throw forbiddenError();
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    const schema = z.object({
      decision: z.enum(['approve', 'reject']),
      reason: z.string().trim().max(500).optional(),
    });
    const input = schema.parse(request.body);
    if (input.decision === 'reject' && (!input.reason || input.reason.trim().length < 2)) {
      throw validationError('Enter a reason for rejecting this request.', { reason: 'Enter a reason.' });
    }

    return withTransaction(async (client) => {
      const curRes = await client.query<Record<string, unknown>>(
        `SELECT * FROM approvals WHERE id = $1 FOR UPDATE`,
        [id]
      );
      if (curRes.rows.length === 0) throw notFoundError();
      const ap = curRes.rows[0];
      if (ap.status !== 'pending') {
        throw validationError('This approval has already been decided.');
      }
      // Rule 2.16 & 6.10: Requester can NEVER be the approver
      if (String(ap.requested_by) === ctx.user.id) {
        throw validationError('Someone else must approve this.');
      }
      if (ap.kind === 'access_request' && ctx.user.role !== 'administrator') {
        throw forbiddenError('Only the Administrator decides access requests.');
      }
      const billingKinds = new Set([
        'proposal_discount',
        'invoice_discount',
        'invoice_void',
        'payment_void',
        'credit_memo',
        'refund',
        'extra_charge',
      ]);
      if (billingKinds.has(String(ap.kind)) && !['administrator', 'partner', 'finance'].includes(ctx.user.role)) {
        throw forbiddenError('Only billing roles can decide billing approvals.');
      }

      const nextStatus = input.decision === 'approve' ? 'approved' : 'rejected';
      await client.query(
        `UPDATE approvals
         SET status = $2, decided_by = $3, decision_reason = $4, decided_at = now(), updated_at = now(), updated_by = $3, version = version + 1
         WHERE id = $1`,
        [id, nextStatus, ctx.user.id, input.reason ?? null]
      );

      // Apply approved/rejected side-effect immediately
      const meta = (ap.meta as Record<string, unknown>) ?? {};
      const recId = String(ap.record_id);
      if (input.decision === 'approve' && ap.kind === 'transfer_request' && meta.targetStaffId) {
        await client.query(
          `UPDATE projects SET assignee_id = $2, updated_at = now(), updated_by = $3, version = version + 1 WHERE id = $1`,
          [recId, String(meta.targetStaffId), ctx.user.id]
        );
        await createNotification(client, {
          staffId: String(meta.targetStaffId),
          actorId: ctx.user.id,
          kind: 'work_assigned',
          text: `${ctx.user.name} transferred a project to you.`,
          recordType: 'project',
          recordId: recId,
        });
      } else if (ap.kind === 'proposal_discount') {
        await client.query(
          `UPDATE proposals SET status = $2::text, updated_at = now(), updated_by = $3::uuid, version = version + 1 WHERE id = $1::uuid`,
          [recId, input.decision === 'approve' ? 'ready_to_send' : 'draft', ctx.user.id]
        );
      } else if (ap.kind === 'invoice_discount') {
        if (input.decision === 'approve') {
          await client.query(
            `UPDATE invoices SET status = 'draft', updated_at = now(), updated_by = $2::uuid, version = version + 1 WHERE id = $1::uuid`,
            [recId, ctx.user.id]
          );
        } else {
          // Rule 2.19: Rejected held discount keeps invoice in draft for staff review without unapproved discount
          await client.query(
            `UPDATE invoices
             SET status = 'draft', discount_percent_bp = 0, discount_cents = 0, total_cents = subtotal_cents + tax_cents,
                 updated_at = now(), updated_by = $2::uuid, version = version + 1
             WHERE id = $1::uuid`,
            [recId, ctx.user.id]
          );
        }
      } else if (input.decision === 'approve' && ap.kind === 'invoice_void') {
        await client.query(
          `UPDATE invoices SET status = 'void', voided_at = now(), voided_by = $2::uuid, void_reason = $3::text, updated_at = now(), version = version + 1 WHERE id = $1::uuid`,
          [recId, ctx.user.id, String(ap.reason)]
        );
        // Voiding returns billed work to Ready to Bill (Section 10.2)
        await client.query(`DELETE FROM billed_work_locks WHERE invoice_id = $1::uuid`, [recId]);
      } else if (input.decision === 'approve' && ap.kind === 'payment_void') {
        await client.query(
          `UPDATE payments SET voided_at = now(), voided_by = $2::uuid, void_reason = $3::text, updated_at = now(), version = version + 1 WHERE id = $1::uuid`,
          [recId, ctx.user.id, String(ap.reason)]
        );
        const allocs = await client.query<{ invoice_id: string; amount_cents: number }>(
          `SELECT invoice_id, amount_cents FROM payment_allocations WHERE payment_id = $1::uuid`,
          [recId]
        );
        for (const al of allocs.rows) {
          await client.query(
            `UPDATE invoices
             SET paid_cents = GREATEST(0, paid_cents - $2::int),
                 status = CASE WHEN GREATEST(0, paid_cents - $2::int) + credit_cents = 0 THEN 'sent' ELSE 'partly_paid' END,
                 updated_at = now(), version = version + 1
             WHERE id = $1::uuid AND status <> 'void'`,
            [al.invoice_id, Number(al.amount_cents)]
          );
        }
      } else if (ap.kind === 'credit_memo' || ap.kind === 'refund') {
        if (input.decision === 'approve') {
          const cmRes = await client.query<{ invoice_id: string | null; amount_cents: number; kind: string }>(
            `UPDATE credit_memos
             SET status = 'applied', approved_by = $2::uuid, approved_at = now(), updated_at = now(), version = version + 1
             WHERE id = $1::uuid
             RETURNING invoice_id, amount_cents, kind`,
            [recId, ctx.user.id]
          );
          const cm = cmRes.rows[0];
          if (cm?.kind === 'credit_memo' && cm.invoice_id) {
            await client.query(
              `UPDATE invoices
               SET credit_cents = credit_cents + $2::int,
                   status = CASE WHEN paid_cents + credit_cents + $2::int >= total_cents THEN 'paid' ELSE 'partly_paid' END,
                   updated_at = now(), version = version + 1
               WHERE id = $1::uuid AND status <> 'void'`,
              [cm.invoice_id, Number(cm.amount_cents)]
            );
          }
        } else {
          await client.query(
            `UPDATE credit_memos SET status = 'rejected', updated_at = now(), version = version + 1 WHERE id = $1::uuid`,
            [recId]
          );
        }
      }

      await createNotification(client, {
        staffId: String(ap.requested_by),
        actorId: ctx.user.id,
        kind: 'approval_decided',
        text: `${ctx.user.name} ${nextStatus} your ${String(ap.kind).replace('_', ' ')}.`,
        recordType: 'approval',
        recordId: id,
      });

      await writeAuditLog(client, {
        actorId: ctx.user.id,
        action: `approval.${nextStatus}`,
        recordType: 'approval',
        recordId: id,
        reason: input.reason ?? null,
        ip: request.ip,
      });
      return { ok: true, status: nextStatus };
    });
  });

  // ---- Notifications (Section 12) ----
  app.get('/api/notifications', async (request) => {
    const ctx = requireAuth(request.auth);
    const res = await pool.query<Record<string, unknown>>(
      `SELECT * FROM notifications WHERE staff_id = $1 ORDER BY created_at DESC LIMIT 40`,
      [ctx.user.id]
    );
    const items: NotificationItem[] = res.rows.map((r) => ({
      id: String(r.id),
      kind: String(r.kind),
      text: String(r.text),
      recordType: String(r.record_type),
      recordId: String(r.record_id),
      readAt: r.read_at ? new Date(String(r.read_at)).toISOString() : null,
      createdAt: new Date(String(r.created_at)).toISOString(),
    }));
    return { items };
  });

  app.post('/api/notifications/read-all', async (request) => {
    const ctx = requireAuth(request.auth);
    await pool.query(`UPDATE notifications SET read_at = now() WHERE staff_id = $1 AND read_at IS NULL`, [ctx.user.id]);
    return { ok: true };
  });

  app.post('/api/notifications/:id/read', async (request) => {
    const ctx = requireAuth(request.auth);
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    await pool.query(`UPDATE notifications SET read_at = now() WHERE id = $1 AND staff_id = $2`, [id, ctx.user.id]);
    return { ok: true };
  });

  // ---- Saved Views (Section 7.3) ----
  app.get('/api/saved-views', async (request) => {
    const ctx = requireAuth(request.auth);
    const { page } = z.object({ page: z.string().default('projects') }).parse(request.query);
    const res = await pool.query<Record<string, unknown>>(
      `SELECT sv.*, u.name AS owner_name
       FROM saved_views sv JOIN staff u ON u.id = sv.owner_id
       WHERE sv.page = $1
         AND (
           sv.owner_id = $2
           OR sv.shared_with = 'firm'
           OR (sv.shared_with = 'team' AND sv.owner_id IN (SELECT manager_id FROM staff WHERE id = $2))
           OR (sv.shared_with = 'tree' AND $3 IN ('partner', 'lead', 'administrator'))
         )
       ORDER BY sv.shared_with = 'firm' DESC, lower(sv.name) ASC`,
      [page, ctx.user.id, ctx.user.role]
    );
    return {
      items: res.rows.map((r) => ({
        id: String(r.id),
        ownerId: String(r.owner_id),
        ownerName: String(r.owner_name),
        name: String(r.name),
        page: String(r.page),
        filters: (r.filters as Record<string, unknown>) ?? {},
        columns: (r.columns as string[]) ?? [],
        sort: (r.sort as { by: string; dir: 'asc' | 'desc' } | null) ?? null,
        layout: r.layout,
        sharedWith: r.shared_with,
        isDefault: Boolean(r.is_default),
      })),
    };
  });

  app.post('/api/saved-views', async (request, reply) => {
    const ctx = requireAuth(request.auth);
    const schema = z.object({
      name: z.string().trim().min(1).max(80),
      page: z.string().default('projects'),
      filters: z.record(z.unknown()).default({}),
      layout: z.enum(['list', 'board', 'calendar']).default('list'),
      sharedWith: z.enum(['me', 'team', 'tree', 'firm']).default('me'),
    });
    const input = schema.parse(request.body);
    const shared =
      input.sharedWith === 'firm' && ctx.user.role !== 'administrator'
        ? 'me'
        : input.sharedWith === 'tree' && !['administrator', 'partner'].includes(ctx.user.role)
          ? 'me'
          : input.sharedWith === 'team' && !['administrator', 'partner', 'lead'].includes(ctx.user.role)
            ? 'me'
            : input.sharedWith;

    const res = await pool.query<Record<string, unknown>>(
      `INSERT INTO saved_views (owner_id, name, page, filters, layout, shared_with, created_by, updated_by)
       VALUES ($1, $2, $3, $4::jsonb, $5, $6, $1, $1)
       RETURNING *`,
      [ctx.user.id, input.name, input.page, JSON.stringify(input.filters), input.layout, shared]
    );
    return reply.status(201).send(res.rows[0]);
  });

  // ---- Templates Library & Builder (Section 8.9–8.13) ----
  app.get('/api/templates', async (request) => {
    requireAuth(request.auth);
    const query = z.object({
      q: z.string().trim().max(120).optional(),
      category: z.string().optional(),
      repeat: z.string().optional(),
    }).parse(request.query);

    const where: string[] = ['t.archived_at IS NULL'];
    const params: unknown[] = [];
    if (query.q) {
      params.push(`%${query.q}%`);
      where.push(`(t.name ILIKE $${params.length} OR COALESCE(t.service_name, '') ILIKE $${params.length})`);
    }
    if (query.category) {
      params.push(query.category);
      where.push(`t.category = $${params.length}`);
    }

    const res = await pool.query<Record<string, unknown>>(
      `SELECT t.*,
              tv.number AS version_number,
              tv.status AS version_status,
              tv.repeat_rule,
              (SELECT COUNT(*)::int FROM template_tasks tt JOIN template_sections ts ON ts.id = tt.section_id WHERE ts.version_id = tv.id) AS task_count,
              (SELECT COUNT(*)::int FROM projects p WHERE p.template_version_id = tv.id AND p.deleted_at IS NULL) AS times_used
       FROM templates t
       LEFT JOIN template_versions tv ON tv.id = t.current_version_id
       WHERE ${where.join(' AND ')}
       ORDER BY t.category, t.name`,
      params
    );

    let items: TemplateSummary[] = res.rows.map((r) => {
      const rule = r.repeat_rule as { unit?: RepeatUnit } | null;
      return {
        id: String(r.id),
        name: String(r.name),
        category: String(r.category),
        serviceName: r.service_name ? String(r.service_name) : null,
        archivedAt: null,
        currentVersionId: r.current_version_id ? String(r.current_version_id) : null,
        versionNumber: Number(r.version_number ?? 1),
        versionStatus: (r.version_status as 'draft' | 'published') ?? 'draft',
        repeatUnit: rule?.unit ?? 'none',
        taskCount: Number(r.task_count ?? 0),
        timesUsed: Number(r.times_used ?? 0),
        updatedAt: new Date(String(r.updated_at)).toISOString(),
      };
    });
    if (query.repeat) {
      items = items.filter((i) => i.repeatUnit === query.repeat);
    }
    return { items };
  });

  app.get('/api/templates/:id', async (request) => {
    requireAuth(request.auth);
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    const tRes = await pool.query<Record<string, unknown>>(
      `SELECT t.*, tv.id AS ver_id, tv.number AS ver_num, tv.status AS ver_status, tv.description,
              tv.repeat_rule, tv.create_ahead_days, tv.project_due_rule, tv.internal_due_days_before, tv.reviewer_place
       FROM templates t
       JOIN template_versions tv ON tv.id = t.current_version_id
       WHERE t.id = $1`,
      [id]
    );
    if (tRes.rows.length === 0) throw notFoundError();
    const r = tRes.rows[0];
    const verId = String(r.ver_id);

    const secRes = await pool.query<Record<string, unknown>>(
      `SELECT * FROM template_sections WHERE version_id = $1 ORDER BY sort_order`,
      [verId]
    );
    const tasksRes = await pool.query<Record<string, unknown>>(
      `SELECT tt.* FROM template_tasks tt JOIN template_sections ts ON ts.id = tt.section_id WHERE ts.version_id = $1 ORDER BY tt.sort_order`,
      [verId]
    );
    const linksRes = await pool.query<{ task_id: string; waits_for_task_id: string }>(
      `SELECT tl.task_id, tl.waits_for_task_id
       FROM template_task_links tl
       JOIN template_tasks tt ON tt.id = tl.task_id
       JOIN template_sections ts ON ts.id = tt.section_id
       WHERE ts.version_id = $1`,
      [verId]
    );
    const ciRes = await pool.query<Record<string, unknown>>(
      `SELECT * FROM template_client_items WHERE version_id = $1`,
      [verId]
    );

    const waitsMap = new Map<string, string[]>();
    for (const l of linksRes.rows) {
      const arr = waitsMap.get(l.task_id) ?? [];
      arr.push(l.waits_for_task_id);
      waitsMap.set(l.task_id, arr);
    }

    const detail: TemplateDetail = {
      id: String(r.id),
      name: String(r.name),
      category: String(r.category),
      serviceName: r.service_name ? String(r.service_name) : null,
      archivedAt: r.archived_at ? new Date(String(r.archived_at)).toISOString() : null,
      currentVersionId: verId,
      versionNumber: Number(r.ver_num),
      versionStatus: r.ver_status as 'draft' | 'published',
      repeatUnit: (r.repeat_rule as { unit?: RepeatUnit } | null)?.unit ?? 'none',
      taskCount: tasksRes.rows.length,
      timesUsed: 0,
      updatedAt: new Date(String(r.updated_at)).toISOString(),
      description: r.description ? String(r.description) : null,
      createAheadDays: Number(r.create_ahead_days ?? 28),
      projectDueRule: r.project_due_rule ? String(r.project_due_rule) : null,
      internalDueDaysBefore: Number(r.internal_due_days_before ?? 3),
      reviewerPlace: r.reviewer_place ? String(r.reviewer_place) : 'reviewer',
      repeatRule: (r.repeat_rule as TemplateDetail['repeatRule']) ?? null,
      sections: secRes.rows.map((s) => ({
        id: String(s.id),
        title: String(s.title),
        sortOrder: Number(s.sort_order),
        firstTimeOnly: Boolean(s.first_time_only),
        tasks: tasksRes.rows
          .filter((t) => String(t.section_id) === String(s.id))
          .map((t) => ({
            id: String(t.id),
            title: String(t.title),
            instructions: t.instructions ? String(t.instructions) : null,
            place: String(t.place),
            required: Boolean(t.required),
            dueAnchor: t.due_anchor as 'before_project_due' | 'after_project_start' | 'after_previous',
            dueDays: t.due_days !== null ? Number(t.due_days) : null,
            sortOrder: Number(t.sort_order),
            waitsForIds: waitsMap.get(String(t.id)) ?? [],
          })),
      })),
      clientItems: ciRes.rows.map((c) => ({
        id: String(c.id),
        name: String(c.name),
        instructions: c.instructions ? String(c.instructions) : null,
        required: Boolean(c.required),
        dueRuleDays: Number(c.due_rule_days ?? 10),
      })),
    };
    return detail;
  });

  // Draft template from plain description (Section 8.13 — honest non-AI library builder!)
  app.post('/api/templates/draft-from-description', async (request, reply) => {
    const ctx = requireAuth(request.auth);
    if (!canEditTemplates(ctx)) throw forbiddenError();
    const { description } = z.object({ description: z.string().trim().min(3).max(500) }).parse(request.body);
    // Strip any hours/rates/prices wording (Rule 8.13)
    const clean = description
      .replace(/\$\s?\d[\d,]*(?:\.\d+)?/gi, '')
      .replace(/\b(?:\d+\s*)?(?:hours?|hrs?|hourly|rates?|dollars?|prices?|fees?)\b/gi, '')
      .replace(/\s{2,}/g, ' ')
      .trim();
    const words = clean.toLowerCase().split(/\s+/).filter((w) => w.length > 2);

    const matchRes = await pool.query<{ id: string; name: string; category: string; service_name: string | null }>(
      `SELECT id, name, category, service_name FROM templates WHERE archived_at IS NULL`
    );
    const best = matchRes.rows
      .map((t) => ({
        ...t,
        score: words.filter((w) => `${t.name} ${t.category}`.toLowerCase().includes(w)).length,
      }))
      .sort((a, b) => b.score - a.score)[0];

    const draftName = `Draft: ${clean.slice(0, 60)}`;
    const createdId = await withTransaction(async (client) => {
      const tIns = await client.query<{ id: string }>(
        `INSERT INTO templates (name, category, service_name, created_by, updated_by)
         VALUES ($1, $2, $3, $4, $4) RETURNING id`,
        [draftName, best?.category ?? 'Advisory and notices', best?.service_name ?? null, ctx.user.id]
      );
      const tid = tIns.rows[0].id;
      const vIns = await client.query<{ id: string }>(
        `INSERT INTO template_versions (template_id, number, status, description, created_by, updated_by)
         VALUES ($1, 1, 'draft', $2, $3, $3) RETURNING id`,
        [tid, `Drafted from your template library (closest match: ${best?.name ?? 'General'}). Review before publishing.`, ctx.user.id]
      );
      const vid = vIns.rows[0].id;
      await client.query(`UPDATE templates SET current_version_id = $2 WHERE id = $1`, [tid, vid]);
      const sIns = await client.query<{ id: string }>(
        `INSERT INTO template_sections (version_id, title, sort_order, first_time_only, created_by, updated_by)
         VALUES ($1, 'Steps', 0, false, $2, $2) RETURNING id`,
        [vid, ctx.user.id]
      );
      const sampleTasks = ['Gather source documents', 'Complete work', 'Review work', 'Deliver to client'];
      for (let i = 0; i < sampleTasks.length; i++) {
        await client.query(
          `INSERT INTO template_tasks (section_id, title, place, required, due_anchor, due_days, sort_order, created_by, updated_by)
           VALUES ($1, $2, $3, true, 'before_project_due', $4, $5, $6, $6)`,
          [sIns.rows[0].id, sampleTasks[i], i === 2 ? 'reviewer' : 'preparer', (3 - i) * 2, i, ctx.user.id]
        );
      }
      return tid;
    });

    return reply.status(201).send({ id: createdId, label: 'Drafted from your template library' });
  });

  // Suggest template change (Leads -> Approvals, accepted #4)
  app.post('/api/templates/:id/suggest', async (request, reply) => {
    const ctx = requireAuth(request.auth);
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    const { summary } = z.object({ summary: z.string().trim().min(5).max(2000) }).parse(request.body);

    const created = await withTransaction(async (client) => {
      const sRes = await client.query<{ id: string }>(
        `INSERT INTO template_suggestions (template_id, suggested_by, summary, created_by, updated_by)
         VALUES ($1, $2, $3, $2, $2) RETURNING id`,
        [id, ctx.user.id, summary]
      );
      await client.query(
        `INSERT INTO approvals (kind, record_type, record_id, requested_by, reason, status, created_by, updated_by)
         VALUES ('template_suggestion', 'template', $1, $2, $3, 'pending', $2, $2)
         ON CONFLICT DO NOTHING`,
        [id, ctx.user.id, summary]
      );
      return sRes.rows[0].id;
    });
    return reply.status(201).send({ id: created });
  });

  // Save new version & publish template (published versions stay immutable!)
  app.post('/api/templates/:id/publish', async (request) => {
    const ctx = requireAuth(request.auth);
    if (!canEditTemplates(ctx)) throw forbiddenError();
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    const schema = z.object({
      description: z.string().max(1000).optional(),
      internalDueDaysBefore: z.number().int().min(0).max(90).default(3),
      sections: z.array(
        z.object({
          title: z.string().trim().min(1),
          firstTimeOnly: z.boolean().default(false),
          tasks: z.array(
            z.object({
              title: z.string().trim().min(1),
              place: z.string().default('preparer'),
              required: z.boolean().default(true),
              dueDays: z.number().int().min(0).max(365).default(0),
            })
          ).min(1),
        })
      ).min(1),
    });
    const input = schema.parse(request.body);

    return withTransaction(async (client) => {
      const maxRes = await client.query<{ max_num: number }>(
        `SELECT COALESCE(MAX(number), 0)::int AS max_num FROM template_versions WHERE template_id = $1`,
        [id]
      );
      const nextNum = Number(maxRes.rows[0].max_num) + 1;
      const vIns = await client.query<{ id: string }>(
        `INSERT INTO template_versions (template_id, number, status, description, internal_due_days_before, created_by, updated_by)
         VALUES ($1, $2, 'published', $3, $4, $5, $5) RETURNING id`,
        [id, nextNum, input.description ?? null, input.internalDueDaysBefore, ctx.user.id]
      );
      const vid = vIns.rows[0].id;
      for (let si = 0; si < input.sections.length; si++) {
        const sec = input.sections[si];
        const sIns = await client.query<{ id: string }>(
          `INSERT INTO template_sections (version_id, title, sort_order, first_time_only, created_by, updated_by)
           VALUES ($1, $2, $3, $4, $5, $5) RETURNING id`,
          [vid, sec.title, si, sec.firstTimeOnly, ctx.user.id]
        );
        for (let ti = 0; ti < sec.tasks.length; ti++) {
          const t = sec.tasks[ti];
          await client.query(
            `INSERT INTO template_tasks (section_id, title, place, required, due_anchor, due_days, sort_order, created_by, updated_by)
             VALUES ($1, $2, $3, $4, 'before_project_due', $5, $6, $7, $7)`,
            [sIns.rows[0].id, t.title, t.place, t.required, t.dueDays, ti, ctx.user.id]
          );
        }
      }
      await client.query(`UPDATE templates SET current_version_id = $2, updated_at = now(), updated_by = $3, version = version + 1 WHERE id = $1`, [id, vid, ctx.user.id]);
      await writeAuditLog(client, { actorId: ctx.user.id, action: 'template.published', recordType: 'template', recordId: id, newValues: { version: nextNum }, ip: request.ip });
      return { ok: true, versionNumber: nextNum, versionId: vid };
    });
  });

  // Bulk instantiate template for many clients (Section 8.12)
  app.post('/api/templates/:id/use-bulk', async (request, reply) => {
    const ctx = requireAuth(request.auth);
    if (!canCreateProjects(ctx)) throw forbiddenError();
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    const schema = z.object({
      clientIds: z.array(z.string().uuid()).min(1).max(200),
      serviceName: z.string().trim().min(1),
      periodLabel: z.string().trim().min(1).max(60),
      clientDueOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    });
    const input = schema.parse(request.body);

    const created: string[] = [];
    const skipped: { clientId: string; reason: string }[] = [];

    for (const cid of input.clientIds) {
      const dup = await pool.query(
        `SELECT 1 FROM projects WHERE client_id = $1 AND service_name = $2 AND period_label = $3 AND deleted_at IS NULL`,
        [cid, input.serviceName, input.periodLabel]
      );
      if (dup.rows.length > 0) {
        skipped.push({ clientId: cid, reason: 'Project already exists for this service and period.' });
        continue;
      }
      const pid = await withTransaction((client) =>
        instantiateTemplateIntoProject(client, {
          templateId: id,
          clientId: cid,
          serviceName: input.serviceName,
          periodLabel: input.periodLabel,
          clientDueOn: input.clientDueOn,
          actorId: ctx.user.id,
        })
      );
      created.push(pid);
    }
    return reply.status(201).send({ createdCount: created.length, createdIds: created, skipped });
  });

  // ---- Projects List, Create, Detail, Status, Bulk (Section 7.1–7.12) ----
  app.get('/api/projects', async (request) => {
    const ctx = requireAuth(request.auth);
    const q = z.object({
      q: z.string().trim().max(120).optional(),
      clientId: z.string().uuid().optional(),
      status: z.string().optional(),
      assigneeId: z.string().optional(),
      reviewerId: z.string().optional(),
      dueWindow: z.string().optional(),
      whosNext: z.enum(['true', 'false']).optional(),
      sortBy: z.string().optional(),
      sortDir: z.enum(['asc', 'desc']).optional(),
      page: z.coerce.number().int().min(1).default(1),
      pageSize: z.coerce.number().int().refine((n) => [25, 50, 100].includes(n)).default(50),
    }).parse(request.query);

    const res = await listProjectsForQuery(ctx, {
      ...q,
      whosNext: q.whosNext === 'true',
      limit: q.pageSize,
      offset: (q.page - 1) * q.pageSize,
    });
    return { ...res, page: q.page, pageSize: q.pageSize };
  });

  app.post('/api/projects', async (request, reply) => {
    const ctx = requireAuth(request.auth);
    if (!canCreateProjects(ctx)) throw forbiddenError();
    const schema = z.object({
      name: z.string().trim().min(1).max(120),
      clientId: z.string().uuid().nullable().optional(),
      serviceName: z.string().trim().max(120).optional(),
      templateId: z.string().uuid().nullable().optional(),
      periodLabel: z.string().trim().max(60).optional(),
      clientDueOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      internalDueOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      assigneeId: z.string().uuid().optional(),
      reviewerId: z.string().uuid().nullable().optional(),
      priority: z.enum(['low', 'normal', 'high']).default('normal'),
      description: z.string().max(5000).optional(),
    });
    const input = schema.parse(request.body);
    // Rule 2.11: Client work MUST be tied to a Service Catalog service
    if (input.clientId && (!input.serviceName || !input.serviceName.trim())) {
      throw validationError('Choose a service from the catalog for client work.', { serviceName: 'Service is required.' });
    }
    const internalDue = input.internalDueOn ?? addDaysIso(input.clientDueOn, -3);
    if (internalDue > input.clientDueOn) {
      throw validationError('The internal due date must be on or before the client due date.', {
        internalDueOn: 'The internal due date must be on or before the client due date.',
      });
    }

    const projectId = await withTransaction(async (client) => {
      if (input.templateId && input.clientId) {
        return instantiateTemplateIntoProject(client, {
          templateId: input.templateId,
          clientId: input.clientId,
          serviceName: input.serviceName!,
          periodLabel: input.periodLabel,
          clientDueOn: input.clientDueOn,
          internalDueOn: internalDue,
          assigneeIdOverride: input.assigneeId,
          reviewerIdOverride: input.reviewerId ?? undefined,
          actorId: ctx.user.id,
        });
      }

      const assigneeId = input.assigneeId ?? ctx.user.id;
      const pIns = await client.query<{ id: string }>(
        `INSERT INTO projects (
           name, client_id, service_name, period_label, start_on, internal_due_on, client_due_on, original_due_on,
           status, priority, assignee_id, reviewer_id, assigned_by, description, created_by, updated_by
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$7,'not_started',$8,$9,$10,$11,$12,$11,$11) RETURNING id`,
        [
          input.name,
          input.clientId ?? null,
          input.serviceName ?? null,
          input.periodLabel ?? null,
          todayInFirmTz(),
          internalDue,
          input.clientDueOn,
          input.priority,
          assigneeId,
          input.reviewerId ?? null,
          ctx.user.id,
          input.description ?? null,
        ]
      );
      const pid = pIns.rows[0].id;
      await client.query(
        `INSERT INTO project_sections (project_id, title, sort_order, created_by, updated_by) VALUES ($1, 'Steps', 0, $2, $2)`,
        [pid, ctx.user.id]
      );
      if (input.clientId) {
        await writeActivity(client, {
          clientId: input.clientId,
          actorId: ctx.user.id,
          kind: 'project_created',
          summary: `${ctx.user.name} created project: ${input.name}.`,
          recordType: 'project',
          recordId: pid,
        });
      }
      await createNotification(client, {
        staffId: assigneeId,
        actorId: ctx.user.id,
        kind: 'work_assigned',
        text: `Project assigned: ${input.name}`,
        recordType: 'project',
        recordId: pid,
        eventKey: `proj-assign:${pid}:${assigneeId}`,
      });
      return pid;
    });

    const detail = await getProjectDetail(pool, ctx, projectId);
    return reply.status(201).send(detail);
  });

  app.get('/api/projects/:id', async (request) => {
    const ctx = requireAuth(request.auth);
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    const detail = await getProjectDetail(pool, ctx, id);
    if (!detail) throw notFoundError();
    return redactBillingFields(ctx.user.role, detail);
  });

  app.patch('/api/projects/:id', async (request) => {
    const ctx = requireAuth(request.auth);
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    const schema = z.object({
      name: z.string().trim().min(1).max(120).optional(),
      clientDueOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      internalDueOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      priority: z.enum(['low', 'normal', 'high']).optional(),
      assigneeId: z.string().uuid().optional(),
      reviewerId: z.string().uuid().nullable().optional(),
      description: z.string().max(5000).nullable().optional(),
      version: z.number().int().min(1),
    });
    const input = schema.parse(request.body);

    return withTransaction(async (client) => {
      const cur = await assertProjectInScope(ctx, id, client as unknown as typeof pool);
      if (Number(cur.version) !== input.version) {
        const uRes = await client.query<{ name: string }>(`SELECT name FROM staff WHERE id = $1`, [cur.updated_by]);
        const changedBy = uRes.rows[0]?.name ?? 'Someone else';
        throw conflictError(
          changedBy,
          new Date(String(cur.updated_at)).toISOString(),
          await getProjectDetail(client, ctx, id),
          formatConflictMessage(changedBy, new Date(String(cur.updated_at)).toISOString())
        );
      }
      const nextClientDue = input.clientDueOn ?? (cur.client_due_on ? String(cur.client_due_on).slice(0, 10) : null);
      const nextInternalDue = input.internalDueOn ?? (cur.internal_due_on ? String(cur.internal_due_on).slice(0, 10) : null);
      if (nextInternalDue && nextClientDue && nextInternalDue > nextClientDue) {
        throw validationError('The internal due date must be on or before the client due date.');
      }

      await client.query(
        `UPDATE projects SET
           name = COALESCE($2, name),
           client_due_on = COALESCE($3, client_due_on),
           internal_due_on = COALESCE($4, internal_due_on),
           priority = COALESCE($5, priority),
           assignee_id = COALESCE($6, assignee_id),
           reviewer_id = CASE WHEN $7::boolean THEN $8 ELSE reviewer_id END,
           description = CASE WHEN $9::boolean THEN $10 ELSE description END,
           updated_at = now(), updated_by = $11, version = version + 1
         WHERE id = $1`,
        [
          id,
          input.name ?? null,
          input.clientDueOn ?? null,
          input.internalDueOn ?? null,
          input.priority ?? null,
          input.assigneeId ?? null,
          input.reviewerId !== undefined,
          input.reviewerId ?? null,
          input.description !== undefined,
          input.description ?? null,
          ctx.user.id,
        ]
      );
      return getProjectDetail(client, ctx, id);
    });
  });

  app.post('/api/projects/:id/status', async (request) => {
    const ctx = requireAuth(request.auth);
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    const schema = z.object({
      status: z.enum(['not_started', 'in_progress', 'waiting_on_client', 'in_review', 'on_hold', 'completed', 'cancelled']),
      reason: z.string().trim().max(500).optional(),
    });
    const input = schema.parse(request.body);

    return withTransaction(async (client) => {
      const cur = await assertProjectInScope(ctx, id, client as unknown as typeof pool);
      const from = cur.status as ProjectStatus;
      const move = ALLOWED_PROJECT_STATUS_MOVES[from].find((m) => m.to === input.status);
      if (!move) {
        throw validationError(`Cannot move project from ${PROJECT_STATUS_LABELS[from]} to ${PROJECT_STATUS_LABELS[input.status]}.`);
      }
      if (move.leadOrAbove && !['administrator', 'partner', 'lead'].includes(ctx.user.role)) {
        throw forbiddenError('Only a Team Lead or above can make this change.');
      }
      if (move.needsReason && (!input.reason || input.reason.trim().length < 3)) {
        throw validationError('Enter a reason for this status change.');
      }

      // Rule 7.5: Block completing project while required tasks, Must fix notes, or required client items are open
      if (input.status === 'completed') {
        const detail = await getProjectDetail(client, ctx, id);
        if (detail && detail.completionBlockers.length > 0) {
          throw validationError(
            `You can't complete this yet. Still open: ${detail.completionBlockers.map((b) => b.label).join('; ')}`
          );
        }
        const openReq = await client.query<{ name: string }>(
          `SELECT name FROM document_request_items
           WHERE project_id = $1::uuid AND deleted_at IS NULL AND required = true
             AND status IN ('not_sent','requested','received','rejected')`,
          [id]
        );
        if (openReq.rows.length > 0) {
          throw validationError(
            `You can't complete this yet. Required client items still open: ${openReq.rows.map((r) => r.name).join(', ')}`
          );
        }
      }

      await client.query(
        `UPDATE projects SET
           status = $2::text,
           status_reason = COALESCE($3::text, status_reason),
           completed_at = CASE WHEN $2::text = 'completed' THEN now() WHEN $2::text = 'in_progress' THEN NULL ELSE completed_at END,
           completed_by = CASE WHEN $2::text = 'completed' THEN $4::uuid ELSE completed_by END,
           updated_at = now(), updated_by = $4::uuid, version = version + 1
         WHERE id = $1::uuid`,
        [id, input.status, input.reason ?? null, ctx.user.id]
      );
      if (input.status === 'in_review' && cur.reviewer_id) {
        await createNotification(client, {
          staffId: String(cur.reviewer_id),
          actorId: ctx.user.id,
          kind: 'ready_for_review',
          text: `Ready for your review: ${String(cur.name)}`,
          recordType: 'project',
          recordId: id,
        });
      }
      if (cur.client_id) {
        await writeActivity(client, {
          clientId: String(cur.client_id),
          actorId: ctx.user.id,
          kind: 'project_status',
          summary: `${ctx.user.name} moved ${String(cur.name)} to ${PROJECT_STATUS_LABELS[input.status]}.`,
          recordType: 'project',
          recordId: id,
        });
      }
      await writeAuditLog(client, {
        actorId: ctx.user.id,
        action: 'project.status_changed',
        recordType: 'project',
        recordId: id,
        oldValues: { status: from },
        newValues: { status: input.status },
        reason: input.reason ?? null,
        ip: request.ip,
      });

      return getProjectDetail(client, ctx, id);
    });
  });

  app.post('/api/projects/:id/request-transfer', async (request, reply) => {
    const ctx = requireAuth(request.auth);
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    const { reason, targetStaffId } = z.object({ reason: z.string().trim().min(3).max(500), targetStaffId: z.string().uuid().optional() }).parse(request.body);
    const proj = await assertProjectInScope(ctx, id);
    const existing = await pool.query(
      `SELECT 1 FROM approvals WHERE kind = 'transfer_request' AND record_type = 'project' AND record_id = $1 AND status = 'pending'`,
      [id]
    );
    if (existing.rows.length > 0) {
      throw validationError('A transfer request is already pending for this project.');
    }
    const res = await pool.query<{ id: string }>(
      `INSERT INTO approvals (kind, record_type, record_id, client_id, requested_by, reason, status, meta, created_by, updated_by)
       VALUES ('transfer_request', 'project', $1, $2, $3, $4, 'pending', $5::jsonb, $3, $3) RETURNING id`,
      [id, proj.client_id ?? null, ctx.user.id, reason, JSON.stringify({ projectName: String(proj.name), targetStaffId: targetStaffId ?? null })]
    );
    return reply.status(201).send({ id: res.rows[0].id });
  });

  // ---- Tasks, Subtasks, Quick Multi-Line Add, Dependencies (Rules 7.7 & 7.8) ----
  app.post('/api/projects/:id/tasks', async (request, reply) => {
    const ctx = requireAuth(request.auth);
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    const schema = z.object({
      sectionId: z.string().uuid(),
      parentTaskId: z.string().uuid().nullable().optional(),
      titlesText: z.string().trim().min(1).max(4000),
      assigneeId: z.string().uuid().optional(),
      dueOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
      required: z.boolean().default(true),
    });
    const input = schema.parse(request.body);

    return withTransaction(async (client) => {
      const proj = await assertProjectInScope(ctx, id, client as unknown as typeof pool);
      const lines = input.titlesText.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      const assigneeId = input.assigneeId ?? String(proj.assignee_id);
      const maxSortRes = await client.query<{ m: number }>(
        `SELECT COALESCE(MAX(sort_order), -1)::int AS m FROM tasks WHERE section_id = $1`,
        [input.sectionId]
      );
      let sort = Number(maxSortRes.rows[0].m) + 1;

      for (const line of lines) {
        await client.query(
          `INSERT INTO tasks (project_id, section_id, parent_task_id, title, assignee_id, required, due_on, due_set_by_hand, sort_order, created_by, updated_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $10)`,
          [id, input.sectionId, input.parentTaskId ?? null, line.slice(0, 240), assigneeId, input.required, input.dueOn ?? null, Boolean(input.dueOn), sort++, ctx.user.id]
        );
      }
      return reply.status(201).send(await getProjectDetail(client, ctx, id));
    });
  });

  app.post('/api/tasks/:id/toggle', async (request) => {
    const ctx = requireAuth(request.auth);
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);

    return withTransaction(async (client) => {
      const tRes = await client.query<Record<string, unknown>>(`SELECT * FROM tasks WHERE id = $1 FOR UPDATE`, [id]);
      if (tRes.rows.length === 0) throw notFoundError();
      const task = tRes.rows[0];
      const projectId = String(task.project_id);
      const proj = await assertProjectInScope(ctx, projectId, client as unknown as typeof pool);
      if (proj.status === 'completed') {
        throw validationError('Reopen the project before changing finished tasks.');
      }

      const completing = task.status !== 'done';
      if (completing) {
        // Rule 7.8: Refuse finishing a locked task directly on the server
        const blockers = await client.query<{ title: string; assignee_name: string }>(
          `SELECT bt.title, s.name AS assignee_name
           FROM task_links tl
           JOIN tasks bt ON bt.id = tl.waits_for_task_id
           JOIN staff s ON s.id = bt.assignee_id
           WHERE tl.task_id = $1 AND bt.status <> 'done'`,
          [id]
        );
        if (blockers.rows.length > 0) {
          const b = blockers.rows[0];
          throw validationError(`This step waits for ${b.assignee_name}: ${b.title}.`);
        }

        // Rule 7.7: Refuse finishing task with open required subtask
        const openSubs = await client.query<{ title: string }>(
          `SELECT title FROM tasks WHERE parent_task_id = $1 AND required = true AND status <> 'done'`,
          [id]
        );
        if (openSubs.rows.length > 0) {
          throw validationError(`Finish required subtask first: ${openSubs.rows[0].title}`);
        }
      }

      await client.query(
        `UPDATE tasks
         SET status = $2::text,
             done_at = CASE WHEN $2::text = 'done' THEN now() ELSE NULL END,
             done_by = CASE WHEN $2::text = 'done' THEN $3::uuid ELSE NULL END,
             updated_at = now(), updated_by = $3::uuid, version = version + 1
         WHERE id = $1::uuid`,
        [id, completing ? 'done' : 'open', ctx.user.id]
      );

      // Auto-advance project Not started -> In progress on first task completion
      if (completing && proj.status === 'not_started') {
        await client.query(`UPDATE projects SET status = 'in_progress', updated_at = now(), version = version + 1 WHERE id = $1`, [projectId]);
      }

      // Notify unlocked next steps ONCE (Rule 7.8)
      if (completing) {
        const nextTasks = await client.query<{ id: string; title: string; assignee_id: string }>(
          `SELECT t.id, t.title, t.assignee_id
           FROM task_links tl
           JOIN tasks t ON t.id = tl.task_id
           WHERE tl.waits_for_task_id = $1
             AND t.status = 'open'
             AND NOT EXISTS (
               SELECT 1 FROM task_links tl2
               JOIN tasks bt ON bt.id = tl2.waits_for_task_id
               WHERE tl2.task_id = t.id AND bt.status <> 'done'
             )`,
          [id]
        );
        for (const nt of nextTasks.rows) {
          await createNotification(client, {
            staffId: nt.assignee_id,
            actorId: ctx.user.id,
            kind: 'next_step_ready',
            text: `Your step is ready: ${nt.title} – ${String(proj.name)}`,
            recordType: 'project',
            recordId: projectId,
            eventKey: `step-ready:${nt.id}:${id}`,
          });
        }
      }

      await writeAuditLog(client, {
        actorId: ctx.user.id,
        action: completing ? 'task.completed' : 'task.unchecked',
        recordType: 'task',
        recordId: id,
        newValues: { title: String(task.title), status: completing ? 'done' : 'open' },
        ip: request.ip,
      });

      return getProjectDetail(client, ctx, projectId);
    });
  });

  app.post('/api/tasks/:id/link', async (request) => {
    const ctx = requireAuth(request.auth);
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    const { waitsForTaskId } = z.object({ waitsForTaskId: z.string().uuid() }).parse(request.body);

    return withTransaction(async (client) => {
      const tRes = await client.query<{ project_id: string }>(`SELECT project_id FROM tasks WHERE id = $1`, [id]);
      if (tRes.rows.length === 0) throw notFoundError();
      const projectId = tRes.rows[0].project_id;
      await assertProjectInScope(ctx, projectId, client as unknown as typeof pool);

      // Rule 7.8: Block circular links
      if (await wouldCreateTaskCycle(client, id, waitsForTaskId)) {
        throw validationError('This would make the steps wait for each other.');
      }
      await client.query(
        `INSERT INTO task_links (task_id, waits_for_task_id, created_by, updated_by) VALUES ($1, $2, $3, $3) ON CONFLICT DO NOTHING`,
        [id, waitsForTaskId, ctx.user.id]
      );
      return getProjectDetail(client, ctx, projectId);
    });
  });

  // ---- Review Queue & Notes (Section 7.11) ----
  app.get('/api/review', async (request) => {
    const ctx = requireAuth(request.auth);
    if (ctx.user.role === 'finance') throw forbiddenError();
    const res = await listProjectsForQuery(ctx, {
      status: 'in_review',
      reviewerId: ctx.user.role === 'administrator' ? undefined : 'me',
      sortBy: 'client_due_on',
      sortDir: 'asc',
      limit: 100,
    });
    return res;
  });

  app.post('/api/projects/:id/review-notes', async (request, reply) => {
    const ctx = requireAuth(request.auth);
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    const schema = z.object({
      taskId: z.string().uuid().nullable().optional(),
      text: z.string().trim().min(2).max(3000),
      kind: z.enum(['must_fix', 'comment']),
    });
    const input = schema.parse(request.body);
    await assertProjectInScope(ctx, id);
    await pool.query(
      `INSERT INTO review_notes (project_id, task_id, author_id, text, kind, state, created_by, updated_by)
       VALUES ($1, $2, $3, $4, $5, 'open', $3, $3)`,
      [id, input.taskId ?? null, ctx.user.id, input.text, input.kind]
    );
    return reply.status(201).send(await getProjectDetail(pool, ctx, id));
  });

  app.patch('/api/review-notes/:id', async (request) => {
    const ctx = requireAuth(request.auth);
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    const { state } = z.object({ state: z.enum(['open', 'fixed', 'resolved']) }).parse(request.body);
    const res = await pool.query<{ project_id: string }>(`SELECT project_id FROM review_notes WHERE id = $1`, [id]);
    if (res.rows.length === 0) throw notFoundError();
    const projectId = res.rows[0].project_id;
    await assertProjectInScope(ctx, projectId);
    await pool.query(
      `UPDATE review_notes
       SET state = $2::text,
           fixed_at = CASE WHEN $2::text = 'fixed' THEN now() ELSE fixed_at END,
           resolved_at = CASE WHEN $2::text = 'resolved' THEN now() ELSE resolved_at END,
           updated_at = now(), updated_by = $3::uuid, version = version + 1
       WHERE id = $1::uuid`,
      [id, state, ctx.user.id]
    );
    return getProjectDetail(pool, ctx, projectId);
  });

  app.post('/api/projects/:id/review-decision', async (request) => {
    const ctx = requireAuth(request.auth);
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    const { decision, note } = z.object({ decision: z.enum(['return', 'approve']), note: z.string().trim().max(3000).optional() }).parse(request.body);

    return withTransaction(async (client) => {
      const proj = await assertProjectInScope(ctx, id, client as unknown as typeof pool);
      if (decision === 'return') {
        const existingNotes = await client.query<{ cnt: string }>(`SELECT COUNT(*)::text AS cnt FROM review_notes WHERE project_id = $1 AND state = 'open'`, [id]);
        if ((!note || note.length < 2) && Number(existingNotes.rows[0].cnt) === 0) {
          throw validationError('Add at least one review note before returning work.');
        }
        if (note && note.length >= 2) {
          await client.query(
            `INSERT INTO review_notes (project_id, author_id, text, kind, state, created_by, updated_by)
             VALUES ($1, $2, $3, 'must_fix', 'open', $2, $2)`,
            [id, ctx.user.id, note]
          );
        }
        await client.query(`UPDATE projects SET status = 'in_progress', updated_at = now(), updated_by = $2, version = version + 1 WHERE id = $1`, [id, ctx.user.id]);
        await createNotification(client, {
          staffId: String(proj.assignee_id),
          actorId: ctx.user.id,
          kind: 'review_returned',
          text: `${ctx.user.name} returned ${String(proj.name)}${note ? `: ${note.slice(0, 80)}` : ''}`,
          recordType: 'project',
          recordId: id,
        });
      } else {
        const openMustFix = await client.query<{ cnt: string }>(
          `SELECT COUNT(*)::text AS cnt FROM review_notes WHERE project_id = $1 AND kind = 'must_fix' AND state <> 'resolved'`,
          [id]
        );
        if (Number(openMustFix.rows[0].cnt) > 0) {
          throw validationError('Resolve all open Must fix notes before approving.');
        }
        await client.query(
          `UPDATE projects SET status = 'completed', completed_at = now(), completed_by = $2, updated_at = now(), updated_by = $2, version = version + 1 WHERE id = $1`,
          [id, ctx.user.id]
        );
        await createNotification(client, {
          staffId: String(proj.assignee_id),
          actorId: ctx.user.id,
          kind: 'review_approved',
          text: `${ctx.user.name} approved ${String(proj.name)}.`,
          recordType: 'project',
          recordId: id,
        });
      }
      return getProjectDetail(client, ctx, id);
    });
  });

  // ---- Project Floating Chat Dock (Section 7.6 — NO transcript export!) ----
  app.get('/api/projects/:id/chat', async (request) => {
    const ctx = requireAuth(request.auth);
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    await assertProjectInScope(ctx, id);
    const res = await pool.query<Record<string, unknown>>(
      `SELECT pc.*, s.name AS staff_name
       FROM project_chat pc JOIN staff s ON s.id = pc.staff_id
       WHERE pc.project_id = $1
       ORDER BY pc.created_at ASC`,
      [id]
    );
    return {
      items: res.rows.map((r) => ({
        id: String(r.id),
        projectId: String(r.project_id),
        staffId: String(r.staff_id),
        staffName: String(r.staff_name),
        text: String(r.text),
        editedAt: r.edited_at ? new Date(String(r.edited_at)).toISOString() : null,
        history: (r.history as { text: string; editedAt: string }[]) ?? [],
        createdAt: new Date(String(r.created_at)).toISOString(),
      })),
    };
  });

  app.post('/api/projects/:id/chat', async (request, reply) => {
    const ctx = requireAuth(request.auth);
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    const { text } = z.object({ text: z.string().trim().min(1).max(3000) }).parse(request.body);
    const proj = await assertProjectInScope(ctx, id);
    // Defense-in-depth: participants explicitly added as view-only cannot post
    const pRes = await pool.query<{ access: string }>(
      `SELECT access FROM project_participants WHERE project_id = $1 AND staff_id = $2`,
      [id, ctx.user.id]
    );
    if (pRes.rows[0]?.access === 'view') {
      throw forbiddenError('You have view-only access to this chat. Request edit access first.');
    }

    const ins = await pool.query<Record<string, unknown>>(
      `INSERT INTO project_chat (project_id, staff_id, text, created_by, updated_by)
       VALUES ($1, $2, $3, $2, $2) RETURNING *`,
      [id, ctx.user.id, text]
    );
    await createNotification(pool, {
      staffId: String(proj.assignee_id),
      actorId: ctx.user.id,
      kind: 'chat_message',
      text: `${ctx.user.name} posted in ${String(proj.name)}`,
      recordType: 'project',
      recordId: id,
    });
    return reply.status(201).send({
      id: String(ins.rows[0].id),
      projectId: id,
      staffId: ctx.user.id,
      staffName: ctx.user.name,
      text,
      editedAt: null,
      history: [],
      createdAt: new Date(String(ins.rows[0].created_at)).toISOString(),
    });
  });

  app.post('/api/projects/:id/participants', async (request) => {
    const ctx = requireAuth(request.auth);
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    const { staffId } = z.object({ staffId: z.string().uuid() }).parse(request.body);
    await assertProjectInScope(ctx, id);
    // Rule 7.6: Added participants ALWAYS start view-only
    await pool.query(
      `INSERT INTO project_participants (project_id, staff_id, access, created_by, updated_by)
       VALUES ($1, $2, 'view', $3, $3)
       ON CONFLICT (project_id, staff_id) DO NOTHING`,
      [id, staffId, ctx.user.id]
    );
    return getProjectDetail(pool, ctx, id);
  });
}

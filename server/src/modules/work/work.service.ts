import {
  todayInFirmTz,
  type ProjectDetail,
  type ProjectPriority,
  type ProjectSectionItem,
  type ProjectStatus,
  type RepeatRule,
  type ReviewNoteItem,
  type TaskItem,
} from '@muse/shared';
import type { Queryable } from '../../db/pool.js';
import type { AuthContext } from '../access/access.service.js';
import { addDaysIso, computeNextDueDate } from './repeat.js';

/** Strict project visibility scope across all 5 roles (Rules 3.1–3.3) */
export function buildProjectScopeSql(
  ctx: AuthContext,
  startParamIndex: number,
  alias = 'p'
): { sql: string; params: unknown[] } {
  const role = ctx.user.role;
  const uid = ctx.user.id;
  if (role === 'administrator') return { sql: 'TRUE', params: [] };

  const params: unknown[] = [uid];
  const p = `$${startParamIndex}`;

  if (role === 'partner') {
    return {
      sql: `(
        ${alias}.assignee_id = ${p}
        OR ${alias}.reviewer_id = ${p}
        OR ${alias}.client_id IN (
          SELECT id FROM clients c WHERE c.partner_id = ${p} OR c.lead_id IN (SELECT id FROM staff WHERE manager_id = ${p})
        )
        OR EXISTS (SELECT 1 FROM project_participants pp WHERE pp.project_id = ${alias}.id AND pp.staff_id = ${p})
      )`,
      params,
    };
  }
  if (role === 'lead') {
    return {
      sql: `(
        ${alias}.assignee_id = ${p}
        OR ${alias}.reviewer_id = ${p}
        OR ${alias}.assignee_id IN (SELECT id FROM staff WHERE manager_id = ${p})
        OR ${alias}.client_id IN (SELECT id FROM clients c WHERE c.lead_id = ${p})
        OR EXISTS (SELECT 1 FROM project_participants pp WHERE pp.project_id = ${alias}.id AND pp.staff_id = ${p})
      )`,
      params,
    };
  }
  if (role === 'finance') {
    return {
      sql: `(
        ${alias}.assignee_id = ${p}
        OR ${alias}.client_id IS NULL
        OR ${alias}.client_id IN (SELECT id FROM clients c WHERE c.activated_at IS NOT NULL)
      )`,
      params,
    };
  }
  // Associate: assigned project, assigned task, reviewer, or explicit participant
  return {
    sql: `(
      ${alias}.assignee_id = ${p}
      OR ${alias}.reviewer_id = ${p}
      OR EXISTS (SELECT 1 FROM tasks t WHERE t.project_id = ${alias}.id AND t.assignee_id = ${p})
      OR EXISTS (SELECT 1 FROM project_participants pp WHERE pp.project_id = ${alias}.id AND pp.staff_id = ${p})
    )`,
    params,
  };
}

/** Rule 12: Never notify actor of own action; never include amounts/tax IDs/passwords */
export async function createNotification(
  db: Queryable,
  input: {
    staffId: string;
    actorId?: string | null;
    kind: string;
    text: string;
    recordType: string;
    recordId: string;
    eventKey?: string;
  }
): Promise<void> {
  if (input.actorId && input.staffId === input.actorId) return;
  await db.query(
    `INSERT INTO notifications (staff_id, kind, text, record_type, record_id, event_key, created_by, updated_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $7)
     ON CONFLICT (staff_id, event_key) WHERE event_key IS NOT NULL DO NOTHING`,
    [
      input.staffId,
      input.kind,
      input.text,
      input.recordType,
      input.recordId,
      input.eventKey ?? null,
      input.actorId ?? null,
    ]
  );
}

/** Rule 7.8: Prevent circular task dependencies */
export async function wouldCreateTaskCycle(
  db: Queryable,
  taskId: string,
  waitsForTaskId: string
): Promise<boolean> {
  if (taskId === waitsForTaskId) return true;
  const res = await db.query(
    `WITH RECURSIVE deps AS (
       SELECT waits_for_task_id AS dep_id FROM task_links WHERE task_id = $1
       UNION
       SELECT tl.waits_for_task_id FROM task_links tl JOIN deps d ON tl.task_id = d.dep_id
     )
     SELECT 1 FROM deps WHERE dep_id = $2 LIMIT 1`,
    [waitsForTaskId, taskId]
  );
  return res.rows.length > 0;
}

export async function getProjectDetail(
  db: Queryable,
  ctx: AuthContext,
  projectId: string
): Promise<ProjectDetail | null> {
  const scope = buildProjectScopeSql(ctx, 2, 'p');
  const pRes = await db.query<Record<string, unknown>>(
    `SELECT p.*,
            c.display_name AS client_name, c.public_id AS client_public_id,
            a.name AS assignee_name,
            r.name AS reviewer_name,
            ab.name AS assigned_by_name,
            cb.name AS completed_by_name
     FROM projects p
     LEFT JOIN clients c ON c.id = p.client_id
     JOIN staff a ON a.id = p.assignee_id
     LEFT JOIN staff r ON r.id = p.reviewer_id
     LEFT JOIN staff ab ON ab.id = p.assigned_by
     LEFT JOIN staff cb ON cb.id = p.completed_by
     WHERE p.id = $1::uuid AND p.deleted_at IS NULL AND ${scope.sql}`,
    [projectId, ...scope.params]
  );
  if (pRes.rows.length === 0) return null;
  const p = pRes.rows[0];
  const today = todayInFirmTz();

  const secRes = await db.query<Record<string, unknown>>(
    `SELECT * FROM project_sections WHERE project_id = $1 ORDER BY sort_order, created_at`,
    [projectId]
  );
  const taskRes = await db.query<Record<string, unknown>>(
    `SELECT t.*, a.name AS assignee_name, d.name AS done_by_name
     FROM tasks t
     JOIN staff a ON a.id = t.assignee_id
     LEFT JOIN staff d ON d.id = t.done_by
     WHERE t.project_id = $1
     ORDER BY t.sort_order, t.created_at`,
    [projectId]
  );
  const linksRes = await db.query<{ task_id: string; waits_for_task_id: string }>(
    `SELECT tl.task_id, tl.waits_for_task_id
     FROM task_links tl
     JOIN tasks t ON t.id = tl.task_id
     WHERE t.project_id = $1`,
    [projectId]
  );
  const checkRes = await db.query<Record<string, unknown>>(
    `SELECT ci.* FROM task_checklist_items ci
     JOIN tasks t ON t.id = ci.task_id
     WHERE t.project_id = $1
     ORDER BY ci.sort_order`,
    [projectId]
  );
  const notesRes = await db.query<Record<string, unknown>>(
    `SELECT rn.*, u.name AS author_name, t.title AS task_title
     FROM review_notes rn
     JOIN staff u ON u.id = rn.author_id
     LEFT JOIN tasks t ON t.id = rn.task_id
     WHERE rn.project_id = $1
     ORDER BY rn.created_at DESC`,
    [projectId]
  );
  const partRes = await db.query<Record<string, unknown>>(
    `SELECT pp.*, s.name AS staff_name
     FROM project_participants pp
     JOIN staff s ON s.id = pp.staff_id
     WHERE pp.project_id = $1
     ORDER BY s.name`,
    [projectId]
  );
  const tagsRes = await db.query<{ id: string; name: string; color: string }>(
    `SELECT t.id, t.name, t.color FROM tags t JOIN taggings tg ON tg.tag_id = t.id WHERE tg.record_type = 'project' AND tg.record_id = $1 AND t.archived_at IS NULL`,
    [projectId]
  );

  const taskById = new Map<string, Record<string, unknown>>();
  for (const t of taskRes.rows) taskById.set(String(t.id), t);

  const waitsMap = new Map<string, string[]>();
  for (const l of linksRes.rows) {
    const arr = waitsMap.get(l.task_id) ?? [];
    arr.push(l.waits_for_task_id);
    waitsMap.set(l.task_id, arr);
  }

  const checkMap = new Map<string, TaskItem['checklist']>();
  for (const ci of checkRes.rows) {
    const tid = String(ci.task_id);
    const arr = checkMap.get(tid) ?? [];
    arr.push({
      id: String(ci.id),
      text: String(ci.text),
      done: Boolean(ci.done),
      documentRequired: Boolean(ci.document_required),
      sortOrder: Number(ci.sort_order),
    });
    checkMap.set(tid, arr);
  }

  const mappedTasks = new Map<string, TaskItem>();
  for (const t of taskRes.rows) {
    const tid = String(t.id);
    const waits = waitsMap.get(tid) ?? [];
    const blockedBy = waits
      .map((wid) => taskById.get(wid))
      .filter((w): w is Record<string, unknown> => Boolean(w) && w!.status !== 'done')
      .map((w) => ({
        taskId: String(w.id),
        title: String(w.title),
        assigneeName: String(w.assignee_name),
      }));
    mappedTasks.set(tid, {
      id: tid,
      projectId,
      sectionId: String(t.section_id),
      parentTaskId: t.parent_task_id ? String(t.parent_task_id) : null,
      title: String(t.title),
      instructions: t.instructions ? String(t.instructions) : null,
      assigneeId: String(t.assignee_id),
      assigneeName: String(t.assignee_name),
      required: Boolean(t.required),
      dueOn: t.due_on ? String(t.due_on).slice(0, 10) : null,
      dueSetByHand: Boolean(t.due_set_by_hand),
      status: t.status as 'open' | 'done',
      doneAt: t.done_at ? new Date(String(t.done_at)).toISOString() : null,
      doneByName: t.done_by_name ? String(t.done_by_name) : null,
      sortOrder: Number(t.sort_order),
      waitsForIds: waits,
      blockedBy,
      isLocked: blockedBy.length > 0 && t.status !== 'done',
      checklist: checkMap.get(tid) ?? [],
      subtasks: [],
    });
  }

  // Nest 1-level subtasks (Section 7.7)
  const rootTasksBySection = new Map<string, TaskItem[]>();
  for (const item of mappedTasks.values()) {
    if (item.parentTaskId && mappedTasks.has(item.parentTaskId)) {
      mappedTasks.get(item.parentTaskId)!.subtasks.push(item);
    } else {
      const arr = rootTasksBySection.get(item.sectionId) ?? [];
      arr.push(item);
      rootTasksBySection.set(item.sectionId, arr);
    }
  }

  const sections: ProjectSectionItem[] = secRes.rows.map((s) => ({
    id: String(s.id),
    title: String(s.title),
    sortOrder: Number(s.sort_order),
    tasks: rootTasksBySection.get(String(s.id)) ?? [],
  }));

  const allRootTasks = [...mappedTasks.values()].filter((t) => !t.parentTaskId);
  const doneTasks = allRootTasks.filter((t) => t.status === 'done').length;
  const nextStep = allRootTasks.find((t) => t.status === 'open' && !t.isLocked) ?? allRootTasks.find((t) => t.status === 'open');

  const reviewNotes: ReviewNoteItem[] = notesRes.rows.map((n) => ({
    id: String(n.id),
    projectId,
    taskId: n.task_id ? String(n.task_id) : null,
    taskTitle: n.task_title ? String(n.task_title) : null,
    authorId: String(n.author_id),
    authorName: String(n.author_name),
    text: String(n.text),
    kind: n.kind as 'must_fix' | 'comment',
    state: n.state as 'open' | 'fixed' | 'resolved',
    fixedAt: n.fixed_at ? new Date(String(n.fixed_at)).toISOString() : null,
    resolvedAt: n.resolved_at ? new Date(String(n.resolved_at)).toISOString() : null,
    createdAt: new Date(String(n.created_at)).toISOString(),
  }));

  const openMustFix = reviewNotes.filter((n) => n.kind === 'must_fix' && n.state !== 'resolved');
  const openRequiredTasks = [...mappedTasks.values()].filter((t) => t.required && t.status === 'open');

  const completionBlockers = [
    ...openRequiredTasks.map((t) => ({ kind: 'task', id: t.id, label: `Task: ${t.title}` })),
    ...openMustFix.map((n) => ({ kind: 'review_note', id: n.id, label: `Must fix: ${n.text}` })),
  ];

  const status = p.status as ProjectStatus;
  const clientDueOn = p.client_due_on ? String(p.client_due_on).slice(0, 10) : null;
  const isOverdue = Boolean(clientDueOn && clientDueOn < today && status !== 'completed' && status !== 'cancelled');

  return {
    id: String(p.id),
    name: String(p.name),
    clientId: p.client_id ? String(p.client_id) : null,
    clientName: p.client_name ? String(p.client_name) : null,
    clientPublicId: p.client_public_id ? String(p.client_public_id) : null,
    serviceName: p.service_name ? String(p.service_name) : null,
    periodLabel: p.period_label ? String(p.period_label) : null,
    status,
    priority: p.priority as ProjectPriority,
    assigneeId: String(p.assignee_id),
    assigneeName: String(p.assignee_name),
    nextAssigneeName: nextStep?.assigneeName ?? null,
    nextStepTitle: nextStep?.title ?? null,
    reviewerId: p.reviewer_id ? String(p.reviewer_id) : null,
    reviewerName: p.reviewer_name ? String(p.reviewer_name) : null,
    internalDueOn: p.internal_due_on ? String(p.internal_due_on).slice(0, 10) : null,
    clientDueOn,
    isOverdue,
    doneTasks,
    totalTasks: allRootTasks.length,
    openMustFixCount: openMustFix.length,
    repeats: Boolean(p.repeat_schedule_id),
    tags: tagsRes.rows,
    updatedAt: new Date(String(p.updated_at)).toISOString(),
    description: p.description ? String(p.description) : null,
    startOn: p.start_on ? String(p.start_on).slice(0, 10) : null,
    statusReason: p.status_reason ? String(p.status_reason) : null,
    completedAt: p.completed_at ? new Date(String(p.completed_at)).toISOString() : null,
    completedByName: p.completed_by_name ? String(p.completed_by_name) : null,
    assignedByName: p.assigned_by_name ? String(p.assigned_by_name) : null,
    repeatScheduleId: p.repeat_schedule_id ? String(p.repeat_schedule_id) : null,
    templateVersionId: p.template_version_id ? String(p.template_version_id) : null,
    version: Number(p.version),
    sections,
    reviewNotes,
    participants: partRes.rows.map((r) => ({
      staffId: String(r.staff_id),
      staffName: String(r.staff_name),
      access: r.access as 'view' | 'edit',
      editRequestedAt: r.edit_requested_at ? new Date(String(r.edit_requested_at)).toISOString() : null,
    })),
    completionBlockers,
  };
}

/** Instantiates a published template version into a new project resolving client team places (Section 8.11) */
export async function instantiateTemplateIntoProject(
  db: Queryable,
  opts: {
    templateId: string;
    clientId: string;
    serviceName: string;
    periodLabel?: string;
    periodStart?: string;
    clientDueOn: string;
    internalDueOn?: string;
    startOn?: string;
    assigneeIdOverride?: string;
    reviewerIdOverride?: string;
    repeatScheduleId?: string;
    isRepeatCopy?: boolean;
    actorId: string;
  }
): Promise<string> {
  const tRes = await db.query<Record<string, unknown>>(
    `SELECT t.*, tv.id AS ver_id, tv.internal_due_days_before, tv.reviewer_place
     FROM templates t
     JOIN template_versions tv ON tv.id = t.current_version_id
     WHERE t.id = $1`,
    [opts.templateId]
  );
  if (tRes.rows.length === 0) throw new Error('Template not found.');
  const tmpl = tRes.rows[0];

  const cRes = await db.query<Record<string, unknown>>(`SELECT * FROM clients WHERE id = $1`, [opts.clientId]);
  const clientRow = cRes.rows[0];
  const teamRes = await db.query<{ place: string; staff_id: string }>(
    `SELECT place, staff_id FROM client_team WHERE client_id = $1`,
    [opts.clientId]
  );
  const teamByPlace = new Map(teamRes.rows.map((r) => [r.place, r.staff_id]));
  const fallbackStaff = String(clientRow.lead_id);

  const resolvePlace = (place: string) =>
    place === 'project_assignee'
      ? opts.assigneeIdOverride ?? fallbackStaff
      : teamByPlace.get(place) ?? fallbackStaff;

  const projectAssignee = opts.assigneeIdOverride ?? resolvePlace('preparer');
  const projectReviewer = opts.reviewerIdOverride ?? resolvePlace(String(tmpl.reviewer_place ?? 'reviewer'));
  const internalDueOn =
    opts.internalDueOn ?? addDaysIso(opts.clientDueOn, -Math.max(0, Number(tmpl.internal_due_days_before ?? 3)));
  const safeInternalDue = internalDueOn <= opts.clientDueOn ? internalDueOn : opts.clientDueOn;
  const projectName = opts.periodLabel ? `${tmpl.name} – ${opts.periodLabel}` : String(tmpl.name);

  const pIns = await db.query<{ id: string }>(
    `INSERT INTO projects (
       name, client_id, service_name, template_version_id, repeat_schedule_id,
       period_start, period_label, start_on, internal_due_on, client_due_on, original_due_on,
       status, priority, assignee_id, reviewer_id, assigned_by, created_by, updated_by
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$10,'not_started','normal',$11,$12,$13,$13,$13)
     RETURNING id`,
    [
      projectName.slice(0, 120),
      opts.clientId,
      opts.serviceName,
      String(tmpl.ver_id),
      opts.repeatScheduleId ?? null,
      opts.periodStart ?? null,
      opts.periodLabel ?? null,
      opts.startOn ?? todayInFirmTz(),
      safeInternalDue,
      opts.clientDueOn,
      projectAssignee,
      projectReviewer,
      opts.actorId,
    ]
  );
  const projectId = pIns.rows[0].id;

  const sectionsRes = await db.query<Record<string, unknown>>(
    `SELECT * FROM template_sections WHERE version_id = $1 ORDER BY sort_order`,
    [String(tmpl.ver_id)]
  );
  const taskIdMap = new Map<string, string>();

  for (const sec of sectionsRes.rows) {
    // Rule 7.9: Skip "First time only" sections on repeating copies
    if (opts.isRepeatCopy && sec.first_time_only) continue;

    const psIns = await db.query<{ id: string }>(
      `INSERT INTO project_sections (project_id, title, sort_order, created_by, updated_by)
       VALUES ($1, $2, $3, $4, $4) RETURNING id`,
      [projectId, String(sec.title), Number(sec.sort_order), opts.actorId]
    );
    const projectSectionId = psIns.rows[0].id;

    const tTasksRes = await db.query<Record<string, unknown>>(
      `SELECT * FROM template_tasks WHERE section_id = $1 ORDER BY sort_order`,
      [String(sec.id)]
    );
    for (const tt of tTasksRes.rows) {
      const dueDays = tt.due_days !== null ? Number(tt.due_days) : 0;
      const dueOn =
        tt.due_anchor === 'after_project_start'
          ? addDaysIso(opts.startOn ?? todayInFirmTz(), dueDays)
          : addDaysIso(opts.clientDueOn, -dueDays);
      const assigneeId = tt.specific_staff_id ? String(tt.specific_staff_id) : resolvePlace(String(tt.place));

      const insTask = await db.query<{ id: string }>(
        `INSERT INTO tasks (project_id, section_id, title, instructions, assignee_id, required, due_on, sort_order, created_by, updated_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$9) RETURNING id`,
        [
          projectId,
          projectSectionId,
          String(tt.title),
          tt.instructions ? String(tt.instructions) : null,
          assigneeId,
          Boolean(tt.required),
          dueOn,
          Number(tt.sort_order),
          opts.actorId,
        ]
      );
      taskIdMap.set(String(tt.id), insTask.rows[0].id);
    }
  }

  // Copy dependency links
  const tLinksRes = await db.query<{ task_id: string; waits_for_task_id: string }>(
    `SELECT tl.task_id, tl.waits_for_task_id
     FROM template_task_links tl
     JOIN template_tasks tt ON tt.id = tl.task_id
     JOIN template_sections ts ON ts.id = tt.section_id
     WHERE ts.version_id = $1`,
    [String(tmpl.ver_id)]
  );
  for (const l of tLinksRes.rows) {
    const newTaskId = taskIdMap.get(l.task_id);
    const newWaitsId = taskIdMap.get(l.waits_for_task_id);
    if (newTaskId && newWaitsId) {
      await db.query(
        `INSERT INTO task_links (task_id, waits_for_task_id, created_by, updated_by) VALUES ($1,$2,$3,$3) ON CONFLICT DO NOTHING`,
        [newTaskId, newWaitsId, opts.actorId]
      );
    }
  }

  await createNotification(db, {
    staffId: projectAssignee,
    actorId: opts.actorId,
    kind: 'work_assigned',
    text: `Project assigned: ${projectName}`,
    recordType: 'project',
    recordId: projectId,
    eventKey: `proj-assign:${projectId}:${projectAssignee}`,
  });

  return projectId;
}

/**
 * Daily Repeating Work Job (Rule 7.9 & 15.4).
 * Creates next period projects when `runForDay >= next_due_on - create_ahead_days`.
 * Pauses automatically if client is not Active. Safe to run twice (unique index!).
 */
export async function processRepeatingSchedules(
  db: Queryable,
  runForDay: string
): Promise<{ created: number; paused: number; skipped: number }> {
  const schedRes = await db.query<Record<string, unknown>>(
    `SELECT rs.*, c.status AS client_status, c.display_name AS client_name
     FROM repeat_schedules rs
     JOIN clients c ON c.id = rs.client_id
     WHERE rs.status = 'active' AND c.deleted_at IS NULL`
  );

  let created = 0;
  let paused = 0;
  let skipped = 0;

  for (const s of schedRes.rows) {
    if (s.client_status !== 'active') {
      await db.query(
        `UPDATE repeat_schedules SET status = 'paused', paused_reason = $2, updated_at = now(), version = version + 1 WHERE id = $1`,
        [String(s.id), `Client is ${String(s.client_status)}.`]
      );
      paused++;
      continue;
    }

    const nextDue =
      s.next_due_on instanceof Date
        ? s.next_due_on.toISOString().slice(0, 10)
        : String(s.next_due_on).slice(0, 10);
    const triggerDate = addDaysIso(nextDue, -Number(s.create_ahead_days ?? 28));

    if (runForDay < triggerDate) {
      skipped++;
      continue;
    }

    const existing = await db.query(
      `SELECT 1 FROM projects WHERE repeat_schedule_id = $1 AND period_start = $2 AND deleted_at IS NULL`,
      [String(s.id), nextDue]
    );
    if (existing.rows.length > 0) {
      skipped++;
      continue;
    }

    const periodLabel = nextDue.slice(0, 7);
    await instantiateTemplateIntoProject(db, {
      templateId: String(s.template_id),
      clientId: String(s.client_id),
      serviceName: String(s.service_name),
      periodStart: nextDue,
      periodLabel,
      clientDueOn: nextDue,
      repeatScheduleId: String(s.id),
      isRepeatCopy: true,
      actorId: String(s.created_by),
    });

    const rule = s.rule as RepeatRule;
    const advancedDue = computeNextDueDate(nextDue, rule);
    await db.query(
      `UPDATE repeat_schedules SET next_due_on = $2, updated_at = now(), version = version + 1 WHERE id = $1`,
      [String(s.id), advancedDue]
    );
    created++;
  }

  return { created, paused, skipped };
}

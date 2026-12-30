import { ROLES, type DeletedItemDTO, type Role, type TeamMemberDTO } from '@muse/shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { pool, withTransaction } from '../../db/pool.js';
import { notFoundError, validationError } from '../../lib/errors.js';
import { requireAdmin, requireAuth } from '../access/access.service.js';
import { writeAuditLog } from '../settings/audit.service.js';

const ROLE_ENUM = z.enum(ROLES as unknown as [Role, ...Role[]]);

async function wouldCreateManagerCycle(staffId: string, newManagerId: string | null): Promise<boolean> {
  if (!newManagerId) return false;
  if (staffId === newManagerId) return true;
  let cur: string | null = newManagerId;
  for (let i = 0; i < 20 && cur; i++) {
    const res: { rows: Array<{ manager_id: string | null }> } = await pool.query<{ manager_id: string | null }>(
      `SELECT manager_id FROM staff WHERE id = $1::uuid`,
      [cur]
    );
    if (res.rows.length === 0) break;
    const next: string | null = res.rows[0].manager_id ? String(res.rows[0].manager_id) : null;
    if (next === staffId) return true;
    cur = next;
  }
  return false;
}

export async function registerFirmRoutes(app: FastifyInstance): Promise<void> {
  // ---- Team Directory & Tree (Section 13.5) ----
  app.get('/api/firm/team', async (request) => {
    const ctx = requireAuth(request.auth);
    const res = await pool.query<Record<string, unknown>>(
      `SELECT s.*, m.name AS manager_name,
              (SELECT COUNT(*)::int FROM tasks t JOIN projects p ON p.id = t.project_id
               WHERE t.assignee_id = s.id AND t.status = 'open' AND p.deleted_at IS NULL AND p.status NOT IN ('completed', 'cancelled')) AS open_work_count
       FROM staff s
       LEFT JOIN staff m ON m.id = s.manager_id
       ORDER BY
         CASE s.role WHEN 'administrator' THEN 0 WHEN 'partner' THEN 1 WHEN 'lead' THEN 2 WHEN 'associate' THEN 3 ELSE 4 END,
         s.name ASC`
    );

    const isAdmin = ctx.user.role === 'administrator';
    const items: TeamMemberDTO[] = res.rows.map((r) => ({
      id: String(r.id),
      name: String(r.name),
      email: String(r.email),
      phone: isAdmin || String(r.id) === ctx.user.id ? (r.phone ? String(r.phone) : null) : null,
      role: r.role as Role,
      managerId: r.manager_id ? String(r.manager_id) : null,
      managerName: r.manager_name ? String(r.manager_name) : null,
      openTaskLimit: isAdmin ? Number(r.open_task_limit ?? 25) : 25,
      active: Boolean(r.active),
      deactivatedAt: r.deactivated_at ? new Date(String(r.deactivated_at)).toISOString() : null,
      openWorkCount: isAdmin ? Number(r.open_work_count ?? 0) : 0,
    }));

    return { items };
  });

  app.post('/api/firm/team', async (request, reply) => {
    const ctx = requireAdmin(request.auth);
    const body = z.object({
      name: z.string().trim().min(2).max(120),
      email: z.string().trim().email().max(160),
      phone: z.string().trim().max(40).nullable().optional(),
      role: ROLE_ENUM,
      managerId: z.string().uuid().nullable().optional(),
      openTaskLimit: z.number().int().min(1).max(200).default(25),
    }).parse(request.body);

    if (body.role !== 'administrator' && !body.managerId) {
      throw validationError('Choose a manager for this person.');
    }

    const res = await pool.query<{ id: string }>(
      `INSERT INTO staff (name, email, phone, role, manager_id, open_task_limit, active, created_by, updated_by)
       VALUES ($1::text, $2::text, $3::text, $4::text, $5::uuid, $6::int, true, $7::uuid, $7::uuid)
       RETURNING id`,
      [body.name, body.email.toLowerCase(), body.phone ?? null, body.role, body.managerId ?? null, body.openTaskLimit, ctx.user.id]
    );

    await pool.query(
      `INSERT INTO staff_preferences (staff_id, table_settings, table_density, sidebar_collapsed, notification_choices)
       VALUES ($1::uuid, '{}'::jsonb, 'comfortable', false, '{}'::jsonb) ON CONFLICT DO NOTHING`,
      [res.rows[0].id]
    );

    await writeAuditLog(pool, {
      actorId: ctx.user.id,
      action: 'team.person_added',
      recordType: 'staff',
      recordId: res.rows[0].id,
      newValues: { name: body.name, role: body.role },
    });

    return reply.status(201).send({ id: res.rows[0].id });
  });

  app.patch('/api/firm/team/:id', async (request) => {
    const ctx = requireAdmin(request.auth);
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    const body = z.object({
      name: z.string().trim().min(2).max(120).optional(),
      role: ROLE_ENUM.optional(),
      managerId: z.string().uuid().nullable().optional(),
      openTaskLimit: z.number().int().min(1).max(200).optional(),
    }).parse(request.body);

    if (body.managerId !== undefined && (await wouldCreateManagerCycle(id, body.managerId))) {
      throw validationError('Circular manager hierarchy is not allowed.');
    }

    const cur = await pool.query<Record<string, unknown>>(`SELECT * FROM staff WHERE id = $1::uuid`, [id]);
    if (cur.rows.length === 0) throw notFoundError();

    await pool.query(
      `UPDATE staff
       SET name = COALESCE($2::text, name),
           role = COALESCE($3::text, role),
           manager_id = CASE WHEN $4::bool THEN $5::uuid ELSE manager_id END,
           open_task_limit = COALESCE($6::int, open_task_limit),
           updated_at = now(),
           updated_by = $7::uuid,
           version = version + 1
       WHERE id = $1::uuid`,
      [id, body.name ?? null, body.role ?? null, body.managerId !== undefined, body.managerId ?? null, body.openTaskLimit ?? null, ctx.user.id]
    );

    await writeAuditLog(pool, {
      actorId: ctx.user.id,
      action: 'team.person_updated',
      recordType: 'staff',
      recordId: id,
      newValues: body as Record<string, unknown>,
    });

    return { ok: true };
  });

  // Section 11.8: Deactivating a person requires open work, reviews, and client places to be reassigned first!
  app.post('/api/firm/team/:id/deactivate', async (request) => {
    const ctx = requireAdmin(request.auth);
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    if (id === ctx.user.id) {
      throw validationError('You cannot deactivate yourself.');
    }

    const checks = await pool.query<{ open_proj: string; open_tasks: string; open_rev: string; client_places: string }>(
      `SELECT
         (SELECT COUNT(*)::text FROM projects WHERE assignee_id = $1::uuid AND deleted_at IS NULL AND status NOT IN ('completed', 'cancelled')) AS open_proj,
         (SELECT COUNT(*)::text FROM tasks t JOIN projects p ON p.id = t.project_id WHERE t.assignee_id = $1::uuid AND t.status = 'open' AND p.deleted_at IS NULL AND p.status NOT IN ('completed', 'cancelled')) AS open_tasks,
         (SELECT COUNT(*)::text FROM projects WHERE reviewer_id = $1::uuid AND deleted_at IS NULL AND status = 'in_review') AS open_rev,
         (SELECT COUNT(*)::text FROM client_team WHERE staff_id = $1::uuid) AS client_places`,
      [id]
    );
    const c = checks.rows[0];
    if (Number(c.open_proj) > 0 || Number(c.open_tasks) > 0 || Number(c.open_rev) > 0 || Number(c.client_places) > 0) {
      throw validationError(
        `Reassign open work (${c.open_proj} projects, ${c.open_tasks} tasks), reviews (${c.open_rev}), and client team places (${c.client_places}) before deactivating this person.`
      );
    }

    await pool.query(
      `UPDATE staff SET active = false, deactivated_at = now(), updated_at = now(), updated_by = $2::uuid, version = version + 1 WHERE id = $1::uuid`,
      [id, ctx.user.id]
    );
    await pool.query(`UPDATE sessions SET ended_at = now() WHERE staff_id = $1::uuid AND ended_at IS NULL`, [id]);

    await writeAuditLog(pool, {
      actorId: ctx.user.id,
      action: 'team.person_deactivated',
      recordType: 'staff',
      recordId: id,
    });

    return { ok: true };
  });

  // ---- Deleted Items (30-day restore, Admin only — Section 5.7) ----
  app.get('/api/firm/deleted', async (request) => {
    requireAdmin(request.auth);
    const res = await pool.query<Record<string, unknown>>(
      `SELECT 'client' AS record_type, c.id, c.display_name AS name, c.public_id AS detail, c.deleted_at, s.name AS deleted_by_name
       FROM clients c LEFT JOIN staff s ON s.id = c.deleted_by
       WHERE c.deleted_at IS NOT NULL AND c.deleted_at >= now() - interval '30 days'
       UNION ALL
       SELECT 'project', p.id, p.name, COALESCE(p.service_name, 'Project'), p.deleted_at, s.name
       FROM projects p LEFT JOIN staff s ON s.id = p.deleted_by
       WHERE p.deleted_at IS NOT NULL AND p.deleted_at >= now() - interval '30 days'
       UNION ALL
       SELECT 'document', d.id, d.display_name, d.doc_type, d.deleted_at, s.name
       FROM documents d LEFT JOIN staff s ON s.id = d.deleted_by
       WHERE d.deleted_at IS NOT NULL AND d.deleted_at >= now() - interval '30 days'
       UNION ALL
       SELECT 'custom_field', cf.id, cf.name, cf.kind, cf.archived_at, NULL
       FROM custom_fields cf
       WHERE cf.archived_at IS NOT NULL AND cf.archived_at >= now() - interval '30 days'
       UNION ALL
       SELECT 'tag', t.id, t.name, t.color, t.archived_at, NULL
       FROM tags t
       WHERE t.archived_at IS NOT NULL AND t.archived_at >= now() - interval '30 days'
       ORDER BY deleted_at DESC`
    );

    const nowMs = Date.now();
    const items: DeletedItemDTO[] = res.rows.map((r) => {
      const delMs = new Date(String(r.deleted_at)).getTime();
      const daysSince = Math.floor((nowMs - delMs) / (1000 * 60 * 60 * 24));
      return {
        recordType: r.record_type as DeletedItemDTO['recordType'],
        id: String(r.id),
        name: String(r.name),
        detail: String(r.detail ?? ''),
        deletedAt: new Date(String(r.deleted_at)).toISOString(),
        deletedByName: r.deleted_by_name ? String(r.deleted_by_name) : null,
        expiresInDays: Math.max(0, 30 - daysSince),
      };
    });
    return { items };
  });

  app.post('/api/firm/deleted/restore', async (request) => {
    const ctx = requireAdmin(request.auth);
    const body = z.object({
      recordType: z.enum(['client', 'project', 'document', 'custom_field', 'tag']),
      id: z.string().uuid(),
    }).parse(request.body);

    await withTransaction(async (client) => {
      if (body.recordType === 'client') {
        await client.query(`UPDATE clients SET deleted_at = NULL, deleted_by = NULL, updated_at = now(), updated_by = $2::uuid WHERE id = $1::uuid`, [body.id, ctx.user.id]);
      } else if (body.recordType === 'project') {
        await client.query(`UPDATE projects SET deleted_at = NULL, deleted_by = NULL, updated_at = now(), updated_by = $2::uuid WHERE id = $1::uuid`, [body.id, ctx.user.id]);
      } else if (body.recordType === 'document') {
        await client.query(`UPDATE documents SET deleted_at = NULL, deleted_by = NULL, updated_at = now(), updated_by = $2::uuid WHERE id = $1::uuid`, [body.id, ctx.user.id]);
      } else if (body.recordType === 'custom_field') {
        await client.query(`UPDATE custom_fields SET archived_at = NULL, updated_at = now(), updated_by = $2::uuid WHERE id = $1::uuid`, [body.id, ctx.user.id]);
      } else if (body.recordType === 'tag') {
        await client.query(`UPDATE tags SET archived_at = NULL, updated_at = now(), updated_by = $2::uuid WHERE id = $1::uuid`, [body.id, ctx.user.id]);
      }

      await writeAuditLog(client, {
        actorId: ctx.user.id,
        action: 'deleted_item.restored',
        recordType: body.recordType,
        recordId: body.id,
      });
    });

    return { ok: true };
  });

  // ---- Additional Settings Sections (Section 11.8) ----
  app.get('/api/settings/section/:section', async (request) => {
    const ctx = requireAuth(request.auth);
    const { section } = z.object({ section: z.enum(['reminders', 'files', 'billing', 'notifications']) }).parse(request.params);

    if (section === 'notifications') {
      const res = await pool.query<{ notification_choices: Record<string, boolean> }>(
        `SELECT notification_choices FROM staff_preferences WHERE staff_id = $1::uuid`,
        [ctx.user.id]
      );
      return {
        choices: {
          clientItemReceived: true,
          dueTomorrowOrOverdue: true,
          chatAndMentions: true,
          ...(res.rows[0]?.notification_choices ?? {}),
        },
      };
    }

    requireAdmin(ctx);
    const key = `section_${section}`;
    const res = await pool.query<{ value: Record<string, unknown> }>(`SELECT value FROM settings WHERE key = $1::text`, [key]);
    const defaults: Record<string, Record<string, unknown>> = {
      reminders: { firstDaysBefore: 3, repeatEveryDays: 7, maxReminders: 4, sendHourEt: '9:00 AM', weekdaysOnly: true },
      files: { namingFormat: 'Type - Client - Period', standardFolders: ['Registration Papers', 'Tax Returns', 'Bookkeeping', 'Payroll', 'Engagement Letters'] },
      billing: { defaultTermsDays: 15, invoicePrefix: 'INV-', allowedMethods: ['check', 'cash', 'wire'] },
    };
    return { value: res.rows[0]?.value ?? defaults[section] };
  });

  app.patch('/api/settings/section/:section', async (request) => {
    const ctx = requireAuth(request.auth);
    const { section } = z.object({ section: z.enum(['reminders', 'files', 'billing', 'notifications']) }).parse(request.params);

    if (section === 'notifications') {
      const body = z.record(z.boolean()).parse(request.body);
      await pool.query(
        `UPDATE staff_preferences SET notification_choices = $2::jsonb, updated_at = now(), updated_by = $1::uuid WHERE staff_id = $1::uuid`,
        [ctx.user.id, JSON.stringify(body)]
      );
      return { ok: true };
    }

    requireAdmin(ctx);
    const key = `section_${section}`;
    await pool.query(
      `INSERT INTO settings (key, value, created_by, updated_by)
       VALUES ($1::text, $2::jsonb, $3::uuid, $3::uuid)
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now(), updated_by = $3::uuid, version = settings.version + 1`,
      [key, JSON.stringify(request.body ?? {}), ctx.user.id]
    );
    await writeAuditLog(pool, {
      actorId: ctx.user.id,
      action: `settings.${section}.updated`,
      recordType: 'settings',
      recordId: key,
    });
    return { ok: true };
  });
}

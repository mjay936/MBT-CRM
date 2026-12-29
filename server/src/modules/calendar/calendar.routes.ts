import {
  DEADLINE_STATUS_LABELS,
  PROJECT_STATUS_LABELS,
  todayInFirmTz,
  type AppointmentDTO,
  type CalendarEventDTO,
  type DeadlineStatus,
  type ProjectStatus,
} from '@muse/shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { pool, withTransaction } from '../../db/pool.js';
import { forbiddenError, notFoundError, validationError } from '../../lib/errors.js';
import { requireAuth } from '../access/access.service.js';
import { buildClientScopeSql, writeActivity } from '../clients/clients.service.js';
import { writeAuditLog } from '../settings/audit.service.js';

function toFirmIsoDay(ts: string | Date): string {
  return todayInFirmTz(new Date(ts));
}

export async function processAppointmentReminders(): Promise<{ sent1d: number; sent1h: number }> {
  const now = Date.now();
  const r1d = await pool.query<{ id: string; client_id: string; title: string }>(
    `SELECT id, client_id, title FROM appointments
     WHERE status = 'scheduled'
       AND reminder_1d_sent_at IS NULL
       AND starts_at > now()
       AND starts_at <= now() + interval '24 hours'`
  );
  for (const row of r1d.rows) {
    await pool.query(
      `UPDATE appointments SET reminder_1d_sent_at = now(), updated_at = now() WHERE id = $1::uuid`,
      [row.id]
    );
    await writeActivity(pool, {
      clientId: row.client_id,
      actorId: null,
      kind: 'reminder',
      summary: `Simulated 1-day appointment reminder for "${row.title}" (not sent).`,
      recordType: 'appointment',
      recordId: row.id,
    });
  }

  const r1h = await pool.query<{ id: string; client_id: string; title: string }>(
    `SELECT id, client_id, title FROM appointments
     WHERE status = 'scheduled'
       AND reminder_1h_sent_at IS NULL
       AND starts_at > now()
       AND starts_at <= now() + interval '1 hour'`
  );
  for (const row of r1h.rows) {
    await pool.query(
      `UPDATE appointments SET reminder_1h_sent_at = now(), updated_at = now() WHERE id = $1::uuid`,
      [row.id]
    );
    await writeActivity(pool, {
      clientId: row.client_id,
      actorId: null,
      kind: 'reminder',
      summary: `Simulated 1-hour appointment reminder for "${row.title}" (not sent).`,
      recordType: 'appointment',
      recordId: row.id,
    });
  }

  void now;
  return { sent1d: r1d.rows.length, sent1h: r1h.rows.length };
}

function mapAppointmentRow(r: Record<string, unknown>): AppointmentDTO {
  return {
    id: String(r.id),
    title: String(r.title),
    clientId: String(r.client_id),
    clientName: String(r.client_name),
    clientPublicId: String(r.client_public_id),
    hostId: String(r.host_id),
    hostName: String(r.host_name),
    attendeeIds: (r.attendee_ids ?? []) as string[],
    attendeeNames: (r.attendee_names ?? []) as string[],
    startsAt: new Date(String(r.starts_at)).toISOString(),
    endsAt: new Date(String(r.ends_at)).toISOString(),
    locationKind: r.location_kind as 'office' | 'phone' | 'video',
    locationDetail: r.location_detail ? String(r.location_detail) : null,
    note: r.note ? String(r.note) : null,
    status: r.status as 'scheduled' | 'cancelled',
    cancelReason: r.cancel_reason ? String(r.cancel_reason) : null,
    reminder1dSentAt: r.reminder_1d_sent_at ? new Date(String(r.reminder_1d_sent_at)).toISOString() : null,
    reminder1hSentAt: r.reminder_1h_sent_at ? new Date(String(r.reminder_1h_sent_at)).toISOString() : null,
    version: Number(r.version),
  };
}

export async function registerCalendarRoutes(app: FastifyInstance): Promise<void> {
  // Unified calendar feed (Section 11.7)
  app.get('/api/calendar/events', async (request) => {
    const ctx = requireAuth(request.auth);
    const q = z.object({
      from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      clientId: z.string().uuid().optional(),
      personId: z.string().uuid().optional(),
      kinds: z.string().optional(),
    }).parse(request.query);

    const allowedKinds = new Set(
      q.kinds
        ? q.kinds.split(',').map((s) => s.trim()).filter(Boolean)
        : ['deadline', 'internal_due', 'client_due', 'task', 'appointment']
    );
    const events: CalendarEventDTO[] = [];

    // 1. Statutory Deadlines (NEVER draggable!)
    if (allowedKinds.has('deadline')) {
      const scope = buildClientScopeSql(ctx, 3, 'c');
      const params: unknown[] = [q.from, q.to, ...scope.params];
      const extra: string[] = [];
      if (q.clientId) {
        params.push(q.clientId);
        extra.push(`cd.client_id = $${params.length}::uuid`);
      }
      if (q.personId) {
        params.push(q.personId);
        extra.push(`cd.assignee_id = $${params.length}::uuid`);
      }
      const res = await pool.query<Record<string, unknown>>(
        `SELECT cd.id, cd.adjusted_due_on, cd.original_due_on, cd.status, cd.period_label, cd.date_confirmed,
                cd.client_id, c.display_name AS client_name,
                cd.assignee_id, s.name AS assignee_name,
                dr.authority, dr.form_name
         FROM client_deadlines cd
         JOIN clients c ON c.id = cd.client_id
         JOIN deadline_rules dr ON dr.id = cd.rule_id
         LEFT JOIN staff s ON s.id = cd.assignee_id
         WHERE c.deleted_at IS NULL
           AND cd.adjusted_due_on BETWEEN $1::date AND $2::date
           AND ${scope.sql}
           ${extra.length ? 'AND ' + extra.join(' AND ') : ''}`,
        params
      );
      for (const r of res.rows) {
        const status = r.status as DeadlineStatus;
        events.push({
          id: `deadline:${r.id}`,
          kind: 'deadline',
          title: `${r.authority} ${r.form_name} (${r.period_label})`,
          date: String(r.adjusted_due_on).slice(0, 10),
          startsAt: null,
          endsAt: null,
          clientId: String(r.client_id),
          clientName: String(r.client_name),
          personId: r.assignee_id ? String(r.assignee_id) : null,
          personName: r.assignee_name ? String(r.assignee_name) : null,
          statusLabel: r.date_confirmed ? DEADLINE_STATUS_LABELS[status] : 'Date not confirmed',
          tone: status === 'filed' ? 'green' : r.date_confirmed ? 'amber' : 'gray',
          draggable: false, // Statutory deadlines can NEVER be dragged
          href: '/deadlines',
          sourceId: String(r.id),
          originalDate: r.original_due_on ? String(r.original_due_on).slice(0, 10) : null,
        });
      }
    }

    // 2. Projects (internal_due & client_due)
    if (allowedKinds.has('internal_due') || allowedKinds.has('client_due')) {
      const scope = buildClientScopeSql(ctx, 3, 'c');
      const params: unknown[] = [q.from, q.to, ...scope.params];
      const extra: string[] = [];
      if (q.clientId) {
        params.push(q.clientId);
        extra.push(`p.client_id = $${params.length}::uuid`);
      }
      if (q.personId) {
        params.push(q.personId);
        extra.push(`p.assignee_id = $${params.length}::uuid`);
      }
      const res = await pool.query<Record<string, unknown>>(
        `SELECT p.id, p.name, p.status, p.internal_due_on, p.client_due_on,
                p.client_id, c.display_name AS client_name,
                p.assignee_id, s.name AS assignee_name
         FROM projects p
         JOIN clients c ON c.id = p.client_id
         LEFT JOIN staff s ON s.id = p.assignee_id
         WHERE p.deleted_at IS NULL AND c.deleted_at IS NULL
           AND (p.internal_due_on BETWEEN $1::date AND $2::date OR p.client_due_on BETWEEN $1::date AND $2::date)
           AND ${scope.sql}
           ${extra.length ? 'AND ' + extra.join(' AND ') : ''}`,
        params
      );
      const canMove = ['administrator', 'partner', 'lead', 'finance'].includes(ctx.user.role);
      for (const r of res.rows) {
        const status = r.status as ProjectStatus;
        if (allowedKinds.has('internal_due') && r.internal_due_on) {
          const d = String(r.internal_due_on).slice(0, 10);
          if (d >= q.from && d <= q.to) {
            events.push({
              id: `internal_due:${r.id}`,
              kind: 'internal_due',
              title: `${r.name} (Internal due)`,
              date: d,
              startsAt: null,
              endsAt: null,
              clientId: String(r.client_id),
              clientName: String(r.client_name),
              personId: r.assignee_id ? String(r.assignee_id) : null,
              personName: r.assignee_name ? String(r.assignee_name) : null,
              statusLabel: PROJECT_STATUS_LABELS[status] ?? status,
              tone: 'blue',
              draggable: canMove && status !== 'completed' && status !== 'cancelled',
              href: `/projects/${r.id}`,
              sourceId: String(r.id),
              originalDate: null,
            });
          }
        }
        if (allowedKinds.has('client_due') && r.client_due_on) {
          const d = String(r.client_due_on).slice(0, 10);
          if (d >= q.from && d <= q.to) {
            events.push({
              id: `client_due:${r.id}`,
              kind: 'client_due',
              title: `${r.name} (Client due)`,
              date: d,
              startsAt: null,
              endsAt: null,
              clientId: String(r.client_id),
              clientName: String(r.client_name),
              personId: r.assignee_id ? String(r.assignee_id) : null,
              personName: r.assignee_name ? String(r.assignee_name) : null,
              statusLabel: PROJECT_STATUS_LABELS[status] ?? status,
              tone: 'purple',
              draggable: canMove && status !== 'completed' && status !== 'cancelled',
              href: `/projects/${r.id}`,
              sourceId: String(r.id),
              originalDate: null,
            });
          }
        }
      }
    }

    // 3. Tasks
    if (allowedKinds.has('task')) {
      const scope = buildClientScopeSql(ctx, 3, 'c');
      const params: unknown[] = [q.from, q.to, ...scope.params];
      const extra: string[] = [];
      if (q.clientId) {
        params.push(q.clientId);
        extra.push(`p.client_id = $${params.length}::uuid`);
      }
      if (q.personId) {
        params.push(q.personId);
        extra.push(`t.assignee_id = $${params.length}::uuid`);
      }
      const res = await pool.query<Record<string, unknown>>(
        `SELECT t.id, t.title, t.due_on, t.status, t.project_id,
                p.client_id, c.display_name AS client_name,
                t.assignee_id, s.name AS assignee_name
         FROM tasks t
         JOIN projects p ON p.id = t.project_id
         JOIN clients c ON c.id = p.client_id
         LEFT JOIN staff s ON s.id = t.assignee_id
         WHERE p.deleted_at IS NULL AND c.deleted_at IS NULL
           AND t.due_on BETWEEN $1::date AND $2::date
           AND ${scope.sql}
           ${extra.length ? 'AND ' + extra.join(' AND ') : ''}`,
        params
      );
      for (const r of res.rows) {
        const done = String(r.status) === 'done';
        events.push({
          id: `task:${r.id}`,
          kind: 'task',
          title: String(r.title),
          date: String(r.due_on).slice(0, 10),
          startsAt: null,
          endsAt: null,
          clientId: String(r.client_id),
          clientName: String(r.client_name),
          personId: r.assignee_id ? String(r.assignee_id) : null,
          personName: r.assignee_name ? String(r.assignee_name) : null,
          statusLabel: done ? 'Done' : 'Task',
          tone: done ? 'green' : 'gray',
          draggable: false,
          href: `/projects/${r.project_id}`,
          sourceId: String(r.id),
          originalDate: null,
        });
      }
    }

    // 4. Appointments
    if (allowedKinds.has('appointment')) {
      const scope = buildClientScopeSql(ctx, 3, 'c');
      const params: unknown[] = [q.from, q.to, ...scope.params];
      const extra: string[] = [];
      if (q.clientId) {
        params.push(q.clientId);
        extra.push(`a.client_id = $${params.length}::uuid`);
      }
      if (q.personId) {
        params.push(q.personId);
        const p = `$${params.length}::uuid`;
        extra.push(`(a.host_id = ${p} OR EXISTS (SELECT 1 FROM appointment_attendees aa WHERE aa.appointment_id = a.id AND aa.staff_id = ${p}))`);
      }
      const res = await pool.query<Record<string, unknown>>(
        `SELECT a.*, c.display_name AS client_name, s.name AS host_name
         FROM appointments a
         JOIN clients c ON c.id = a.client_id
         JOIN staff s ON s.id = a.host_id
         WHERE c.deleted_at IS NULL
           AND (a.starts_at AT TIME ZONE 'America/New_York')::date BETWEEN $1::date AND $2::date
           AND ${scope.sql}
           ${extra.length ? 'AND ' + extra.join(' AND ') : ''}`,
        params
      );
      for (const r of res.rows) {
        const cancelled = String(r.status) === 'cancelled';
        events.push({
          id: `appointment:${r.id}`,
          kind: 'appointment',
          title: `${r.title} (${r.location_kind})`,
          date: toFirmIsoDay(String(r.starts_at)),
          startsAt: new Date(String(r.starts_at)).toISOString(),
          endsAt: new Date(String(r.ends_at)).toISOString(),
          clientId: String(r.client_id),
          clientName: String(r.client_name),
          personId: String(r.host_id),
          personName: String(r.host_name),
          statusLabel: cancelled ? 'Cancelled' : 'Appointment',
          tone: cancelled ? 'red' : 'green',
          draggable: !cancelled,
          href: `/calendar?appointmentId=${r.id}`,
          sourceId: String(r.id),
          originalDate: null,
        });
      }
    }

    events.sort((a, b) => a.date.localeCompare(b.date) || (a.startsAt ?? '').localeCompare(b.startsAt ?? '') || a.title.localeCompare(b.title));
    return { items: events };
  });

  // Safe move endpoint for calendar drag/reschedule (REFUSES statutory deadlines!)
  app.post('/api/calendar/move', async (request) => {
    const ctx = requireAuth(request.auth);
    const body = z.object({
      kind: z.enum(['deadline', 'internal_due', 'client_due', 'task', 'appointment']),
      sourceId: z.string().uuid(),
      newDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      reason: z.string().trim().max(500).optional(),
    }).parse(request.body);

    if (body.kind === 'deadline') {
      throw validationError('Statutory deadlines can never be dragged or moved manually.');
    }

    if (body.kind === 'internal_due' || body.kind === 'client_due') {
      if (!['administrator', 'partner', 'lead', 'finance'].includes(ctx.user.role)) {
        throw forbiddenError('Only Leads and above can move project due dates.');
      }
      await withTransaction(async (client) => {
        const curRes = await client.query<{ internal_due_on: string | null; client_due_on: string | null }>(
          `SELECT internal_due_on::text, client_due_on::text FROM projects WHERE id = $1::uuid AND deleted_at IS NULL FOR UPDATE`,
          [body.sourceId]
        );
        if (curRes.rows.length === 0) throw notFoundError();
        const cur = curRes.rows[0];
        if (body.kind === 'internal_due') {
          if (cur.client_due_on && body.newDate > cur.client_due_on) {
            throw validationError('The internal due date must be on or before the client due date.');
          }
          await client.query(
            `UPDATE projects SET internal_due_on = $2::date, updated_at = now(), updated_by = $3::uuid, version = version + 1 WHERE id = $1::uuid`,
            [body.sourceId, body.newDate, ctx.user.id]
          );
        } else {
          if (cur.internal_due_on && body.newDate < cur.internal_due_on) {
            throw validationError('The client due date must be on or after the internal due date.');
          }
          await client.query(
            `UPDATE projects SET client_due_on = $2::date, updated_at = now(), updated_by = $3::uuid, version = version + 1 WHERE id = $1::uuid`,
            [body.sourceId, body.newDate, ctx.user.id]
          );
        }
      });
      return { ok: true };
    }

    throw validationError('Use the appointment form with a reason to reschedule appointments.');
  });

  // Appointments list (staff-scheduled only — Section 13.4)
  app.get('/api/appointments', async (request) => {
    const ctx = requireAuth(request.auth);
    const scope = buildClientScopeSql(ctx, 1, 'c');
    const res = await pool.query<Record<string, unknown>>(
      `SELECT a.*, c.display_name AS client_name, c.public_id AS client_public_id,
              s.name AS host_name,
              COALESCE(ARRAY_AGG(aa.staff_id::text) FILTER (WHERE aa.staff_id IS NOT NULL), '{}'::text[]) AS attendee_ids,
              COALESCE(ARRAY_AGG(st.name) FILTER (WHERE st.name IS NOT NULL), '{}'::text[]) AS attendee_names
       FROM appointments a
       JOIN clients c ON c.id = a.client_id
       JOIN staff s ON s.id = a.host_id
       LEFT JOIN appointment_attendees aa ON aa.appointment_id = a.id
       LEFT JOIN staff st ON st.id = aa.staff_id
       WHERE c.deleted_at IS NULL AND ${scope.sql}
       GROUP BY a.id, c.display_name, c.public_id, s.name
       ORDER BY a.starts_at ASC`,
      scope.params
    );
    return { items: res.rows.map(mapAppointmentRow) };
  });

  app.post('/api/appointments', async (request, reply) => {
    const ctx = requireAuth(request.auth);
    const body = z.object({
      title: z.string().trim().min(2, 'Enter an appointment title.').max(160),
      clientId: z.string().uuid(),
      hostId: z.string().uuid(),
      attendeeIds: z.array(z.string().uuid()).optional(),
      startsAt: z.string().datetime(),
      endsAt: z.string().datetime(),
      locationKind: z.enum(['office', 'phone', 'video']),
      locationDetail: z.string().trim().max(300).nullable().optional(),
      note: z.string().trim().max(2000).nullable().optional(),
    }).parse(request.body);

    if (new Date(body.endsAt) <= new Date(body.startsAt)) {
      throw validationError('End time must be after start time.');
    }

    const out = await withTransaction(async (client) => {
      // Check scope
      const scope = buildClientScopeSql(ctx, 2, 'c');
      const cRes = await client.query<{ id: string; display_name: string }>(
        `SELECT c.id, c.display_name FROM clients c WHERE c.id = $1::uuid AND c.deleted_at IS NULL AND ${scope.sql}`,
        [body.clientId, ...scope.params]
      );
      if (cRes.rows.length === 0) throw notFoundError();

      // Host conflict check (warn, still allow — Section 13.4)
      const conflicts = await client.query<{ title: string; starts_at: string }>(
        `SELECT title, starts_at FROM appointments
         WHERE host_id = $1::uuid
           AND status = 'scheduled'
           AND tstzrange(starts_at, ends_at) && tstzrange($2::timestamptz, $3::timestamptz)`,
        [body.hostId, body.startsAt, body.endsAt]
      );
      const conflictWarning = conflicts.rows.length > 0
        ? `Host already has "${conflicts.rows[0].title}" scheduled at that time.`
        : null;

      const ins = await client.query<Record<string, unknown>>(
        `INSERT INTO appointments (
           title, client_id, host_id, starts_at, ends_at, location_kind, location_detail, note, status, created_by, updated_by
         ) VALUES ($1::text, $2::uuid, $3::uuid, $4::timestamptz, $5::timestamptz, $6::text, $7::text, $8::text, 'scheduled', $9::uuid, $9::uuid)
         RETURNING *`,
        [body.title, body.clientId, body.hostId, body.startsAt, body.endsAt, body.locationKind, body.locationDetail ?? null, body.note ?? null, ctx.user.id]
      );
      const apptId = String(ins.rows[0].id);

      for (const sid of new Set(body.attendeeIds ?? [])) {
        await client.query(
          `INSERT INTO appointment_attendees (appointment_id, staff_id) VALUES ($1::uuid, $2::uuid) ON CONFLICT DO NOTHING`,
          [apptId, sid]
        );
      }

      await writeActivity(client, {
        clientId: body.clientId,
        actorId: ctx.user.id,
        kind: 'appointment',
        summary: `Scheduled appointment "${body.title}" (${body.locationKind}). Reminders are simulated (1 day & 1 hour before).`,
        recordType: 'appointment',
        recordId: apptId,
      });

      await writeAuditLog(client, {
        actorId: ctx.user.id,
        action: 'appointment.created',
        recordType: 'appointment',
        recordId: apptId,
        newValues: { title: body.title, clientId: body.clientId, hostId: body.hostId, startsAt: body.startsAt },
      });

      return { id: apptId, conflictWarning };
    });

    return reply.status(201).send(out);
  });

  app.patch('/api/appointments/:id', async (request) => {
    const ctx = requireAuth(request.auth);
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    const body = z.object({
      action: z.enum(['reschedule', 'cancel']),
      startsAt: z.string().datetime().optional(),
      endsAt: z.string().datetime().optional(),
      reason: z.string().trim().min(3, 'Enter a short reason for changing or cancelling this appointment.').max(500),
    }).parse(request.body);

    const out = await withTransaction(async (client) => {
      const scope = buildClientScopeSql(ctx, 2, 'c');
      const curRes = await client.query<Record<string, unknown>>(
        `SELECT a.* FROM appointments a JOIN clients c ON c.id = a.client_id
         WHERE a.id = $1::uuid AND c.deleted_at IS NULL AND ${scope.sql} FOR UPDATE OF a`,
        [id, ...scope.params]
      );
      if (curRes.rows.length === 0) throw notFoundError();
      const cur = curRes.rows[0];

      if (body.action === 'cancel') {
        await client.query(
          `UPDATE appointments
           SET status = 'cancelled', cancel_reason = $2::text, updated_at = now(), updated_by = $3::uuid, version = version + 1
           WHERE id = $1::uuid`,
          [id, body.reason, ctx.user.id]
        );
        await writeActivity(client, {
          clientId: String(cur.client_id),
          actorId: ctx.user.id,
          kind: 'appointment',
          summary: `Cancelled appointment "${cur.title}": ${body.reason}`,
          recordType: 'appointment',
          recordId: id,
        });
      } else {
        if (!body.startsAt || !body.endsAt || new Date(body.endsAt) <= new Date(body.startsAt)) {
          throw validationError('Provide valid new start and end times.');
        }
        await client.query(
          `UPDATE appointments
           SET starts_at = $2::timestamptz, ends_at = $3::timestamptz, reminder_1d_sent_at = NULL, reminder_1h_sent_at = NULL,
               updated_at = now(), updated_by = $4::uuid, version = version + 1
           WHERE id = $1::uuid`,
          [id, body.startsAt, body.endsAt, ctx.user.id]
        );
        await writeActivity(client, {
          clientId: String(cur.client_id),
          actorId: ctx.user.id,
          kind: 'appointment',
          summary: `Moved appointment "${cur.title}": ${body.reason}`,
          recordType: 'appointment',
          recordId: id,
        });
      }

      await writeAuditLog(client, {
        actorId: ctx.user.id,
        action: body.action === 'cancel' ? 'appointment.cancelled' : 'appointment.rescheduled',
        recordType: 'appointment',
        recordId: id,
        reason: body.reason,
      });

      return { ok: true };
    });

    return out;
  });

  app.post('/api/appointments/run-reminders', async (request) => {
    const ctx = requireAuth(request.auth);
    if (!['administrator', 'partner', 'lead'].includes(ctx.user.role)) {
      throw forbiddenError('Only Leads and above can trigger simulated appointment reminders.');
    }
    return processAppointmentReminders();
  });
}

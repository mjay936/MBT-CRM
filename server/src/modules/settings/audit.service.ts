import { formatRelativeTime, todayInFirmTz, type JobRunEntry } from '@muse/shared';
import type pg from 'pg';
import { pool, type Queryable } from '../../db/pool.js';
import { processRecurringBilling } from '../billing/billing.service.js';
import { processAppointmentReminders } from '../calendar/calendar.routes.js';
import { processDocumentReminders } from '../documents/documents.service.js';
import { processRepeatingSchedules } from '../work/work.service.js';

export interface AuditInput {
  actorId: string | null;
  action: string;
  recordType: string;
  recordId: string;
  oldValues?: Record<string, unknown> | null;
  newValues?: Record<string, unknown> | null;
  reason?: string | null;
  ip?: string | null;
}

const SENSITIVE_KEY_PATTERN = /(tax_id|ssn|ein|password|token|secret|signing_link|account_number)/i;

/** Ensures no tax IDs, passwords, or signing tokens ever enter audit_log (Rule 16.1) */
export function sanitizeAuditPayload(
  payload: Record<string, unknown> | null | undefined
): Record<string, unknown> | null {
  if (!payload) return null;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(payload)) {
    if (SENSITIVE_KEY_PATTERN.test(k)) {
      out[k] = '[redacted]';
    } else if (v && typeof v === 'object' && !Array.isArray(v)) {
      out[k] = sanitizeAuditPayload(v as Record<string, unknown>);
    } else {
      out[k] = v;
    }
  }
  return out;
}

export async function writeAuditLog(db: Queryable, input: AuditInput): Promise<void> {
  await db.query(
    `INSERT INTO audit_log (actor_id, action, record_type, record_id, old_values, new_values, reason, ip)
     VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb, $7, $8)`,
    [
      input.actorId,
      input.action,
      input.recordType,
      input.recordId,
      input.oldValues ? JSON.stringify(sanitizeAuditPayload(input.oldValues)) : null,
      input.newValues ? JSON.stringify(sanitizeAuditPayload(input.newValues)) : null,
      input.reason ?? null,
      input.ip ?? null,
    ]
  );
}

/**
 * Rule 5.6: Idempotency helper using `request_keys` table inside a transaction.
 * If the exact `(key, staff_id, action)` was already processed, returns the saved result
 * without executing the mutation a second time.
 */
export async function withIdempotency<T>(
  client: pg.PoolClient,
  opts: { key: string | undefined; staffId: string; action: string; statusCode?: number },
  fn: () => Promise<T>
): Promise<{ result: T; replayed: boolean; statusCode: number }> {
  const key = opts.key?.trim();
  if (!key) {
    const result = await fn();
    return { result, replayed: false, statusCode: opts.statusCode ?? 200 };
  }

  // Acquire advisory transaction lock on key tuple to serialize exact concurrent double-clicks
  await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`${opts.staffId}:${opts.action}:${key}`]);

  const existing = await client.query<{ result: T; status_code: number }>(
    `SELECT result, status_code FROM request_keys
     WHERE key = $1 AND staff_id = $2 AND action = $3 AND expires_at > now()`,
    [key, opts.staffId, opts.action]
  );
  if (existing.rows.length > 0) {
    return {
      result: existing.rows[0].result,
      replayed: true,
      statusCode: existing.rows[0].status_code,
    };
  }

  const result = await fn();
  const statusCode = opts.statusCode ?? 200;
  await client.query(
    `INSERT INTO request_keys (key, staff_id, action, status_code, result, expires_at)
     VALUES ($1, $2, $3, $4, $5::jsonb, now() + interval '24 hours')`,
    [key, opts.staffId, opts.action, statusCode, JSON.stringify(result)]
  );
  return { result, replayed: false, statusCode };
}

export const PHASE1_JOBS = [
  {
    job: 'repeating_work',
    label: 'Repeating work',
    schedule: 'Daily, 1:00 AM ET',
    description: 'Creates next-period projects that reached their create-ahead date (month-end safe, pauses when client is inactive).',
  },
  {
    job: 'document_reminders',
    label: 'Document reminders',
    schedule: 'Mon–Fri, 9:00 AM ET',
    description: 'Sends one combined simulated reminder per client for overdue/due-soon document requests (stops at 4 unanswered).',
  },
  {
    job: 'appointment_reminders',
    label: 'Appointment reminders',
    schedule: 'Every 30 minutes',
    description: 'Logs simulated 1-day and 1-hour reminders for upcoming scheduled appointments (nothing sent externally).',
  },
  {
    job: 'recurring_billing',
    label: 'Recurring billing',
    schedule: 'Daily, 2:00 AM ET',
    description: 'Creates draft or auto-sent invoices for active recurring schedules (pauses if client is inactive).',
  },
  {
    job: 'access_expiry',
    label: 'Access expiry',
    schedule: 'Every 15 minutes',
    description: 'Checks active extra-access grants past their end date (access checks also verify dates live).',
  },
  {
    job: 'cleanup',
    label: 'Clean-up',
    schedule: 'Daily, 3:00 AM ET',
    description: 'Removes expired idempotency request keys and stale ended sessions.',
  },
] as const;

export type Phase1JobName = (typeof PHASE1_JOBS)[number]['job'];

/**
 * Executes a daily/periodic job safely via `job_runs` unique `(job, run_for_day)`.
 * Running twice for the same day creates nothing extra (Rule 15.4 & 15.5).
 */
export async function runJobOnceForDay(
  jobName: Phase1JobName,
  opts?: { runForDay?: string; forceRerun?: boolean; actorId?: string | null }
): Promise<{ run: JobRunEntry; skipped: boolean }> {
  const runForDay = opts?.runForDay ?? todayInFirmTz();

  if (!opts?.forceRerun) {
    const existing = await pool.query<Record<string, unknown>>(
      `SELECT * FROM job_runs WHERE job = $1 AND run_for_day = $2`,
      [jobName, runForDay]
    );
    if (existing.rows.length > 0 && existing.rows[0].state === 'completed') {
      return { run: mapJobRun(existing.rows[0]), skipped: true };
    }
  }

  const upsertRes = await pool.query<Record<string, unknown>>(
    `INSERT INTO job_runs (job, run_for_day, state, started_at, finished_at, counts, error)
     VALUES ($1, $2, 'running', now(), NULL, '{}'::jsonb, NULL)
     ON CONFLICT (job, run_for_day) DO UPDATE
       SET state = 'running',
           started_at = now(),
           finished_at = NULL,
           error = NULL,
           version = job_runs.version + 1
     RETURNING *`,
    [jobName, runForDay]
  );
  const runId = String(upsertRes.rows[0].id);

  try {
    let counts: Record<string, number> = {};
    if (jobName === 'repeating_work') {
      counts = await processRepeatingSchedules(pool, runForDay);
    } else if (jobName === 'document_reminders') {
      counts = await processDocumentReminders(pool, runForDay);
    } else if (jobName === 'appointment_reminders') {
      counts = await processAppointmentReminders();
    } else if (jobName === 'recurring_billing') {
      counts = await processRecurringBilling(pool, runForDay);
    } else if (jobName === 'access_expiry') {
      const checkRes = await pool.query<{ active_count: string; expired_count: string }>(
        `SELECT
           COUNT(*) FILTER (WHERE revoked_at IS NULL AND (starts_on IS NULL OR starts_on <= $1::date) AND (ends_on IS NULL OR ends_on >= $1::date))::text AS active_count,
           COUNT(*) FILTER (WHERE revoked_at IS NULL AND ends_on IS NOT NULL AND ends_on < $1::date)::text AS expired_count
         FROM access_grants`,
        [runForDay]
      );
      counts = {
        activeGrants: Number(checkRes.rows[0].active_count),
        expiredPastEndDate: Number(checkRes.rows[0].expired_count),
      };
    } else if (jobName === 'cleanup') {
      const delKeys = await pool.query(`DELETE FROM request_keys WHERE expires_at <= now()`);
      const endIdle = await pool.query(
        `UPDATE sessions SET ended_at = now(), updated_at = now(), version = version + 1
         WHERE ended_at IS NULL AND last_seen_at < now() - interval '30 minutes'`
      );
      counts = {
        requestKeysRemoved: delKeys.rowCount ?? 0,
        idleSessionsEnded: endIdle.rowCount ?? 0,
      };
    }

    const doneRes = await pool.query<Record<string, unknown>>(
      `UPDATE job_runs
       SET state = 'completed', finished_at = now(), counts = $2::jsonb, updated_at = now(), version = version + 1
       WHERE id = $1
       RETURNING *`,
      [runId, JSON.stringify(counts)]
    );
    if (opts?.actorId) {
      await writeAuditLog(pool, {
        actorId: opts.actorId,
        action: 'job.run_now',
        recordType: 'job_run',
        recordId: runId,
        newValues: { job: jobName, runForDay, counts },
      });
    }
    return { run: mapJobRun(doneRes.rows[0]), skipped: false };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unknown error';
    const failRes = await pool.query<Record<string, unknown>>(
      `UPDATE job_runs
       SET state = 'failed', finished_at = now(), error = $2, updated_at = now(), version = version + 1
       WHERE id = $1
       RETURNING *`,
      [runId, message]
    );
    return { run: mapJobRun(failRes.rows[0]), skipped: false };
  }
}

export function mapJobRun(row: Record<string, unknown>): JobRunEntry {
  return {
    id: String(row.id),
    job: String(row.job),
    runForDay:
      row.run_for_day instanceof Date
        ? row.run_for_day.toISOString().slice(0, 10)
        : String(row.run_for_day).slice(0, 10),
    state: row.state as JobRunEntry['state'],
    startedAt: new Date(String(row.started_at)).toISOString(),
    finishedAt: row.finished_at ? new Date(String(row.finished_at)).toISOString() : null,
    counts: (row.counts as Record<string, number>) ?? {},
    error: row.error ? String(row.error) : null,
  };
}

export function formatConflictMessage(changedByName: string, updatedAtIso: string): string {
  return `${changedByName} changed this ${formatRelativeTime(updatedAtIso)}.`;
}

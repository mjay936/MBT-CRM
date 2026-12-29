import {
  ASSOCIATE_RESTRICTED_DOC_TYPES,
  OUTSTANDING_REQUEST_STATUSES,
  TAX_IDENTITY_DOC_TYPES,
  todayInFirmTz,
  type DocType,
  type Role,
} from '@muse/shared';
import type { Queryable } from '../../db/pool.js';
import type { AuthContext } from '../access/access.service.js';
import { addDaysIso } from '../work/repeat.js';
import { createNotification } from '../work/work.service.js';

/**
 * Rule 2.23 & Rule 9.7: Access strictly follows doc_type, NOT filename or folder.
 * - Finance sees names ONLY on tax returns, tax source docs, and identity docs (locked even against Admin grants!).
 * - Associates cannot open engagement letters regardless of renaming (e.g. "receipt.pdf").
 */
export function getDocRestrictionForRole(role: Role, docType: DocType): { namesOnly: boolean; reason: string | null } {
  if (role === 'finance' && (TAX_IDENTITY_DOC_TYPES as readonly string[]).includes(docType)) {
    return {
      namesOnly: true,
      reason: 'Rule 2.23: Finance sees file names only on tax and identity documents.',
    };
  }
  if (role === 'associate' && (ASSOCIATE_RESTRICTED_DOC_TYPES as readonly string[]).includes(docType)) {
    return {
      namesOnly: true,
      reason: 'Engagement letters are restricted from Associates.',
    };
  }
  return { namesOnly: false, reason: null };
}

/** Admin OR active `manage_unassigned_inbox` grant (Rule 6.5 & 3.4) */
export function canManageUnassignedInbox(ctx: AuthContext): boolean {
  if (ctx.user.role === 'administrator') return true;
  return ctx.activeGrants.some((g) => g.feature === 'manage_unassigned_inbox' && !g.revokedAt);
}

function isWeekendIso(isoDate: string): boolean {
  const [y, m, d] = isoDate.split('-').map(Number);
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return dow === 0 || dow === 6;
}

/**
 * Rule 9.4: Daily combined document-request reminders (strictly simulated).
 * - Combines all outstanding items for a client into ONE reminder per day.
 * - Pauses when client is on_hold / inactive / terminated / archived.
 * - Stops immediately when item is received, accepted, waived, or not_applicable.
 * - Moves weekend reminders to Monday.
 * - Stops after 4 reminders and notifies assignee & Lead: "Call this client."
 */
export async function processDocumentReminders(
  db: Queryable,
  runForDay = todayInFirmTz()
): Promise<{ sent: number; paused: number; escalated: number; skippedWeekend: number }> {
  if (isWeekendIso(runForDay)) {
    return { sent: 0, paused: 0, escalated: 0, skippedWeekend: 1 };
  }

  const res = await db.query<Record<string, unknown>>(
    `SELECT ri.*,
            r.remind_every_days, r.remind_max, r.reminders_enabled,
            c.display_name AS client_name, c.status AS client_status, c.lead_id,
            cc.email AS client_email, cc.mobile AS client_mobile,
            cc.sms_consent_at, cc.sms_opt_out_at,
            p.assignee_id AS project_assignee_id
     FROM document_request_items ri
     JOIN document_requests r ON r.id = ri.request_id
     JOIN clients c ON c.id = ri.client_id
     LEFT JOIN client_contacts cc ON cc.client_id = c.id AND cc.is_primary = true
     LEFT JOIN projects p ON p.id = ri.project_id
     WHERE ri.deleted_at IS NULL
       AND c.deleted_at IS NULL
       AND r.reminders_enabled = true
       AND ri.status = ANY($1::text[])
       AND ri.status <> 'received'
       AND ri.next_reminder_on IS NOT NULL
       AND ri.next_reminder_on <= $2::date`,
    [OUTSTANDING_REQUEST_STATUSES.filter((s) => s !== 'received' && s !== 'not_sent'), runForDay]
  );

  // Group by client so each client receives AT MOST ONE combined reminder per day
  const byClient = new Map<string, Record<string, unknown>[]>();
  let paused = 0;
  for (const row of res.rows) {
    if (String(row.client_status) !== 'active') {
      paused++;
      continue;
    }
    const cid = String(row.client_id);
    const list = byClient.get(cid) ?? [];
    list.push(row);
    byClient.set(cid, list);
  }

  let sent = 0;
  let escalated = 0;

  for (const [clientId, items] of byClient.entries()) {
    // Check if client already received a reminder today (Rule 9.4)
    const already = await db.query(
      `SELECT 1 FROM reminder_logs WHERE client_id = $1 AND sent_for_day = $2::date`,
      [clientId, runForDay]
    );
    if (already.rows.length > 0) continue;

    const first = items[0];
    const remindMax = Number(first.remind_max ?? 4);
    const remindEvery = Number(first.remind_every_days ?? 7);

    // Separate items that already hit max reminders
    const toRemind = items.filter((i) => Number(i.reminder_count) < remindMax);
    const toEscalate = items.filter((i) => Number(i.reminder_count) >= remindMax);

    for (const escItem of toEscalate) {
      await db.query(
        `UPDATE document_request_items SET next_reminder_on = NULL, updated_at = now(), version = version + 1 WHERE id = $1`,
        [String(escItem.id)]
      );
      const notifyIds = new Set<string>();
      if (escItem.project_assignee_id) notifyIds.add(String(escItem.project_assignee_id));
      if (escItem.lead_id) notifyIds.add(String(escItem.lead_id));
      for (const sid of notifyIds) {
        await createNotification(db, {
          staffId: sid,
          kind: 'call_client',
          text: `Call this client: ${String(escItem.client_name)} (${String(escItem.name)} — 4 reminders unanswered).`,
          recordType: 'client',
          recordId: clientId,
          eventKey: `call-client:${String(escItem.id)}`,
        });
      }
      escalated++;
    }

    if (toRemind.length === 0) continue;

    // Email default; SMS only if mobile + consent + no opt-out
    const canSms = Boolean(first.client_mobile && first.sms_consent_at && !first.sms_opt_out_at);
    const channel: 'email' | 'sms' = first.client_email ? 'email' : canSms ? 'sms' : 'email';
    const itemNames = toRemind.map((i) => String(i.name));
    const itemIds = toRemind.map((i) => String(i.id));
    const summary = `Simulated, not sent: Combined ${channel} reminder for ${itemNames.length} item(s): ${itemNames.join(', ')}.`;

    await db.query(
      `INSERT INTO reminder_logs (client_id, item_ids, channel, sent_for_day, simulated_label, summary)
       VALUES ($1, $2::uuid[], $3, $4::date, 'Simulated, not sent', $5)
       ON CONFLICT (client_id, sent_for_day) DO NOTHING`,
      [clientId, itemIds, channel, runForDay, summary]
    );

    const nextDateRaw = addDaysIso(runForDay, remindEvery);
    let nextDate = nextDateRaw;
    if (isWeekendIso(nextDate)) {
      const dow = new Date(`${nextDate}T12:00:00Z`).getUTCDay();
      nextDate = addDaysIso(nextDate, dow === 6 ? 2 : 1);
    }

    for (const item of toRemind) {
      const nextCount = Number(item.reminder_count) + 1;
      await db.query(
        `UPDATE document_request_items
         SET reminder_count = $2::int,
             last_reminded_at = now(),
             next_reminder_on = CASE WHEN $2::int >= $3::int THEN NULL ELSE $4::date END,
             updated_at = now(), version = version + 1
         WHERE id = $1::uuid`,
        [String(item.id), nextCount, remindMax, nextDate]
      );
      if (nextCount >= remindMax) {
        const notifyIds = new Set<string>();
        if (item.project_assignee_id) notifyIds.add(String(item.project_assignee_id));
        if (item.lead_id) notifyIds.add(String(item.lead_id));
        for (const sid of notifyIds) {
          await createNotification(db, {
            staffId: sid,
            kind: 'call_client',
            text: `Call this client: ${String(item.client_name)} (${String(item.name)} — 4 reminders unanswered).`,
            recordType: 'client',
            recordId: clientId,
            eventKey: `call-client:${String(item.id)}`,
          });
        }
        escalated++;
      }
    }

    await db.query(
      `INSERT INTO activity (client_id, actor_id, kind, summary, record_type, record_id)
       VALUES ($1::uuid, NULL, 'reminder_simulated', $2, 'client', $1::text)`,
      [clientId, summary]
    );
    sent++;
  }

  return { sent, paused, escalated, skippedWeekend: 0 };
}

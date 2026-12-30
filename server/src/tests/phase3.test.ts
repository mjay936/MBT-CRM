import type { Role } from '@muse/shared';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

process.env.DATABASE_URL =
  process.env.TEST_DATABASE_URL ??
  'postgres://muse_app:muse_local_dev_pw_only@127.0.0.1:5432/muse_mbt_crm_test';
process.env.DEMO_MODE = 'true';
process.env.NODE_ENV = 'test';

import { buildApp } from '../app.js';
import { runMigrations } from '../db/migrate.js';
import { closePool, pool } from '../db/pool.js';
import { seedDatabase } from '../db/seed.js';
import { computeNextDueDate } from '../modules/work/repeat.js';
import { processRepeatingSchedules } from '../modules/work/work.service.js';

let app: FastifyInstance;
const staffByEmail = new Map<string, { id: string; name: string; role: Role; cookie: string }>();

async function signIn(email: string): Promise<{ id: string; name: string; role: Role; cookie: string }> {
  const peopleRes = await app.inject({ method: 'GET', url: '/api/auth/demo-people' });
  const person = (peopleRes.json().people as Array<{ id: string; name: string; email: string; role: Role }>).find(
    (p) => p.email === email
  )!;
  const res = await app.inject({ method: 'POST', url: '/api/auth/demo-sign-in', payload: { staffId: person.id } });
  expect(res.statusCode).toBe(200);
  const raw = Array.isArray(res.headers['set-cookie']) ? res.headers['set-cookie'][0] : res.headers['set-cookie'] ?? '';
  const token = raw.match(/muse_session=([^;]+)/)![1];
  return { id: person.id, name: person.name, role: person.role, cookie: `muse_session=${token}` };
}

function assertNoBillingKeys(obj: unknown, path = 'root'): void {
  if (obj === null || typeof obj !== 'object') return;
  if (Array.isArray(obj)) {
    obj.forEach((item, idx) => assertNoBillingKeys(item, `${path}[${idx}]`));
    return;
  }
  for (const [key, val] of Object.entries(obj as Record<string, unknown>)) {
    const lower = key.toLowerCase();
    expect(lower.endsWith('_cents') || lower.endsWith('cents'), `Unexpected money key at ${path}.${key}`).toBe(false);
    expect(['price', 'amount', 'balance', 'hourlyrate', 'budgetedhours', 'hours'].includes(lower), `Unexpected billing/time key at ${path}.${key}`).toBe(false);
    assertNoBillingKeys(val, `${path}.${key}`);
  }
}

beforeAll(async () => {
  await pool.query(
    'DROP TABLE IF EXISTS credit_memos, payment_allocations, payments, recurring_billing_schedules, billed_work_locks, invoice_lines, invoices, proposal_items, proposal_packages, proposals, client_services, catalog_tickets, services, appointment_attendees, appointments, payroll_lines, payroll_runs, payroll_schedules, client_deadlines, deadline_rules, holidays, client_login_shares, client_logins, sender_rules, thread_projects, message_attachments, messages, reminder_logs, document_request_items, document_requests, document_versions, documents, notifications, approvals, saved_views, project_chat_mentions, project_chat, review_notes, project_participants, task_checklist_items, task_links, tasks, project_sections, projects, repeat_schedules, template_suggestions, template_client_items, template_checklist_items, template_task_links, template_tasks, template_sections, template_versions, templates, activity, pinned_notes, contact_log, payment_authorizations, owner_year_results, taggings, tags, custom_field_values, custom_fields, recent_clients, favorites, client_group_members, client_groups, client_team, client_relationships, client_filing_states, client_addresses, client_contacts, retired_client_ids, clients, job_runs, request_keys, audit_log, settings, sessions, staff_preferences, access_grant_clients, access_grants, role_permissions, staff, schema_migrations CASCADE'
  );
  await pool.query('DROP FUNCTION IF EXISTS prevent_audit_log_mutation() CASCADE');

  await runMigrations('up');
  await seedDatabase();
  await seedDatabase(); // idempotent check

  app = await buildApp({ enableStatic: false, logger: false });
  await app.ready();

  for (const email of [
    'alex.morgan@example.com',
    'taylor.brooks@example.com',
    'avery.stone@example.com',
    'maya.chen@example.com',
    'sam.ortiz@example.com',
    'nina.alvarez@example.com',
  ]) {
    staffByEmail.set(email, await signIn(email));
  }
});

afterAll(async () => {
  await app.close();
  await closePool();
});

describe('Phase 3 Templates & Repeat Rules (Sections 7.9, 8.9–8.13)', () => {
  it('seeds all 30 Appendix B templates idempotently across 7 categories', async () => {
    const admin = staffByEmail.get('alex.morgan@example.com')!;
    const res = await app.inject({ method: 'GET', url: '/api/templates', headers: { cookie: admin.cookie } });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { items: Array<{ category: string; versionStatus: string }> };
    expect(body.items.length).toBe(30);
    const categories = new Set(body.items.map((t) => t.category));
    expect(categories.size).toBe(7);
    expect(body.items.every((t) => t.versionStatus === 'published')).toBe(true);
    assertNoBillingKeys(body);
  });

  it('returns exact YYYY-MM-DD calendar due dates (no Date.toString slice bug) and flags overdue projects accurately', async () => {
    const admin = staffByEmail.get('alex.morgan@example.com')!;
    const res = await app.inject({ method: 'GET', url: '/api/projects', headers: { cookie: admin.cookie } });
    expect(res.statusCode).toBe(200);
    const items = (res.json() as { items: Array<{ clientName: string | null; clientDueOn: string | null; internalDueOn: string | null; isOverdue: boolean }> }).items;
    expect(items.length).toBeGreaterThanOrEqual(6);
    for (const p of items) {
      if (p.clientDueOn) expect(p.clientDueOn).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      if (p.internalDueOn) expect(p.internalDueOn).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
    const patel = items.find((p) => (p.clientName ?? '').includes('Patel'));
    expect(patel?.isOverdue).toBe(true);
  });

  it('computes month-end repeating dates preserving original day-of-month (Jan 31 → Feb 28 → Mar 31 & leap year)', () => {
    const feb2027 = computeNextDueDate('2027-01-31', { unit: 'monthly', every: 1, originalDay: 31 });
    expect(feb2027).toBe('2027-02-28');
    const mar2027 = computeNextDueDate(feb2027, { unit: 'monthly', every: 1, originalDay: 31 });
    expect(mar2027).toBe('2027-03-31');
    const feb2028Leap = computeNextDueDate('2028-01-31', { unit: 'monthly', every: 1, originalDay: 31 });
    expect(feb2028Leap).toBe('2028-02-29');
    const mar2028Leap = computeNextDueDate(feb2028Leap, { unit: 'monthly', every: 1, originalDay: 31 });
    expect(mar2028Leap).toBe('2028-03-31');
  });

  it('runs repeating_work job idempotently and pauses schedules for non-active clients', async () => {
    const schedRes = await pool.query<{ id: string; client_id: string; service_name: string; template_id: string }>(
      `SELECT id, client_id, service_name, template_id FROM repeat_schedules LIMIT 1`
    );
    expect(schedRes.rows.length).toBe(1);
    const sched = schedRes.rows[0];

    const dueIso = '2027-01-31';
    const runDay = '2027-01-10';
    await pool.query(
      `UPDATE repeat_schedules SET status = 'active', next_due_on = $2::date, create_ahead_days = 28 WHERE id = $1`,
      [sched.id, dueIso]
    );
    await pool.query(`UPDATE clients SET status = 'active' WHERE id = $1`, [sched.client_id]);

    const firstCount = await processRepeatingSchedules(pool, runDay);
    expect(firstCount.created).toBe(1);
    // Run a second time on same day: must create nothing extra
    const secondCount = await processRepeatingSchedules(pool, runDay);
    expect(secondCount.created).toBe(0);

    // Pause client -> future due schedule must pause and create 0
    await pool.query(`UPDATE clients SET status = 'on_hold' WHERE id = $1`, [sched.client_id]);
    await pool.query(`UPDATE repeat_schedules SET next_due_on = '2027-02-28'::date WHERE id = $1`, [sched.id]);
    const pausedCount = await processRepeatingSchedules(pool, '2027-02-10');
    expect(pausedCount.created).toBe(0);
    expect(pausedCount.paused).toBe(1);

    // Restore client status
    await pool.query(`UPDATE clients SET status = 'active' WHERE id = $1`, [sched.client_id]);
  });

  it('draft-from-description strips hours, rates, and prices and labels non-AI honestly (Rule 8.13)', async () => {
    const admin = staffByEmail.get('alex.morgan@example.com')!;
    const res = await app.inject({
      method: 'POST',
      url: '/api/templates/draft-from-description',
      headers: { cookie: admin.cookie },
      payload: { description: 'Monthly restaurant bookkeeping close for 5 hours at $150 hourly rate' },
    });
    expect(res.statusCode).toBe(201);
    const { id, label } = res.json() as { id: string; label: string };
    expect(label).toBe('Drafted from your template library');

    const detailRes = await app.inject({ method: 'GET', url: `/api/templates/${id}`, headers: { cookie: admin.cookie } });
    expect(detailRes.statusCode).toBe(200);
    const detail = detailRes.json() as { name: string; versionStatus: string; description: string };
    expect(detail.versionStatus).toBe('draft');
    expect(detail.name.toLowerCase()).not.toContain('hours');
    expect(detail.name.toLowerCase()).not.toContain('rate');
    expect(detail.name).not.toContain('$150');
  });

  it('use-bulk skips duplicate client+service+period combinations (Rule 8.12)', async () => {
    const admin = staffByEmail.get('alex.morgan@example.com')!;
    const tplRes = await app.inject({ method: 'GET', url: '/api/templates', headers: { cookie: admin.cookie } });
    const tplId = (tplRes.json().items as Array<{ id: string }>)[0].id;
    const cliRes = await app.inject({ method: 'GET', url: '/api/clients?pageSize=25', headers: { cookie: admin.cookie } });
    const clientIds = (cliRes.json().items as Array<{ id: string }>).slice(0, 2).map((c) => c.id);

    const payload = {
      clientIds,
      serviceName: 'Monthly Bookkeeping',
      periodLabel: 'Test-Dup-2029-01',
      clientDueOn: '2029-02-15',
    };
    const r1 = await app.inject({ method: 'POST', url: `/api/templates/${tplId}/use-bulk`, headers: { cookie: admin.cookie }, payload });
    expect(r1.statusCode).toBe(201);
    expect(r1.json().createdCount).toBe(2);

    const r2 = await app.inject({ method: 'POST', url: `/api/templates/${tplId}/use-bulk`, headers: { cookie: admin.cookie }, payload });
    expect(r2.statusCode).toBe(201);
    expect(r2.json().createdCount).toBe(0);
    expect(r2.json().skipped.length).toBe(2);
  });
});

describe('Phase 3 Projects, Dependencies, Review & Approvals (Rules 2.11, 2.15, 2.16, 7.6–7.11)', () => {
  it('requires serviceName for client projects and rejects internal due after client due', async () => {
    const admin = staffByEmail.get('alex.morgan@example.com')!;
    const cliRes = await app.inject({ method: 'GET', url: '/api/clients?pageSize=25', headers: { cookie: admin.cookie } });
    const clientId = (cliRes.json().items as Array<{ id: string }>)[0].id;

    const missingSvc = await app.inject({
      method: 'POST',
      url: '/api/projects',
      headers: { cookie: admin.cookie },
      payload: { name: 'No service project', clientId, clientDueOn: '2027-03-15' },
    });
    expect(missingSvc.statusCode).toBe(400);

    const badDates = await app.inject({
      method: 'POST',
      url: '/api/projects',
      headers: { cookie: admin.cookie },
      payload: { name: 'Bad dates', clientId, serviceName: 'Monthly Bookkeeping', clientDueOn: '2027-03-10', internalDueOn: '2027-03-15' },
    });
    expect(badDates.statusCode).toBe(400);
  });

  it('refuses completing locked task, detects circular dependency, and unlocks+notifies once', async () => {
    const admin = staffByEmail.get('alex.morgan@example.com')!;
    const maya = staffByEmail.get('maya.chen@example.com')!;
    const nina = staffByEmail.get('nina.alvarez@example.com')!;

    const createRes = await app.inject({
      method: 'POST',
      url: '/api/projects',
      headers: { cookie: admin.cookie },
      payload: { name: 'Dependency test project', clientDueOn: '2027-04-20', assigneeId: maya.id },
    });
    expect(createRes.statusCode).toBe(201);
    const projectId = createRes.json().id as string;
    const projDetailRes = await app.inject({
      method: 'GET',
      url: `/api/projects/${projectId}`,
      headers: { cookie: admin.cookie },
    });
    const sectionId = (projDetailRes.json().sections as Array<{ id: string }>)[0].id;

    const t1Res = await app.inject({
      method: 'POST',
      url: `/api/projects/${projectId}/tasks`,
      headers: { cookie: admin.cookie },
      payload: { sectionId, titlesText: 'Step 1 prepare', assigneeId: maya.id, required: true },
    });
    const t2Res = await app.inject({
      method: 'POST',
      url: `/api/projects/${projectId}/tasks`,
      headers: { cookie: admin.cookie },
      payload: { sectionId, titlesText: 'Step 2 review', assigneeId: nina.id, required: true },
    });
    const tasks = t2Res.json().sections[0].tasks as Array<{ id: string; title: string }>;
    const t1 = tasks.find((t) => t.title === 'Step 1 prepare')!;
    const t2 = tasks.find((t) => t.title === 'Step 2 review')!;
    expect(t1Res.statusCode).toBe(201);

    // Link Step 2 waits for Step 1
    const linkRes = await app.inject({
      method: 'POST',
      url: `/api/tasks/${t2.id}/link`,
      headers: { cookie: admin.cookie },
      payload: { waitsForTaskId: t1.id },
    });
    expect(linkRes.statusCode).toBe(200);

    // Circular link (Step 1 waits for Step 2) must be rejected
    const cycleRes = await app.inject({
      method: 'POST',
      url: `/api/tasks/${t1.id}/link`,
      headers: { cookie: admin.cookie },
      payload: { waitsForTaskId: t2.id },
    });
    expect(cycleRes.statusCode).toBe(400);
    expect(cycleRes.json().message).toContain('wait for each other');

    // Attempting to finish locked Step 2 directly must be refused
    const lockedRes = await app.inject({
      method: 'POST',
      url: `/api/tasks/${t2.id}/toggle`,
      headers: { cookie: admin.cookie },
    });
    expect(lockedRes.statusCode).toBe(400);

    // Finishing Step 1 unlocks Step 2 and sends notification to Nina ONCE
    const done1 = await app.inject({
      method: 'POST',
      url: `/api/tasks/${t1.id}/toggle`,
      headers: { cookie: maya.cookie },
    });
    expect(done1.statusCode).toBe(200);

    // Toggle Step 1 off and back on — eventKey ensures duplicate notification is NOT inserted
    await app.inject({ method: 'POST', url: `/api/tasks/${t1.id}/toggle`, headers: { cookie: maya.cookie } });
    await app.inject({ method: 'POST', url: `/api/tasks/${t1.id}/toggle`, headers: { cookie: maya.cookie } });

    const notifs = await pool.query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt FROM notifications WHERE staff_id = $1 AND record_id = $2 AND kind = 'next_step_ready'`,
      [nina.id, projectId]
    );
    expect(Number(notifs.rows[0].cnt)).toBe(1);

    // Completing project while required Step 2 is open must be blocked
    const completeBlocked = await app.inject({
      method: 'POST',
      url: `/api/projects/${projectId}/status`,
      headers: { cookie: admin.cookie },
      payload: { status: 'completed' },
    });
    expect(completeBlocked.statusCode).toBe(400);
  });

  it('enforces review return note requirement and blocks approve/complete with open Must fix note', async () => {
    const admin = staffByEmail.get('alex.morgan@example.com')!;
    const avery = staffByEmail.get('avery.stone@example.com')!;

    const listRes = await app.inject({
      method: 'GET',
      url: '/api/projects?status=in_review',
      headers: { cookie: admin.cookie },
    });
    expect(listRes.statusCode).toBe(200);
    const summit = (listRes.json().items as Array<{ id: string; clientName: string | null; openMustFixCount: number }>).find((p) =>
      (p.clientName ?? '').includes('Summit')
    );
    expect(summit).toBeDefined();
    expect(summit!.openMustFixCount).toBeGreaterThanOrEqual(1);

    // Avery (other Partner tree) cannot access Summit Legal PC -> 404
    const outOfTree = await app.inject({
      method: 'POST',
      url: `/api/projects/${summit!.id}/review-decision`,
      headers: { cookie: avery.cookie },
      payload: { decision: 'approve' },
    });
    expect(outOfTree.statusCode).toBe(404);

    // Approving with open Must fix must fail (400) for Admin
    const approveBlocked = await app.inject({
      method: 'POST',
      url: `/api/projects/${summit!.id}/review-decision`,
      headers: { cookie: admin.cookie },
      payload: { decision: 'approve' },
    });
    expect(approveBlocked.statusCode).toBe(400);

    // Fresh project with zero open notes: return without note must fail
    const cleanProj = await app.inject({
      method: 'POST',
      url: '/api/projects',
      headers: { cookie: admin.cookie },
      payload: { name: 'Review return check', clientDueOn: '2027-05-01', assigneeId: admin.id, reviewerId: avery.id },
    });
    const cleanId = cleanProj.json().id as string;
    const returnNoNote = await app.inject({
      method: 'POST',
      url: `/api/projects/${cleanId}/review-decision`,
      headers: { cookie: avery.cookie },
      payload: { decision: 'return' },
    });
    expect(returnNoNote.statusCode).toBe(400);
  });

  it('blocks Associate from Approvals, Finance from Review, and requester from self-approval', async () => {
    const admin = staffByEmail.get('alex.morgan@example.com')!;
    const nina = staffByEmail.get('nina.alvarez@example.com')!;
    const taylor = staffByEmail.get('taylor.brooks@example.com')!;
    const maya = staffByEmail.get('maya.chen@example.com')!;

    expect((await app.inject({ method: 'GET', url: '/api/approvals', headers: { cookie: nina.cookie } })).statusCode).toBe(403);
    expect((await app.inject({ method: 'GET', url: '/api/review', headers: { cookie: taylor.cookie } })).statusCode).toBe(403);

    // Create a fresh project owned by Maya so it has no pre-existing pending transfer request
    const freshRes = await app.inject({
      method: 'POST',
      url: '/api/projects',
      headers: { cookie: admin.cookie },
      payload: { name: 'Maya transfer test', clientDueOn: '2027-07-01', assigneeId: maya.id },
    });
    expect(freshRes.statusCode).toBe(201);
    const projId = freshRes.json().id as string;

    const reqRes = await app.inject({
      method: 'POST',
      url: `/api/projects/${projId}/request-transfer`,
      headers: { cookie: maya.cookie },
      payload: { reason: 'Self-approval test transfer request', targetStaffId: nina.id },
    });
    expect(reqRes.statusCode).toBe(201);
    const approvalId = reqRes.json().id as string;

    // Requesting a second pending transfer for the same project returns 400 (never 500)
    const dupRes = await app.inject({
      method: 'POST',
      url: `/api/projects/${projId}/request-transfer`,
      headers: { cookie: maya.cookie },
      payload: { reason: 'Duplicate pending transfer', targetStaffId: nina.id },
    });
    expect(dupRes.statusCode).toBe(400);

    const selfApprove = await app.inject({
      method: 'POST',
      url: `/api/approvals/${approvalId}/decide`,
      headers: { cookie: maya.cookie },
      payload: { decision: 'approve' },
    });
    expect(selfApprove.statusCode).toBe(400);
    expect(selfApprove.json().message).toMatch(/someone else/i);
  });

  it('blocks view-only chat participants from posting and never leaks billing fields in Phase 3 payloads', async () => {
    const admin = staffByEmail.get('alex.morgan@example.com')!;
    const sam = staffByEmail.get('sam.ortiz@example.com')!;
    const maya = staffByEmail.get('maya.chen@example.com')!;

    const projRes = await app.inject({
      method: 'POST',
      url: '/api/projects',
      headers: { cookie: admin.cookie },
      payload: { name: 'Chat access test', clientDueOn: '2027-06-01', assigneeId: admin.id },
    });
    const projId = projRes.json().id as string;

    // Add Sam as participant (always starts view-only)
    const addRes = await app.inject({
      method: 'POST',
      url: `/api/projects/${projId}/participants`,
      headers: { cookie: admin.cookie },
      payload: { staffId: sam.id },
    });
    expect(addRes.statusCode).toBe(200);

    // Sam can read chat but CANNOT post
    const readRes = await app.inject({ method: 'GET', url: `/api/projects/${projId}/chat`, headers: { cookie: sam.cookie } });
    expect(readRes.statusCode).toBe(200);
    const postBlocked = await app.inject({
      method: 'POST',
      url: `/api/projects/${projId}/chat`,
      headers: { cookie: sam.cookie },
      payload: { text: 'Trying to post while view-only' },
    });
    expect(postBlocked.statusCode).toBe(403);

    // Verify Lead sees ZERO billing fields across Today, Projects, Approvals, Notifications
    for (const url of ['/api/today', '/api/projects', '/api/approvals', '/api/notifications']) {
      const r = await app.inject({ method: 'GET', url, headers: { cookie: maya.cookie } });
      expect(r.statusCode).toBe(200);
      assertNoBillingKeys(r.json(), url);
    }
  });
});

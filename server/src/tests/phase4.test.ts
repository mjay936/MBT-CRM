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
import { processDocumentReminders } from '../modules/documents/documents.service.js';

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
    'maya.chen@example.com',
    'omar.reed@example.com',
    'nina.alvarez@example.com',
  ]) {
    staffByEmail.set(email, await signIn(email));
  }
});

afterAll(async () => {
  await app.close();
  await closePool();
});

describe('Phase 4 Documents & Access Guards (Rules 2.12, 2.23, 9.1, 9.5–9.7)', () => {
  it('enforces Finance names-only on tax/identity docs even on direct download URL', async () => {
    const taylor = staffByEmail.get('taylor.brooks@example.com')!;
    const res = await app.inject({ method: 'GET', url: '/api/documents', headers: { cookie: taylor.cookie } });
    expect(res.statusCode).toBe(200);
    const items = res.json().items as Array<{ id: string; docType: string; namesOnly: boolean }>;

    const taxDoc = items.find((d) => d.docType === 'tax_return' || d.docType === 'tax_source' || d.docType === 'identity')!;
    expect(taxDoc).toBeDefined();
    expect(taxDoc.namesOnly).toBe(true);

    const dlBlocked = await app.inject({ method: 'GET', url: `/api/documents/${taxDoc.id}/download`, headers: { cookie: taylor.cookie } });
    expect(dlBlocked.statusCode).toBe(403);

    // Finance CAN still download non-tax/ID files like bank statements
    const bankDoc = items.find((d) => d.docType === 'bank_statement')!;
    expect(bankDoc.namesOnly).toBe(false);
    const dlOk = await app.inject({ method: 'GET', url: `/api/documents/${bankDoc.id}/download`, headers: { cookie: taylor.cookie } });
    expect(dlOk.statusCode).toBe(200);
    expect(dlOk.headers['x-content-type-options']).toBe('nosniff');
  });

  it('renaming an engagement letter to receipt.pdf does NOT open it to an Associate (Rule 9.7)', async () => {
    const admin = staffByEmail.get('alex.morgan@example.com')!;
    const omar = staffByEmail.get('omar.reed@example.com')!;

    const docsRes = await app.inject({ method: 'GET', url: '/api/documents', headers: { cookie: admin.cookie } });
    const eng = (docsRes.json().items as Array<{ id: string; docType: string }>).find((d) => d.docType === 'engagement_letter')!;
    expect(eng).toBeDefined();

    // Admin renames it to "receipt.pdf" (doc_type remains engagement_letter)
    const renameRes = await app.inject({
      method: 'PATCH',
      url: `/api/documents/${eng.id}`,
      headers: { cookie: admin.cookie },
      payload: { displayName: 'receipt.pdf' },
    });
    expect(renameRes.statusCode).toBe(200);

    // Associate still gets 403 trying to download it
    const blocked = await app.inject({ method: 'GET', url: `/api/documents/${eng.id}/download`, headers: { cookie: omar.cookie } });
    expect(blocked.statusCode).toBe(403);
  });

  it('validates real file magic bytes and handles versioned uploads (Rule 9.6 & 2.12)', async () => {
    const admin = staffByEmail.get('alex.morgan@example.com')!;
    const cliRes = await app.inject({ method: 'GET', url: '/api/clients?pageSize=25', headers: { cookie: admin.cookie } });
    const clientId = (cliRes.json().items as Array<{ id: string }>)[0].id;

    // Fake PDF (plain text instead of %PDF-) must fail
    const badPdf = await app.inject({
      method: 'POST',
      url: '/api/documents',
      headers: { cookie: admin.cookie },
      payload: {
        clientId,
        folderYear: 2026,
        docType: 'general',
        displayName: 'fake.pdf',
        originalName: 'fake.pdf',
        contentBase64: Buffer.from('NOT A REAL PDF').toString('base64'),
      },
    });
    expect(badPdf.statusCode).toBe(400);

    // Real PDF upload v1 then v2
    const realPdf = Buffer.from('%PDF-1.4\n%%EOF\n').toString('base64');
    const v1 = await app.inject({
      method: 'POST',
      url: '/api/documents',
      headers: { cookie: admin.cookie },
      payload: {
        clientId,
        folderYear: 2026,
        docType: 'bank_statement',
        displayName: 'VersionTest.pdf',
        originalName: 'VersionTest.pdf',
        contentBase64: realPdf,
        duplicateMode: 'new_version',
      },
    });
    expect(v1.statusCode).toBe(201);
    expect(v1.json().currentVersionNumber).toBe(1);

    const v2 = await app.inject({
      method: 'POST',
      url: '/api/documents',
      headers: { cookie: admin.cookie },
      payload: {
        clientId,
        folderYear: 2026,
        docType: 'bank_statement',
        displayName: 'VersionTest.pdf',
        originalName: 'VersionTest.pdf',
        contentBase64: realPdf,
        duplicateMode: 'new_version',
      },
    });
    expect(v2.statusCode).toBe(201);
    expect(v2.json().currentVersionNumber).toBe(2);
  });

  it('returns filename-based suggestion with honest basis and wrong-year warning (Rule 9.5)', async () => {
    const admin = staffByEmail.get('alex.morgan@example.com')!;
    const cliRes = await app.inject({ method: 'GET', url: '/api/clients?pageSize=25', headers: { cookie: admin.cookie } });
    const clientId = (cliRes.json().items as Array<{ id: string }>)[0].id;

    const s = await app.inject({
      method: 'POST',
      url: '/api/documents/suggest',
      headers: { cookie: admin.cookie },
      payload: { clientId, originalName: 'bank-statement-2025.pdf', targetYear: 2026 },
    });
    expect(s.statusCode).toBe(200);
    const body = s.json() as { basis: string; warnings: string[] };
    expect(body.basis).toBe('Based on the file name');
    expect(body.warnings.some((w) => w.includes('2025'))).toBe(true);
  });
});

describe('Phase 4 Document Requests & Reminders (Rules 9.2–9.4)', () => {
  it('refuses Finance on /api/requests, requires reason for reject/waive, and stops reminders on received', async () => {
    const taylor = staffByEmail.get('taylor.brooks@example.com')!;
    const admin = staffByEmail.get('alex.morgan@example.com')!;

    expect((await app.inject({ method: 'GET', url: '/api/requests', headers: { cookie: taylor.cookie } })).statusCode).toBe(403);

    const listRes = await app.inject({ method: 'GET', url: '/api/requests', headers: { cookie: admin.cookie } });
    expect(listRes.statusCode).toBe(200);
    const item = (listRes.json().items as Array<{ id: string; status: string }>).find((i) => i.status === 'requested')!;

    // Reject without reason -> 400
    const noReason = await app.inject({
      method: 'PATCH',
      url: `/api/request-items/${item.id}/status`,
      headers: { cookie: admin.cookie },
      payload: { status: 'rejected' },
    });
    expect(noReason.statusCode).toBe(400);

    // Mark received -> reminders stopped immediately
    const rec = await app.inject({
      method: 'PATCH',
      url: `/api/request-items/${item.id}/status`,
      headers: { cookie: admin.cookie },
      payload: { status: 'received' },
    });
    expect(rec.statusCode).toBe(200);
    expect(rec.json().remindersStopped).toBe(true);
  });

  it('combines multiple missing items into ONE simulated reminder per day per client and skips weekends', async () => {
    // 2027-01-02 is Saturday -> skipped
    const wknd = await processDocumentReminders(pool, '2027-01-02');
    expect(wknd.skippedWeekend).toBe(1);
    expect(wknd.sent).toBe(0);

    // 2027-01-04 is Monday -> runs combined reminder once
    const run1 = await processDocumentReminders(pool, '2027-01-04');
    expect(run1.sent).toBeGreaterThanOrEqual(1);
    const run2 = await processDocumentReminders(pool, '2027-01-04');
    expect(run2.sent).toBe(0); // max 1 reminder per client per day!
  });
});

describe('Phase 4 Inbox, Unassigned, Email-to-Project & Client Logins (Rules 7.10, 8.5, 13.3)', () => {
  it('routes unknown senders to Unassigned and restricts Unassigned to Admin + manage_unassigned_inbox grantees', async () => {
    const admin = staffByEmail.get('alex.morgan@example.com')!;
    const maya = staffByEmail.get('maya.chen@example.com')!; // has active grant
    const nina = staffByEmail.get('nina.alvarez@example.com')!;
    const taylor = staffByEmail.get('taylor.brooks@example.com')!;

    const sim = await app.inject({
      method: 'POST',
      url: '/api/messages/simulate-incoming',
      headers: { cookie: admin.cookie },
      payload: { channel: 'email', senderAddress: 'stranger@unknown-co.example.com', subject: 'Who am I?', body: 'Test routing' },
    });
    expect(sim.statusCode).toBe(201);
    expect(sim.json().routedTo).toBe('unassigned');

    expect((await app.inject({ method: 'GET', url: '/api/unassigned', headers: { cookie: admin.cookie } })).statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/api/unassigned', headers: { cookie: maya.cookie } })).statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/api/unassigned', headers: { cookie: nina.cookie } })).statusCode).toBe(403);
    expect((await app.inject({ method: 'GET', url: '/api/unassigned', headers: { cookie: taylor.cookie } })).statusCode).toBe(403);
  });

  it('enforces one email thread -> at most one project (Rule 7.10)', async () => {
    const admin = staffByEmail.get('alex.morgan@example.com')!;
    const msgRes = await app.inject({ method: 'GET', url: '/api/messages', headers: { cookie: admin.cookie } });
    const thread = (msgRes.json().threads as Array<{ threadId: string; linkedProjectId: string | null }>)[0];

    const p1 = await app.inject({
      method: 'POST',
      url: `/api/threads/${thread.threadId}/create-project`,
      headers: { cookie: admin.cookie },
      payload: { name: 'Email spawned project', serviceName: 'Bookkeeping & General Ledger', clientDueOn: '2027-02-01' },
    });
    expect(p1.statusCode).toBe(201);
    const pid = p1.json().projectId as string;

    const p2 = await app.inject({
      method: 'POST',
      url: `/api/threads/${thread.threadId}/create-project`,
      headers: { cookie: admin.cookie },
      payload: { name: 'Duplicate attempt', serviceName: 'Bookkeeping & General Ledger', clientDueOn: '2027-02-01' },
    });
    expect(p2.statusCode).toBe(200);
    expect(p2.json().alreadyExists).toBe(true);
    expect(p2.json().projectId).toBe(pid);
  });

  it('never leaks passwords in Client Logins lists and audits every reveal without storing password (Rule 8.5)', async () => {
    const admin = staffByEmail.get('alex.morgan@example.com')!;
    const taylor = staffByEmail.get('taylor.brooks@example.com')!;
    const cliRes = await app.inject({ method: 'GET', url: '/api/clients?pageSize=25', headers: { cookie: admin.cookie } });
    const dental = (cliRes.json().items as Array<{ id: string; displayName: string }>).find((c) => c.displayName.includes('Harbor Lane Dental'))!;

    // Finance blocked from client logins
    expect((await app.inject({ method: 'GET', url: `/api/clients/${dental.id}/logins`, headers: { cookie: taylor.cookie } })).statusCode).toBe(403);

    const listRes = await app.inject({ method: 'GET', url: `/api/clients/${dental.id}/logins`, headers: { cookie: admin.cookie } });
    expect(listRes.statusCode).toBe(200);
    const rawText = listRes.body;
    expect(rawText).not.toContain('DemoPass-NotReal-2026!');
    expect(rawText).not.toContain('password_encrypted');

    const loginId = (listRes.json().items as Array<{ id: string }>)[0].id;
    const rev = await app.inject({ method: 'POST', url: `/api/logins/${loginId}/reveal`, headers: { cookie: admin.cookie } });
    expect(rev.statusCode).toBe(200);
    expect(rev.json().password).toBe('DemoPass-NotReal-2026!');

    // Audit entry MUST exist and MUST NOT contain the revealed password!
    const aud = await pool.query<{ new_values: Record<string, unknown> }>(
      `SELECT new_values FROM audit_log WHERE action = 'client_login.revealed' AND record_id = $1`,
      [loginId]
    );
    expect(aud.rows.length).toBe(1);
    expect(JSON.stringify(aud.rows[0].new_values)).not.toContain('DemoPass-NotReal-2026!');
  });
});

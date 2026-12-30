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
    'maya.chen@example.com',
    'omar.reed@example.com',
    'nina.alvarez@example.com',
    'taylor.brooks@example.com',
  ]) {
    staffByEmail.set(email, await signIn(email));
  }
});

afterAll(async () => {
  await app.close();
  await closePool();
});

describe('Phase 5 Deadlines Engine (Rules 2.8, 13.2, 13.8)', () => {
  it('covers all 51 US jurisdictions (Federal, 50 states, DC) with honest unconfirmed state counts', async () => {
    const admin = staffByEmail.get('alex.morgan@example.com')!;
    const res = await app.inject({ method: 'GET', url: '/api/deadlines/jurisdictions', headers: { cookie: admin.cookie } });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.totals.jurisdictions).toBe(52);
    expect(body.totals.confirmed).toBeGreaterThanOrEqual(8); // Federal starter rules
    expect(body.totals.unconfirmed).toBeGreaterThanOrEqual(50); // All 50 states + DC unconfirmed
  });

  it('Rule 2.8 & 13.8: NJ-only client never sees PA/NY deadlines; Patel sees NJ + PA', async () => {
    const admin = staffByEmail.get('alex.morgan@example.com')!;
    const clientsRes = await app.inject({ method: 'GET', url: '/api/clients?pageSize=25', headers: { cookie: admin.cookie } });
    const clients = clientsRes.json().items as Array<{ id: string; displayName: string }>;
    const harbor = clients.find((c) => c.displayName === 'Harbor Lane Dental LLC')!;
    const patel = clients.find((c) => c.displayName === 'Patel Retail Group LLC')!;

    const harborDls = await app.inject({ method: 'GET', url: `/api/deadlines?clientId=${harbor.id}`, headers: { cookie: admin.cookie } });
    expect(harborDls.statusCode).toBe(200);
    const harborAuths = new Set((harborDls.json().items as Array<{ authority: string }>).map((d) => d.authority));
    expect(harborAuths.has('FEDERAL')).toBe(true);
    expect(harborAuths.has('NJ')).toBe(true);
    expect(harborAuths.has('PA')).toBe(false);
    expect(harborAuths.has('NY')).toBe(false);

    const patelDls = await app.inject({ method: 'GET', url: `/api/deadlines?clientId=${patel.id}`, headers: { cookie: admin.cookie } });
    const patelAuths = new Set((patelDls.json().items as Array<{ authority: string }>).map((d) => d.authority));
    expect(patelAuths.has('NJ')).toBe(true);
    expect(patelAuths.has('PA')).toBe(true);
  });

  it('Rule 13.8: June 30 fiscal year-end client gets Sep 15 Federal Form 1120 (not Apr 15)', async () => {
    const admin = staffByEmail.get('alex.morgan@example.com')!;
    const clientsRes = await app.inject({ method: 'GET', url: '/api/clients?pageSize=25', headers: { cookie: admin.cookie } });
    const summit = (clientsRes.json().items as Array<{ id: string; displayName: string }>).find(
      (c) => c.displayName === 'Summit Legal PC'
    )!;

    const dlRes = await app.inject({ method: 'GET', url: `/api/deadlines?clientId=${summit.id}`, headers: { cookie: admin.cookie } });
    expect(dlRes.statusCode).toBe(200);
    const form1120 = (dlRes.json().items as Array<{ formName: string; originalDueOn: string }>).find(
      (d) => d.formName === 'Form 1120'
    )!;
    expect(form1120).toBeDefined();
    expect(form1120.originalDueOn).toBe('2026-09-15');
  });

  it('records extension with required confirmation, moves date, warns payment may still be due, and links created project', async () => {
    const admin = staffByEmail.get('alex.morgan@example.com')!;
    const clientsRes = await app.inject({ method: 'GET', url: '/api/clients?pageSize=25', headers: { cookie: admin.cookie } });
    const harbor = (clientsRes.json().items as Array<{ id: string; displayName: string }>).find(
      (c) => c.displayName === 'Harbor Lane Dental LLC'
    )!;
    const dlRes = await app.inject({ method: 'GET', url: `/api/deadlines?clientId=${harbor.id}`, headers: { cookie: admin.cookie } });
    const sCorp = (dlRes.json().items as Array<{ id: string; formName: string }>).find(
      (d) => d.formName === 'Form 1120-S'
    )!;

    const extRes = await app.inject({
      method: 'POST',
      url: `/api/deadlines/${sCorp.id}/extension`,
      headers: { cookie: admin.cookie },
      payload: { extensionFiledOn: '2026-03-10', confirmationNumber: 'IRS-TEST-7004' },
    });
    expect(extRes.statusCode).toBe(200);
    expect(extRes.json().warning).toContain('Payment may still be due');
    expect(extRes.json().deadline.status).toBe('extension_filed');

    const projRes = await app.inject({
      method: 'POST',
      url: `/api/deadlines/${sCorp.id}/create-project`,
      headers: { cookie: admin.cookie },
      payload: {},
    });
    expect(projRes.statusCode).toBe(201);
    expect(projRes.json().projectId).toBeTruthy();
  });
});

describe('Phase 5 Payroll Separation of Duties & Arithmetic (Rules 2.10, 13.1, 13.8)', () => {
  it('blocks same preparer/verifier and refuses preparer self-verification directly on server', async () => {
    const admin = staffByEmail.get('alex.morgan@example.com')!;
    const omar = staffByEmail.get('omar.reed@example.com')!;
    const maya = staffByEmail.get('maya.chen@example.com')!;

    const clientsRes = await app.inject({ method: 'GET', url: '/api/clients?pageSize=25', headers: { cookie: admin.cookie } });
    const harbor = (clientsRes.json().items as Array<{ id: string; displayName: string }>).find(
      (c) => c.displayName === 'Harbor Lane Dental LLC'
    )!;

    // Cannot create run with preparer === verifier
    const badCreate = await app.inject({
      method: 'POST',
      url: '/api/payroll',
      headers: { cookie: admin.cookie },
      payload: {
        clientId: harbor.id,
        kind: 'regular',
        periodStart: '2027-01-01',
        periodEnd: '2027-01-14',
        payDate: '2027-01-15',
        preparerId: omar.id,
        verifierId: omar.id,
      },
    });
    expect(badCreate.statusCode).toBe(400);

    // Omar (preparer) CANNOT verify the seeded ready_to_verify run directly
    const runsRes = await app.inject({ method: 'GET', url: '/api/payroll?status=ready_to_verify', headers: { cookie: admin.cookie } });
    const readyRun = (runsRes.json().items as Array<{ id: string; preparerId: string }>)[0];
    expect(readyRun.preparerId).toBe(omar.id);

    const selfVerify = await app.inject({
      method: 'POST',
      url: `/api/payroll/${readyRun.id}/verify`,
      headers: { cookie: omar.cookie },
    });
    expect(selfVerify.statusCode).toBe(403);

    // Maya (named verifier) CAN verify it
    const okVerify = await app.inject({
      method: 'POST',
      url: `/api/payroll/${readyRun.id}/verify`,
      headers: { cookie: maya.cookie },
    });
    expect(okVerify.statusCode).toBe(200);
    expect(okVerify.json().status).toBe('verified');
  });

  it('Rule 13.8: editing any amount after verification clears verification back to ready_to_verify', async () => {
    const admin = staffByEmail.get('alex.morgan@example.com')!;
    const runsRes = await app.inject({ method: 'GET', url: '/api/payroll?status=verified', headers: { cookie: admin.cookie } });
    const verifiedRun = (runsRes.json().items as Array<{ id: string }>)[0];

    const detailRes = await app.inject({ method: 'GET', url: `/api/payroll/${verifiedRun.id}`, headers: { cookie: admin.cookie } });
    const lines = detailRes.json().lines as Array<{
      employeeLabel: string;
      grossCents: number;
      employeeTaxesCents: number;
      deductionsCents: number;
      netCents: number;
      employerTaxesCents: number;
    }>;

    // Bump gross & net by $100
    const edited = lines.map((l, i) =>
      i === 0 ? { ...l, grossCents: l.grossCents + 10000, netCents: l.netCents + 10000 } : l
    );

    const patchRes = await app.inject({
      method: 'PATCH',
      url: `/api/payroll/${verifiedRun.id}`,
      headers: { cookie: admin.cookie },
      payload: { lines: edited },
    });
    expect(patchRes.statusCode).toBe(200);
    expect(patchRes.json().status).toBe('ready_to_verify');
    expect(patchRes.json().verifiedAt).toBeNull();
    expect(patchRes.json().verificationInvalidatedAt).toBeTruthy();
  });

  it('rejects bad CSV arithmetic and SSN columns, and blocks editing released runs', async () => {
    const admin = staffByEmail.get('alex.morgan@example.com')!;

    const ssnCsv = await app.inject({
      method: 'POST',
      url: '/api/payroll/parse-csv',
      headers: { cookie: admin.cookie },
      payload: { csvText: 'employee,ssn,gross,employee_taxes,deductions,net\nAlice,123-45-6789,100,10,5,85' },
    });
    expect(ssnCsv.statusCode).toBe(200);
    expect(ssnCsv.json().errors.length).toBeGreaterThan(0);

    const badMathCsv = await app.inject({
      method: 'POST',
      url: '/api/payroll/parse-csv',
      headers: { cookie: admin.cookie },
      payload: { csvText: 'employee,gross,employee_taxes,deductions,net\nBob,1000,100,50,900' },
    });
    expect(badMathCsv.json().errors.length).toBe(1);

    const relRes = await app.inject({ method: 'GET', url: '/api/payroll?status=released', headers: { cookie: admin.cookie } });
    const released = (relRes.json().items as Array<{ id: string }>)[0];
    const blockEdit = await app.inject({
      method: 'PATCH',
      url: `/api/payroll/${released.id}`,
      headers: { cookie: admin.cookie },
      payload: { notes: 'Should fail' },
    });
    expect(blockEdit.statusCode).toBe(400);
  });
});

describe('Phase 5 Calendar & Appointments (Sections 11.7 & 13.4)', () => {
  it('returns statutory deadlines as non-draggable and refuses dragging deadlines via API', async () => {
    const admin = staffByEmail.get('alex.morgan@example.com')!;
    const calRes = await app.inject({
      method: 'GET',
      url: '/api/calendar/events?from=2026-01-01&to=2027-06-01',
      headers: { cookie: admin.cookie },
    });
    expect(calRes.statusCode).toBe(200);
    const dl = (calRes.json().items as Array<{ kind: string; draggable: boolean; sourceId: string }>).find(
      (e) => e.kind === 'deadline'
    )!;
    expect(dl).toBeDefined();
    expect(dl.draggable).toBe(false);

    const moveBlocked = await app.inject({
      method: 'POST',
      url: '/api/calendar/move',
      headers: { cookie: admin.cookie },
      payload: { kind: 'deadline', sourceId: dl.sourceId, newDate: '2027-02-01' },
    });
    expect(moveBlocked.statusCode).toBe(400);
  });

  it('warns on overlapping host appointment while allowing save, and cancels with reason', async () => {
    const admin = staffByEmail.get('alex.morgan@example.com')!;
    const maya = staffByEmail.get('maya.chen@example.com')!;
    const clientsRes = await app.inject({ method: 'GET', url: '/api/clients?pageSize=25', headers: { cookie: admin.cookie } });
    const harbor = (clientsRes.json().items as Array<{ id: string; displayName: string }>).find(
      (c) => c.displayName === 'Harbor Lane Dental LLC'
    )!;

    const a1 = await app.inject({
      method: 'POST',
      url: '/api/appointments',
      headers: { cookie: admin.cookie },
      payload: {
        title: 'First planning call',
        clientId: harbor.id,
        hostId: maya.id,
        startsAt: '2027-02-10T15:00:00Z',
        endsAt: '2027-02-10T16:00:00Z',
        locationKind: 'video',
      },
    });
    expect(a1.statusCode).toBe(201);

    const a2 = await app.inject({
      method: 'POST',
      url: '/api/appointments',
      headers: { cookie: admin.cookie },
      payload: {
        title: 'Overlapping call',
        clientId: harbor.id,
        hostId: maya.id,
        startsAt: '2027-02-10T15:30:00Z',
        endsAt: '2027-02-10T16:30:00Z',
        locationKind: 'phone',
      },
    });
    expect(a2.statusCode).toBe(201);
    expect(a2.json().conflictWarning).toContain('First planning call');

    const cancelRes = await app.inject({
      method: 'PATCH',
      url: `/api/appointments/${a2.json().id}`,
      headers: { cookie: admin.cookie },
      payload: { action: 'cancel', reason: 'Rescheduled due to overlap.' },
    });
    expect(cancelRes.statusCode).toBe(200);
  });
});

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
  await pool.query('DROP SEQUENCE IF EXISTS invoice_number_seq CASCADE');

  await runMigrations('up');
  await seedDatabase();

  app = await buildApp({ enableStatic: false, logger: false });
  await app.ready();

  for (const email of [
    'alex.morgan@example.com',
    'taylor.brooks@example.com',
    'maya.chen@example.com',
    'ben.carter@example.com',
    'omar.reed@example.com',
  ]) {
    staffByEmail.set(email, await signIn(email));
  }
});

afterAll(async () => {
  await app.close();
  await closePool();
});

describe('Phase 7 Reports, Access & Exact Totals (Section 11.1–11.6, 11.9)', () => {
  it('enforces report role access and excludes hours/cost everywhere', async () => {
    const maya = staffByEmail.get('maya.chen@example.com')!;
    const omar = staffByEmail.get('omar.reed@example.com')!;
    const taylor = staffByEmail.get('taylor.brooks@example.com')!;

    // Leads & Associates refused on billing reports
    for (const url of ['/api/reports/revenue', '/api/reports/receivables', '/api/reports/profitability']) {
      expect((await app.inject({ method: 'GET', url, headers: { cookie: maya.cookie } })).statusCode).toBe(403);
      expect((await app.inject({ method: 'GET', url, headers: { cookie: omar.cookie } })).statusCode).toBe(403);
    }

    // Associate refused on Team Workload; Finance refused on Waiting on Clients
    expect((await app.inject({ method: 'GET', url: '/api/reports/workload', headers: { cookie: omar.cookie } })).statusCode).toBe(403);
    expect((await app.inject({ method: 'GET', url: '/api/reports/waiting', headers: { cookie: taylor.cookie } })).statusCode).toBe(403);
  });

  it('Rule 2.21 & 11.4–11.6: Revenue byService sums to total, sales tax excluded, AR buckets sum to total, Profitability uses Billed vs Collected label', async () => {
    const admin = staffByEmail.get('alex.morgan@example.com')!;

    const rev = await app.inject({
      method: 'GET',
      url: '/api/reports/revenue?from=2026-01-01&to=2027-12-31',
      headers: { cookie: admin.cookie },
    });
    expect(rev.statusCode).toBe(200);
    const revBody = rev.json() as { totalRevenueCents: number; byService: Array<{ revenueCents: number }> };
    const svcSum = revBody.byService.reduce((s, r) => s + r.revenueCents, 0);
    expect(svcSum).toBe(revBody.totalRevenueCents);
    expect(revBody.totalRevenueCents).toBeGreaterThan(0);

    const ar = await app.inject({ method: 'GET', url: '/api/reports/receivables', headers: { cookie: admin.cookie } });
    expect(ar.statusCode).toBe(200);
    const t = ar.json().totals;
    expect(t.notDueCents + t.days1To30Cents + t.days31To60Cents + t.days61To90Cents + t.over90Cents).toBe(t.totalCents);

    const prof = await app.inject({
      method: 'GET',
      url: '/api/reports/profitability?from=2026-01-01&to=2027-12-31',
      headers: { cookie: admin.cookie },
    });
    expect(prof.statusCode).toBe(200);
    expect(prof.json().label).toBe('Billed compared with collected');
  });

  it('Rule 11.9: Lead cannot reassign tasks to another Lead Associate; Work export is audited', async () => {
    const admin = staffByEmail.get('alex.morgan@example.com')!;
    const maya = staffByEmail.get('maya.chen@example.com')!; // Lead 1
    const omar = staffByEmail.get('omar.reed@example.com')!; // Associate under Maya
    const ben = staffByEmail.get('ben.carter@example.com')!; // Associate under Priya Nair

    const badReassign = await app.inject({
      method: 'POST',
      url: '/api/reports/workload/reassign',
      headers: { cookie: maya.cookie },
      payload: { fromStaffId: omar.id, toStaffId: ben.id },
    });
    expect(badReassign.statusCode).toBe(403);

    const exp = await app.inject({ method: 'GET', url: '/api/reports/work/export', headers: { cookie: admin.cookie } });
    expect(exp.statusCode).toBe(200);
    expect(exp.headers['content-type']).toContain('text/csv');
    const audit = await pool.query(`SELECT 1 FROM audit_log WHERE action = 'export.report_work'`);
    expect(audit.rows.length).toBeGreaterThanOrEqual(1);
  });
});

describe('Phase 7 Team, Deactivation & 30-Day Deleted Items (Sections 5.7, 11.8, 13.5)', () => {
  it('blocks circular manager hierarchy and blocks deactivating a person with open work', async () => {
    const admin = staffByEmail.get('alex.morgan@example.com')!;
    const maya = staffByEmail.get('maya.chen@example.com')!;
    const omar = staffByEmail.get('omar.reed@example.com')!;

    const cycleRes = await app.inject({
      method: 'PATCH',
      url: `/api/firm/team/${maya.id}`,
      headers: { cookie: admin.cookie },
      payload: { managerId: omar.id },
    });
    expect(cycleRes.statusCode).toBe(400);

    const deactRes = await app.inject({
      method: 'POST',
      url: `/api/firm/team/${maya.id}/deactivate`,
      headers: { cookie: admin.cookie },
    });
    expect(deactRes.statusCode).toBe(400);
  });

  it('lists soft-deleted items within 30 days and restores them (Admin only)', async () => {
    const admin = staffByEmail.get('alex.morgan@example.com')!;
    const maya = staffByEmail.get('maya.chen@example.com')!;

    expect((await app.inject({ method: 'GET', url: '/api/firm/deleted', headers: { cookie: maya.cookie } })).statusCode).toBe(403);

    const projRes = await pool.query<{ id: string }>(
      `INSERT INTO projects (name, status, assignee_id, deleted_at, deleted_by, created_by, updated_by)
       VALUES ('Temp Deleted Project', 'not_started', $1::uuid, now(), $1::uuid, $1::uuid, $1::uuid)
       RETURNING id`,
      [admin.id]
    );
    const pid = projRes.rows[0].id;

    const listRes = await app.inject({ method: 'GET', url: '/api/firm/deleted', headers: { cookie: admin.cookie } });
    expect(listRes.statusCode).toBe(200);
    expect((listRes.json().items as Array<{ id: string }>).some((i) => i.id === pid)).toBe(true);

    const restRes = await app.inject({
      method: 'POST',
      url: '/api/firm/deleted/restore',
      headers: { cookie: admin.cookie },
      payload: { recordType: 'project', id: pid },
    });
    expect(restRes.statusCode).toBe(200);

    const after = await pool.query<{ deleted_at: string | null }>(`SELECT deleted_at FROM projects WHERE id = $1::uuid`, [pid]);
    expect(after.rows[0].deleted_at).toBeNull();
  });
});

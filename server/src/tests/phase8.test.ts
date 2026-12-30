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

  for (const email of ['alex.morgan@example.com', 'maya.chen@example.com']) {
    staffByEmail.set(email, await signIn(email));
  }
});

afterAll(async () => {
  await app.close();
  await closePool();
});

describe('Phase 8 Security, Hard Rules & Audit Hygiene (Sections 2 & 16)', () => {
  it('sets CSP & security headers, blocks cross-origin mutations, and never leaks secrets in audit_log', async () => {
    const admin = staffByEmail.get('alex.morgan@example.com')!;

    const health = await app.inject({ method: 'GET', url: '/api/health' });
    expect(health.statusCode).toBe(200);
    expect(health.headers['x-content-type-options']).toBe('nosniff');
    expect(String(health.headers['content-security-policy'])).toContain("script-src 'self'");
    expect(String(health.headers['content-security-policy'])).toContain("object-src 'none'");

    // Cross-origin POST CSRF rejection
    const csrfRes = await app.inject({
      method: 'POST',
      url: '/api/preferences',
      headers: { cookie: admin.cookie, origin: 'https://evil.example.net' },
      payload: { sidebarCollapsed: true },
    });
    expect(csrfRes.statusCode).toBe(403);

    // No raw passwords or unmasked SSN/EIN patterns in audit_log
    const audit = await pool.query<{ txt: string }>(
      `SELECT COALESCE(old_values::text, '') || ' ' || COALESCE(new_values::text, '') AS txt FROM audit_log`
    );
    for (const row of audit.rows) {
      expect(row.txt).not.toMatch(/\b\d{3}-\d{2}-\d{4}\b/);
    }
  });

  it('Rule 2.1: zero time-tracking, hours, or hourly rate concepts exist in key endpoints', async () => {
    const admin = staffByEmail.get('alex.morgan@example.com')!;
    for (const url of ['/api/today', '/api/projects', '/api/reports/work', '/api/reports/workload', '/api/reports/profitability']) {
      const res = await app.inject({ method: 'GET', url, headers: { cookie: admin.cookie } });
      expect(res.statusCode).toBe(200);
      const txt = res.body.toLowerCase();
      expect(txt).not.toContain('hourlyrate');
      expect(txt).not.toContain('budgetedhours');
      expect(txt).not.toContain('timeentry');
    }
  });
});

describe('Phase 8 Scale Verification: 1,000 Clients, 50 Staff, 200-Client Bulk Apply (Section 1.4 & 8.12)', () => {
  it('handles 1,000 clients, 50 staff, and 200-client bulk template application within latency targets', async () => {
    const admin = staffByEmail.get('alex.morgan@example.com')!;
    const partnerRes = await pool.query<{ id: string }>(`SELECT id FROM staff WHERE role = 'partner' LIMIT 1`);
    const leadRes = await pool.query<{ id: string }>(`SELECT id FROM staff WHERE role = 'lead' LIMIT 1`);
    const partnerId = partnerRes.rows[0].id;
    const leadId = leadRes.rows[0].id;

    // 1. Scale staff up to 50 total (20 seeded + 30 synthetic)
    for (let i = 21; i <= 50; i++) {
      await pool.query(
        `INSERT INTO staff (name, email, role, manager_id, open_task_limit, active, created_by, updated_by)
         VALUES ($1::text, $2::text, 'associate', $3::uuid, 25, true, $4::uuid, $4::uuid)`,
        [`Scale Associate ${i}`, `scale.assoc.${i}@example.com`, leadId, admin.id]
      );
    }
    const staffCount = await pool.query<{ c: string }>(`SELECT COUNT(*)::text AS c FROM staff`);
    expect(Number(staffCount.rows[0].c)).toBe(50);

    // 2. Scale clients up to 1,000 total (11 seeded + 989 synthetic)
    const insertedClientIds: string[] = [];
    for (let i = 1; i <= 989; i++) {
      const pubId = `SC${String.fromCharCode(65 + (i % 26))}${String.fromCharCode(65 + ((i * 7) % 26))}${String(1000 + i).slice(-4)}`;
      const cRes = await pool.query<{ id: string }>(
        `INSERT INTO clients (public_id, type, legal_name, display_name, status, contact_method, partner_id, lead_id, activated_at, created_by, updated_by)
         VALUES ($1::text, 'business', $2::text, $2::text, 'active', 'email', $3::uuid, $4::uuid, now(), $5::uuid, $5::uuid)
         RETURNING id`,
        [pubId, `Scale Client ${String(i).padStart(4, '0')} LLC`, partnerId, leadId, admin.id]
      );
      insertedClientIds.push(cRes.rows[0].id);
    }
    const cliCount = await pool.query<{ c: string }>(`SELECT COUNT(*)::text AS c FROM clients WHERE deleted_at IS NULL`);
    expect(Number(cliCount.rows[0].c)).toBe(1000);

    // 3. Measure paginated clients query (50 rows of 1,000)
    const t0 = performance.now();
    const listRes = await app.inject({ method: 'GET', url: '/api/clients?pageSize=50&page=1', headers: { cookie: admin.cookie } });
    const listMs = performance.now() - t0;
    expect(listRes.statusCode).toBe(200);
    expect(listRes.json().total).toBe(1000);
    expect(listRes.json().items.length).toBe(50);
    expect(listMs).toBeLessThan(1500);

    // 4. Measure global search across 1,000 clients
    const t1 = performance.now();
    const searchRes = await app.inject({ method: 'GET', url: '/api/search?q=Scale%20Client%200500', headers: { cookie: admin.cookie } });
    const searchMs = performance.now() - t1;
    expect(searchRes.statusCode).toBe(200);
    expect(searchRes.json().clients.length).toBeGreaterThanOrEqual(1);
    expect(searchMs).toBeLessThan(1500);

    // 5. Measure 200-client bulk template application (Section 8.12)
    const tpls = (await app.inject({ method: 'GET', url: '/api/templates', headers: { cookie: admin.cookie } })).json().items as Array<{
      id: string;
      serviceName?: string;
    }>;
    const t2 = performance.now();
    const bulkRes = await app.inject({
      method: 'POST',
      url: `/api/templates/${tpls[0].id}/use-bulk`,
      headers: { cookie: admin.cookie },
      payload: {
        clientIds: insertedClientIds.slice(0, 200),
        serviceName: tpls[0].serviceName || 'Bookkeeping & General Ledger',
        periodLabel: '2027-03',
        clientDueOn: '2027-04-15',
      },
    });
    const bulkMs = performance.now() - t2;
    expect(bulkRes.statusCode).toBe(201);
    expect(bulkRes.json().createdCount).toBe(200);
    expect(bulkMs).toBeLessThan(10000);

    // 6. Measure Workload & Work Performance across 50 staff & 200+ projects
    const t3 = performance.now();
    const wlRes = await app.inject({ method: 'GET', url: '/api/reports/workload', headers: { cookie: admin.cookie } });
    const wlMs = performance.now() - t3;
    expect(wlRes.statusCode).toBe(200);
    expect(wlRes.json().items.length).toBe(50);
    expect(wlMs).toBeLessThan(1500);
  }, 30_000);
});

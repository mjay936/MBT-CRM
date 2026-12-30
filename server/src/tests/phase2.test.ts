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
import { generateUniqueClientPublicId } from '../modules/clients/client-id.js';

let app: FastifyInstance;
const staffByEmail = new Map<string, { id: string; role: Role; cookie: string }>();

async function signIn(email: string): Promise<{ id: string; role: Role; cookie: string }> {
  const peopleRes = await app.inject({ method: 'GET', url: '/api/auth/demo-people' });
  const person = (peopleRes.json().people as Array<{ id: string; email: string; role: Role }>).find((p) => p.email === email)!;
  const res = await app.inject({ method: 'POST', url: '/api/auth/demo-sign-in', payload: { staffId: person.id } });
  expect(res.statusCode).toBe(200);
  const raw = Array.isArray(res.headers['set-cookie']) ? res.headers['set-cookie'][0] : res.headers['set-cookie'] ?? '';
  const token = raw.match(/muse_session=([^;]+)/)![1];
  return { id: person.id, role: person.role, cookie: `muse_session=${token}` };
}

beforeAll(async () => {
  await pool.query('DROP TABLE IF EXISTS credit_memos, payment_allocations, payments, recurring_billing_schedules, billed_work_locks, invoice_lines, invoices, proposal_items, proposal_packages, proposals, client_services, catalog_tickets, services, appointment_attendees, appointments, payroll_lines, payroll_runs, payroll_schedules, client_deadlines, deadline_rules, holidays, client_login_shares, client_logins, sender_rules, thread_projects, message_attachments, messages, reminder_logs, document_request_items, document_requests, document_versions, documents, notifications, approvals, saved_views, project_chat_mentions, project_chat, review_notes, project_participants, task_checklist_items, task_links, tasks, project_sections, projects, repeat_schedules, template_suggestions, template_client_items, template_checklist_items, template_task_links, template_tasks, template_sections, template_versions, templates, activity, pinned_notes, contact_log, payment_authorizations, owner_year_results, taggings, tags, custom_field_values, custom_fields, recent_clients, favorites, client_group_members, client_groups, client_team, client_relationships, client_filing_states, client_addresses, client_contacts, retired_client_ids, clients, job_runs, request_keys, audit_log, settings, sessions, staff_preferences, access_grant_clients, access_grants, role_permissions, staff, schema_migrations CASCADE');
  await pool.query('DROP FUNCTION IF EXISTS prevent_audit_log_mutation() CASCADE');

  await runMigrations('up');
  await seedDatabase();
  await seedDatabase(); // idempotent

  app = await buildApp({ enableStatic: false, logger: false });
  await app.ready();

  for (const email of [
    'alex.morgan@example.com',
    'taylor.brooks@example.com',
    'avery.stone@example.com',
    'jordan.blake@example.com',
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

describe('Phase 2 Client ID, Status, and DB Integrity (Rules 2.2, 2.5, 2.6, 2.7)', () => {
  it('generates valid random 4-letter + 4-digit IDs excluding client name letters and tax digits', async () => {
    const id = await generateUniqueClientPublicId(pool, 'Cafe Aurora', '123456789');
    expect(id).toMatch(/^[A-Z]{4}[0-9]{4}$/);
    const letters = id.slice(0, 4);
    for (const ch of letters) {
      expect('CAFEAURORA').not.toContain(ch);
      expect('IO').not.toContain(ch);
    }
    expect(id.slice(4)).toBe('0000'); // only digit not in 1..9!
  });

  it('handles very long client names gracefully without hanging (accepted #10)', async () => {
    const id = await generateUniqueClientPublicId(pool, 'ABCDEFGHIJKLMNOPQRSTUVWXYZ Extra Long Name LLC', '001122');
    expect(id).toMatch(/^[A-Z]{4}[0-9]{4}$/);
  });

  it('rejects non-spec statuses like prospect or lead at the DB level (Rule 2.2)', async () => {
    const admin = staffByEmail.get('alex.morgan@example.com')!;
    await expect(
      pool.query(
        `INSERT INTO clients (public_id, type, legal_name, display_name, status, partner_id, lead_id)
         VALUES ('ZZZZ9999', 'business', 'Bad Status LLC', 'Bad Status', 'prospect', $1, $1)`,
        [admin.id]
      )
    ).rejects.toThrow();
  });

  it('rejects circular ownership and >100% total ownership (Rule 2.7 & 8.2)', async () => {
    const admin = staffByEmail.get('alex.morgan@example.com')!;
    const listRes = await app.inject({ method: 'GET', url: '/api/clients?pageSize=100', headers: { cookie: admin.cookie } });
    const items = listRes.json().items as Array<{ id: string; displayName: string }>;
    const dental = items.find((c) => c.displayName === 'Harbor Lane Dental LLC')!;
    const realty = items.find((c) => c.displayName === 'Harbor Lane Realty LLC')!;
    const dana = items.find((c) => c.displayName === 'Dana Whitfield')!;

    // Dental is already 100% owned by Dana; adding another owner with 10% must fail
    const over100 = await app.inject({
      method: 'POST',
      url: `/api/clients/${dental.id}/relationships`,
      headers: { cookie: admin.cookie },
      payload: { otherClientId: realty.id, kind: 'owner', direction: 'other_owns_this', ownershipPercent: 10 },
    });
    expect(over100.statusCode).toBe(400);
    expect(over100.json().message).toMatch(/exceed 100%/i);

    // Making Dental own Dana (who already owns Dental) must fail as circular
    const cycle = await app.inject({
      method: 'POST',
      url: `/api/clients/${dana.id}/relationships`,
      headers: { cookie: admin.cookie },
      payload: { otherClientId: dental.id, kind: 'owner', direction: 'other_owns_this', ownershipPercent: 5 },
    });
    expect(cycle.statusCode).toBe(400);
    expect(cycle.json().message).toMatch(/circular/i);
  });
});

describe('Role Scope Isolation Across All 5 Roles (Rules 3.1, 3.2, 3.3, 8.4)', () => {
  it('enforces exact client counts per role', async () => {
    const check = async (email: string) => {
      const s = staffByEmail.get(email)!;
      const res = await app.inject({ method: 'GET', url: '/api/clients?pageSize=100', headers: { cookie: s.cookie } });
      expect(res.statusCode).toBe(200);
      return res.json().total as number;
    };

    expect(await check('alex.morgan@example.com')).toBe(11); // All
    expect(await check('avery.stone@example.com')).toBe(7);  // Dana, Chris, Dental, Realty, Bakery, Cafe, Cedar Ridge
    expect(await check('jordan.blake@example.com')).toBe(4); // Victor, Gas, Patel, Summit
    expect(await check('maya.chen@example.com')).toBe(4);    // Dana, Chris, Dental, Realty
    expect(await check('sam.ortiz@example.com')).toBe(3);    // Victor, Gas, Patel
    expect(await check('taylor.brooks@example.com')).toBe(9); // Only activated clients (excludes 2 Onboarding drafts!)
    expect(await check('nina.alvarez@example.com')).toBe(1);  // Rule 3.7: reaches Dana Whitfield via open assigned 1040 project
  });

  it('refuses cross-tree client read with generic message (Rule 3.3)', async () => {
    const admin = staffByEmail.get('alex.morgan@example.com')!;
    const maya = staffByEmail.get('maya.chen@example.com')!;
    const listRes = await app.inject({ method: 'GET', url: '/api/clients?q=Summit', headers: { cookie: admin.cookie } });
    const summitId = listRes.json().items[0].id as string;

    const refused = await app.inject({ method: 'GET', url: `/api/clients/${summitId}`, headers: { cookie: maya.cookie } });
    expect(refused.statusCode).toBe(404);
    expect(refused.json().message).toBe("You don't have access to this page.");
  });

  it('scopes group member counts so hidden clients are never counted (Section 8.4)', async () => {
    const admin = staffByEmail.get('alex.morgan@example.com')!;
    const sam = staffByEmail.get('sam.ortiz@example.com')!;
    const finance = staffByEmail.get('taylor.brooks@example.com')!;

    // Finance refused on groups
    const finRes = await app.inject({ method: 'GET', url: '/api/groups', headers: { cookie: finance.cookie } });
    expect(finRes.statusCode).toBe(403);

    const adminGroups = (await app.inject({ method: 'GET', url: '/api/groups', headers: { cookie: admin.cookie } })).json().items as Array<{ name: string; memberCount: number }>;
    const samGroups = (await app.inject({ method: 'GET', url: '/api/groups', headers: { cookie: sam.cookie } })).json().items as Array<{ name: string; memberCount: number }>;

    expect(adminGroups.find((g) => g.name === 'NJ Retail & Food')!.memberCount).toBe(4);
    // Sam only sees Northgate Gas + Patel Retail (NOT Bluebird Bakery or Riverbend Cafe!)
    expect(samGroups.find((g) => g.name === 'NJ Retail & Food')!.memberCount).toBe(2);
    expect(samGroups.find((g) => g.name === 'Whitfield Family & Entities')!.memberCount).toBe(0);
  });

  it('blocks duplicate SSN/EIN without revealing outside-scope client (Rule 2.6)', async () => {
    const maya = staffByEmail.get('maya.chen@example.com')!;
    // Create a draft under Maya
    const created = await app.inject({
      method: 'POST',
      url: '/api/clients',
      headers: { cookie: maya.cookie },
      payload: { type: 'business', legalName: 'Dup Test LLC', entityType: 'llc_single' },
    });
    expect(created.statusCode).toBe(201);
    const cid = created.json().id as string;
    const ver = created.json().version as number;

    // 00-1112206 belongs to Summit Legal PC (Lena Park / Jordan Blake — OUTSIDE Maya's scope!)
    const dupRes = await app.inject({
      method: 'PATCH',
      url: `/api/clients/${cid}`,
      headers: { cookie: maya.cookie },
      payload: { taxId: '00-1112206', version: ver },
    });
    expect(dupRes.statusCode).toBe(400);
    expect(dupRes.json().message).toBe('A client with this SSN or EIN already exists. Ask the Administrator to check.');
    expect(dupRes.json().message).not.toContain('Summit');
  });

  it('blocks activation of draft missing EIN & blocks Lead from activating (Section 8.8)', async () => {
    const admin = staffByEmail.get('alex.morgan@example.com')!;
    const maya = staffByEmail.get('maya.chen@example.com')!;
    const cafeRes = await app.inject({ method: 'GET', url: '/api/clients?q=Riverbend', headers: { cookie: admin.cookie } });
    const cafeId = cafeRes.json().items[0].id as string;

    const leadAct = await app.inject({ method: 'POST', url: `/api/clients/${cafeId}/activate`, headers: { cookie: maya.cookie } });
    expect(leadAct.statusCode).toBe(404); // outside Maya's scope too

    const adminAct = await app.inject({ method: 'POST', url: `/api/clients/${cafeId}/activate`, headers: { cookie: admin.cookie } });
    expect(adminAct.statusCode).toBe(400);
    expect(adminAct.json().message).toMatch(/EIN/i);
  });

  it('blocks sensitive custom field names (Rule 8.3)', async () => {
    const admin = staffByEmail.get('alex.morgan@example.com')!;
    for (const badName of ['Owner SSN', 'Bank account number', 'Portal Password', 'Client EIN']) {
      const res = await app.inject({
        method: 'POST',
        url: '/api/custom-fields',
        headers: { cookie: admin.cookie },
        payload: { name: badName, kind: 'text', appliesTo: 'both' },
      });
      expect(res.statusCode, `Should reject "${badName}"`).toBe(400);
    }
  });

  it('rejects future dates in contact log and preserves edit history (Section 8.6)', async () => {
    const admin = staffByEmail.get('alex.morgan@example.com')!;
    const dentalRes = await app.inject({ method: 'GET', url: '/api/clients?q=Dental', headers: { cookie: admin.cookie } });
    const dentalId = dentalRes.json().items[0].id as string;

    const future = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
    const bad = await app.inject({
      method: 'POST',
      url: '/api/contact-log',
      headers: { cookie: admin.cookie },
      payload: { clientId: dentalId, kind: 'call', happenedAt: future, summary: 'Future call' },
    });
    expect(bad.statusCode).toBe(400);

    const ok = await app.inject({
      method: 'POST',
      url: '/api/contact-log',
      headers: { cookie: admin.cookie },
      payload: { clientId: dentalId, kind: 'call', happenedAt: new Date(Date.now() - 3600_000).toISOString(), summary: 'Initial summary' },
    });
    expect(ok.statusCode).toBe(201);
    const logId = ok.json().id as string;

    const edited = await app.inject({
      method: 'PATCH',
      url: `/api/contact-log/${logId}`,
      headers: { cookie: admin.cookie },
      payload: { summary: 'Corrected summary' },
    });
    expect(edited.statusCode).toBe(200);
    expect(edited.json().history.length).toBe(1);
    expect(edited.json().history[0].text).toBe('Initial summary');
  });

  it('enforces client CSV export role block & omits full tax IDs (Rule 5.10)', async () => {
    const admin = staffByEmail.get('alex.morgan@example.com')!;
    const assoc = staffByEmail.get('nina.alvarez@example.com')!;

    const assocExport = await app.inject({ method: 'GET', url: '/api/clients/export', headers: { cookie: assoc.cookie } });
    expect(assocExport.statusCode).toBe(403);

    const adminExport = await app.inject({ method: 'GET', url: '/api/clients/export', headers: { cookie: admin.cookie } });
    expect(adminExport.statusCode).toBe(200);
    expect(adminExport.body).not.toContain('001112201');
    expect(adminExport.body).not.toContain('900112233');
    expect(adminExport.body).toContain('Harbor Lane Dental LLC');
  });

  it('keeps Phase 2 access grants working on client scope dynamically (Rule 3.4)', async () => {
    const admin = staffByEmail.get('alex.morgan@example.com')!;
    const nina = staffByEmail.get('nina.alvarez@example.com')!;

    const grantRes = await app.inject({
      method: 'POST',
      url: '/api/access-grants',
      headers: { cookie: admin.cookie },
      payload: {
        staffId: nina.id,
        feature: 'view_clients_in_scope',
        level: 'view',
        scopeType: 'firm',
        reason: 'Temporary coverage for Phase 2 test',
      },
    });
    expect(grantRes.statusCode).toBe(201);
    const grantId = grantRes.json().id as string;

    const adminTotal = (await app.inject({ method: 'GET', url: '/api/clients?pageSize=100', headers: { cookie: admin.cookie } })).json().total;
    const widened = await app.inject({ method: 'GET', url: '/api/clients?pageSize=100', headers: { cookie: nina.cookie } });
    expect(widened.json().total).toBe(adminTotal);

    await app.inject({ method: 'POST', url: `/api/access-grants/${grantId}/revoke`, headers: { cookie: admin.cookie }, payload: {} });
    const shrunk = await app.inject({ method: 'GET', url: '/api/clients?pageSize=100', headers: { cookie: nina.cookie } });
    expect(shrunk.json().total).toBe(1); // Back to Dana Whitfield (open assigned work)
  });
});

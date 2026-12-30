import {
  PHASE1_MENU,
  TARGET_MENU,
  escapeCsvCell,
  formatBadgeCount,
  formatDate,
  formatGrantLabel,
  getMenuForRole,
  type Role,
} from '@muse/shared';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// Ensure tests run against the dedicated test database
process.env.DATABASE_URL =
  process.env.TEST_DATABASE_URL ??
  'postgres://muse_app:muse_local_dev_pw_only@127.0.0.1:5432/muse_mbt_crm_test';
process.env.DEMO_MODE = 'true';
process.env.NODE_ENV = 'test';

import { buildApp } from '../app.js';
import { runMigrations } from '../db/migrate.js';
import { closePool, pool } from '../db/pool.js';
import { seedDatabase } from '../db/seed.js';
import { decryptField, encryptField, hashToken, keyedFingerprint } from '../lib/crypto.js';
import { endAllSessionsForStaff, redactBillingFields } from '../modules/access/access.service.js';
import { runJobOnceForDay, sanitizeAuditPayload } from '../modules/settings/audit.service.js';

let app: FastifyInstance;
const staffByRole = new Map<Role, { id: string; name: string; cookie: string }>();

async function signInAs(staffId: string): Promise<string> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/auth/demo-sign-in',
    payload: { staffId },
  });
  expect(res.statusCode).toBe(200);
  const setCookie = res.headers['set-cookie'];
  const raw = Array.isArray(setCookie) ? setCookie[0] : setCookie ?? '';
  const match = raw.match(/muse_session=([^;]+)/);
  expect(match).toBeTruthy();
  return `muse_session=${match![1]}`;
}

beforeAll(async () => {
  // Roll back if previously migrated to verify clean reversible cycle
  await pool.query('DROP TABLE IF EXISTS credit_memos, payment_allocations, payments, recurring_billing_schedules, billed_work_locks, invoice_lines, invoices, proposal_items, proposal_packages, proposals, client_services, catalog_tickets, services, appointment_attendees, appointments, payroll_lines, payroll_runs, payroll_schedules, client_deadlines, deadline_rules, holidays, client_login_shares, client_logins, sender_rules, thread_projects, message_attachments, messages, reminder_logs, document_request_items, document_requests, document_versions, documents, notifications, approvals, saved_views, project_chat_mentions, project_chat, review_notes, project_participants, task_checklist_items, task_links, tasks, project_sections, projects, repeat_schedules, template_suggestions, template_client_items, template_checklist_items, template_task_links, template_tasks, template_sections, template_versions, templates, activity, pinned_notes, contact_log, payment_authorizations, owner_year_results, taggings, tags, custom_field_values, custom_fields, recent_clients, favorites, client_group_members, client_groups, client_team, client_relationships, client_filing_states, client_addresses, client_contacts, retired_client_ids, clients, job_runs, request_keys, audit_log, settings, sessions, staff_preferences, access_grant_clients, access_grants, role_permissions, staff, schema_migrations CASCADE');
  await pool.query('DROP FUNCTION IF EXISTS prevent_audit_log_mutation() CASCADE');

  await runMigrations('up');
  await runMigrations('down');
  await runMigrations('down');
  await runMigrations('down');
  await runMigrations('down');
  await runMigrations('down');
  await runMigrations('down');
  await runMigrations('up');
  await seedDatabase();
  // Seed a second time to verify idempotency
  await seedDatabase();

  app = await buildApp({ enableStatic: false, logger: false });
  await app.ready();

  // Sign in one person of each of the 5 roles
  const peopleRes = await app.inject({ method: 'GET', url: '/api/auth/demo-people' });
  expect(peopleRes.statusCode).toBe(200);
  const people = (peopleRes.json() as { people: Array<{ id: string; name: string; role: Role }> }).people;
  expect(people.length).toBe(20);

  for (const role of ['administrator', 'partner', 'lead', 'associate', 'finance'] as Role[]) {
    const person = people.find((p) => p.role === role)!;
    expect(person).toBeDefined();
    const cookie = await signInAs(person.id);
    staffByRole.set(role, { id: person.id, name: person.name, cookie });
  }
});

afterAll(async () => {
  await app.close();
  await closePool();
});

describe('Database integrity & security triggers', () => {
  it('enforces append-only audit_log at the PostgreSQL trigger level (Rule 5.8)', async () => {
    const res = await pool.query<{ id: string }>('SELECT id FROM audit_log LIMIT 1');
    const id = res.rows[0].id;
    await expect(pool.query('UPDATE audit_log SET action = $1 WHERE id = $2', ['tampered', id])).rejects.toThrow(/append-only/i);
    await expect(pool.query('DELETE FROM audit_log WHERE id = $1', [id])).rejects.toThrow(/append-only/i);
  });

  it('stores only hashed session tokens, never raw tokens (Section 14.2)', async () => {
    const adminCookie = staffByRole.get('administrator')!.cookie;
    const rawToken = adminCookie.split('=')[1];
    const rawMatch = await pool.query('SELECT 1 FROM sessions WHERE token_hash = $1', [rawToken]);
    expect(rawMatch.rows.length).toBe(0);
    const hashMatch = await pool.query('SELECT 1 FROM sessions WHERE token_hash = $1', [hashToken(rawToken)]);
    expect(hashMatch.rows.length).toBe(1);
  });

  it('rejects self-referencing manager_id in staff table', async () => {
    const adminId = staffByRole.get('administrator')!.id;
    await expect(pool.query('UPDATE staff SET manager_id = id WHERE id = $1', [adminId])).rejects.toThrow();
  });

  it('rejects access_grants with ends_on before starts_on', async () => {
    const leadId = staffByRole.get('lead')!.id;
    await expect(
      pool.query(
        `INSERT INTO access_grants (staff_id, feature, level, scope_type, starts_on, ends_on, reason)
         VALUES ($1, 'manage_unassigned_inbox', 'view', 'firm', '2027-02-10', '2027-02-01', 'Invalid dates')`,
        [leadId]
      )
    ).rejects.toThrow();
  });
});

describe('Role-based access across all 5 roles (Section 3, Rules 2.22 & 2.23)', () => {
  const adminOnlyGetEndpoints = [
    '/api/settings/firm',
    '/api/permissions',
    '/api/access-grants',
    '/api/audit',
    '/api/audit/export',
    '/api/jobs',
    '/api/adapters/status',
  ];

  it('allows Administrator on all admin-only endpoints', async () => {
    const adminCookie = staffByRole.get('administrator')!.cookie;
    for (const url of adminOnlyGetEndpoints) {
      const res = await app.inject({ method: 'GET', url, headers: { cookie: adminCookie } });
      expect(res.statusCode, `GET ${url} should allow admin`).toBe(200);
    }
  });

  it('refuses Partner, Lead, Associate, and Finance with generic message (Rule 3.3)', async () => {
    for (const role of ['partner', 'lead', 'associate', 'finance'] as Role[]) {
      const cookie = staffByRole.get(role)!.cookie;
      for (const url of adminOnlyGetEndpoints) {
        const res = await app.inject({ method: 'GET', url, headers: { cookie } });
        expect(res.statusCode, `${role} should be refused on GET ${url}`).toBe(403);
        const body = res.json() as { message: string };
        expect(body.message).toBe("You don't have access to this page.");
      }
    }
  });

  it('refuses unauthenticated requests with 401', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/auth/me' });
    expect(res.statusCode).toBe(401);
  });

  it('locks the Administrator column and rejects modifying it (Rule 2.22)', async () => {
    const adminCookie = staffByRole.get('administrator')!.cookie;
    const res = await app.inject({
      method: 'PATCH',
      url: '/api/permissions',
      headers: { cookie: adminCookie },
      payload: { role: 'administrator', feature: 'view_clients_in_scope', level: 'off' },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().message).toMatch(/Rule 2\.22/i);
  });

  it('locks hard rules in server code for Lead, Associate, and Finance (Rule 2.23 & #1)', async () => {
    const adminCookie = staffByRole.get('administrator')!.cookie;

    const refusedCases: Array<{ role: Role; feature: string; level: string }> = [
      { role: 'lead', feature: 'view_prices_and_amounts', level: 'edit' },
      { role: 'lead', feature: 'create_invoices_and_payments', level: 'edit' },
      { role: 'associate', feature: 'view_prices_and_amounts', level: 'view' },
      { role: 'associate', feature: 'create_or_draft_clients', level: 'edit' },
      { role: 'finance', feature: 'open_tax_identity_docs', level: 'view' },
      { role: 'partner', feature: 'manage_settings_people_access', level: 'edit' },
    ];

    for (const tc of refusedCases) {
      const res = await app.inject({
        method: 'PATCH',
        url: '/api/permissions',
        headers: { cookie: adminCookie },
        payload: tc,
      });
      expect(res.statusCode, `${tc.role}:${tc.feature} should stay locked`).toBe(400);
    }
  });

  it('allows toggling a non-locked switch and writes an audit entry', async () => {
    const adminCookie = staffByRole.get('administrator')!.cookie;
    const res1 = await app.inject({
      method: 'PATCH',
      url: '/api/permissions',
      headers: { cookie: adminCookie },
      payload: { role: 'lead', feature: 'edit_templates', level: 'edit' },
    });
    expect(res1.statusCode).toBe(200);
    expect(res1.json().level).toBe('edit');

    // Revert back to default off
    const res2 = await app.inject({
      method: 'PATCH',
      url: '/api/permissions',
      headers: { cookie: adminCookie },
      payload: { role: 'lead', feature: 'edit_templates', level: 'off' },
    });
    expect(res2.statusCode).toBe(200);

    const auditRes = await pool.query(
      `SELECT COUNT(*)::int AS cnt FROM audit_log WHERE action = 'permission.updated' AND record_id = 'lead:edit_templates'`
    );
    expect(auditRes.rows[0].cnt).toBeGreaterThanOrEqual(2);
  });
});

describe('Extra access grants & hard-rule blocks (Rules 3.4, 3.8 & #1)', () => {
  it('blocks billing grants for Leads and Associates (Rule 3.8)', async () => {
    const adminCookie = staffByRole.get('administrator')!.cookie;
    const leadId = staffByRole.get('lead')!.id;
    const assocId = staffByRole.get('associate')!.id;

    for (const targetId of [leadId, assocId]) {
      const res = await app.inject({
        method: 'POST',
        url: '/api/access-grants',
        headers: { cookie: adminCookie },
        payload: {
          staffId: targetId,
          feature: 'view_prices_and_amounts',
          level: 'view',
          scopeType: 'firm',
          reason: 'Should be blocked by Rule 3.8',
        },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json().message).toMatch(/Rule 2\.15|3\.8/i);
    }
  });

  it('blocks tax/identity doc grants for Finance (Rule 2.23 confirmed #1)', async () => {
    const adminCookie = staffByRole.get('administrator')!.cookie;
    const financeId = staffByRole.get('finance')!.id;
    const res = await app.inject({
      method: 'POST',
      url: '/api/access-grants',
      headers: { cookie: adminCookie },
      payload: {
        staffId: financeId,
        feature: 'open_tax_identity_docs',
        level: 'view',
        scopeType: 'firm',
        reason: 'Should be blocked by confirmed #1',
      },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().message).toMatch(/Rule 2\.23/i);
  });

  it('applies idempotency key on create and revokes immediately without re-sign-in (Rules 3.4 & 5.6)', async () => {
    const adminCookie = staffByRole.get('administrator')!.cookie;
    const partner = staffByRole.get('partner')!;
    const reqKey = 'idem-grant-test-001';

    const create1 = await app.inject({
      method: 'POST',
      url: '/api/access-grants',
      headers: { cookie: adminCookie, 'x-request-key': reqKey },
      payload: {
        staffId: partner.id,
        feature: 'manage_unassigned_inbox',
        level: 'edit',
        scopeType: 'firm',
        reason: 'Temporary inbox coverage test',
      },
    });
    expect(create1.statusCode).toBe(201);
    const grantId = create1.json().id as string;

    // Duplicate double-click with same key returns same record, no duplicate row
    const create2 = await app.inject({
      method: 'POST',
      url: '/api/access-grants',
      headers: { cookie: adminCookie, 'x-request-key': reqKey },
      payload: {
        staffId: partner.id,
        feature: 'manage_unassigned_inbox',
        level: 'edit',
        scopeType: 'firm',
        reason: 'Temporary inbox coverage test',
      },
    });
    expect(create2.statusCode).toBe(201);
    expect(create2.headers['x-idempotent-replay']).toBe('true');
    expect(create2.json().id).toBe(grantId);

    // Partner sees grant live on next /api/auth/me without signing in again
    const meBefore = await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie: partner.cookie } });
    expect(meBefore.json().activeGrants.some((g: { id: string }) => g.id === grantId)).toBe(true);
    expect(
      meBefore
        .json()
        .targetMenu.flatMap((g: { items: Array<{ id: string }> }) => g.items.map((i) => i.id))
    ).toContain('unassigned');

    // Revoke grant — effective immediately on next call
    const revokeRes = await app.inject({
      method: 'POST',
      url: `/api/access-grants/${grantId}/revoke`,
      headers: { cookie: adminCookie },
      payload: { reason: 'Coverage complete' },
    });
    expect(revokeRes.statusCode).toBe(200);

    const meAfter = await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie: partner.cookie } });
    expect(meAfter.json().activeGrants.some((g: { id: string }) => g.id === grantId)).toBe(false);
  });
});

describe('Optimistic locking, idempotency, sessions & jobs', () => {
  it('returns 409 conflict when saving stale firm profile version (Rule 5.5)', async () => {
    const adminCookie = staffByRole.get('administrator')!.cookie;
    const getRes = await app.inject({
      method: 'GET',
      url: '/api/settings/firm',
      headers: { cookie: adminCookie },
    });
    const current = getRes.json() as { version: number; name: string; logoText: string; brandColor: string; address: string; timeZone: string };

    const upd1 = await app.inject({
      method: 'PATCH',
      url: '/api/settings/firm',
      headers: { cookie: adminCookie },
      payload: { ...current, address: '200 Broad Street, Newark, NJ 07102', version: current.version },
    });
    expect(upd1.statusCode).toBe(200);
    expect(upd1.json().version).toBe(current.version + 1);

    // Second save using stale version MUST fail with 409
    const stale = await app.inject({
      method: 'PATCH',
      url: '/api/settings/firm',
      headers: { cookie: adminCookie },
      payload: { ...current, address: 'Stale overwrite attempt', version: current.version },
    });
    expect(stale.statusCode).toBe(409);
    expect(stale.json().code).toBe('version_conflict');
    expect(stale.json().message).toContain('changed this');
  });

  it('ends all sessions on deactivation / revocation (Rule 13.6)', async () => {
    const assoc = staffByRole.get('associate')!;
    const before = await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie: assoc.cookie } });
    expect(before.statusCode).toBe(200);

    await endAllSessionsForStaff(pool, assoc.id);
    const after = await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie: assoc.cookie } });
    expect(after.statusCode).toBe(401);
  });

  it('runs daily jobs twice idempotently with zero duplicates (Rule 15.5)', async () => {
    const day = '2026-12-25';
    const first = await runJobOnceForDay('cleanup', { runForDay: day });
    expect(first.skipped).toBe(false);
    expect(first.run.state).toBe('completed');

    const second = await runJobOnceForDay('cleanup', { runForDay: day });
    expect(second.skipped).toBe(true);
    expect(second.run.id).toBe(first.run.id);
  });
});

describe('Security helpers, billing redaction, CSRF/CSP, CSV & menu policy', () => {
  it('sets strict CSP header and blocks cross-origin mutations (Section 16.1)', async () => {
    const health = await app.inject({ method: 'GET', url: '/api/health' });
    expect(health.headers['content-security-policy']).toContain("script-src 'self'");

    const csrf = await app.inject({
      method: 'POST',
      url: '/api/auth/sign-out',
      headers: { origin: 'https://evil.example' },
    });
    expect(csrf.statusCode).toBe(403);
  });

  it('encrypts/decrypts sensitive fields with AES-256-GCM and detects tampering', () => {
    const encrypted = encryptField('123-45-6789');
    expect(encrypted).not.toContain('123-45-6789');
    expect(decryptField(encrypted)).toBe('123-45-6789');
    expect(() => decryptField(encrypted.slice(0, -2) + 'AA')).toThrow();
    expect(keyedFingerprint('123456789')).toBe(keyedFingerprint('123456789'));
    expect(keyedFingerprint('123456789')).not.toBe(keyedFingerprint('987654321'));
  });

  it('redacts sensitive keys from audit log payloads (Rule 16.1)', () => {
    const sanitized = sanitizeAuditPayload({
      name: 'Sample',
      tax_id_encrypted: 'secret',
      password: 'pw',
      nested: { signing_link: 'https://example.com/tok', ok: true },
    });
    expect(sanitized).toEqual({
      name: 'Sample',
      tax_id_encrypted: '[redacted]',
      password: '[redacted]',
      nested: { signing_link: '[redacted]', ok: true },
    });
  });

  it('neutralizes CSV formula injection while preserving real negative numbers (Rule 16.1)', () => {
    expect(escapeCsvCell('=CMD|"/C calc"!A0')).toBe(`"'=CMD|""/C calc""!A0"`);
    expect(escapeCsvCell('+1+1')).toBe("'+1+1");
    expect(escapeCsvCell('@SUM(A1:A2)')).toBe("'@SUM(A1:A2)");
    expect(escapeCsvCell('-cmd')).toBe("'-cmd");
    expect(escapeCsvCell('-125.50')).toBe('-125.50');
    expect(escapeCsvCell(-42)).toBe('-42');
  });

  it('strips all billing/amount fields for Leads and Associates (Rule 2.15)', () => {
    const sample = {
      id: '1',
      name: 'Bookkeeping',
      price_cents: 45000,
      balance_cents: 12000,
      nested: { totalAmount: 99, label: 'Keep me' },
    };
    const leadView = redactBillingFields('lead', sample);
    expect(leadView).toEqual({ id: '1', name: 'Bookkeeping', nested: { label: 'Keep me' } });
    const assocView = redactBillingFields('associate', sample);
    expect(assocView).toEqual({ id: '1', name: 'Bookkeeping', nested: { label: 'Keep me' } });
    const partnerView = redactBillingFields('partner', sample);
    expect(partnerView.price_cents).toBe(45000);
  });

  it('enforces exact menu visibility for all 5 roles (Section 6.1–6.5)', () => {
    const adminPhase1 = getMenuForRole(PHASE1_MENU, 'administrator').flatMap((g) => g.items.map((i) => i.id));
    expect(adminPhase1).toContain('settings-roles');
    for (const r of ['partner', 'lead', 'associate', 'finance'] as Role[]) {
      const ids = getMenuForRole(PHASE1_MENU, r).flatMap((g) => g.items.map((i) => i.id));
      expect(ids).not.toContain('settings-roles');
      expect(ids).not.toContain('settings-access');
    }

    const leadMenu = getMenuForRole(TARGET_MENU, 'lead');
    expect(leadMenu.find((g) => g.id === 'billing')?.label).toBe('Proposals');
    expect(leadMenu.find((g) => g.id === 'billing')?.items.map((i) => i.id)).toEqual(['proposals']);

    const assocMenu = getMenuForRole(TARGET_MENU, 'associate');
    expect(assocMenu.find((g) => g.id === 'billing')).toBeUndefined();

    const financeIds = getMenuForRole(TARGET_MENU, 'finance').flatMap((g) => g.items.map((i) => i.id));
    expect(financeIds).not.toContain('groups');
    expect(financeIds).not.toContain('requests');
    expect(financeIds).not.toContain('waiting-on-clients');
  });

  it('formats calendar dates without TZ shift, caps badges at 99+, and formats grant labels', () => {
    expect(formatDate('2027-01-15')).toBe('Jan 15, 2027');
    expect(formatBadgeCount(0)).toBe('');
    expect(formatBadgeCount(42)).toBe('42');
    expect(formatBadgeCount(120)).toBe('99+');
    expect(formatGrantLabel('2027-01-31')).toBe('Extra access until Jan 31');
  });
});

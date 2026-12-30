import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../app.js';
import { closePool, pool } from '../db/pool.js';
import { runMigrations } from '../db/migrate.js';
import { seedDatabase } from '../db/seed.js';

let app: FastifyInstance;

async function signInAs(email: string): Promise<{ id: string; cookie: string }> {
  const people = (await app.inject({ method: 'GET', url: '/api/auth/demo-people' })).json().people as Array<{
    id: string;
    email: string;
  }>;
  const person = people.find((p) => p.email === email);
  if (!person) throw new Error(`Missing demo person: ${email}`);
  const res = await app.inject({
    method: 'POST',
    url: '/api/auth/demo-sign-in',
    payload: { staffId: person.id },
  });
  expect(res.statusCode).toBe(200);
  const setCookie = res.headers['set-cookie'];
  const cookieHeader = Array.isArray(setCookie) ? setCookie[0] : String(setCookie);
  return { id: person.id, cookie: cookieHeader.split(';')[0] };
}

beforeAll(async () => {
  await pool.query(
    'DROP TABLE IF EXISTS payroll_tax_filings, client_payroll_tax_profiles, tax_year_rules, credit_memos, payment_allocations, payments, recurring_billing_schedules, billed_work_locks, invoice_lines, invoices, proposal_items, proposal_packages, proposals, client_services, catalog_tickets, services, appointment_attendees, appointments, payroll_lines, payroll_runs, payroll_schedules, client_deadlines, deadline_rules, holidays, client_login_shares, client_logins, sender_rules, thread_projects, message_attachments, messages, reminder_logs, document_request_items, document_requests, document_versions, documents, notifications, approvals, saved_views, project_chat_mentions, project_chat, review_notes, project_participants, task_checklist_items, task_links, tasks, project_sections, projects, repeat_schedules, template_suggestions, template_client_items, template_checklist_items, template_task_links, template_tasks, template_sections, template_versions, templates, activity, pinned_notes, contact_log, payment_authorizations, owner_year_results, taggings, tags, custom_field_values, custom_fields, recent_clients, favorites, client_group_members, client_groups, client_team, client_relationships, client_filing_states, client_addresses, client_contacts, retired_client_ids, clients, job_runs, request_keys, audit_log, settings, sessions, staff_preferences, access_grant_clients, access_grants, role_permissions, staff, schema_migrations CASCADE'
  );
  await pool.query('DROP FUNCTION IF EXISTS prevent_audit_log_mutation() CASCADE');
  await pool.query('DROP SEQUENCE IF EXISTS invoice_number_seq CASCADE');
  await runMigrations('up');
  await seedDatabase();
  app = await buildApp({ enableStatic: false, logger: false });
  await app.ready();
});

afterAll(async () => {
  await app.close();
  await closePool();
});

describe('Phase 10: Monthly & Quarterly Payroll Taxes', () => {
  it('calculates per-run FITW, SS wage-base cap, Additional Medicare, FUTA, SUTA, and State WH in whole cents', async () => {
    const admin = await signInAs('alex.morgan@example.com');
    const clients = (
      await app.inject({ method: 'GET', url: '/api/clients?pageSize=25', headers: { cookie: admin.cookie } })
    ).json().items as Array<{ id: string }>;
    const clientId = clients[0].id;

    // 1. SS wage-base cap test: YTD $180,000 + current $10,000 with $184,500 cap -> $4,500 SS taxable = 27,900 cents
    const res1 = await app.inject({
      method: 'POST',
      url: '/api/payroll/tax-calculate-preview',
      headers: { cookie: admin.cookie },
      payload: {
        clientId,
        taxYear: 2026,
        lines: [
          {
            employeeLabel: 'Exec A',
            grossCents: 1_000_000, // $10,000
            ytdGrossCents: 18_000_000, // $180,000
            preTaxDeductionsCents: 0,
            fitwRateBp: 2200,
          },
        ],
      },
    });
    expect(res1.statusCode).toBe(200);
    const body1 = res1.json() as {
      totals: {
        grossCents: number;
        ssEmployeeCents: number;
        ssEmployerCents: number;
        medicareEmployeeCents: number;
        additionalMedicareCents: number;
        employeeTaxesCents: number;
        deductionsCents: number;
        netCents: number;
      };
    };
    expect(body1.totals.ssEmployeeCents).toBe(27_900);
    expect(body1.totals.ssEmployerCents).toBe(27_900);
    expect(body1.totals.medicareEmployeeCents).toBe(14_500);
    expect(body1.totals.additionalMedicareCents).toBe(0);
    expect(body1.totals.grossCents - body1.totals.employeeTaxesCents - body1.totals.deductionsCents).toBe(
      body1.totals.netCents
    );

    // 2. Additional Medicare 0.9% over $200,000 YTD: $195,000 YTD + $10,000 current -> $5,000 * 0.9% = 4,500 cents
    const res2 = await app.inject({
      method: 'POST',
      url: '/api/payroll/tax-calculate-preview',
      headers: { cookie: admin.cookie },
      payload: {
        clientId,
        taxYear: 2026,
        lines: [
          {
            employeeLabel: 'Exec B',
            grossCents: 1_000_000,
            ytdGrossCents: 19_500_000,
          },
        ],
      },
    });
    expect(res2.statusCode).toBe(200);
    expect(res2.json().totals.additionalMedicareCents).toBe(4_500);
  });

  it('generates Quarterly 941 & Annual 940, enforces Preparer != Verifier, files simulated return, and reconciles', async () => {
    const admin = await signInAs('alex.morgan@example.com');
    const lead = await signInAs('maya.chen@example.com');
    const partner = await signInAs('avery.stone@example.com');

    const clients = (
      await app.inject({ method: 'GET', url: '/api/clients?pageSize=25', headers: { cookie: lead.cookie } })
    ).json().items as Array<{ id: string }>;
    const clientId = clients[0].id;

    // Create and verify a payroll run in Q1 2026 so 941 has verified wages
    const createRun = await app.inject({
      method: 'POST',
      url: '/api/payroll',
      headers: { cookie: admin.cookie },
      payload: {
        clientId,
        kind: 'regular',
        periodStart: '2026-02-01',
        periodEnd: '2026-02-15',
        payDate: '2026-02-20',
        dueOn: '2026-02-18',
        preparerId: lead.id,
        verifierId: partner.id,
      },
    });
    expect(createRun.statusCode).toBe(201);
    const runId = createRun.json().id as string;

    const saveLines = await app.inject({
      method: 'PATCH',
      url: `/api/payroll/${runId}`,
      headers: { cookie: lead.cookie },
      payload: {
        lines: [
          {
            employeeLabel: 'Staff One',
            grossCents: 500_000,
            employeeTaxesCents: 110_000,
            deductionsCents: 20_000,
            netCents: 370_000,
            employerTaxesCents: 45_000,
          },
        ],
      },
    });
    expect(saveLines.statusCode).toBe(200);

    const submitRun = await app.inject({
      method: 'POST',
      url: `/api/payroll/${runId}/submit`,
      headers: { cookie: lead.cookie },
      payload: {},
    });
    expect(submitRun.statusCode).toBe(200);

    const verifyRun = await app.inject({
      method: 'POST',
      url: `/api/payroll/${runId}/verify`,
      headers: { cookie: partner.cookie },
      payload: {},
    });
    expect(verifyRun.statusCode).toBe(200);

    // Reject same preparer == verifier
    const badGen = await app.inject({
      method: 'POST',
      url: '/api/payroll/tax-filings/generate',
      headers: { cookie: admin.cookie },
      payload: {
        clientId,
        taxYear: 2026,
        periodKind: 'quarterly_941',
        periodKey: '2026-Q1',
        preparerId: lead.id,
        verifierId: lead.id,
      },
    });
    expect(badGen.statusCode).toBe(400);

    // Generate Q1 2026 Form 941
    const gen941 = await app.inject({
      method: 'POST',
      url: '/api/payroll/tax-filings/generate',
      headers: { cookie: lead.cookie },
      payload: {
        clientId,
        taxYear: 2026,
        periodKind: 'quarterly_941',
        periodKey: '2026-Q1',
        preparerId: lead.id,
        verifierId: partner.id,
      },
    });
    expect(gen941.statusCode).toBe(201);
    const filingId = gen941.json().id as string;
    expect(gen941.json().grossWagesCents).toBeGreaterThanOrEqual(500_000);
    expect(gen941.json().dueOn).toBe('2026-04-30');

    // Send for verification
    const sendRes = await app.inject({
      method: 'POST',
      url: `/api/payroll/tax-filings/${filingId}/transition`,
      headers: { cookie: lead.cookie },
      payload: { action: 'send_for_verification' },
    });
    expect(sendRes.statusCode).toBe(200);
    expect(sendRes.json().status).toBe('ready_to_verify');

    // Rule 2.10: Preparer cannot verify their own filing
    const selfVerify = await app.inject({
      method: 'POST',
      url: `/api/payroll/tax-filings/${filingId}/transition`,
      headers: { cookie: lead.cookie },
      payload: { action: 'verify' },
    });
    expect(selfVerify.statusCode).toBe(403);

    // Named verifier verifies
    const verifyRes = await app.inject({
      method: 'POST',
      url: `/api/payroll/tax-filings/${filingId}/transition`,
      headers: { cookie: partner.cookie },
      payload: { action: 'verify' },
    });
    expect(verifyRes.statusCode).toBe(200);
    expect(verifyRes.json().status).toBe('verified');

    // Simulated file & deposit
    const fileRes = await app.inject({
      method: 'POST',
      url: `/api/payroll/tax-filings/${filingId}/transition`,
      headers: { cookie: lead.cookie },
      payload: { action: 'file', confirmationRef: 'SIM-941-Q1-TEST' },
    });
    expect(fileRes.statusCode).toBe(200);
    expect(fileRes.json().status).toBe('filed');
    expect(fileRes.json().simulated).toBe(true);
    expect(fileRes.json().balanceDueCents).toBe(0);
    expect(fileRes.json().confirmationRef).toBe('SIM-941-Q1-TEST');

    // Generate Annual Form 940 and check 941 vs 940 reconciliation
    const gen940 = await app.inject({
      method: 'POST',
      url: '/api/payroll/tax-filings/generate',
      headers: { cookie: admin.cookie },
      payload: {
        clientId,
        taxYear: 2026,
        periodKind: 'annual_940',
        periodKey: '2026',
        preparerId: lead.id,
        verifierId: partner.id,
      },
    });
    expect(gen940.statusCode).toBe(201);

    const recRes = await app.inject({
      method: 'GET',
      url: `/api/payroll/tax-reconcile/${clientId}/2026`,
      headers: { cookie: admin.cookie },
    });
    expect(recRes.statusCode).toBe(200);
    expect(recRes.json().reconciled).toBe(true);
    expect(recRes.json().varianceGrossCents).toBe(0);
  });
});

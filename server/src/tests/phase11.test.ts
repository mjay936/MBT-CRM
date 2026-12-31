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
    'DROP TABLE IF EXISTS sales_tax_filings, sales_tax_nexus_snapshots, client_sales_tax_profiles, payroll_tax_filings, client_payroll_tax_profiles, tax_year_rules, credit_memos, payment_allocations, payments, recurring_billing_schedules, billed_work_locks, invoice_lines, invoices, proposal_items, proposal_packages, proposals, client_services, catalog_tickets, services, appointment_attendees, appointments, payroll_lines, payroll_runs, payroll_schedules, client_deadlines, deadline_rules, holidays, client_login_shares, client_logins, sender_rules, thread_projects, message_attachments, messages, reminder_logs, document_request_items, document_requests, document_versions, documents, notifications, approvals, saved_views, project_chat_mentions, project_chat, review_notes, project_participants, task_checklist_items, task_links, tasks, project_sections, projects, repeat_schedules, template_suggestions, template_client_items, template_checklist_items, template_task_links, template_tasks, template_sections, template_versions, templates, activity, pinned_notes, contact_log, payment_authorizations, owner_year_results, taggings, tags, custom_field_values, custom_fields, recent_clients, favorites, client_group_members, client_groups, client_team, client_relationships, client_filing_states, client_addresses, client_contacts, retired_client_ids, clients, job_runs, request_keys, audit_log, settings, sessions, staff_preferences, access_grant_clients, access_grants, role_permissions, staff, schema_migrations CASCADE'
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

describe('Phase 11: Sales Tax (Nexus, Worksheets, $0 Returns, Rule 2.21)', () => {
  it('tracks Economic Nexus thresholds (below, approaching, triggered) and transitions to registered on profile creation', async () => {
    const admin = await signInAs('alex.morgan@example.com');
    const clients = (
      await app.inject({ method: 'GET', url: '/api/clients?pageSize=25', headers: { cookie: admin.cookie } })
    ).json().items as Array<{ id: string }>;
    const clientId = clients[0].id;

    const below = await app.inject({
      method: 'POST',
      url: '/api/sales-tax/nexus',
      headers: { cookie: admin.cookie },
      payload: { clientId, state: 'TX', rolling12mSalesCents: 5_000_000, rolling12mTxns: 40 },
    });
    expect(below.statusCode).toBe(201);
    expect(below.json().status).toBe('below');

    const approaching = await app.inject({
      method: 'POST',
      url: '/api/sales-tax/nexus',
      headers: { cookie: admin.cookie },
      payload: { clientId, state: 'NY', rolling12mSalesCents: 8_500_000, rolling12mTxns: 100 },
    });
    expect(approaching.statusCode).toBe(201);
    expect(approaching.json().status).toBe('approaching');

    const triggered = await app.inject({
      method: 'POST',
      url: '/api/sales-tax/nexus',
      headers: { cookie: admin.cookie },
      payload: { clientId, state: 'NJ', rolling12mSalesCents: 12_000_000, rolling12mTxns: 250 },
    });
    expect(triggered.statusCode).toBe(201);
    expect(triggered.json().status).toBe('triggered');

    // Register NJ -> nexus snapshot becomes 'registered'
    const reg = await app.inject({
      method: 'POST',
      url: '/api/sales-tax/profiles',
      headers: { cookie: admin.cookie },
      payload: {
        clientId,
        state: 'NJ',
        permitNumber: 'NJ-ST-99881',
        filingFrequency: 'monthly',
        dueDayOfMonth: 20,
        combinedRateBp: 662.5,
        vendorDiscountBp: 0,
        vendorDiscountCapCents: 0,
      },
    });
    expect(reg.statusCode).toBe(201);

    const nexusList = await app.inject({
      method: 'GET',
      url: `/api/sales-tax/nexus?clientId=${clientId}`,
      headers: { cookie: admin.cookie },
    });
    const njSnap = (nexusList.json().items as Array<{ state: string; status: string }>).find((n) => n.state === 'NJ');
    expect(njSnap?.status).toBe('registered');
  });

  it('calculates worksheet, flags missing exemption cert, supports $0 return & simulated filing without inflating firm revenue (Rule 2.21)', async () => {
    const admin = await signInAs('alex.morgan@example.com');
    const lead = await signInAs('maya.chen@example.com');

    const clients = (
      await app.inject({ method: 'GET', url: '/api/clients?pageSize=25', headers: { cookie: lead.cookie } })
    ).json().items as Array<{ id: string }>;
    const clientId = clients[0].id;

    // Register FL with 6% rate & 2.5% vendor discount capped at $30.00 (3000 cents)
    await app.inject({
      method: 'POST',
      url: '/api/sales-tax/profiles',
      headers: { cookie: admin.cookie },
      payload: {
        clientId,
        state: 'FL',
        permitNumber: 'FL-80-12345',
        filingFrequency: 'monthly',
        dueDayOfMonth: 20,
        combinedRateBp: 600,
        vendorDiscountBp: 250,
        vendorDiscountCapCents: 3000,
      },
    });

    // Record firm revenue before filing client sales tax
    const revBefore = await app.inject({
      method: 'GET',
      url: '/api/reports/revenue?startDate=2025-01-01&endDate=2027-12-31',
      headers: { cookie: admin.cookie },
    });
    const beforeTotalCents = revBefore.json().totalRevenueCents as number;

    // Save worksheet: $50,000 gross, $10,000 marketplace, $5,000 exempt -> $35,000 taxable @ 6% = $2,100.00 expected
    // Vendor discount: 2.5% of $2,100 = $52.50, capped at $30.00 -> net remittance = $2,070.00
    const wsRes = await app.inject({
      method: 'POST',
      url: '/api/sales-tax/filings',
      headers: { cookie: lead.cookie },
      payload: {
        clientId,
        state: 'FL',
        taxYear: 2026,
        periodKey: '2026-01',
        dueOn: '2026-02-20',
        grossSalesCents: 5_000_000,
        marketplaceSalesCents: 1_000_000,
        exemptSalesCents: 500_000,
        collectedTaxCents: 215_000, // $2,150 collected -> +$50 variance
      },
    });
    expect(wsRes.statusCode).toBe(201);
    const ws = wsRes.json() as {
      id: string;
      taxableSalesCents: number;
      expectedTaxCents: number;
      varianceCents: number;
      vendorDiscountCents: number;
      netRemittanceCents: number;
      exemptionCertOnFile: boolean;
      ruleConfirmed: boolean;
    };
    expect(ws.taxableSalesCents).toBe(3_500_000);
    expect(ws.expectedTaxCents).toBe(210_000);
    expect(ws.varianceCents).toBe(5_000);
    expect(ws.vendorDiscountCents).toBe(3_000);
    expect(ws.netRemittanceCents).toBe(207_000);
    expect(ws.exemptionCertOnFile).toBe(false);
    expect(ws.ruleConfirmed).toBe(false);

    // Submit -> Approve -> Simulate File
    await app.inject({
      method: 'POST',
      url: `/api/sales-tax/filings/${ws.id}/transition`,
      headers: { cookie: lead.cookie },
      payload: { action: 'submit_review' },
    });
    await app.inject({
      method: 'POST',
      url: `/api/sales-tax/filings/${ws.id}/transition`,
      headers: { cookie: lead.cookie },
      payload: { action: 'approve' },
    });
    const fileRes = await app.inject({
      method: 'POST',
      url: `/api/sales-tax/filings/${ws.id}/transition`,
      headers: { cookie: lead.cookie },
      payload: { action: 'file', confirmationRef: 'SIM-FL-2026-01' },
    });
    expect(fileRes.statusCode).toBe(200);
    expect(fileRes.json().status).toBe('filed');
    expect(fileRes.json().simulated).toBe(true);

    // Rule 2.21: Firm revenue must be completely unchanged by client sales tax remittance
    const revAfter = await app.inject({
      method: 'GET',
      url: '/api/reports/revenue?startDate=2025-01-01&endDate=2027-12-31',
      headers: { cookie: admin.cookie },
    });
    expect(revAfter.json().totalRevenueCents).toBe(beforeTotalCents);

    // One-click $0 Return
    const zeroRes = await app.inject({
      method: 'POST',
      url: '/api/sales-tax/filings',
      headers: { cookie: lead.cookie },
      payload: {
        clientId,
        state: 'GA',
        taxYear: 2026,
        periodKey: '2026-01',
        dueOn: '2026-02-20',
        isZeroReturn: true,
        grossSalesCents: 0,
        collectedTaxCents: 0,
      },
    });
    expect(zeroRes.statusCode).toBe(201);
    expect(zeroRes.json().isZeroReturn).toBe(true);
    expect(zeroRes.json().status).toBe('approved');
    expect(zeroRes.json().netRemittanceCents).toBe(0);
  });
});

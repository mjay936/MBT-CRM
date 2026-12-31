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
    'DROP TABLE IF EXISTS estimated_tax_vouchers, tax_scenarios, tax_plans, sales_tax_filings, sales_tax_nexus_snapshots, client_sales_tax_profiles, payroll_tax_filings, client_payroll_tax_profiles, tax_year_rules, credit_memos, payment_allocations, payments, recurring_billing_schedules, billed_work_locks, invoice_lines, invoices, proposal_items, proposal_packages, proposals, client_services, catalog_tickets, services, appointment_attendees, appointments, payroll_lines, payroll_runs, payroll_schedules, client_deadlines, deadline_rules, holidays, client_login_shares, client_logins, sender_rules, thread_projects, message_attachments, messages, reminder_logs, document_request_items, document_requests, document_versions, documents, notifications, approvals, saved_views, project_chat_mentions, project_chat, review_notes, project_participants, task_checklist_items, task_links, tasks, project_sections, projects, repeat_schedules, template_suggestions, template_client_items, template_checklist_items, template_task_links, template_tasks, template_sections, template_versions, templates, activity, pinned_notes, contact_log, payment_authorizations, owner_year_results, taggings, tags, custom_field_values, custom_fields, recent_clients, favorites, client_group_members, client_groups, client_team, client_relationships, client_filing_states, client_addresses, client_contacts, retired_client_ids, clients, job_runs, request_keys, audit_log, settings, sessions, staff_preferences, access_grant_clients, access_grants, role_permissions, staff, schema_migrations CASCADE'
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

describe('Phase 12: Business & Individual Tax Planning & Client Tax Payments', () => {
  it('models Baseline vs S-Corp/401k/179/PTET savings, pushes to Projects idempotently, and tracks Q1-Q4/YE tax payments', async () => {
    const lead = await signInAs('maya.chen@example.com');
    const clients = (
      await app.inject({ method: 'GET', url: '/api/clients?pageSize=25', headers: { cookie: lead.cookie } })
    ).json().items as Array<{ id: string }>;
    const clientId = clients[0].id;

    // 1. Create Tax Plan with Sole Prop Baseline ($120k W-2 + $250k Business Net)
    const planRes = await app.inject({
      method: 'POST',
      url: '/api/tax-plans',
      headers: { cookie: lead.cookie },
      payload: {
        clientId,
        taxYear: 2026,
        title: '2026 Business & Individual Tax Plan',
        filingStatus: 'mfj',
        priorYearTaxCents: 7_500_000,
        priorYearAgiCents: 30_000_000,
        baseline: {
          w2WagesCents: 12_000_000,
          businessNetIncomeCents: 25_000_000,
          capitalGainsLtCents: 2_000_000,
          entityStructure: 'sole_prop',
          stateRateBp: 500,
        },
      },
    });
    expect(planRes.statusCode).toBe(201);
    const plan = planRes.json() as {
      id: string;
      scenarios: Array<{ id: string; totalTaxCents: number; seOrPayrollTaxCents: number }>;
    };
    expect(plan.scenarios).toHaveLength(1);
    const baseline = plan.scenarios[0];

    // 2. Add S-Corp + Solo 401(k) + §179 + PTET scenario
    const scenRes = await app.inject({
      method: 'POST',
      url: `/api/tax-plans/${plan.id}/scenarios`,
      headers: { cookie: lead.cookie },
      payload: {
        name: 'Plan A: S-Corp + Solo 401k + §179',
        w2WagesCents: 12_000_000,
        businessNetIncomeCents: 25_000_000,
        capitalGainsLtCents: 2_000_000,
        entityStructure: 's_corp',
        reasonableCompCents: 9_500_000,
        section179Cents: 2_500_000,
        retirementContribCents: 4_500_000,
        ptetElectionCents: 1_200_000,
        stateRateBp: 500,
      },
    });
    expect(scenRes.statusCode).toBe(201);
    const scen = scenRes.json() as {
      id: string;
      qbiDeductionCents: number;
      totalTaxCents: number;
      savingsVsBaselineCents: number;
    };
    expect(scen.qbiDeductionCents).toBeGreaterThan(0);
    expect(scen.totalTaxCents).toBeLessThan(baseline.totalTaxCents);
    expect(scen.savingsVsBaselineCents).toBeGreaterThan(0);

    // 3. Push to Project (idempotent)
    const push1 = await app.inject({
      method: 'POST',
      url: `/api/tax-plans/${plan.id}/scenarios/${scen.id}/push-project`,
      headers: { cookie: lead.cookie },
      payload: {},
    });
    expect(push1.statusCode).toBe(200);
    expect(push1.json().alreadyExisted).toBe(false);

    const push2 = await app.inject({
      method: 'POST',
      url: `/api/tax-plans/${plan.id}/scenarios/${scen.id}/push-project`,
      headers: { cookie: lead.cookie },
      payload: {},
    });
    expect(push2.statusCode).toBe(200);
    expect(push2.json().alreadyExisted).toBe(true);
    expect(push2.json().projectId).toBe(push1.json().projectId);

    // 4. Generate Safe-Harbor Q1-Q4 + YE Balance vouchers & record Q1 payment
    const vRes = await app.inject({
      method: 'POST',
      url: `/api/tax-plans/${plan.id}/scenarios/${scen.id}/vouchers`,
      headers: { cookie: lead.cookie },
      payload: {},
    });
    expect(vRes.statusCode).toBe(201);
    const vouchers = vRes.json().items as Array<{ id: string; quarter: string; recommendedCents: number }>;
    expect(vouchers).toHaveLength(5);
    expect(vouchers.map((v) => v.quarter)).toEqual(['Q1', 'Q2', 'Q3', 'Q4', 'YE_BAL']);

    const q1 = vouchers[0];
    const payRes = await app.inject({
      method: 'POST',
      url: `/api/tax-vouchers/${q1.id}/pay`,
      headers: { cookie: lead.cookie },
      payload: {
        paidCents: q1.recommendedCents,
        paidOn: '2026-04-14',
        confirmationRef: 'IRS-EFTPS-2026-Q1',
      },
    });
    expect(payRes.statusCode).toBe(200);
    expect(payRes.json().status).toBe('paid');
    expect(payRes.json().paidCents).toBe(q1.recommendedCents);
  });
});

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../app.js';
import { closePool, pool } from '../db/pool.js';
import { runMigrations } from '../db/migrate.js';
import { seedDatabase } from '../db/seed.js';
import {
  applyWageBaseCap,
  calculatePhaseOutRemaining,
  calculateProgressiveBracketTax,
  percentBpOfCents,
} from '../modules/tax-rules/tax-math.js';

let app: FastifyInstance;

async function signInAs(email: string): Promise<{ cookie: string }> {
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
  return { cookie: cookieHeader.split(';')[0] };
}

beforeAll(async () => {
  await pool.query(
    'DROP TABLE IF EXISTS tax_year_rules, credit_memos, payment_allocations, payments, recurring_billing_schedules, billed_work_locks, invoice_lines, invoices, proposal_items, proposal_packages, proposals, client_services, catalog_tickets, services, appointment_attendees, appointments, payroll_lines, payroll_runs, payroll_schedules, client_deadlines, deadline_rules, holidays, client_login_shares, client_logins, sender_rules, thread_projects, message_attachments, messages, reminder_logs, document_request_items, document_requests, document_versions, documents, notifications, approvals, saved_views, project_chat_mentions, project_chat, review_notes, project_participants, task_checklist_items, task_links, tasks, project_sections, projects, repeat_schedules, template_suggestions, template_client_items, template_checklist_items, template_task_links, template_tasks, template_sections, template_versions, templates, activity, pinned_notes, contact_log, payment_authorizations, owner_year_results, taggings, tags, custom_field_values, custom_fields, recent_clients, favorites, client_group_members, client_groups, client_team, client_relationships, client_filing_states, client_addresses, client_contacts, retired_client_ids, clients, job_runs, request_keys, audit_log, settings, sessions, staff_preferences, access_grant_clients, access_grants, role_permissions, staff, schema_migrations CASCADE'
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

describe('Phase 9: Shared Tax Rules Engine & Whole-Cent Math', () => {
  it('computes whole-cent percentages, progressive brackets, wage caps, and phase-outs deterministically', () => {
    // Fractional basis points (NJ 6.625% = 662.5 bp on $100.00 = $6.63 rounded half-up)
    expect(percentBpOfCents(10000, 662.5)).toBe(663);
    expect(percentBpOfCents(0, 1000)).toBe(0);

    // Wage base cap: YTD $180,000 + current $10,000 with $184,500 cap => $4,500 taxable
    expect(applyWageBaseCap(18_000_000, 1_000_000, 18_450_000)).toBe(450_000);
    expect(applyWageBaseCap(18_500_000, 1_000_000, 18_450_000)).toBe(0);

    // Linear phase-out
    expect(calculatePhaseOutRemaining(15_000_000, 20_000_000, 25_000_000, 1_000_000)).toBe(1_000_000);
    expect(calculatePhaseOutRemaining(22_500_000, 20_000_000, 25_000_000, 1_000_000)).toBe(500_000);
    expect(calculatePhaseOutRemaining(26_000_000, 20_000_000, 25_000_000, 1_000_000)).toBe(0);

    // Progressive brackets: $30,000 taxable across 10% up to $12,400 and 12% above
    const prog = calculateProgressiveBracketTax(3_000_000, [
      { upToCents: 1_240_000, rateBp: 1000 },
      { upToCents: 5_040_000, rateBp: 1200 },
    ]);
    expect(prog.totalCents).toBe(124_000 + 211_200);
    expect(prog.marginalRateBp).toBe(1200);
    expect(prog.breakdown).toHaveLength(2);
  });

  it('lists seeded Federal confirmed rules and unconfirmed state rules, and enforces Admin/Partner confirmation rights', async () => {
    const admin = await signInAs('alex.morgan@example.com');
    const lead = await signInAs('maya.chen@example.com');

    const listRes = await app.inject({
      method: 'GET',
      url: '/api/tax-rules',
      headers: { cookie: admin.cookie },
    });
    expect(listRes.statusCode).toBe(200);
    const items = listRes.json().items as Array<{
      id: string;
      jurisdiction: string;
      confirmed: boolean;
      ruleKey: string;
    }>;
    expect(items.some((r) => r.jurisdiction === 'FED' && r.confirmed)).toBe(true);
    expect(items.some((r) => r.jurisdiction === 'NJ' && !r.confirmed)).toBe(true);

    // Lead cannot create or confirm tax rules
    const leadCreate = await app.inject({
      method: 'POST',
      url: '/api/tax-rules',
      headers: { cookie: lead.cookie },
      payload: {
        taxYear: 2026,
        jurisdiction: 'TX',
        domain: 'sales_tax',
        ruleKey: 'tx_state_sales_rate',
        title: 'Texas State Sales Tax Rate (2026)',
        rulesJson: { baseRateBp: 625 },
      },
    });
    expect(leadCreate.statusCode).toBe(403);

    // Admin creates TX rule (starts unconfirmed), confirms it, then updates it (resets confirmation)
    const createRes = await app.inject({
      method: 'POST',
      url: '/api/tax-rules',
      headers: { cookie: admin.cookie },
      payload: {
        taxYear: 2026,
        jurisdiction: 'TX',
        domain: 'sales_tax',
        ruleKey: 'tx_state_sales_rate_test',
        title: 'Texas State Sales Tax Rate (2026)',
        rulesJson: { baseRateBp: 625 },
        sourceUrl: 'https://comptroller.texas.gov/taxes/sales/',
      },
    });
    expect(createRes.statusCode).toBe(201);
    const created = createRes.json() as { id: string; confirmed: boolean };
    expect(created.confirmed).toBe(false);

    const leadConfirm = await app.inject({
      method: 'POST',
      url: `/api/tax-rules/${created.id}/confirm`,
      headers: { cookie: lead.cookie },
      payload: {},
    });
    expect(leadConfirm.statusCode).toBe(403);

    const confirmRes = await app.inject({
      method: 'POST',
      url: `/api/tax-rules/${created.id}/confirm`,
      headers: { cookie: admin.cookie },
      payload: { notes: 'Verified against Texas Comptroller.' },
    });
    expect(confirmRes.statusCode).toBe(200);
    expect(confirmRes.json().confirmed).toBe(true);
    expect(confirmRes.json().confirmedByName).toBe('Alex Morgan');

    // Updating the rule resets confirmation so it must be re-verified
    const updateRes = await app.inject({
      method: 'POST',
      url: '/api/tax-rules',
      headers: { cookie: admin.cookie },
      payload: {
        taxYear: 2026,
        jurisdiction: 'TX',
        domain: 'sales_tax',
        ruleKey: 'tx_state_sales_rate_test',
        title: 'Texas State Sales Tax Rate (2026) Updated',
        rulesJson: { baseRateBp: 625, maxLocalBp: 200 },
      },
    });
    expect(updateRes.statusCode).toBe(201);
    expect(updateRes.json().confirmed).toBe(false);
    expect(updateRes.json().version).toBe(3);
  });

  it('previews 2026 Federal income tax calculation from stored rules', async () => {
    const lead = await signInAs('maya.chen@example.com');
    const res = await app.inject({
      method: 'POST',
      url: '/api/tax-rules/calculate-preview',
      headers: { cookie: lead.cookie },
      payload: {
        taxYear: 2026,
        filingStatus: 'mfj',
        grossIncomeCents: 18_500_000, // $185,000
        applyStandardDeduction: true,
      },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as {
      ruleConfirmed: boolean;
      standardDeductionCents: number;
      taxableIncomeCents: number;
      result: { totalCents: number; marginalRateBp: number };
    };
    expect(body.ruleConfirmed).toBe(true);
    expect(body.standardDeductionCents).toBe(3_220_000);
    expect(body.taxableIncomeCents).toBe(15_280_000);
    expect(body.result.marginalRateBp).toBe(2200);
    expect(body.result.totalCents).toBeGreaterThan(2_000_000);
  });
});

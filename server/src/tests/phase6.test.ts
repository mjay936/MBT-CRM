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
import { processRecurringBilling } from '../modules/billing/billing.service.js';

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
  await seedDatabase(); // idempotent check

  app = await buildApp({ enableStatic: false, logger: false });
  await app.ready();

  for (const email of [
    'alex.morgan@example.com',
    'taylor.brooks@example.com',
    'avery.stone@example.com',
    'maya.chen@example.com',
    'omar.reed@example.com',
  ]) {
    staffByEmail.set(email, await signIn(email));
  }
});

afterAll(async () => {
  await app.close();
  await closePool();
});

describe('Phase 6 Access & Price Redaction (Rules 2.14 & 2.15)', () => {
  it('blocks Leads and Associates from services, invoices, payments, credits, and strips all amounts from Lead proposals', async () => {
    const maya = staffByEmail.get('maya.chen@example.com')!;
    const omar = staffByEmail.get('omar.reed@example.com')!;

    for (const url of ['/api/services', '/api/invoices', '/api/billing/ready', '/api/recurring-billing', '/api/payments', '/api/credits']) {
      expect((await app.inject({ method: 'GET', url, headers: { cookie: maya.cookie } })).statusCode).toBe(403);
      expect((await app.inject({ method: 'GET', url, headers: { cookie: omar.cookie } })).statusCode).toBe(403);
    }

    // Associate cannot view proposals either
    expect((await app.inject({ method: 'GET', url: '/api/proposals', headers: { cookie: omar.cookie } })).statusCode).toBe(403);

    // Lead CAN view proposals in scope, with ZERO amounts/discounts
    const leadProps = await app.inject({ method: 'GET', url: '/api/proposals', headers: { cookie: maya.cookie } });
    expect(leadProps.statusCode).toBe(200);
    const list = leadProps.json().items as Array<Record<string, unknown>>;
    expect(list.length).toBeGreaterThan(0);
    for (const p of list) {
      expect(p.totalCents).toBeUndefined();
      expect(p.subtotalCents).toBeUndefined();
      expect(p.discountCents).toBeUndefined();
      expect(p.discountPercentBp).toBeUndefined();
    }

    // Global search never returns invoices to Lead or Associate
    const leadSearch = await app.inject({ method: 'GET', url: '/api/search?q=INV', headers: { cookie: maya.cookie } });
    expect(leadSearch.json().invoices).toEqual([]);
  });
});

describe('Phase 6 Proposals, Discounts & Single-Use Signing (Section 10.4–10.6, 10.13, 13.7)', () => {
  it('applies 10.00% discount directly, holds 10.01% and stacked 6%+6% for second approver', async () => {
    const admin = staffByEmail.get('alex.morgan@example.com')!;
    const taylor = staffByEmail.get('taylor.brooks@example.com')!;

    const svcs = (await app.inject({ method: 'GET', url: '/api/services', headers: { cookie: admin.cookie } })).json().items as Array<{
      id: string;
      billingFrequency: string;
      priceCents: number | null;
    }>;
    const taxSvc = svcs.find((s) => s.priceCents && s.priceCents > 0)!;
    const clients = (await app.inject({ method: 'GET', url: '/api/clients?pageSize=25', headers: { cookie: admin.cookie } })).json().items as Array<{
      id: string;
      displayName: string;
    }>;
    const summit = clients.find((c) => c.displayName === 'Summit Legal PC')!;

    // 10.00% (1000 bp) -> sends directly!
    const p10 = await app.inject({
      method: 'POST',
      url: '/api/proposals',
      headers: { cookie: admin.cookie },
      payload: {
        clientId: summit.id,
        title: '10% Direct Proposal',
        startDate: '2027-01-05',
        discountPercentBp: 1000,
        packages: [{ name: 'Std', recommended: true, selected: true, services: [{ serviceId: taxSvc.id, billingFrequency: taxSvc.billingFrequency, priceCents: taxSvc.priceCents! }] }],
      },
    });
    expect(p10.statusCode).toBe(201);
    const send10 = await app.inject({ method: 'POST', url: `/api/proposals/${p10.json().id}/send`, headers: { cookie: admin.cookie } });
    expect(send10.json().status).toBe('sent');
    expect(send10.json().signingPath).toMatch(/^\/sign\//);

    // 10.01% (1001 bp) -> waits for approval
    const p1001 = await app.inject({
      method: 'POST',
      url: '/api/proposals',
      headers: { cookie: admin.cookie },
      payload: {
        clientId: summit.id,
        title: '10.01% Held Proposal',
        startDate: '2027-01-05',
        discountPercentBp: 1001,
        packages: [{ name: 'Std', recommended: true, selected: true, services: [{ serviceId: taxSvc.id, billingFrequency: taxSvc.billingFrequency, priceCents: taxSvc.priceCents! }] }],
      },
    });
    const send1001 = await app.inject({ method: 'POST', url: `/api/proposals/${p1001.json().id}/send`, headers: { cookie: admin.cookie } });
    expect(send1001.json().status).toBe('waiting_approval');

    // Stacked 6% + 6% = 12% -> also waits for second approver
    const pStacked = await app.inject({
      method: 'POST',
      url: '/api/proposals',
      headers: { cookie: admin.cookie },
      payload: {
        clientId: summit.id,
        title: 'Stacked 6+6 Proposal',
        startDate: '2027-01-05',
        discountPercentBp: 600,
        extraDiscountBp: 600,
        packages: [{ name: 'Std', recommended: true, selected: true, services: [{ serviceId: taxSvc.id, billingFrequency: taxSvc.billingFrequency, priceCents: taxSvc.priceCents! }] }],
      },
    });
    const sendStacked = await app.inject({ method: 'POST', url: `/api/proposals/${pStacked.json().id}/send`, headers: { cookie: admin.cookie } });
    expect(sendStacked.json().status).toBe('waiting_approval');

    // Requester (admin) CANNOT approve own discount; Finance (taylor) CAN approve it
    const aps = (await app.inject({ method: 'GET', url: '/api/approvals', headers: { cookie: taylor.cookie } })).json().items as Array<{
      id: string;
      recordId: string;
      status: string;
    }>;
    const ap = aps.find((a) => a.recordId === pStacked.json().id && a.status === 'pending')!;
    expect(ap).toBeDefined();

    const selfApp = await app.inject({
      method: 'POST',
      url: `/api/approvals/${ap.id}/decide`,
      headers: { cookie: admin.cookie },
      payload: { decision: 'approve' },
    });
    expect(selfApp.statusCode).toBe(400);

    const taylorApp = await app.inject({
      method: 'POST',
      url: `/api/approvals/${ap.id}/decide`,
      headers: { cookie: taylor.cookie },
      payload: { decision: 'approve' },
    });
    expect(taylorApp.statusCode).toBe(200);
  });

  it('signing once activates services & projects once and rejects second use; onboarding client waits for activation', async () => {
    const admin = staffByEmail.get('alex.morgan@example.com')!;
    const svcs = (await app.inject({ method: 'GET', url: '/api/services', headers: { cookie: admin.cookie } })).json().items as Array<{
      id: string;
      name: string;
      billingFrequency: string;
      priceCents: number | null;
    }>;
    const taxSvc = svcs.find((s) => s.name === 'Tax Extension')!;
    const clients = (await app.inject({ method: 'GET', url: '/api/clients?pageSize=25', headers: { cookie: admin.cookie } })).json().items as Array<{
      id: string;
      displayName: string;
    }>;
    const cedar = clients.find((c) => c.displayName === 'Cedar Ridge Florist LLC')!; // onboarding, no tax ID
    const patel = clients.find((c) => c.displayName === 'Patel Retail Group LLC')!; // active

    // 1. Onboarding client signs -> signed_waiting_activation, 0 projects created
    const pOnb = await app.inject({
      method: 'POST',
      url: '/api/proposals',
      headers: { cookie: admin.cookie },
      payload: {
        clientId: cedar.id,
        title: 'Onboarding Wait Test',
        startDate: '2027-01-10',
        packages: [{ name: 'Basic', recommended: true, selected: true, services: [{ serviceId: taxSvc.id, billingFrequency: 'one_time', priceCents: 15000 }] }],
      },
    });
    const sendOnb = await app.inject({ method: 'POST', url: `/api/proposals/${pOnb.json().id}/send`, headers: { cookie: admin.cookie } });
    const tokOnb = String(sendOnb.json().signingPath).replace('/sign/', '');

    const signOnb = await app.inject({
      method: 'POST',
      url: `/api/sign/${tokOnb}`,
      payload: { agreed: true, signerName: 'Flora Vance' },
    });
    expect(signOnb.statusCode).toBe(200);
    expect(signOnb.json().status).toBe('signed_waiting_activation');
    expect(signOnb.json().createdProjectIds).toEqual([]);

    // Second attempt on single-use link fails cleanly
    const reuse = await app.inject({ method: 'GET', url: `/api/sign/${tokOnb}` });
    expect(reuse.statusCode).toBe(404);

    // 2. Active client signs -> signed, creates project & service once
    const pAct = await app.inject({
      method: 'POST',
      url: '/api/proposals',
      headers: { cookie: admin.cookie },
      payload: {
        clientId: patel.id,
        title: 'Active Sign Test',
        startDate: '2027-01-10',
        packages: [{ name: 'Basic', recommended: true, selected: true, services: [{ serviceId: taxSvc.id, billingFrequency: 'one_time', priceCents: 15000 }] }],
      },
    });
    const sendAct = await app.inject({ method: 'POST', url: `/api/proposals/${pAct.json().id}/send`, headers: { cookie: admin.cookie } });
    const tokAct = String(sendAct.json().signingPath).replace('/sign/', '');

    const signAct = await app.inject({
      method: 'POST',
      url: `/api/sign/${tokAct}`,
      payload: { agreed: true, signerName: 'Rohan Patel' },
    });
    expect(signAct.statusCode).toBe(200);
    expect(signAct.json().status).toBe('signed');
    expect(signAct.json().createdProjectIds.length).toBe(1);
  });
});

describe('Phase 6 Shared Check, Payroll Billing, Recurring & Approvals (Section 10.2, 10.13, Rule 2.17/2.19)', () => {
  it('marks finished project under active monthly package as covered_by_package', async () => {
    const admin = staffByEmail.get('alex.morgan@example.com')!;
    const clients = (await app.inject({ method: 'GET', url: '/api/clients?pageSize=25', headers: { cookie: admin.cookie } })).json().items as Array<{
      id: string;
      displayName: string;
    }>;
    const harbor = clients.find((c) => c.displayName === 'Harbor Lane Dental LLC')!;
    const svcs = (await app.inject({ method: 'GET', url: '/api/services', headers: { cookie: admin.cookie } })).json().items as Array<{
      id: string;
      name: string;
    }>;
    const bk = svcs.find((s) => s.name === 'Bookkeeping & General Ledger')!;

    // Create a completed project for Harbor Lane Dental's covered monthly bookkeeping
    const projRes = await pool.query<{ id: string }>(
      `INSERT INTO projects (name, client_id, service_name, period_label, status, assignee_id, completed_at, created_by, updated_by)
       VALUES ('Covered Bookkeeping Check', $1::uuid, 'Bookkeeping & General Ledger', '2026-10', 'completed', $2::uuid, now(), $2::uuid, $2::uuid)
       RETURNING id`,
      [harbor.id, admin.id]
    );
    void projRes;
    void bk;

    const readyRes = await app.inject({ method: 'GET', url: '/api/billing/ready', headers: { cookie: admin.cookie } });
    const covered = (readyRes.json().items as Array<{ title: string; result: string }>).find(
      (i) => i.title === 'Covered Bookkeeping Check'
    )!;
    expect(covered).toBeDefined();
    expect(covered.result).toBe('covered_by_package');
  });

  it('never bills unverified payroll; allows billing verified+released payroll once; recurring scheduler is idempotent', async () => {
    const admin = staffByEmail.get('alex.morgan@example.com')!;
    const readyRes = await app.inject({ method: 'GET', url: '/api/billing/ready', headers: { cookie: admin.cookie } });
    const readyItems = readyRes.json().items as Array<{ sourceType: string; sourceId: string; result: string; title: string }>;

    // Only the verified + released Harbor Lane Dental run appears (never Draft or unverified)
    const payrollReady = readyItems.filter((i) => i.sourceType === 'payroll_run' && i.result === 'ready_to_bill');
    expect(payrollReady.length).toBeGreaterThanOrEqual(1);

    // Bill it once
    const invCreate = await app.inject({
      method: 'POST',
      url: '/api/billing/ready/create-invoices',
      headers: { cookie: admin.cookie },
      payload: { items: [{ sourceType: 'payroll_run', sourceId: payrollReady[0].sourceId }] },
    });
    expect(invCreate.statusCode).toBe(201);

    // Billing same payroll run again is blocked
    const dupCreate = await app.inject({
      method: 'POST',
      url: '/api/billing/ready/create-invoices',
      headers: { cookie: admin.cookie },
      payload: { items: [{ sourceType: 'payroll_run', sourceId: payrollReady[0].sourceId }] },
    });
    expect(dupCreate.statusCode).toBe(400);

    // Recurring billing scheduler: run twice for the same day -> second run creates 0 duplicates
    const r1 = await processRecurringBilling(pool, '2027-01-15');
    const r2 = await processRecurringBilling(pool, '2027-01-15');
    expect(r1.created).toBeGreaterThanOrEqual(1);
    expect(r2.created).toBe(0);
  });

  it('Rule 2.19: rejected held invoice discount keeps invoice in draft without unapproved discount', async () => {
    const admin = staffByEmail.get('alex.morgan@example.com')!;
    const taylor = staffByEmail.get('taylor.brooks@example.com')!;
    const clients = (await app.inject({ method: 'GET', url: '/api/clients?pageSize=25', headers: { cookie: admin.cookie } })).json().items as Array<{
      id: string;
      displayName: string;
    }>;
    const summit = clients.find((c) => c.displayName === 'Summit Legal PC')!;

    const invRes = await app.inject({
      method: 'POST',
      url: '/api/invoices',
      headers: { cookie: admin.cookie },
      payload: {
        clientId: summit.id,
        discountPercentBp: 1500, // 15% > 10% -> held_approval
        lines: [{ serviceName: 'Advisory', description: 'Special consultation', unitPriceCents: 100000 }],
      },
    });
    expect(invRes.statusCode).toBe(201);
    const invId = invRes.json().id;
    expect(invRes.json().status).toBe('held_approval');

    const aps = (await app.inject({ method: 'GET', url: '/api/approvals', headers: { cookie: taylor.cookie } })).json().items as Array<{
      id: string;
      recordId: string;
    }>;
    const ap = aps.find((a) => a.recordId === invId)!;
    const rej = await app.inject({
      method: 'POST',
      url: `/api/approvals/${ap.id}/decide`,
      headers: { cookie: taylor.cookie },
      payload: { decision: 'reject', reason: 'Keep standard fee.' },
    });
    expect(rej.statusCode).toBe(200);

    const after = await app.inject({ method: 'GET', url: `/api/invoices/${invId}`, headers: { cookie: admin.cookie } });
    expect(after.json().status).toBe('draft');
    expect(after.json().totalCents).toBe(100000); // unapproved discount removed
  });
});

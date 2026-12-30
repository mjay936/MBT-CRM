import { todayInFirmTz } from '@muse/shared';
import type pg from 'pg';
import { addDaysIso } from '../modules/work/repeat.js';

const APPENDIX_A_SERVICES: ReadonlyArray<{
  name: string;
  category: string;
  billingFrequency: 'one_time' | 'monthly' | 'quarterly' | 'yearly' | 'per_payroll';
  priceCents: number | null;
  templateTitle?: string;
}> = [
  { name: 'Bookkeeping & General Ledger', category: 'Bookkeeping', billingFrequency: 'monthly', priceCents: 65000, templateTitle: 'Monthly bookkeeping close' },
  { name: 'Payroll Services', category: 'Payroll', billingFrequency: 'per_payroll', priceCents: 12500, templateTitle: 'Biweekly or semimonthly payroll run' },
  { name: 'Cash Flow Management', category: 'Advisory', billingFrequency: 'monthly', priceCents: 45000 },
  { name: 'Business Tax Preparation', category: 'Business tax', billingFrequency: 'yearly', priceCents: 185000, templateTitle: 'S-corporation tax return (Form 1120-S)' },
  { name: 'Sales Tax Compliance', category: 'Sales tax and compliance', billingFrequency: 'monthly', priceCents: 22500, templateTitle: 'Monthly sales tax filing' },
  { name: 'New Business Formation', category: 'Client onboarding', billingFrequency: 'one_time', priceCents: 75000, templateTitle: 'New business formation and EIN' },
  { name: 'Initial Consultation', category: 'Advisory', billingFrequency: 'one_time', priceCents: 0 },
  { name: 'Individual Tax Preparation', category: 'Individual tax', billingFrequency: 'yearly', priceCents: 55000, templateTitle: 'Individual tax return (Form 1040)' },
  { name: 'Estate & Trust Tax Preparation', category: 'Individual tax', billingFrequency: 'yearly', priceCents: 220000 },
  { name: 'Nonprofit Tax Preparation', category: 'Business tax', billingFrequency: 'yearly', priceCents: 165000 },
  { name: 'Quarterly Estimated Taxes', category: 'Individual tax', billingFrequency: 'quarterly', priceCents: 25000, templateTitle: 'Quarterly estimated taxes' },
  { name: '1099 Filing', category: 'Payroll', billingFrequency: 'yearly', priceCents: 35000, templateTitle: 'Annual 1099-NEC preparation' },
  { name: 'Tax Extension', category: 'Business tax', billingFrequency: 'one_time', priceCents: 15000 },
  { name: 'Amended Return', category: 'Business tax', billingFrequency: 'one_time', priceCents: null },
  { name: 'Additional State Return', category: 'Business tax', billingFrequency: 'yearly', priceCents: 35000 },
  { name: 'Penalty Abatement', category: 'Advisory', billingFrequency: 'one_time', priceCents: null },
  { name: 'Audit Representation', category: 'Advisory', billingFrequency: 'one_time', priceCents: null },
  { name: 'Year End Payroll Filings', category: 'Payroll', billingFrequency: 'yearly', priceCents: 42500, templateTitle: 'Year-end W-2 and W-3 filings' },
];

export async function seedPhase6Data(client: pg.PoolClient): Promise<void> {
  const adminRes = await client.query<{ id: string }>(`SELECT id FROM staff WHERE email = 'alex.morgan@example.com'`);
  if (adminRes.rows.length === 0) return;
  const adminId = adminRes.rows[0].id;

  const taylorRes = await client.query<{ id: string }>(`SELECT id FROM staff WHERE email = 'taylor.brooks@example.com'`);
  const taylorId = taylorRes.rows[0]?.id ?? adminId;

  const tplMap = new Map<string, string>();
  const tRes = await client.query<{ id: string; name: string }>(`SELECT id, name FROM templates`);
  for (const r of tRes.rows) tplMap.set(r.name.toLowerCase(), r.id);

  // 1. Seed all 18 Appendix A services (marked price_confirmed=false "To be confirmed")
  const svcMap = new Map<string, string>();
  for (const s of APPENDIX_A_SERVICES) {
    const tplId = s.templateTitle ? tplMap.get(s.templateTitle.toLowerCase()) ?? null : null;
    const res = await client.query<{ id: string }>(
      `INSERT INTO services (name, category, billing_frequency, price_cents, price_confirmed, template_id, active, created_by, updated_by)
       VALUES ($1::text, $2::text, $3::text, $4::int, false, $5::uuid, true, $6::uuid, $6::uuid)
       ON CONFLICT (name) DO UPDATE
         SET category = EXCLUDED.category,
             template_id = COALESCE(services.template_id, EXCLUDED.template_id)
       RETURNING id`,
      [s.name, s.category, s.billingFrequency, s.priceCents, tplId, adminId]
    );
    svcMap.set(s.name, res.rows[0].id);
  }

  const clientMap = new Map<string, string>();
  const cRes = await client.query<{ id: string; display_name: string }>(`SELECT id, display_name FROM clients WHERE deleted_at IS NULL`);
  for (const r of cRes.rows) clientMap.set(r.display_name, r.id);

  const harborId = clientMap.get('Harbor Lane Dental LLC');
  const bakeryId = clientMap.get('Bluebird Bakery LLC');
  const patelId = clientMap.get('Patel Retail Group LLC');
  const summitId = clientMap.get('Summit Legal PC');
  const today = todayInFirmTz();

  // 2. Seed agreed client_services + proposals + invoices + payments + recurring schedules (idempotent)
  const existingInv = await client.query<{ count: string }>(`SELECT COUNT(*)::text AS count FROM invoices`);
  if (Number(existingInv.rows[0].count) === 0 && harborId && bakeryId && patelId && summitId) {
    const bkId = svcMap.get('Bookkeeping & General Ledger')!;
    const payId = svcMap.get('Payroll Services')!;
    const salesTaxId = svcMap.get('Sales Tax Compliance')!;
    const bizTaxId = svcMap.get('Business Tax Preparation')!;

    // Harbor Lane Dental: monthly bookkeeping package + per-run payroll
    await client.query(
      `INSERT INTO client_services (client_id, service_id, billing_frequency, agreed_price_cents, package_name, starts_on, active, created_by, updated_by)
       VALUES
         ($1::uuid, $2::uuid, 'monthly', 65000, 'Complete Care Package', $4::date, true, $5::uuid, $5::uuid),
         ($1::uuid, $3::uuid, 'per_payroll', 12500, NULL, $4::date, true, $5::uuid, $5::uuid)`,
      [harborId, bkId, payId, addDaysIso(today, -60), adminId]
    );

    // Bluebird Bakery: monthly sales tax + monthly bookkeeping
    await client.query(
      `INSERT INTO client_services (client_id, service_id, billing_frequency, agreed_price_cents, package_name, starts_on, active, created_by, updated_by)
       VALUES
         ($1::uuid, $2::uuid, 'monthly', 22500, 'Standard Package', $4::date, true, $5::uuid, $5::uuid),
         ($1::uuid, $3::uuid, 'monthly', 65000, 'Standard Package', $4::date, true, $5::uuid, $5::uuid)`,
      [bakeryId, salesTaxId, bkId, addDaysIso(today, -45), adminId]
    );

    // Sample Proposals (1 signed, 1 draft)
    const p1 = await client.query<{ id: string }>(
      `INSERT INTO proposals (
         client_id, title, status, start_date, signer_name, signer_email, intro_message,
         engagement_terms, subtotal_cents, discount_percent_bp, discount_cents, tax_cents, total_cents,
         sent_at, signed_at, signed_by_name, applied_at, created_by, updated_by
       ) VALUES (
         $1::uuid, '2026–2027 Accounting & Payroll Engagement', 'signed', $2::date, 'Dr. Elena Park', 'elena.park@example.com',
         'Thank you for choosing MUSE MBT Accounting LLP.',
         'Simulated engagement letter terms for Harbor Lane Dental LLC.',
         77500, 0, 0, 0, 77500,
         now() - interval '35 days', now() - interval '34 days', 'Dr. Elena Park', now() - interval '34 days', $3::uuid, $3::uuid
       ) RETURNING id`,
      [harborId, addDaysIso(today, -34), adminId]
    );
    const pkg1 = await client.query<{ id: string }>(
      `INSERT INTO proposal_packages (proposal_id, name, recommended, selected, sort_order)
       VALUES ($1::uuid, 'Complete Care Package', true, true, 0) RETURNING id`,
      [p1.rows[0].id]
    );
    await client.query(
      `INSERT INTO proposal_items (proposal_id, package_id, service_id, billing_frequency, price_cents, is_addon, selected)
       VALUES ($1::uuid, $2::uuid, $3::uuid, 'monthly', 65000, false, true)`,
      [p1.rows[0].id, pkg1.rows[0].id, bkId]
    );

    const p2 = await client.query<{ id: string }>(
      `INSERT INTO proposals (
         client_id, title, status, start_date, signer_name, signer_email, intro_message,
         engagement_terms, subtotal_cents, discount_percent_bp, discount_cents, tax_cents, total_cents,
         created_by, updated_by
       ) VALUES (
         $1::uuid, 'FY2026 Corporate Tax Engagement', 'draft', $2::date, 'Rohan Patel', 'rohan.patel@example.com',
         'Annual partnership tax & multi-state compliance.',
         'Simulated engagement letter terms for Patel Retail Group LLC.',
         185000, 500, 9250, 0, 175750, $3::uuid, $3::uuid
       ) RETURNING id`,
      [patelId, addDaysIso(today, 5), adminId]
    );
    const pkg2 = await client.query<{ id: string }>(
      `INSERT INTO proposal_packages (proposal_id, name, recommended, selected, sort_order)
       VALUES ($1::uuid, 'Standard Tax', true, true, 0) RETURNING id`,
      [p2.rows[0].id]
    );
    await client.query(
      `INSERT INTO proposal_items (proposal_id, package_id, service_id, billing_frequency, price_cents, is_addon, selected)
       VALUES ($1::uuid, $2::uuid, $3::uuid, 'yearly', 185000, false, true)`,
      [p2.rows[0].id, pkg2.rows[0].id, bizTaxId]
    );

    // Sample Invoices (INV-1001 paid, INV-1002 sent/open, INV-1003 overdue)
    const inv1 = await client.query<{ id: string }>(
      `INSERT INTO invoices (
         invoice_number, client_id, issue_date, due_date, status,
         subtotal_cents, discount_percent_bp, discount_cents, tax_cents, total_cents, paid_cents, sent_at, created_by, updated_by
       ) VALUES (
         'INV-' || nextval('invoice_number_seq'), $1::uuid, $2::date, $3::date, 'paid',
         65000, 0, 0, 0, 65000, 65000, now() - interval '25 days', $4::uuid, $4::uuid
       ) RETURNING id`,
      [harborId, addDaysIso(today, -25), addDaysIso(today, -10), adminId]
    );
    await client.query(
      `INSERT INTO invoice_lines (invoice_id, service_id, service_name, description, period_label, quantity, unit_price_cents, discount_cents, line_total_cents, tax_cents, sort_order)
       VALUES ($1::uuid, $2::uuid, 'Bookkeeping & General Ledger', 'Monthly bookkeeping – Nov 2026', '2026-11', 1, 65000, 0, 65000, 0, 0)`,
      [inv1.rows[0].id, bkId]
    );
    await client.query(
      `INSERT INTO billed_work_locks (client_id, service_id, period_label, invoice_id) VALUES ($1::uuid, $2::uuid, '2026-11', $3::uuid)`,
      [harborId, bkId, inv1.rows[0].id]
    );

    const payRec = await client.query<{ id: string }>(
      `INSERT INTO payments (client_id, method, amount_cents, payment_date, reference, note, created_by, updated_by)
       VALUES ($1::uuid, 'check', 65000, $2::date, 'CHK-4410', 'Check received for Nov 2026 bookkeeping.', $3::uuid, $3::uuid)
       RETURNING id`,
      [harborId, addDaysIso(today, -12), taylorId]
    );
    await client.query(
      `INSERT INTO payment_allocations (payment_id, invoice_id, amount_cents) VALUES ($1::uuid, $2::uuid, 65000)`,
      [payRec.rows[0].id, inv1.rows[0].id]
    );

    const inv2 = await client.query<{ id: string }>(
      `INSERT INTO invoices (
         invoice_number, client_id, issue_date, due_date, status,
         subtotal_cents, discount_percent_bp, discount_cents, tax_cents, total_cents, paid_cents, sent_at, created_by, updated_by
       ) VALUES (
         'INV-' || nextval('invoice_number_seq'), $1::uuid, $2::date, $3::date, 'sent',
         185000, 0, 0, 0, 185000, 0, now() - interval '3 days', $4::uuid, $4::uuid
       ) RETURNING id`,
      [summitId, addDaysIso(today, -3), addDaysIso(today, 12), adminId]
    );
    await client.query(
      `INSERT INTO invoice_lines (invoice_id, service_id, service_name, description, period_label, quantity, unit_price_cents, discount_cents, line_total_cents, tax_cents, sort_order)
       VALUES ($1::uuid, $2::uuid, 'Business Tax Preparation', 'FY2026 Form 1120 preparation', 'FY2026', 1, 185000, 0, 185000, 0, 0)`,
      [inv2.rows[0].id, bizTaxId]
    );

    const inv3 = await client.query<{ id: string }>(
      `INSERT INTO invoices (
         invoice_number, client_id, issue_date, due_date, status,
         subtotal_cents, discount_percent_bp, discount_cents, tax_cents, total_cents, paid_cents, sent_at, created_by, updated_by
       ) VALUES (
         'INV-' || nextval('invoice_number_seq'), $1::uuid, $2::date, $3::date, 'overdue',
         22500, 0, 0, 0, 22500, 0, now() - interval '28 days', $4::uuid, $4::uuid
       ) RETURNING id`,
      [bakeryId, addDaysIso(today, -28), addDaysIso(today, -13), adminId]
    );
    await client.query(
      `INSERT INTO invoice_lines (invoice_id, service_id, service_name, description, period_label, quantity, unit_price_cents, discount_cents, line_total_cents, tax_cents, sort_order)
       VALUES ($1::uuid, $2::uuid, 'Sales Tax Compliance', 'Sales tax filing – Nov 2026', '2026-11', 1, 22500, 0, 22500, 0, 0)`,
      [inv3.rows[0].id, salesTaxId]
    );

    // Recurring billing schedules
    await client.query(
      `INSERT INTO recurring_billing_schedules (
         client_id, service_id, frequency, amount_cents, discount_percent_bp,
         next_bill_date, send_mode, status, last_invoice_id, proposal_id, created_by, updated_by
       ) VALUES
         ($1::uuid, $2::uuid, 'monthly', 65000, 0, $3::date, 'keep_as_draft', 'active', $4::uuid, $5::uuid, $6::uuid, $6::uuid),
         ($7::uuid, $8::uuid, 'monthly', 22500, 0, $3::date, 'keep_as_draft', 'active', $9::uuid, NULL, $6::uuid, $6::uuid)`,
      [harborId, bkId, addDaysIso(today, 3), inv1.rows[0].id, p1.rows[0].id, adminId, bakeryId, salesTaxId, inv3.rows[0].id]
    );

    // Catalog ticket example (Rule 2.11)
    await client.query(
      `INSERT INTO catalog_tickets (requested_name, reason, status, requested_by)
       VALUES ('Multi-State Nexus Study', 'Needed for Patel Retail Group LLC expansion into CT.', 'open', $1::uuid)`,
      [taylorId]
    );
  }
}

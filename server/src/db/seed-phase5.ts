import { US_JURISDICTIONS, todayInFirmTz } from '@muse/shared';
import type pg from 'pg';
import { regenerateAllClientDeadlines } from '../modules/deadlines/deadlines.service.js';
import { addDaysIso } from '../modules/work/repeat.js';

const FEDERAL_HOLIDAYS: ReadonlyArray<{ date: string; name: string }> = [
  { date: '2026-01-01', name: "New Year's Day" },
  { date: '2026-01-19', name: 'Martin Luther King Jr. Day' },
  { date: '2026-02-16', name: "Presidents' Day" },
  { date: '2026-04-16', name: 'Emancipation Day (DC)' },
  { date: '2026-05-25', name: 'Memorial Day' },
  { date: '2026-06-19', name: 'Juneteenth' },
  { date: '2026-07-03', name: 'Independence Day (observed)' },
  { date: '2026-09-07', name: 'Labor Day' },
  { date: '2026-10-12', name: 'Columbus Day' },
  { date: '2026-11-11', name: 'Veterans Day' },
  { date: '2026-11-26', name: 'Thanksgiving Day' },
  { date: '2026-12-25', name: 'Christmas Day' },
  { date: '2027-01-01', name: "New Year's Day" },
  { date: '2027-01-18', name: 'Martin Luther King Jr. Day' },
  { date: '2027-02-15', name: "Presidents' Day" },
  { date: '2027-04-16', name: 'Emancipation Day (DC)' },
  { date: '2027-05-31', name: 'Memorial Day' },
  { date: '2027-06-18', name: 'Juneteenth (observed)' },
  { date: '2027-07-05', name: 'Independence Day (observed)' },
  { date: '2027-09-06', name: 'Labor Day' },
  { date: '2027-10-11', name: 'Columbus Day' },
  { date: '2027-11-11', name: 'Veterans Day' },
  { date: '2027-11-25', name: 'Thanksgiving Day' },
  { date: '2027-12-24', name: 'Christmas Day (observed)' },
];

export async function seedPhase5Data(client: pg.PoolClient): Promise<void> {
  const adminRes = await client.query<{ id: string }>(`SELECT id FROM staff WHERE email = 'alex.morgan@example.com'`);
  if (adminRes.rows.length === 0) return;
  const adminId = adminRes.rows[0].id;

  const staffMap = new Map<string, string>();
  const sRes = await client.query<{ id: string; email: string }>(`SELECT id, email FROM staff`);
  for (const r of sRes.rows) staffMap.set(r.email, r.id);

  const clientMap = new Map<string, string>();
  const cRes = await client.query<{ id: string; display_name: string }>(`SELECT id, display_name FROM clients WHERE deleted_at IS NULL`);
  for (const r of cRes.rows) clientMap.set(r.display_name, r.id);

  // 1. Holidays (2026 & 2027 Federal)
  for (const h of FEDERAL_HOLIDAYS) {
    await client.query(
      `INSERT INTO holidays (authority, holiday_date, name)
       VALUES ('FEDERAL', $1::date, $2::text)
       ON CONFLICT (authority, holiday_date) DO NOTHING`,
      [h.date, h.name]
    );
  }

  // 2. Federal starter deadline rules (Appendix D — confirmed as demo starters, UI still displays "Demo dates, not verified")
  const federalRules: Array<{
    formName: string;
    title: string;
    returnTypes: string[];
    taxes: string[];
    calcKind: string;
    extMonths: number;
    notes: string;
  }> = [
    {
      formName: 'Form 1040',
      title: 'Individual income tax return',
      returnTypes: ['1040'],
      taxes: [],
      calcKind: 'federal_1040',
      extMonths: 6,
      notes: '15th day of 4th month after tax year-end. Demo starter; requires tax pro sign-off.',
    },
    {
      formName: 'Form 1120',
      title: 'C-corporation income tax return',
      returnTypes: ['1120'],
      taxes: [],
      calcKind: 'federal_1120',
      extMonths: 6,
      notes: 'June 30 FYE uses 15th day of 3rd month (Sep 15) with 7-mo extension; others use 4th month + 6-mo extension.',
    },
    {
      formName: 'Form 1120-S',
      title: 'S-corporation income tax return',
      returnTypes: ['1120-S'],
      taxes: [],
      calcKind: 'federal_1120s',
      extMonths: 6,
      notes: '15th day of 3rd month after tax year-end (Mar 15 for calendar year).',
    },
    {
      formName: 'Form 1065',
      title: 'Partnership income tax return',
      returnTypes: ['1065'],
      taxes: [],
      calcKind: 'federal_1065',
      extMonths: 6,
      notes: '15th day of 3rd month after tax year-end (Mar 15 for calendar year).',
    },
    {
      formName: 'Form 941 (Q4)',
      title: 'Quarterly federal payroll tax return',
      returnTypes: [],
      taxes: ['Payroll'],
      calcKind: 'federal_941_q4',
      extMonths: 0,
      notes: 'Last day of month following Q4 (Jan 31, weekend/holiday adjusted).',
    },
    {
      formName: 'Form 940',
      title: 'Annual federal unemployment (FUTA) return',
      returnTypes: [],
      taxes: ['Payroll'],
      calcKind: 'federal_940',
      extMonths: 0,
      notes: 'Jan 31 following calendar year.',
    },
    {
      formName: 'W-2 / 1099-NEC',
      title: 'Annual wage & contractor statements',
      returnTypes: [],
      taxes: ['Payroll'],
      calcKind: 'federal_w2_1099',
      extMonths: 0,
      notes: 'Jan 31 following calendar year.',
    },
    {
      formName: 'Form 1040-ES',
      title: 'Estimated individual tax payments',
      returnTypes: ['1040'],
      taxes: [],
      calcKind: 'federal_1040_es',
      extMonths: 0,
      notes: 'Quarterly estimates: Apr 15, Jun 15, Sep 15, Jan 15.',
    },
  ];

  for (const r of federalRules) {
    await client.query(
      `INSERT INTO deadline_rules (
         authority, form_name, title, applies_to_return_types, applies_to_taxes,
         calc_kind, extension_months, weekend_holiday_rule, source_url, tax_year,
         confirmed, confirmed_by, confirmed_at, notes, created_by, updated_by
       ) VALUES (
         'FEDERAL', $1::text, $2::text, $3::text[], $4::text[],
         $5::text, $6::int, 'next_business_day', 'https://www.irs.gov/publications/p509', 2026,
         true, $7::uuid, now(), $8::text, $7::uuid, $7::uuid
       ) ON CONFLICT (authority, form_name, tax_year) DO NOTHING`,
      [r.formName, r.title, r.returnTypes, r.taxes, r.calcKind, r.extMonths, adminId, r.notes]
    );
  }

  // 3. State rules across ALL 50 states + DC (honestly UNCONFIRMED until tax pro confirms!)
  for (const j of US_JURISDICTIONS) {
    if (j.code === 'FEDERAL') continue;
    if (j.code === 'NJ') {
      await client.query(
        `INSERT INTO deadline_rules (authority, form_name, title, applies_to_taxes, calc_kind, extension_months, tax_year, confirmed, notes, created_by, updated_by)
         VALUES ('NJ', 'ST-50 / Sales Tax', 'NJ quarterly/monthly sales tax (unconfirmed)', ARRAY['Sales tax']::text[], 'state_quarterly_20', 0, 2026, false, 'Date not confirmed from state source yet.', $1::uuid, $1::uuid)
         ON CONFLICT (authority, form_name, tax_year) DO NOTHING`,
        [adminId]
      );
      await client.query(
        `INSERT INTO deadline_rules (authority, form_name, title, applies_to_taxes, calc_kind, extension_months, tax_year, confirmed, notes, created_by, updated_by)
         VALUES ('NJ', 'NJ Income Tax', 'NJ income tax filing (unconfirmed)', ARRAY['Income tax']::text[], 'state_annual_fye_plus_4m15d', 6, 2026, false, 'Date not confirmed from state source yet.', $1::uuid, $1::uuid)
         ON CONFLICT (authority, form_name, tax_year) DO NOTHING`,
        [adminId]
      );
    } else if (j.code === 'NY') {
      await client.query(
        `INSERT INTO deadline_rules (authority, form_name, title, applies_to_taxes, calc_kind, extension_months, tax_year, confirmed, notes, created_by, updated_by)
         VALUES ('NY', 'NY Income / Corp Tax', 'NY income/corporate tax filing (unconfirmed)', ARRAY['Income tax']::text[], 'state_annual_fye_plus_4m15d', 6, 2026, false, 'Date not confirmed from state source yet.', $1::uuid, $1::uuid)
         ON CONFLICT (authority, form_name, tax_year) DO NOTHING`,
        [adminId]
      );
    } else if (j.code === 'PA') {
      await client.query(
        `INSERT INTO deadline_rules (authority, form_name, title, applies_to_taxes, calc_kind, extension_months, tax_year, confirmed, notes, created_by, updated_by)
         VALUES ('PA', 'PA-3 Sales Tax', 'PA sales tax return (unconfirmed)', ARRAY['Sales tax']::text[], 'state_monthly_20', 0, 2026, false, 'Date not confirmed from state source yet.', $1::uuid, $1::uuid)
         ON CONFLICT (authority, form_name, tax_year) DO NOTHING`,
        [adminId]
      );
    } else {
      await client.query(
        `INSERT INTO deadline_rules (authority, form_name, title, applies_to_taxes, calc_kind, extension_months, tax_year, confirmed, notes, created_by, updated_by)
         VALUES ($1::text, $2::text, $3::text, ARRAY['Income tax']::text[], 'unconfirmed', 0, 2026, false, 'Date not confirmed. Requires confirmation from official state source.', $4::uuid, $4::uuid)
         ON CONFLICT (authority, form_name, tax_year) DO NOTHING`,
        [j.code, `${j.code} Annual Filing`, `${j.name} annual tax filing`, adminId]
      );
    }
  }

  // Generate client deadlines for tax year 2026
  await regenerateAllClientDeadlines(client, { taxYears: [2026], actorId: adminId });

  // 4. Payroll schedules, runs, and lines (idempotent guard)
  const existingRuns = await client.query<{ count: string }>(`SELECT COUNT(*)::text AS count FROM payroll_runs`);
  if (Number(existingRuns.rows[0].count) === 0) {
    const today = todayInFirmTz();
    const harborId = clientMap.get('Harbor Lane Dental LLC');
    const bakeryId = clientMap.get('Bluebird Bakery LLC');
    const northgateId = clientMap.get('Northgate Gas Station LLC');
    const mayaId = staffMap.get('maya.chen@example.com')!;
    const omarId = staffMap.get('omar.reed@example.com')!;
    const graceId = staffMap.get('grace.liu@example.com')!;
    const ninaId = staffMap.get('nina.alvarez@example.com')!;

    if (harborId) {
      const schRes = await client.query<{ id: string }>(
        `INSERT INTO payroll_schedules (client_id, frequency, first_period_start, first_pay_date, days_before_pay_due, preparer_id, verifier_id, created_by, updated_by)
         VALUES ($1::uuid, 'biweekly', $2::date, $3::date, 2, $4::uuid, $5::uuid, $6::uuid, $6::uuid) RETURNING id`,
        [harborId, addDaysIso(today, -28), addDaysIso(today, -14), omarId, mayaId, adminId]
      );
      const schId = schRes.rows[0].id;

      // Run 1: Released previous run
      const r1 = await client.query<{ id: string }>(
        `INSERT INTO payroll_runs (
           client_id, schedule_id, kind, period_start, period_end, pay_date, due_on,
           status, preparer_id, verifier_id,
           gross_cents, employee_taxes_cents, deductions_cents, net_cents, employer_taxes_cents,
           verified_at, verified_by, released_at, released_by, notes, created_by, updated_by
         ) VALUES (
           $1::uuid, $2::uuid, 'regular', $3::date, $4::date, $5::date, $6::date,
           'released', $7::uuid, $8::uuid,
           1150000, 230000, 65000, 855000, 92000,
           now() - interval '15 days', $8::uuid, now() - interval '14 days', $7::uuid,
           'Completed biweekly run (simulated release).', $9::uuid, $9::uuid
         ) RETURNING id`,
        [harborId, schId, addDaysIso(today, -28), addDaysIso(today, -15), addDaysIso(today, -14), addDaysIso(today, -16), omarId, mayaId, adminId]
      );
      const r1Lines = [
        ['EMP-101 Dr. Elena Park', 600000, 126000, 35000, 439000, 48000],
        ['EMP-102 Marcus Hill', 320000, 60800, 20000, 239200, 25600],
        ['EMP-103 Priya Rao', 230000, 43200, 10000, 176800, 18400],
      ] as const;
      for (let i = 0; i < r1Lines.length; i++) {
        const [label, g, et, d, n, er] = r1Lines[i];
        await client.query(
          `INSERT INTO payroll_lines (run_id, employee_label, gross_cents, employee_taxes_cents, deductions_cents, net_cents, employer_taxes_cents, sort_order, created_by, updated_by)
           VALUES ($1::uuid, $2::text, $3::int, $4::int, $5::int, $6::int, $7::int, $8::int, $9::uuid, $9::uuid)`,
          [r1.rows[0].id, label, g, et, d, n, er, i, adminId]
        );
      }

      // Run 2: Ready to verify (upcoming)
      const r2 = await client.query<{ id: string }>(
        `INSERT INTO payroll_runs (
           client_id, schedule_id, kind, period_start, period_end, pay_date, due_on,
           status, preparer_id, verifier_id,
           gross_cents, employee_taxes_cents, deductions_cents, net_cents, employer_taxes_cents,
           notes, created_by, updated_by
         ) VALUES (
           $1::uuid, $2::uuid, 'regular', $3::date, $4::date, $5::date, $6::date,
           'ready_to_verify', $7::uuid, $8::uuid,
           1150000, 230000, 65000, 855000, 92000,
           'Awaiting verifier check from Maya Chen.', $9::uuid, $9::uuid
         ) RETURNING id`,
        [harborId, schId, addDaysIso(today, -14), addDaysIso(today, -1), addDaysIso(today, 3), addDaysIso(today, 1), omarId, mayaId, adminId]
      );
      for (let i = 0; i < r1Lines.length; i++) {
        const [label, g, et, d, n, er] = r1Lines[i];
        await client.query(
          `INSERT INTO payroll_lines (run_id, employee_label, gross_cents, employee_taxes_cents, deductions_cents, net_cents, employer_taxes_cents, sort_order, created_by, updated_by)
           VALUES ($1::uuid, $2::text, $3::int, $4::int, $5::int, $6::int, $7::int, $8::int, $9::uuid, $9::uuid)`,
          [r2.rows[0].id, label, g, et, d, n, er, i, adminId]
        );
      }
    }

    if (bakeryId) {
      const schRes = await client.query<{ id: string }>(
        `INSERT INTO payroll_schedules (client_id, frequency, first_period_start, first_pay_date, days_before_pay_due, preparer_id, verifier_id, created_by, updated_by)
         VALUES ($1::uuid, 'semimonthly', $2::date, $3::date, 2, $4::uuid, $5::uuid, $6::uuid, $6::uuid) RETURNING id`,
        [bakeryId, addDaysIso(today, -10), addDaysIso(today, 5), graceId, mayaId, adminId]
      );
      const r3 = await client.query<{ id: string }>(
        `INSERT INTO payroll_runs (
           client_id, schedule_id, kind, period_start, period_end, pay_date, due_on,
           status, preparer_id, verifier_id,
           gross_cents, employee_taxes_cents, deductions_cents, net_cents, employer_taxes_cents,
           notes, created_by, updated_by
         ) VALUES (
           $1::uuid, $2::uuid, 'regular', $3::date, $4::date, $5::date, $6::date,
           'draft', $7::uuid, $8::uuid,
           480000, 86400, 12000, 381600, 38400,
           'Draft run ready for final hours confirmation (manual totals).', $9::uuid, $9::uuid
         ) RETURNING id`,
        [bakeryId, schRes.rows[0].id, addDaysIso(today, -10), addDaysIso(today, 3), addDaysIso(today, 5), addDaysIso(today, 3), graceId, mayaId, adminId]
      );
      await client.query(
        `INSERT INTO payroll_lines (run_id, employee_label, gross_cents, employee_taxes_cents, deductions_cents, net_cents, employer_taxes_cents, sort_order, created_by, updated_by)
         VALUES
           ($1::uuid, 'EMP-201 Carlos Diaz', 260000, 46800, 7000, 206200, 20800, 0, $2::uuid, $2::uuid),
           ($1::uuid, 'EMP-202 Hannah Cho', 220000, 39600, 5000, 175400, 17600, 1, $2::uuid, $2::uuid)`,
        [r3.rows[0].id, adminId]
      );
    }

    if (northgateId) {
      const schRes = await client.query<{ id: string }>(
        `INSERT INTO payroll_schedules (client_id, frequency, first_period_start, first_pay_date, days_before_pay_due, preparer_id, verifier_id, created_by, updated_by)
         VALUES ($1::uuid, 'monthly', $2::date, $3::date, 3, $4::uuid, $5::uuid, $6::uuid, $6::uuid) RETURNING id`,
        [northgateId, addDaysIso(today, -20), addDaysIso(today, 10), ninaId, mayaId, adminId]
      );
      const r4 = await client.query<{ id: string }>(
        `INSERT INTO payroll_runs (
           client_id, schedule_id, kind, period_start, period_end, pay_date, due_on,
           status, preparer_id, verifier_id,
           gross_cents, employee_taxes_cents, deductions_cents, net_cents, employer_taxes_cents,
           verified_at, verified_by, notes, created_by, updated_by
         ) VALUES (
           $1::uuid, $2::uuid, 'regular', $3::date, $4::date, $5::date, $6::date,
           'verified', $7::uuid, $8::uuid,
           540000, 97200, 20000, 422800, 43200,
           now() - interval '2 hours', $8::uuid, 'Verified by Maya Chen. Editing any amount will clear verification.', $9::uuid, $9::uuid
         ) RETURNING id`,
        [northgateId, schRes.rows[0].id, addDaysIso(today, -20), addDaysIso(today, 8), addDaysIso(today, 10), addDaysIso(today, 7), ninaId, mayaId, adminId]
      );
      await client.query(
        `INSERT INTO payroll_lines (run_id, employee_label, gross_cents, employee_taxes_cents, deductions_cents, net_cents, employer_taxes_cents, sort_order, created_by, updated_by)
         VALUES
           ($1::uuid, 'EMP-301 Devon Brooks', 300000, 54000, 12000, 234000, 24000, 0, $2::uuid, $2::uuid),
           ($1::uuid, 'EMP-302 Sofia Patel', 240000, 43200, 8000, 188800, 19200, 1, $2::uuid, $2::uuid)`,
        [r4.rows[0].id, adminId]
      );
    }
  }

  // 5. Appointments (3 fictional staff-scheduled appointments)
  const existingAppts = await client.query<{ count: string }>(`SELECT COUNT(*)::text AS count FROM appointments`);
  if (Number(existingAppts.rows[0].count) === 0) {
    const today = todayInFirmTz();
    const harborId = clientMap.get('Harbor Lane Dental LLC');
    const patelId = clientMap.get('Patel Retail Group LLC');
    const summitId = clientMap.get('Summit Legal PC');
    const mayaId = staffMap.get('maya.chen@example.com')!;
    const averyId = staffMap.get('avery.stone@example.com')!;
    const priyaId = staffMap.get('priya.nair@example.com')!;

    if (harborId) {
      await client.query(
        `INSERT INTO appointments (title, client_id, host_id, starts_at, ends_at, location_kind, location_detail, note, status, created_by, updated_by)
         VALUES ('Year-end tax planning call', $1::uuid, $2::uuid, ($3::date + time '10:00') AT TIME ZONE 'America/New_York', ($3::date + time '10:45') AT TIME ZONE 'America/New_York', 'video', 'Demo video link (not live)', 'Review 1120-S year-end projections.', 'scheduled', $4::uuid, $4::uuid)`,
        [harborId, mayaId, addDaysIso(today, 2), adminId]
      );
    }
    if (patelId) {
      await client.query(
        `INSERT INTO appointments (title, client_id, host_id, starts_at, ends_at, location_kind, location_detail, note, status, created_by, updated_by)
         VALUES ('Multi-state sales tax check-in', $1::uuid, $2::uuid, ($3::date + time '14:00') AT TIME ZONE 'America/New_York', ($3::date + time '14:30') AT TIME ZONE 'America/New_York', 'phone', '555-0190 (fictional)', 'Confirm NJ and PA quarterly filings.', 'scheduled', $4::uuid, $4::uuid)`,
        [patelId, averyId, addDaysIso(today, 5), adminId]
      );
    }
    if (summitId) {
      await client.query(
        `INSERT INTO appointments (title, client_id, host_id, starts_at, ends_at, location_kind, location_detail, note, status, created_by, updated_by)
         VALUES ('FY2026 corporate return review', $1::uuid, $2::uuid, ($3::date + time '11:00') AT TIME ZONE 'America/New_York', ($3::date + time '11:45') AT TIME ZONE 'America/New_York', 'office', 'Newark office — Room B', 'Confirm June 30 fiscal year-end items.', 'scheduled', $4::uuid, $4::uuid)`,
        [summitId, priyaId, addDaysIso(today, 1), adminId]
      );
    }
  }
}

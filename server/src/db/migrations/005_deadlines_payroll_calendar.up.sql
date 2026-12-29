-- Phase 5: Deadlines, Holidays, Payroll & Appointments (Sections 11.7, 13.1, 13.2, 13.4, 14)

CREATE TABLE IF NOT EXISTS holidays (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  authority text NOT NULL DEFAULT 'FEDERAL',
  holiday_date date NOT NULL,
  name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (authority, holiday_date)
);

CREATE TABLE IF NOT EXISTS deadline_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  authority text NOT NULL,
  form_name text NOT NULL,
  title text NOT NULL,
  applies_to_return_types text[] NOT NULL DEFAULT '{}'::text[],
  applies_to_taxes text[] NOT NULL DEFAULT '{}'::text[],
  calc_kind text NOT NULL CHECK (
    calc_kind IN (
      'federal_1040',
      'federal_1120',
      'federal_1120s',
      'federal_1065',
      'federal_941_q1',
      'federal_941_q2',
      'federal_941_q3',
      'federal_941_q4',
      'federal_940',
      'federal_w2_1099',
      'federal_1040_es',
      'state_monthly_20',
      'state_quarterly_20',
      'state_annual_fye_plus_3m15d',
      'state_annual_fye_plus_4m15d',
      'unconfirmed'
    )
  ),
  extension_months integer NOT NULL DEFAULT 0 CHECK (extension_months >= 0 AND extension_months <= 12),
  weekend_holiday_rule text NOT NULL DEFAULT 'next_business_day',
  source_url text,
  tax_year integer NOT NULL CHECK (tax_year >= 2020 AND tax_year <= 2040),
  confirmed boolean NOT NULL DEFAULT false,
  confirmed_by uuid REFERENCES staff(id),
  confirmed_at timestamptz,
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES staff(id),
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES staff(id),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (authority, form_name, tax_year)
);

CREATE TABLE IF NOT EXISTS client_deadlines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id uuid NOT NULL REFERENCES clients(id),
  rule_id uuid NOT NULL REFERENCES deadline_rules(id),
  tax_year integer NOT NULL,
  period_label text NOT NULL,
  original_due_on date,
  adjusted_due_on date,
  date_confirmed boolean NOT NULL DEFAULT false,
  holiday_adjusted_reason text,
  status text NOT NULL DEFAULT 'not_started' CHECK (
    status IN ('not_started', 'in_progress', 'extension_filed', 'filed', 'not_required')
  ),
  project_id uuid REFERENCES projects(id),
  assignee_id uuid REFERENCES staff(id),
  extension_filed_on date,
  extension_confirmation text,
  extension_due_on date,
  filed_on date,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES staff(id),
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES staff(id),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (client_id, rule_id, tax_year, period_label)
);

CREATE INDEX IF NOT EXISTS idx_client_deadlines_due ON client_deadlines(adjusted_due_on, status);
CREATE INDEX IF NOT EXISTS idx_client_deadlines_client ON client_deadlines(client_id);

-- Payroll (NO SSN or bank account columns ever — Rule 13.1)
CREATE TABLE IF NOT EXISTS payroll_schedules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id uuid NOT NULL REFERENCES clients(id),
  frequency text NOT NULL CHECK (frequency IN ('weekly', 'biweekly', 'semimonthly', 'monthly')),
  first_period_start date NOT NULL,
  first_pay_date date NOT NULL,
  days_before_pay_due integer NOT NULL DEFAULT 2 CHECK (days_before_pay_due >= 0 AND days_before_pay_due <= 30),
  preparer_id uuid NOT NULL REFERENCES staff(id),
  verifier_id uuid NOT NULL REFERENCES staff(id),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES staff(id),
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES staff(id),
  version integer NOT NULL DEFAULT 1,
  CONSTRAINT chk_payroll_schedule_sod CHECK (preparer_id <> verifier_id)
);

CREATE TABLE IF NOT EXISTS payroll_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id uuid NOT NULL REFERENCES clients(id),
  schedule_id uuid REFERENCES payroll_schedules(id),
  kind text NOT NULL DEFAULT 'regular' CHECK (kind IN ('regular', 'extra')),
  period_start date NOT NULL,
  period_end date NOT NULL,
  pay_date date NOT NULL,
  due_on date NOT NULL,
  status text NOT NULL DEFAULT 'draft' CHECK (
    status IN ('draft', 'ready_to_verify', 'verified', 'released', 'cancelled')
  ),
  preparer_id uuid NOT NULL REFERENCES staff(id),
  verifier_id uuid NOT NULL REFERENCES staff(id),
  gross_cents integer NOT NULL DEFAULT 0,
  employee_taxes_cents integer NOT NULL DEFAULT 0,
  deductions_cents integer NOT NULL DEFAULT 0,
  net_cents integer NOT NULL DEFAULT 0,
  employer_taxes_cents integer NOT NULL DEFAULT 0,
  project_id uuid REFERENCES projects(id),
  verified_at timestamptz,
  verified_by uuid REFERENCES staff(id),
  verification_invalidated_at timestamptz,
  released_at timestamptz,
  released_by uuid REFERENCES staff(id),
  cancelled_reason text,
  warning_note text,
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES staff(id),
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES staff(id),
  version integer NOT NULL DEFAULT 1,
  CONSTRAINT chk_payroll_run_sod CHECK (preparer_id <> verifier_id),
  CONSTRAINT chk_payroll_run_dates CHECK (period_end >= period_start)
);

CREATE INDEX IF NOT EXISTS idx_payroll_runs_pay_date ON payroll_runs(pay_date, status);
CREATE INDEX IF NOT EXISTS idx_payroll_runs_client ON payroll_runs(client_id);

CREATE TABLE IF NOT EXISTS payroll_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id uuid NOT NULL REFERENCES payroll_runs(id) ON DELETE CASCADE,
  employee_label text NOT NULL,
  gross_cents integer NOT NULL CHECK (gross_cents >= 0),
  employee_taxes_cents integer NOT NULL CHECK (employee_taxes_cents >= 0),
  deductions_cents integer NOT NULL CHECK (deductions_cents >= 0),
  net_cents integer NOT NULL,
  employer_taxes_cents integer NOT NULL DEFAULT 0 CHECK (employer_taxes_cents >= 0),
  sort_order integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES staff(id),
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES staff(id),
  version integer NOT NULL DEFAULT 1,
  CONSTRAINT chk_payroll_line_arithmetic CHECK (gross_cents - employee_taxes_cents - deductions_cents = net_cents)
);

CREATE INDEX IF NOT EXISTS idx_payroll_lines_run ON payroll_lines(run_id, sort_order);

-- Appointments (Section 13.4 — staff scheduled only, no client booking)
CREATE TABLE IF NOT EXISTS appointments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title text NOT NULL,
  client_id uuid NOT NULL REFERENCES clients(id),
  host_id uuid NOT NULL REFERENCES staff(id),
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  location_kind text NOT NULL CHECK (location_kind IN ('office', 'phone', 'video')),
  location_detail text,
  note text,
  status text NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled', 'cancelled')),
  cancel_reason text,
  reminder_1d_sent_at timestamptz,
  reminder_1h_sent_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES staff(id),
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES staff(id),
  version integer NOT NULL DEFAULT 1,
  CONSTRAINT chk_appointment_times CHECK (ends_at > starts_at)
);

CREATE INDEX IF NOT EXISTS idx_appointments_starts_at ON appointments(starts_at, status);
CREATE INDEX IF NOT EXISTS idx_appointments_client ON appointments(client_id);

CREATE TABLE IF NOT EXISTS appointment_attendees (
  appointment_id uuid NOT NULL REFERENCES appointments(id) ON DELETE CASCADE,
  staff_id uuid NOT NULL REFERENCES staff(id),
  PRIMARY KEY (appointment_id, staff_id)
);

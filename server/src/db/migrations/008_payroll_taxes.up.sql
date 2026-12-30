-- MUSE MBT CRM — Migration 008 (UP): Phase 10 Monthly & Quarterly Payroll Taxes
-- Enforces Preparer <> Verifier at DB level (Rule 2.10) and whole-cent (_cents) storage.

CREATE TABLE IF NOT EXISTS client_payroll_tax_profiles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id uuid NOT NULL UNIQUE REFERENCES clients(id) ON DELETE CASCADE,
  federal_deposit_schedule text NOT NULL DEFAULT 'monthly' CHECK (federal_deposit_schedule IN ('monthly', 'semi_weekly')),
  futa_rate_bp integer NOT NULL DEFAULT 60 CHECK (futa_rate_bp BETWEEN 0 AND 600),
  suta_state text NOT NULL DEFAULT 'NJ' CHECK (suta_state ~ '^[A-Z]{2}$'),
  suta_rate_bp integer NOT NULL DEFAULT 240 CHECK (suta_rate_bp BETWEEN 0 AND 1200),
  suta_wage_base_cents integer NOT NULL DEFAULT 4230000 CHECK (suta_wage_base_cents >= 0),
  state_withholding_rate_bp integer NOT NULL DEFAULT 300 CHECK (state_withholding_rate_bp BETWEEN 0 AND 1500),
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1)
);

CREATE TABLE IF NOT EXISTS payroll_tax_filings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id uuid NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  tax_year integer NOT NULL CHECK (tax_year BETWEEN 2020 AND 2035),
  period_kind text NOT NULL CHECK (period_kind IN ('monthly_deposit', 'quarterly_941', 'quarterly_state', 'annual_940')),
  period_key text NOT NULL CHECK (char_length(trim(period_key)) BETWEEN 4 AND 20),
  jurisdiction text NOT NULL DEFAULT 'FED' CHECK (jurisdiction ~ '^(FED|[A-Z]{2})$'),
  run_count integer NOT NULL DEFAULT 0 CHECK (run_count >= 0),
  gross_wages_cents integer NOT NULL DEFAULT 0 CHECK (gross_wages_cents >= 0),
  fitw_cents integer NOT NULL DEFAULT 0 CHECK (fitw_cents >= 0),
  ss_employee_cents integer NOT NULL DEFAULT 0 CHECK (ss_employee_cents >= 0),
  ss_employer_cents integer NOT NULL DEFAULT 0 CHECK (ss_employer_cents >= 0),
  medicare_employee_cents integer NOT NULL DEFAULT 0 CHECK (medicare_employee_cents >= 0),
  medicare_employer_cents integer NOT NULL DEFAULT 0 CHECK (medicare_employer_cents >= 0),
  futa_cents integer NOT NULL DEFAULT 0 CHECK (futa_cents >= 0),
  suta_cents integer NOT NULL DEFAULT 0 CHECK (suta_cents >= 0),
  state_withholding_cents integer NOT NULL DEFAULT 0 CHECK (state_withholding_cents >= 0),
  total_liability_cents integer NOT NULL DEFAULT 0 CHECK (total_liability_cents >= 0),
  deposited_cents integer NOT NULL DEFAULT 0 CHECK (deposited_cents >= 0),
  balance_due_cents integer NOT NULL DEFAULT 0,
  next_day_alert boolean NOT NULL DEFAULT false,
  due_on date NOT NULL,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'ready_to_verify', 'verified', 'filed', 'cancelled')),
  preparer_id uuid NOT NULL REFERENCES staff(id) ON DELETE RESTRICT,
  verifier_id uuid NOT NULL REFERENCES staff(id) ON DELETE RESTRICT,
  verified_at timestamptz,
  filed_at timestamptz,
  confirmation_ref text,
  simulated boolean NOT NULL DEFAULT true,
  cancelled_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  CHECK (preparer_id <> verifier_id),
  UNIQUE (client_id, tax_year, period_kind, period_key, jurisdiction)
);

CREATE INDEX IF NOT EXISTS idx_payroll_tax_filings_client ON payroll_tax_filings (client_id, tax_year, status);
CREATE INDEX IF NOT EXISTS idx_payroll_tax_filings_due ON payroll_tax_filings (due_on, status);

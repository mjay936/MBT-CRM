-- MUSE MBT CRM — Migration 010 (UP): Phase 12 Business & Individual Tax Planning & Client Tax Payments
-- All monetary values in whole cents (_cents); zero firm advisory fees exposed to Leads/Associates (Rule 2.15).

CREATE TABLE IF NOT EXISTS tax_plans (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id uuid NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  tax_year integer NOT NULL CHECK (tax_year BETWEEN 2020 AND 2035),
  title text NOT NULL CHECK (char_length(trim(title)) BETWEEN 1 AND 200),
  filing_status text NOT NULL DEFAULT 'mfj' CHECK (filing_status IN ('single', 'mfj')),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'in_review', 'presented', 'active', 'archived')),
  prior_year_tax_cents integer NOT NULL DEFAULT 0 CHECK (prior_year_tax_cents >= 0),
  prior_year_agi_cents integer NOT NULL DEFAULT 0 CHECK (prior_year_agi_cents >= 0),
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  UNIQUE (client_id, tax_year, title)
);

CREATE TABLE IF NOT EXISTS tax_scenarios (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tax_plan_id uuid NOT NULL REFERENCES tax_plans(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(trim(name)) BETWEEN 1 AND 120),
  is_baseline boolean NOT NULL DEFAULT false,
  w2_wages_cents integer NOT NULL DEFAULT 0 CHECK (w2_wages_cents >= 0),
  business_net_income_cents integer NOT NULL DEFAULT 0,
  capital_gains_lt_cents integer NOT NULL DEFAULT 0,
  itemized_deductions_cents integer NOT NULL DEFAULT 0 CHECK (itemized_deductions_cents >= 0),
  entity_structure text NOT NULL DEFAULT 'sole_prop' CHECK (entity_structure IN ('sole_prop', 's_corp', 'c_corp')),
  reasonable_comp_cents integer NOT NULL DEFAULT 0 CHECK (reasonable_comp_cents >= 0),
  section_179_cents integer NOT NULL DEFAULT 0 CHECK (section_179_cents >= 0),
  retirement_contrib_cents integer NOT NULL DEFAULT 0 CHECK (retirement_contrib_cents >= 0),
  ptet_election_cents integer NOT NULL DEFAULT 0 CHECK (ptet_election_cents >= 0),
  roth_conversion_cents integer NOT NULL DEFAULT 0 CHECK (roth_conversion_cents >= 0),
  hsa_contrib_cents integer NOT NULL DEFAULT 0 CHECK (hsa_contrib_cents >= 0),
  state_rate_bp integer NOT NULL DEFAULT 500 CHECK (state_rate_bp BETWEEN 0 AND 1500),
  qbi_deduction_cents integer NOT NULL DEFAULT 0,
  taxable_income_cents integer NOT NULL DEFAULT 0,
  federal_income_tax_cents integer NOT NULL DEFAULT 0,
  se_or_payroll_tax_cents integer NOT NULL DEFAULT 0,
  niit_tax_cents integer NOT NULL DEFAULT 0,
  state_tax_cents integer NOT NULL DEFAULT 0,
  total_tax_cents integer NOT NULL DEFAULT 0,
  effective_rate_bp integer NOT NULL DEFAULT 0,
  marginal_rate_bp integer NOT NULL DEFAULT 0,
  savings_vs_baseline_cents integer NOT NULL DEFAULT 0,
  safe_harbor_cents integer NOT NULL DEFAULT 0,
  linked_project_id uuid REFERENCES projects(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1)
);

CREATE TABLE IF NOT EXISTS estimated_tax_vouchers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tax_plan_id uuid NOT NULL REFERENCES tax_plans(id) ON DELETE CASCADE,
  jurisdiction text NOT NULL DEFAULT 'FED' CHECK (jurisdiction ~ '^(FED|[A-Z]{2})$'),
  quarter text NOT NULL CHECK (quarter IN ('Q1', 'Q2', 'Q3', 'Q4', 'YE_BAL')),
  due_on date NOT NULL,
  recommended_cents integer NOT NULL DEFAULT 0 CHECK (recommended_cents >= 0),
  paid_cents integer NOT NULL DEFAULT 0 CHECK (paid_cents >= 0),
  paid_on date,
  confirmation_ref text,
  status text NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled', 'paid', 'waived')),
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  UNIQUE (tax_plan_id, jurisdiction, quarter)
);

CREATE INDEX IF NOT EXISTS idx_tax_plans_client ON tax_plans (client_id, tax_year);
CREATE INDEX IF NOT EXISTS idx_tax_scenarios_plan ON tax_scenarios (tax_plan_id, is_baseline DESC);
CREATE INDEX IF NOT EXISTS idx_est_vouchers_plan ON estimated_tax_vouchers (tax_plan_id, due_on);

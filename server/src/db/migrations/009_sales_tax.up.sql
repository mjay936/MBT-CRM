-- MUSE MBT CRM — Migration 009 (UP): Phase 11 Sales Tax (Nexus, Worksheets, Filings)
-- Rule 2.21: Client sales tax collected/remitted is NEVER firm revenue.

CREATE TABLE IF NOT EXISTS client_sales_tax_profiles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id uuid NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  state text NOT NULL CHECK (state ~ '^[A-Z]{2}$'),
  permit_number text,
  filing_frequency text NOT NULL DEFAULT 'monthly' CHECK (filing_frequency IN ('monthly', 'quarterly', 'semi_annual', 'annual')),
  due_day_of_month integer NOT NULL DEFAULT 20 CHECK (due_day_of_month BETWEEN 1 AND 31),
  combined_rate_bp numeric(8,3) NOT NULL DEFAULT 662.5 CHECK (combined_rate_bp >= 0 AND combined_rate_bp <= 2000),
  vendor_discount_bp integer NOT NULL DEFAULT 0 CHECK (vendor_discount_bp BETWEEN 0 AND 500),
  vendor_discount_cap_cents integer NOT NULL DEFAULT 0 CHECK (vendor_discount_cap_cents >= 0),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  UNIQUE (client_id, state)
);

CREATE TABLE IF NOT EXISTS sales_tax_nexus_snapshots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id uuid NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  state text NOT NULL CHECK (state ~ '^[A-Z]{2}$'),
  rolling_12m_sales_cents bigint NOT NULL DEFAULT 0 CHECK (rolling_12m_sales_cents >= 0),
  rolling_12m_txns integer NOT NULL DEFAULT 0 CHECK (rolling_12m_txns >= 0),
  sales_threshold_cents bigint NOT NULL DEFAULT 10000000 CHECK (sales_threshold_cents > 0),
  txn_threshold integer NOT NULL DEFAULT 200 CHECK (txn_threshold > 0),
  status text NOT NULL DEFAULT 'below' CHECK (status IN ('below', 'approaching', 'triggered', 'registered')),
  as_of_date date NOT NULL DEFAULT CURRENT_DATE,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  UNIQUE (client_id, state)
);

CREATE TABLE IF NOT EXISTS sales_tax_filings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id uuid NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  state text NOT NULL CHECK (state ~ '^[A-Z]{2}$'),
  tax_year integer NOT NULL CHECK (tax_year BETWEEN 2020 AND 2035),
  period_key text NOT NULL CHECK (char_length(trim(period_key)) BETWEEN 4 AND 20),
  is_zero_return boolean NOT NULL DEFAULT false,
  gross_sales_cents integer NOT NULL DEFAULT 0 CHECK (gross_sales_cents >= 0),
  marketplace_sales_cents integer NOT NULL DEFAULT 0 CHECK (marketplace_sales_cents >= 0),
  exempt_sales_cents integer NOT NULL DEFAULT 0 CHECK (exempt_sales_cents >= 0),
  taxable_sales_cents integer NOT NULL DEFAULT 0 CHECK (taxable_sales_cents >= 0),
  expected_tax_cents integer NOT NULL DEFAULT 0 CHECK (expected_tax_cents >= 0),
  collected_tax_cents integer NOT NULL DEFAULT 0 CHECK (collected_tax_cents >= 0),
  variance_cents integer NOT NULL DEFAULT 0,
  vendor_discount_cents integer NOT NULL DEFAULT 0 CHECK (vendor_discount_cents >= 0),
  prior_credits_cents integer NOT NULL DEFAULT 0 CHECK (prior_credits_cents >= 0),
  penalty_interest_cents integer NOT NULL DEFAULT 0 CHECK (penalty_interest_cents >= 0),
  net_remittance_cents integer NOT NULL DEFAULT 0,
  exemption_cert_on_file boolean NOT NULL DEFAULT true,
  due_on date NOT NULL,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'in_review', 'approved', 'filed', 'cancelled')),
  filed_at timestamptz,
  confirmation_ref text,
  simulated boolean NOT NULL DEFAULT true,
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  UNIQUE (client_id, state, period_key)
);

CREATE INDEX IF NOT EXISTS idx_sales_tax_filings_client ON sales_tax_filings (client_id, state, status);
CREATE INDEX IF NOT EXISTS idx_sales_tax_filings_due ON sales_tax_filings (due_on, status);

-- MUSE MBT CRM — Migration 007 (UP): Phase 9 Shared Tax Rules Engine
-- Whole-cent (_cents) and basis-point (bp) rules, versioned by tax year & jurisdiction.

CREATE TABLE IF NOT EXISTS tax_year_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tax_year integer NOT NULL CHECK (tax_year BETWEEN 2020 AND 2035),
  jurisdiction text NOT NULL CHECK (jurisdiction ~ '^(FED|[A-Z]{2})$'),
  domain text NOT NULL CHECK (domain IN ('payroll', 'sales_tax', 'income_tax', 'deadlines')),
  rule_key text NOT NULL CHECK (char_length(trim(rule_key)) BETWEEN 1 AND 120),
  title text NOT NULL CHECK (char_length(trim(title)) BETWEEN 1 AND 200),
  rules_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  source_url text,
  confirmed_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  confirmed_by_name text,
  confirmed_at timestamptz,
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  UNIQUE (tax_year, jurisdiction, domain, rule_key)
);

CREATE INDEX IF NOT EXISTS idx_tax_year_rules_lookup ON tax_year_rules (tax_year, jurisdiction, domain);
CREATE INDEX IF NOT EXISTS idx_tax_year_rules_confirmed ON tax_year_rules (confirmed_at);

-- Seed 2026 & 2027 Federal starter rules + unconfirmed sample state rules
INSERT INTO tax_year_rules (
  tax_year, jurisdiction, domain, rule_key, title, rules_json, source_url, confirmed_by_name, confirmed_at, notes
) VALUES
  (
    2026, 'FED', 'payroll', 'fica_ss_wage_base',
    'Federal Social Security Wage Base & FICA Rates (2026)',
    '{"ssWageBaseCents": 18450000, "ssEmployeeRateBp": 620, "ssEmployerRateBp": 620, "medicareEmployeeRateBp": 145, "medicareEmployerRateBp": 145, "additionalMedicareRateBp": 90, "additionalMedicareThresholdCents": 20000000}'::jsonb,
    'https://www.irs.gov/publications/p15',
    'Federal Starter Reference',
    now(),
    'Standard FICA rates (6.2% SS up to wage base, 1.45% Medicare, +0.9% over $200k).'
  ),
  (
    2026, 'FED', 'payroll', 'futa_wage_base',
    'Federal Unemployment Tax (FUTA) Rate & Wage Base (2026)',
    '{"wageBaseCents": 700000, "grossRateBp": 600, "standardCreditBp": 540, "effectiveRateBp": 60}'::jsonb,
    'https://www.irs.gov/publications/p15',
    'Federal Starter Reference',
    now(),
    '6.0% gross rate less 5.4% credit = 0.6% effective up to $7,000 per employee.'
  ),
  (
    2027, 'FED', 'payroll', 'fica_ss_wage_base',
    'Federal Social Security Wage Base & FICA Rates (2027)',
    '{"ssWageBaseCents": 18900000, "ssEmployeeRateBp": 620, "ssEmployerRateBp": 620, "medicareEmployeeRateBp": 145, "medicareEmployerRateBp": 145, "additionalMedicareRateBp": 90, "additionalMedicareThresholdCents": 20000000}'::jsonb,
    'https://www.irs.gov/publications/p15',
    'Federal Starter Reference',
    now(),
    '2027 starter FICA wage base; verify against final SSA COLA notice before live payroll.'
  ),
  (
    2026, 'FED', 'income_tax', 'federal_brackets_single',
    'Federal 1040 Ordinary Income Brackets — Single (2026)',
    '{"standardDeductionCents": 1610000, "brackets": [{"upToCents": 1240000, "rateBp": 1000}, {"upToCents": 5040000, "rateBp": 1200}, {"upToCents": 10570000, "rateBp": 2200}, {"upToCents": 20177500, "rateBp": 2400}, {"upToCents": 25622500, "rateBp": 3200}, {"upToCents": 64060000, "rateBp": 3500}, {"upToCents": null, "rateBp": 3700}]}'::jsonb,
    'https://www.irs.gov/newsroom',
    'Federal Starter Reference',
    now(),
    'Starter progressive brackets in cents & basis points (10% to 37%).'
  ),
  (
    2026, 'FED', 'income_tax', 'federal_brackets_mfj',
    'Federal 1040 Ordinary Income Brackets — Married Filing Jointly (2026)',
    '{"standardDeductionCents": 3220000, "brackets": [{"upToCents": 2480000, "rateBp": 1000}, {"upToCents": 10080000, "rateBp": 1200}, {"upToCents": 21140000, "rateBp": 2200}, {"upToCents": 40355000, "rateBp": 2400}, {"upToCents": 51245000, "rateBp": 3200}, {"upToCents": 76870000, "rateBp": 3500}, {"upToCents": null, "rateBp": 3700}]}'::jsonb,
    'https://www.irs.gov/newsroom',
    'Federal Starter Reference',
    now(),
    'Starter MFJ progressive brackets in cents & basis points.'
  ),
  (
    2026, 'FED', 'income_tax', 'qbi_199a',
    'Section 199A QBI Deduction Phase-Out Thresholds (2026)',
    '{"deductionRateBp": 2000, "singleStartCents": 20175000, "singleEndCents": 25175000, "mfjStartCents": 40350000, "mfjEndCents": 50350000}'::jsonb,
    'https://www.irs.gov/instructions/i8995',
    'Federal Starter Reference',
    now(),
    '20% QBI deduction with SSTB/W-2 phase-out ranges.'
  ),
  (
    2026, 'NJ', 'sales_tax', 'nj_state_sales_rate',
    'New Jersey State Sales & Use Tax Base Rate (2026)',
    '{"baseRateBp": 662.5, "dueDayOfMonth": 20, "economicNexusSalesCents": 10000000, "economicNexusTransactions": 200}'::jsonb,
    'https://www.nj.gov/treasury/taxation/su_over.shtml',
    NULL,
    NULL,
    'Unconfirmed state rule — requires named tax professional sign-off.'
  ),
  (
    2026, 'NY', 'sales_tax', 'ny_state_sales_rate',
    'New York State Sales Tax Base Rate & Nexus Threshold (2026)',
    '{"baseRateBp": 400, "dueDayOfMonth": 20, "economicNexusSalesCents": 50000000, "economicNexusTransactions": 100}'::jsonb,
    'https://www.tax.ny.gov/bus/st/stidx.htm',
    NULL,
    NULL,
    'Unconfirmed state rule — local county/MCTD rates vary; requires tax professional sign-off.'
  ),
  (
    2026, 'CA', 'payroll', 'ca_suta_and_sdi',
    'California UI Wage Base & SDI Rate (2026)',
    '{"uiWageBaseCents": 700000, "sdiRateBp": 120, "sdiHasWageCap": false}'::jsonb,
    'https://edd.ca.gov/en/payroll_taxes/rates_and_withholding/',
    NULL,
    NULL,
    'Unconfirmed state rule — requires named tax professional sign-off.'
  )
ON CONFLICT (tax_year, jurisdiction, domain, rule_key) DO NOTHING;

-- Phase 6: Services, Proposals, Signing, Billing, Invoices, Payments & Credits (Sections 2.13–2.21, 10, 13.7, 14)

CREATE SEQUENCE IF NOT EXISTS invoice_number_seq START WITH 1001 INCREMENT BY 1;

CREATE TABLE IF NOT EXISTS services (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL UNIQUE,
  category text NOT NULL,
  billing_frequency text NOT NULL CHECK (billing_frequency IN ('one_time', 'monthly', 'quarterly', 'yearly', 'per_payroll')),
  price_cents integer CHECK (price_cents IS NULL OR price_cents >= 0),
  price_confirmed boolean NOT NULL DEFAULT false,
  template_id uuid REFERENCES templates(id) ON DELETE SET NULL,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES staff(id),
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES staff(id),
  version integer NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS catalog_tickets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  requested_name text NOT NULL,
  reason text NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved', 'declined')),
  requested_by uuid NOT NULL REFERENCES staff(id),
  resolved_by uuid REFERENCES staff(id),
  resolved_service_id uuid REFERENCES services(id) ON DELETE SET NULL,
  resolution_note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS client_services (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id uuid NOT NULL REFERENCES clients(id),
  service_id uuid NOT NULL REFERENCES services(id),
  billing_frequency text NOT NULL CHECK (billing_frequency IN ('one_time', 'monthly', 'quarterly', 'yearly', 'per_payroll')),
  agreed_price_cents integer CHECK (agreed_price_cents IS NULL OR agreed_price_cents >= 0),
  discount_percent_bp integer NOT NULL DEFAULT 0 CHECK (discount_percent_bp >= 0 AND discount_percent_bp <= 10000),
  package_name text,
  starts_on date NOT NULL,
  ends_on date,
  active boolean NOT NULL DEFAULT true,
  proposal_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES staff(id),
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES staff(id),
  version integer NOT NULL DEFAULT 1
);

CREATE INDEX IF NOT EXISTS idx_client_services_client ON client_services(client_id, active);

CREATE TABLE IF NOT EXISTS proposals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id uuid NOT NULL REFERENCES clients(id),
  title text NOT NULL,
  status text NOT NULL DEFAULT 'draft' CHECK (
    status IN ('draft', 'waiting_approval', 'ready_to_send', 'sent', 'signed', 'signed_waiting_activation', 'expired', 'declined', 'withdrawn')
  ),
  start_date date NOT NULL,
  signer_name text,
  signer_email text,
  intro_message text,
  allowed_payment_methods text[] NOT NULL DEFAULT ARRAY['check', 'wire']::text[],
  invoice_timing text NOT NULL DEFAULT 'upon_signing',
  engagement_terms text NOT NULL DEFAULT '',
  subtotal_cents integer NOT NULL DEFAULT 0 CHECK (subtotal_cents >= 0),
  discount_percent_bp integer NOT NULL DEFAULT 0 CHECK (discount_percent_bp >= 0 AND discount_percent_bp <= 10000),
  extra_discount_bp integer NOT NULL DEFAULT 0 CHECK (extra_discount_bp >= 0 AND extra_discount_bp <= 10000),
  discount_cents integer NOT NULL DEFAULT 0 CHECK (discount_cents >= 0),
  tax_cents integer NOT NULL DEFAULT 0 CHECK (tax_cents >= 0),
  total_cents integer NOT NULL DEFAULT 0 CHECK (total_cents >= 0),
  signing_token_hash text UNIQUE,
  signing_token_preview text,
  sent_at timestamptz,
  expires_at timestamptz,
  signed_at timestamptz,
  signed_by_name text,
  signed_fingerprint text,
  signed_agreement_doc_id uuid REFERENCES documents(id) ON DELETE SET NULL,
  withdrawn_at timestamptz,
  previous_version_id uuid REFERENCES proposals(id) ON DELETE SET NULL,
  applied_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES staff(id),
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES staff(id),
  version integer NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS proposal_packages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  proposal_id uuid NOT NULL REFERENCES proposals(id) ON DELETE CASCADE,
  name text NOT NULL,
  recommended boolean NOT NULL DEFAULT false,
  selected boolean NOT NULL DEFAULT false,
  sort_order integer NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS proposal_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  proposal_id uuid NOT NULL REFERENCES proposals(id) ON DELETE CASCADE,
  package_id uuid REFERENCES proposal_packages(id) ON DELETE CASCADE,
  service_id uuid NOT NULL REFERENCES services(id),
  billing_frequency text NOT NULL CHECK (billing_frequency IN ('one_time', 'monthly', 'quarterly', 'yearly', 'per_payroll')),
  price_cents integer NOT NULL DEFAULT 0 CHECK (price_cents >= 0),
  is_addon boolean NOT NULL DEFAULT false,
  selected boolean NOT NULL DEFAULT false
);

CREATE TABLE IF NOT EXISTS invoices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_number text NOT NULL UNIQUE,
  client_id uuid NOT NULL REFERENCES clients(id),
  issue_date date NOT NULL,
  due_date date NOT NULL,
  status text NOT NULL DEFAULT 'draft' CHECK (
    status IN ('draft', 'held_approval', 'sent', 'partly_paid', 'paid', 'overdue', 'void')
  ),
  subtotal_cents integer NOT NULL DEFAULT 0 CHECK (subtotal_cents >= 0),
  discount_percent_bp integer NOT NULL DEFAULT 0 CHECK (discount_percent_bp >= 0 AND discount_percent_bp <= 10000),
  discount_cents integer NOT NULL DEFAULT 0 CHECK (discount_cents >= 0),
  tax_cents integer NOT NULL DEFAULT 0 CHECK (tax_cents >= 0),
  total_cents integer NOT NULL DEFAULT 0 CHECK (total_cents >= 0),
  paid_cents integer NOT NULL DEFAULT 0 CHECK (paid_cents >= 0),
  credit_cents integer NOT NULL DEFAULT 0 CHECK (credit_cents >= 0),
  notes text,
  sent_at timestamptz,
  voided_at timestamptz,
  voided_by uuid REFERENCES staff(id),
  void_reason text,
  recurring_schedule_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES staff(id),
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES staff(id),
  version integer NOT NULL DEFAULT 1
);

CREATE INDEX IF NOT EXISTS idx_invoices_client ON invoices(client_id, status);

CREATE TABLE IF NOT EXISTS invoice_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_id uuid NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
  service_id uuid REFERENCES services(id),
  service_name text NOT NULL,
  description text NOT NULL,
  period_label text,
  quantity integer NOT NULL DEFAULT 1 CHECK (quantity >= 1),
  unit_price_cents integer NOT NULL CHECK (unit_price_cents >= 0),
  discount_cents integer NOT NULL DEFAULT 0 CHECK (discount_cents >= 0),
  line_total_cents integer NOT NULL CHECK (line_total_cents >= 0),
  tax_cents integer NOT NULL DEFAULT 0 CHECK (tax_cents >= 0),
  project_id uuid REFERENCES projects(id) ON DELETE SET NULL,
  payroll_run_id uuid REFERENCES payroll_runs(id) ON DELETE SET NULL,
  sort_order integer NOT NULL DEFAULT 0
);

-- Prevent double-billing the exact same client+service+period on non-void invoices (Rule 10.2)
CREATE TABLE IF NOT EXISTS billed_work_locks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id uuid NOT NULL REFERENCES clients(id),
  service_id uuid NOT NULL REFERENCES services(id),
  period_label text NOT NULL,
  invoice_id uuid NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
  project_id uuid REFERENCES projects(id) ON DELETE SET NULL,
  payroll_run_id uuid REFERENCES payroll_runs(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (client_id, service_id, period_label)
);

CREATE TABLE IF NOT EXISTS recurring_billing_schedules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id uuid NOT NULL REFERENCES clients(id),
  service_id uuid NOT NULL REFERENCES services(id),
  frequency text NOT NULL CHECK (frequency IN ('monthly', 'quarterly', 'yearly', 'per_payroll')),
  amount_cents integer NOT NULL CHECK (amount_cents >= 0),
  discount_percent_bp integer NOT NULL DEFAULT 0 CHECK (discount_percent_bp >= 0 AND discount_percent_bp <= 10000),
  next_bill_date date NOT NULL,
  send_mode text NOT NULL DEFAULT 'keep_as_draft' CHECK (send_mode IN ('send_automatically', 'keep_as_draft')),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'ended')),
  status_reason text,
  last_invoice_id uuid REFERENCES invoices(id) ON DELETE SET NULL,
  proposal_id uuid REFERENCES proposals(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES staff(id),
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES staff(id),
  version integer NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id uuid NOT NULL REFERENCES clients(id),
  method text NOT NULL CHECK (method IN ('check', 'cash', 'wire', 'ach_offline', 'card_offline')),
  amount_cents integer NOT NULL CHECK (amount_cents > 0),
  payment_date date NOT NULL,
  reference text,
  note text,
  voided_at timestamptz,
  voided_by uuid REFERENCES staff(id),
  void_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES staff(id),
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES staff(id),
  version integer NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS payment_allocations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_id uuid NOT NULL REFERENCES payments(id) ON DELETE CASCADE,
  invoice_id uuid NOT NULL REFERENCES invoices(id),
  amount_cents integer NOT NULL CHECK (amount_cents > 0),
  UNIQUE (payment_id, invoice_id)
);

CREATE TABLE IF NOT EXISTS credit_memos (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id uuid NOT NULL REFERENCES clients(id),
  invoice_id uuid REFERENCES invoices(id),
  payment_id uuid REFERENCES payments(id),
  kind text NOT NULL CHECK (kind IN ('credit_memo', 'refund')),
  amount_cents integer NOT NULL CHECK (amount_cents > 0),
  reason text NOT NULL,
  status text NOT NULL DEFAULT 'pending_approval' CHECK (status IN ('pending_approval', 'applied', 'rejected')),
  requested_by uuid NOT NULL REFERENCES staff(id),
  approved_by uuid REFERENCES staff(id),
  approved_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1
);

ALTER TABLE approvals DROP CONSTRAINT IF EXISTS approvals_kind_check;
ALTER TABLE approvals ADD CONSTRAINT approvals_kind_check CHECK (
  kind IN (
    'client_activation',
    'transfer_request',
    'template_suggestion',
    'access_request',
    'proposal_discount',
    'invoice_discount',
    'invoice_void',
    'payment_void',
    'credit_memo',
    'refund',
    'extra_charge'
  )
);

-- MUSE MBT CRM — Migration 002 (UP): Phase 2 Clients domain (Section 14.3 & 14.9)

-- 1. Clients table (Rule 2.2: only 6 statuses; Rule 2.5: 4 letters + 4 numbers permanent public_id)
CREATE TABLE clients (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  public_id text NOT NULL UNIQUE CHECK (public_id ~ '^[A-Z]{4}[0-9]{4}$'),
  type text NOT NULL CHECK (type IN ('individual', 'business')),
  legal_name text NOT NULL CHECK (char_length(trim(legal_name)) BETWEEN 1 AND 200),
  display_name text NOT NULL CHECK (char_length(trim(display_name)) BETWEEN 1 AND 200),
  status text NOT NULL DEFAULT 'onboarding' CHECK (status IN ('onboarding', 'active', 'on_hold', 'inactive', 'terminated', 'archived')),
  entity_type text,
  tax_return_type text,
  tax_id_encrypted text,
  tax_id_match text,
  tax_id_last4 text CHECK (tax_id_last4 IS NULL OR tax_id_last4 ~ '^[0-9]{4}$'),
  year_end_month integer NOT NULL DEFAULT 12 CHECK (year_end_month BETWEEN 1 AND 12),
  year_end_day integer NOT NULL DEFAULT 31 CHECK (year_end_day BETWEEN 1 AND 31),
  accounting_software text,
  contact_method text NOT NULL DEFAULT 'email' CHECK (contact_method IN ('email', 'phone', 'sms')),
  requested_services text[] NOT NULL DEFAULT ARRAY[]::text[],
  partner_id uuid NOT NULL REFERENCES staff(id) ON DELETE RESTRICT,
  lead_id uuid NOT NULL REFERENCES staff(id) ON DELETE RESTRICT,
  personal_tax_enrolled boolean NOT NULL DEFAULT false,
  onboarding_step integer NOT NULL DEFAULT 1 CHECK (onboarding_step BETWEEN 1 AND 7),
  submitted_for_approval_at timestamptz,
  activated_at timestamptz,
  activated_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  ended_reason text,
  deleted_at timestamptz,
  deleted_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1)
);
-- Duplicate tax ID check unique per type when present (Rule 2.6 & 14.3)
CREATE UNIQUE INDEX idx_clients_tax_id_match_unique ON clients (type, tax_id_match) WHERE tax_id_match IS NOT NULL AND deleted_at IS NULL;
CREATE INDEX idx_clients_partner ON clients (partner_id) WHERE deleted_at IS NULL;
CREATE INDEX idx_clients_lead ON clients (lead_id) WHERE deleted_at IS NULL;
CREATE INDEX idx_clients_status ON clients (status) WHERE deleted_at IS NULL;
CREATE INDEX idx_clients_name_lower ON clients (lower(display_name)) WHERE deleted_at IS NULL;

-- 2. Retired permanent client IDs (Rule 2.5: never reused)
CREATE TABLE retired_client_ids (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  public_id text NOT NULL UNIQUE CHECK (public_id ~ '^[A-Z]{4}[0-9]{4}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1)
);

-- 3. Client contacts
CREATE TABLE client_contacts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id uuid NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(trim(name)) BETWEEN 1 AND 120),
  relationship text NOT NULL DEFAULT 'Primary',
  email text,
  mobile text,
  is_primary boolean NOT NULL DEFAULT false,
  is_registered_signer boolean NOT NULL DEFAULT false,
  sms_consent_at timestamptz,
  sms_opt_out_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1)
);
CREATE INDEX idx_client_contacts_client ON client_contacts (client_id);
CREATE UNIQUE INDEX idx_client_contacts_one_primary ON client_contacts (client_id) WHERE is_primary = true;

-- 4. Client addresses
CREATE TABLE client_addresses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id uuid NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('mailing', 'business', 'home')),
  line1 text NOT NULL,
  line2 text,
  city text NOT NULL,
  state text NOT NULL CHECK (char_length(state) = 2),
  zip text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1)
);
CREATE INDEX idx_client_addresses_client ON client_addresses (client_id);

-- 5. Client filing states
CREATE TABLE client_filing_states (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id uuid NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  state text NOT NULL CHECK (char_length(state) = 2),
  taxes text[] NOT NULL DEFAULT ARRAY['Income tax']::text[],
  starts_on date NOT NULL DEFAULT CURRENT_DATE,
  ends_on date,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  UNIQUE (client_id, state, starts_on)
);
CREATE INDEX idx_client_filing_states_client ON client_filing_states (client_id);
CREATE INDEX idx_client_filing_states_state ON client_filing_states (state);

-- 6. Client relationships (owner, spouse, dependent)
CREATE TABLE client_relationships (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  from_client_id uuid NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  to_client_id uuid NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('owner', 'spouse', 'dependent')),
  ownership_bp integer CHECK (ownership_bp IS NULL OR (ownership_bp BETWEEN 0 AND 10000)),
  starts_on date NOT NULL DEFAULT CURRENT_DATE,
  ends_on date,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  CHECK (from_client_id <> to_client_id),
  UNIQUE (from_client_id, to_client_id, kind)
);
CREATE INDEX idx_client_relationships_from ON client_relationships (from_client_id);
CREATE INDEX idx_client_relationships_to ON client_relationships (to_client_id);

-- 7. Client team places (Section 8.7)
CREATE TABLE client_team (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id uuid NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  place text NOT NULL CHECK (place IN ('partner', 'lead', 'preparer', 'reviewer', 'bookkeeper', 'payroll_specialist')),
  staff_id uuid NOT NULL REFERENCES staff(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  UNIQUE (client_id, place)
);
CREATE INDEX idx_client_team_client ON client_team (client_id);
CREATE INDEX idx_client_team_staff ON client_team (staff_id);

-- 8. Client groups
CREATE TABLE client_groups (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL UNIQUE CHECK (char_length(trim(name)) BETWEEN 1 AND 120),
  description text,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1)
);

CREATE TABLE client_group_members (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  group_id uuid NOT NULL REFERENCES client_groups(id) ON DELETE CASCADE,
  client_id uuid NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  UNIQUE (group_id, client_id)
);
CREATE INDEX idx_group_members_client ON client_group_members (client_id);

-- 9. Favorites & recent clients
CREATE TABLE favorites (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  staff_id uuid NOT NULL REFERENCES staff(id) ON DELETE CASCADE,
  client_id uuid NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  UNIQUE (staff_id, client_id)
);

CREATE TABLE recent_clients (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  staff_id uuid NOT NULL REFERENCES staff(id) ON DELETE CASCADE,
  client_id uuid NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  viewed_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  UNIQUE (staff_id, client_id)
);
CREATE INDEX idx_recent_clients_staff_viewed ON recent_clients (staff_id, viewed_at DESC);

-- 10. Custom fields & values (Section 8.3)
CREATE TABLE custom_fields (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL UNIQUE CHECK (char_length(trim(name)) BETWEEN 1 AND 80),
  help_text text,
  kind text NOT NULL CHECK (kind IN ('text', 'number', 'date', 'boolean', 'single_select', 'multi_select', 'url')),
  choices text[],
  applies_to text NOT NULL CHECK (applies_to IN ('individual', 'business', 'both')),
  required_for_activation boolean NOT NULL DEFAULT false,
  sort_order integer NOT NULL DEFAULT 0,
  archived_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1)
);

CREATE TABLE custom_field_values (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  field_id uuid NOT NULL REFERENCES custom_fields(id) ON DELETE CASCADE,
  client_id uuid NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  value jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  UNIQUE (field_id, client_id)
);
CREATE INDEX idx_custom_field_values_client ON custom_field_values (client_id);

-- 11. Tags & taggings
CREATE TABLE tags (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL UNIQUE CHECK (char_length(trim(name)) BETWEEN 1 AND 60),
  color text NOT NULL DEFAULT '#0B6E63' CHECK (color ~ '^#[0-9A-Fa-f]{6}$'),
  archived_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1)
);

CREATE TABLE taggings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tag_id uuid NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
  record_type text NOT NULL,
  record_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  UNIQUE (tag_id, record_type, record_id)
);
CREATE INDEX idx_taggings_record ON taggings (record_type, record_id);

-- 12. Owner year profit/loss roll-up (Section 8.2 & 14.3)
CREATE TABLE owner_year_results (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_client_id uuid NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  business_client_id uuid NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  tax_year integer NOT NULL CHECK (tax_year BETWEEN 1990 AND 2100),
  estimate_cents bigint,
  final_cents bigint,
  source text NOT NULL CHECK (source IN ('K-1', 'Schedule C', 'Schedule D', 'Schedule E', 'books')),
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  UNIQUE (owner_client_id, business_client_id, tax_year)
);
CREATE INDEX idx_owner_year_results_owner ON owner_year_results (owner_client_id, tax_year DESC);

-- 13. Payment authorizations (never card or bank numbers — Rule 8.8 & 14.3)
CREATE TABLE payment_authorizations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id uuid NOT NULL UNIQUE REFERENCES clients(id) ON DELETE CASCADE,
  allowed_methods text[] NOT NULL DEFAULT ARRAY['check', 'wire']::text[],
  authorized_by_name text,
  authorized_on date,
  status text NOT NULL DEFAULT 'none' CHECK (status IN ('none', 'pending', 'signed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1)
);

-- 14. Contact log (Section 8.6 & 14.9 — cannot be in the future)
CREATE TABLE contact_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id uuid NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('call', 'meeting', 'text', 'note')),
  happened_at timestamptz NOT NULL,
  contact_id uuid REFERENCES client_contacts(id) ON DELETE SET NULL,
  summary text NOT NULL CHECK (char_length(trim(summary)) BETWEEN 1 AND 5000),
  history jsonb NOT NULL DEFAULT '[]'::jsonb,
  deleted_at timestamptz,
  deleted_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1)
);
CREATE INDEX idx_contact_log_client ON contact_log (client_id, happened_at DESC) WHERE deleted_at IS NULL;

-- 15. Pinned notes (Section 8.2 & 14.9)
CREATE TABLE pinned_notes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id uuid NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  text text NOT NULL CHECK (char_length(trim(text)) BETWEEN 1 AND 2000),
  sort_order integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1)
);
CREATE INDEX idx_pinned_notes_client ON pinned_notes (client_id, sort_order);

-- 16. Activity timeline (Section 8.6 & 14.11 — billing entries hidden from non-billing roles)
CREATE TABLE activity (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id uuid REFERENCES clients(id) ON DELETE CASCADE,
  project_id uuid,
  actor_id uuid REFERENCES staff(id) ON DELETE SET NULL,
  kind text NOT NULL,
  summary text NOT NULL,
  record_type text NOT NULL,
  record_id text NOT NULL,
  has_amount boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1)
);
CREATE INDEX idx_activity_client_time ON activity (client_id, created_at DESC);

-- Foreign key for access_grant_clients now that clients table exists
ALTER TABLE access_grant_clients
  ADD CONSTRAINT fk_access_grant_clients_client
  FOREIGN KEY (client_id) REFERENCES clients(id) ON DELETE CASCADE;

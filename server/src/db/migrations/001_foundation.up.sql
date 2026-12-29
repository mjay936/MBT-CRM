-- MUSE MBT CRM — Migration 001 (UP): Phase 1 Foundation
-- Rules enforced at DB level:
--   - Random UUID primary keys (non-countable)
--   - Fixed enum choices checked by the database
--   - Append-only audit_log protected by trigger
--   - Version column for optimistic locking (Rule 5.5)
--   - Unique constraints preventing races (Rule 14.1)

-- 1. Staff (Section 14.2)
CREATE TABLE staff (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (char_length(trim(name)) BETWEEN 1 AND 120),
  email text NOT NULL UNIQUE CHECK (char_length(trim(email)) BETWEEN 3 AND 254),
  phone text CHECK (phone IS NULL OR char_length(phone) <= 40),
  role text NOT NULL CHECK (role IN ('administrator', 'partner', 'lead', 'associate', 'finance')),
  manager_id uuid REFERENCES staff(id) ON DELETE RESTRICT,
  open_task_limit integer NOT NULL DEFAULT 25 CHECK (open_task_limit BETWEEN 1 AND 500),
  time_zone text NOT NULL DEFAULT 'America/New_York',
  appearance text NOT NULL DEFAULT 'system' CHECK (appearance IN ('system', 'light', 'dark')),
  active boolean NOT NULL DEFAULT true,
  deactivated_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  CHECK (manager_id IS NULL OR manager_id <> id)
);
CREATE INDEX idx_staff_manager ON staff (manager_id);
CREATE INDEX idx_staff_role_active ON staff (role, active);

-- 2. Role permissions (Section 3.6 & 14.2)
CREATE TABLE role_permissions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  role text NOT NULL CHECK (role IN ('administrator', 'partner', 'lead', 'associate', 'finance')),
  feature text NOT NULL CHECK (feature IN (
    'view_clients_in_scope',
    'create_or_draft_clients',
    'edit_client_details',
    'manage_groups_and_tags',
    'create_and_assign_projects',
    'work_on_assigned_tasks',
    'request_transfer',
    'edit_templates',
    'request_documents',
    'open_tax_identity_docs',
    'view_client_logins',
    'create_proposals',
    'view_prices_and_amounts',
    'create_invoices_and_payments',
    'approve_billing_requests',
    'export_lists',
    'manage_settings_people_access'
  )),
  level text NOT NULL CHECK (level IN ('off', 'view', 'edit')),
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  UNIQUE (role, feature)
);

-- 3. Extra access grants (Section 3.4, 3.8 & 14.2)
CREATE TABLE access_grants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  staff_id uuid NOT NULL REFERENCES staff(id) ON DELETE RESTRICT,
  feature text NOT NULL CHECK (feature IN (
    'view_clients_in_scope',
    'create_or_draft_clients',
    'edit_client_details',
    'manage_groups_and_tags',
    'create_and_assign_projects',
    'work_on_assigned_tasks',
    'request_transfer',
    'edit_templates',
    'request_documents',
    'open_tax_identity_docs',
    'view_client_logins',
    'create_proposals',
    'view_prices_and_amounts',
    'create_invoices_and_payments',
    'approve_billing_requests',
    'export_lists',
    'manage_settings_people_access',
    'manage_unassigned_inbox'
  )),
  level text NOT NULL CHECK (level IN ('view', 'edit')),
  scope_type text NOT NULL CHECK (scope_type IN ('firm', 'tree', 'team', 'clients')),
  scope_id uuid,
  scope_label text,
  starts_on date,
  ends_on date,
  reason text NOT NULL CHECK (char_length(trim(reason)) BETWEEN 3 AND 500),
  revoked_at timestamptz,
  revoked_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  CHECK (starts_on IS NULL OR ends_on IS NULL OR ends_on >= starts_on)
);
CREATE INDEX idx_access_grants_staff ON access_grants (staff_id);
CREATE INDEX idx_access_grants_active ON access_grants (staff_id, revoked_at, starts_on, ends_on);

-- 4. Chosen-client rows for client-scoped access grants (Section 14.2)
CREATE TABLE access_grant_clients (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  grant_id uuid NOT NULL REFERENCES access_grants(id) ON DELETE CASCADE,
  client_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  UNIQUE (grant_id, client_id)
);
CREATE INDEX idx_access_grant_clients_client ON access_grant_clients (client_id);

-- 5. Per-person preferences (Section 14.2)
CREATE TABLE staff_preferences (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  staff_id uuid NOT NULL UNIQUE REFERENCES staff(id) ON DELETE CASCADE,
  table_settings jsonb NOT NULL DEFAULT '{}'::jsonb,
  table_density text NOT NULL DEFAULT 'comfortable' CHECK (table_density IN ('comfortable', 'compact')),
  default_view_id uuid,
  sidebar_collapsed boolean NOT NULL DEFAULT false,
  notification_choices jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1)
);

-- 6. Sessions (Section 14.2 — stores only hashed session token!)
CREATE TABLE sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  staff_id uuid NOT NULL REFERENCES staff(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE CHECK (char_length(token_hash) = 64),
  started_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  ended_at timestamptz,
  device text,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1)
);
CREATE INDEX idx_sessions_staff_active ON sessions (staff_id, ended_at);

-- 7. Settings (Section 11.8 & 14.11)
CREATE TABLE settings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  key text NOT NULL UNIQUE CHECK (char_length(trim(key)) BETWEEN 1 AND 120),
  value jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1)
);

-- 8. Audit log (Section 5.8, 14.11 — strictly add-only!)
CREATE TABLE audit_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_id uuid REFERENCES staff(id) ON DELETE SET NULL,
  action text NOT NULL CHECK (char_length(trim(action)) BETWEEN 1 AND 120),
  record_type text NOT NULL CHECK (char_length(trim(record_type)) BETWEEN 1 AND 120),
  record_id text NOT NULL CHECK (char_length(trim(record_id)) BETWEEN 1 AND 120),
  old_values jsonb,
  new_values jsonb,
  reason text,
  ip text,
  at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_audit_log_at ON audit_log (at DESC);
CREATE INDEX idx_audit_log_actor ON audit_log (actor_id, at DESC);
CREATE INDEX idx_audit_log_record ON audit_log (record_type, record_id, at DESC);

CREATE OR REPLACE FUNCTION prevent_audit_log_mutation()
RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'audit_log is append-only and cannot be modified or deleted (Rule 5.8)';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_audit_log_immutable
BEFORE UPDATE OR DELETE ON audit_log
FOR EACH ROW EXECUTE FUNCTION prevent_audit_log_mutation();

-- 9. Request keys for idempotency (Rule 5.6 & 14.11)
CREATE TABLE request_keys (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  key text NOT NULL,
  staff_id uuid NOT NULL REFERENCES staff(id) ON DELETE CASCADE,
  action text NOT NULL,
  status_code integer NOT NULL DEFAULT 200,
  result jsonb NOT NULL DEFAULT '{}'::jsonb,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  UNIQUE (key, staff_id, action)
);
CREATE INDEX idx_request_keys_expires ON request_keys (expires_at);

-- 10. Scheduled job runs (Section 14.11 & 15.4)
CREATE TABLE job_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job text NOT NULL CHECK (char_length(trim(job)) BETWEEN 1 AND 80),
  run_for_day date NOT NULL,
  state text NOT NULL CHECK (state IN ('running', 'completed', 'failed')),
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  counts jsonb NOT NULL DEFAULT '{}'::jsonb,
  error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  UNIQUE (job, run_for_day)
);
CREATE INDEX idx_job_runs_started ON job_runs (started_at DESC);

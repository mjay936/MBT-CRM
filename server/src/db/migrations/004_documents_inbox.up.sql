-- Phase 4: Documents, Document Requests, Reminders, Inbox, Unassigned, Sender Rules, Client Logins

-- 1. Documents & Versions (Section 9.1 & 14.8 — NO document lock per Rule 2.12)
CREATE TABLE documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id uuid NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  folder_year integer CHECK (folder_year IS NULL OR folder_year BETWEEN 1990 AND 2100),
  doc_type text NOT NULL CHECK (doc_type IN (
    'tax_return','tax_source','identity','registration','engagement_letter',
    'financial_statement','bank_statement','payroll','correspondence','receipt','general'
  )),
  display_name text NOT NULL CHECK (char_length(trim(display_name)) BETWEEN 1 AND 240),
  current_version_id uuid,
  project_id uuid REFERENCES projects(id) ON DELETE SET NULL,
  deleted_at timestamptz,
  deleted_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1)
);
CREATE INDEX idx_documents_client_year ON documents (client_id, folder_year) WHERE deleted_at IS NULL;
CREATE INDEX idx_documents_type ON documents (doc_type) WHERE deleted_at IS NULL;

CREATE TABLE document_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  document_id uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  number integer NOT NULL CHECK (number >= 1),
  original_name text NOT NULL,
  storage_key text NOT NULL,
  size_bytes integer NOT NULL CHECK (size_bytes >= 0 AND size_bytes <= 26214400),
  mime_type text NOT NULL,
  sha256 text NOT NULL,
  scan_status text NOT NULL DEFAULT 'not_scanned_demo' CHECK (scan_status IN ('not_scanned_demo')),
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  UNIQUE (document_id, number)
);

-- 2. Document Requests & Items (Section 9.2–9.4)
CREATE TABLE document_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id uuid NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  project_id uuid REFERENCES projects(id) ON DELETE SET NULL,
  task_id uuid REFERENCES tasks(id) ON DELETE SET NULL,
  send_mode text NOT NULL DEFAULT 'now' CHECK (send_mode IN ('now', 'scheduled', 'after_section')),
  sent_at timestamptz,
  remind_days_before integer NOT NULL DEFAULT 3 CHECK (remind_days_before BETWEEN 0 AND 60),
  remind_every_days integer NOT NULL DEFAULT 7 CHECK (remind_every_days BETWEEN 1 AND 60),
  remind_max integer NOT NULL DEFAULT 4 CHECK (remind_max BETWEEN 1 AND 20),
  reminders_enabled boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1)
);

CREATE TABLE document_request_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id uuid NOT NULL REFERENCES document_requests(id) ON DELETE CASCADE,
  client_id uuid NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  project_id uuid REFERENCES projects(id) ON DELETE SET NULL,
  task_id uuid REFERENCES tasks(id) ON DELETE SET NULL,
  name text NOT NULL CHECK (char_length(trim(name)) BETWEEN 1 AND 240),
  instructions text,
  period_year integer,
  due_on date NOT NULL,
  required boolean NOT NULL DEFAULT true,
  status text NOT NULL DEFAULT 'requested' CHECK (status IN (
    'not_sent','requested','received','accepted','rejected','waived','not_applicable'
  )),
  status_reason text,
  document_id uuid REFERENCES documents(id) ON DELETE SET NULL,
  reminder_count integer NOT NULL DEFAULT 0 CHECK (reminder_count >= 0),
  last_reminded_at timestamptz,
  next_reminder_on date,
  deleted_at timestamptz,
  deleted_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1)
);
CREATE INDEX idx_req_items_client ON document_request_items (client_id, status) WHERE deleted_at IS NULL;
CREATE INDEX idx_req_items_due ON document_request_items (next_reminder_on) WHERE deleted_at IS NULL;

-- Combined daily reminder log (Rule 9.4: at most 1 automatic reminder per client per day)
CREATE TABLE reminder_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id uuid NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  item_ids uuid[] NOT NULL,
  channel text NOT NULL CHECK (channel IN ('email', 'sms')),
  sent_for_day date NOT NULL,
  simulated_label text NOT NULL DEFAULT 'Simulated, not sent',
  summary text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  UNIQUE (client_id, sent_for_day)
);

-- 3. Unified Inbox (Email + SMS), Attachments, Sender Rules, Email-to-Project (Section 13.3 & 7.10)
CREATE TABLE messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  thread_id uuid NOT NULL,
  client_id uuid REFERENCES clients(id) ON DELETE SET NULL,
  channel text NOT NULL CHECK (channel IN ('email', 'sms')),
  direction text NOT NULL CHECK (direction IN ('in', 'out')),
  sender_address text NOT NULL,
  recipient_address text NOT NULL,
  subject text,
  body text NOT NULL,
  sent_at timestamptz NOT NULL DEFAULT now(),
  simulated_label text,
  read_at timestamptz,
  not_client_related boolean NOT NULL DEFAULT false,
  deleted_at timestamptz,
  deleted_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1)
);
CREATE INDEX idx_messages_thread ON messages (thread_id, sent_at ASC) WHERE deleted_at IS NULL;
CREATE INDEX idx_messages_client ON messages (client_id, sent_at DESC) WHERE deleted_at IS NULL;
CREATE INDEX idx_messages_unassigned ON messages (sent_at DESC) WHERE client_id IS NULL AND not_client_related = false AND deleted_at IS NULL;

CREATE TABLE message_attachments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  message_id uuid NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  name text NOT NULL,
  mime_type text NOT NULL,
  size_bytes integer NOT NULL CHECK (size_bytes >= 0 AND size_bytes <= 26214400),
  storage_key text NOT NULL,
  sha256 text NOT NULL,
  saved_document_id uuid REFERENCES documents(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1)
);

-- Rule 7.10: One email thread can start AT MOST ONE project
CREATE TABLE thread_projects (
  thread_id uuid PRIMARY KEY,
  project_id uuid NOT NULL UNIQUE REFERENCES projects(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1)
);

CREATE TABLE sender_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  address text NOT NULL UNIQUE,
  client_id uuid NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1)
);

-- 4. Client Logins Vault (Section 8.5 — encrypted demo passwords, never listed)
CREATE TABLE client_logins (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id uuid NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(trim(name)) BETWEEN 1 AND 120),
  category text NOT NULL DEFAULT 'Portal',
  url text,
  username text NOT NULL,
  password_encrypted text NOT NULL,
  account_hint text CHECK (account_hint IS NULL OR char_length(account_hint) <= 8),
  note text,
  deleted_at timestamptz,
  deleted_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1)
);

CREATE TABLE client_login_shares (
  login_id uuid NOT NULL REFERENCES client_logins(id) ON DELETE CASCADE,
  staff_id uuid NOT NULL REFERENCES staff(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  PRIMARY KEY (login_id, staff_id)
);

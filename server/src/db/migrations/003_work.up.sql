-- MUSE MBT CRM — Migration 003 (UP): Phase 3 Work, Templates, Repeats, Review, Chat, Approvals, Notifications

-- 1. Templates & Versions (Section 14.5)
CREATE TABLE templates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (char_length(trim(name)) BETWEEN 1 AND 160),
  category text NOT NULL,
  service_name text,
  current_version_id uuid,
  archived_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1)
);
CREATE UNIQUE INDEX idx_templates_active_name ON templates (lower(name)) WHERE archived_at IS NULL;

CREATE TABLE template_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  template_id uuid NOT NULL REFERENCES templates(id) ON DELETE CASCADE,
  number integer NOT NULL CHECK (number >= 1),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published')),
  description text,
  repeat_rule jsonb,
  create_ahead_days integer NOT NULL DEFAULT 28 CHECK (create_ahead_days BETWEEN 0 AND 370),
  project_due_rule text,
  internal_due_days_before integer NOT NULL DEFAULT 3 CHECK (internal_due_days_before BETWEEN 0 AND 90),
  reviewer_place text DEFAULT 'reviewer',
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  UNIQUE (template_id, number)
);

ALTER TABLE templates
  ADD CONSTRAINT fk_templates_current_version
  FOREIGN KEY (current_version_id) REFERENCES template_versions(id) ON DELETE SET NULL;

CREATE TABLE template_sections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  version_id uuid NOT NULL REFERENCES template_versions(id) ON DELETE CASCADE,
  title text NOT NULL,
  sort_order integer NOT NULL DEFAULT 0,
  first_time_only boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1)
);
CREATE INDEX idx_template_sections_version ON template_sections (version_id, sort_order);

CREATE TABLE template_tasks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  section_id uuid NOT NULL REFERENCES template_sections(id) ON DELETE CASCADE,
  parent_task_id uuid REFERENCES template_tasks(id) ON DELETE CASCADE,
  title text NOT NULL,
  instructions text,
  place text NOT NULL DEFAULT 'preparer',
  specific_staff_id uuid REFERENCES staff(id) ON DELETE SET NULL,
  required boolean NOT NULL DEFAULT true,
  due_anchor text NOT NULL DEFAULT 'before_project_due' CHECK (due_anchor IN ('before_project_due', 'after_project_start', 'after_previous')),
  due_days integer,
  sort_order integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1)
);
CREATE INDEX idx_template_tasks_section ON template_tasks (section_id, sort_order);

CREATE TABLE template_task_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  task_id uuid NOT NULL REFERENCES template_tasks(id) ON DELETE CASCADE,
  waits_for_task_id uuid NOT NULL REFERENCES template_tasks(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  CHECK (task_id <> waits_for_task_id),
  UNIQUE (task_id, waits_for_task_id)
);

CREATE TABLE template_checklist_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  task_id uuid NOT NULL REFERENCES template_tasks(id) ON DELETE CASCADE,
  text text NOT NULL,
  document_required boolean NOT NULL DEFAULT false,
  sort_order integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1)
);

CREATE TABLE template_client_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  version_id uuid NOT NULL REFERENCES template_versions(id) ON DELETE CASCADE,
  name text NOT NULL,
  instructions text,
  required boolean NOT NULL DEFAULT true,
  due_rule_days integer NOT NULL DEFAULT 10,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1)
);

CREATE TABLE template_suggestions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  template_id uuid NOT NULL REFERENCES templates(id) ON DELETE CASCADE,
  suggested_by uuid NOT NULL REFERENCES staff(id) ON DELETE RESTRICT,
  summary text NOT NULL CHECK (char_length(trim(summary)) BETWEEN 3 AND 2000),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  decided_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  decision_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1)
);

-- 2. Repeat schedules (Section 7.9 & 14.5)
CREATE TABLE repeat_schedules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id uuid NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  service_name text NOT NULL,
  template_id uuid NOT NULL REFERENCES templates(id) ON DELETE RESTRICT,
  rule jsonb NOT NULL,
  create_ahead_days integer NOT NULL DEFAULT 28 CHECK (create_ahead_days BETWEEN 0 AND 370),
  first_due_on date NOT NULL,
  next_due_on date NOT NULL,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'ended')),
  paused_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1)
);
CREATE UNIQUE INDEX idx_repeat_active_unique ON repeat_schedules (client_id, service_name, template_id) WHERE status = 'active';

-- 3. Projects, Sections, Tasks, Subtasks, Dependencies (Section 14.6)
-- Zero hours/rate/price columns (Rules 2.1 & 2.14)
CREATE TABLE projects (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (char_length(trim(name)) BETWEEN 1 AND 120),
  client_id uuid REFERENCES clients(id) ON DELETE RESTRICT,
  service_name text,
  template_version_id uuid REFERENCES template_versions(id) ON DELETE SET NULL,
  repeat_schedule_id uuid REFERENCES repeat_schedules(id) ON DELETE SET NULL,
  period_start date,
  period_end date,
  period_label text,
  start_on date,
  internal_due_on date,
  client_due_on date,
  original_due_on date,
  status text NOT NULL DEFAULT 'not_started' CHECK (status IN ('not_started', 'in_progress', 'waiting_on_client', 'in_review', 'on_hold', 'completed', 'cancelled')),
  status_reason text,
  priority text NOT NULL DEFAULT 'normal' CHECK (priority IN ('low', 'normal', 'high')),
  assignee_id uuid NOT NULL REFERENCES staff(id) ON DELETE RESTRICT,
  reviewer_id uuid REFERENCES staff(id) ON DELETE SET NULL,
  assigned_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  description text CHECK (description IS NULL OR char_length(description) <= 5000),
  completed_at timestamptz,
  completed_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  deleted_at timestamptz,
  deleted_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  CHECK (internal_due_on IS NULL OR client_due_on IS NULL OR internal_due_on <= client_due_on),
  CHECK (client_id IS NULL OR (service_name IS NOT NULL AND char_length(trim(service_name)) > 0))
);
CREATE UNIQUE INDEX idx_projects_repeat_period_unique ON projects (repeat_schedule_id, period_start) WHERE repeat_schedule_id IS NOT NULL AND period_start IS NOT NULL AND deleted_at IS NULL;
CREATE INDEX idx_projects_assignee_status_due ON projects (assignee_id, status, client_due_on) WHERE deleted_at IS NULL;
CREATE INDEX idx_projects_client ON projects (client_id) WHERE deleted_at IS NULL;
CREATE INDEX idx_projects_reviewer ON projects (reviewer_id, status) WHERE deleted_at IS NULL;

CREATE TABLE project_sections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  title text NOT NULL,
  sort_order integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1)
);
CREATE INDEX idx_project_sections_project ON project_sections (project_id, sort_order);

CREATE TABLE tasks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  section_id uuid NOT NULL REFERENCES project_sections(id) ON DELETE CASCADE,
  parent_task_id uuid REFERENCES tasks(id) ON DELETE CASCADE,
  title text NOT NULL CHECK (char_length(trim(title)) BETWEEN 1 AND 240),
  instructions text,
  assignee_id uuid NOT NULL REFERENCES staff(id) ON DELETE RESTRICT,
  required boolean NOT NULL DEFAULT true,
  due_on date,
  due_set_by_hand boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done')),
  done_at timestamptz,
  done_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  sort_order integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1)
);
CREATE INDEX idx_tasks_project ON tasks (project_id, sort_order);
CREATE INDEX idx_tasks_assignee_status_due ON tasks (assignee_id, status, due_on);

CREATE TABLE task_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  task_id uuid NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  waits_for_task_id uuid NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  CHECK (task_id <> waits_for_task_id),
  UNIQUE (task_id, waits_for_task_id)
);
CREATE INDEX idx_task_links_waits ON task_links (waits_for_task_id);

CREATE TABLE task_checklist_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  task_id uuid NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  text text NOT NULL,
  done boolean NOT NULL DEFAULT false,
  document_required boolean NOT NULL DEFAULT false,
  sort_order integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1)
);

CREATE TABLE project_participants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  staff_id uuid NOT NULL REFERENCES staff(id) ON DELETE CASCADE,
  access text NOT NULL DEFAULT 'view' CHECK (access IN ('view', 'edit')),
  edit_requested_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  UNIQUE (project_id, staff_id)
);

-- 4. Review notes (Section 7.11)
CREATE TABLE review_notes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  task_id uuid REFERENCES tasks(id) ON DELETE SET NULL,
  author_id uuid NOT NULL REFERENCES staff(id) ON DELETE RESTRICT,
  text text NOT NULL CHECK (char_length(trim(text)) BETWEEN 1 AND 3000),
  kind text NOT NULL CHECK (kind IN ('must_fix', 'comment')),
  state text NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'fixed', 'resolved')),
  fixed_at timestamptz,
  resolved_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1)
);
CREATE INDEX idx_review_notes_project ON review_notes (project_id, state);

-- 5. Floating project chat (Section 7.6 — no transcript export!)
CREATE TABLE project_chat (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  staff_id uuid NOT NULL REFERENCES staff(id) ON DELETE RESTRICT,
  text text NOT NULL CHECK (char_length(trim(text)) BETWEEN 1 AND 3000),
  edited_at timestamptz,
  history jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1)
);
CREATE INDEX idx_project_chat_project ON project_chat (project_id, created_at ASC);

CREATE TABLE project_chat_mentions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  chat_id uuid NOT NULL REFERENCES project_chat(id) ON DELETE CASCADE,
  staff_id uuid NOT NULL REFERENCES staff(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  UNIQUE (chat_id, staff_id)
);

-- 6. Saved views (Section 7.3)
CREATE TABLE saved_views (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES staff(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(trim(name)) BETWEEN 1 AND 80),
  page text NOT NULL DEFAULT 'projects',
  filters jsonb NOT NULL DEFAULT '{}'::jsonb,
  columns jsonb NOT NULL DEFAULT '[]'::jsonb,
  sort jsonb,
  layout text NOT NULL DEFAULT 'list' CHECK (layout IN ('list', 'board', 'calendar')),
  shared_with text NOT NULL DEFAULT 'me' CHECK (shared_with IN ('me', 'team', 'tree', 'firm')),
  is_default boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  UNIQUE (owner_id, page, name)
);

-- 7. Approvals queue (Section 6.10 & 14.10 — requester can NEVER approve!)
CREATE TABLE approvals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind text NOT NULL CHECK (kind IN ('client_activation', 'transfer_request', 'template_suggestion', 'access_request')),
  record_type text NOT NULL,
  record_id text NOT NULL,
  client_id uuid REFERENCES clients(id) ON DELETE CASCADE,
  requested_by uuid NOT NULL REFERENCES staff(id) ON DELETE RESTRICT,
  reason text NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'withdrawn')),
  decided_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  decision_reason text,
  decided_at timestamptz,
  meta jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  CHECK (decided_by IS NULL OR decided_by <> requested_by)
);
CREATE UNIQUE INDEX idx_approvals_one_pending ON approvals (kind, record_type, record_id) WHERE status = 'pending';
CREATE INDEX idx_approvals_status ON approvals (status, created_at ASC);

-- 8. Notifications (Section 12 & 14.11 — never amounts, tax IDs, or passwords)
CREATE TABLE notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  staff_id uuid NOT NULL REFERENCES staff(id) ON DELETE CASCADE,
  kind text NOT NULL,
  text text NOT NULL,
  record_type text NOT NULL,
  record_id text NOT NULL,
  group_key text,
  event_key text,
  read_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES staff(id) ON DELETE SET NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1)
);
CREATE UNIQUE INDEX idx_notifications_event_unique ON notifications (staff_id, event_key) WHERE event_key IS NOT NULL;
CREATE INDEX idx_notifications_staff_read ON notifications (staff_id, read_at, created_at DESC);

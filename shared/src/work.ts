export type ProjectStatus =
  | 'not_started'
  | 'in_progress'
  | 'waiting_on_client'
  | 'in_review'
  | 'on_hold'
  | 'completed'
  | 'cancelled';

export const PROJECT_STATUSES: readonly ProjectStatus[] = [
  'not_started',
  'in_progress',
  'waiting_on_client',
  'in_review',
  'on_hold',
  'completed',
  'cancelled',
] as const;

export const PROJECT_STATUS_LABELS: Record<ProjectStatus, string> = {
  not_started: 'Not started',
  in_progress: 'In progress',
  waiting_on_client: 'Waiting on client',
  in_review: 'In review',
  on_hold: 'On hold',
  completed: 'Completed',
  cancelled: 'Cancelled',
};

export const PROJECT_STATUS_TONES: Record<ProjectStatus, 'gray' | 'blue' | 'amber' | 'purple' | 'green' | 'red'> = {
  not_started: 'gray',
  in_progress: 'blue',
  waiting_on_client: 'amber',
  in_review: 'purple',
  on_hold: 'amber',
  completed: 'green',
  cancelled: 'gray',
};

/** Exact allowed project status moves from Section 14.6 */
export const ALLOWED_PROJECT_STATUS_MOVES: Record<
  ProjectStatus,
  readonly { to: ProjectStatus; needsReason?: boolean; leadOrAbove?: boolean }[]
> = {
  not_started: [
    { to: 'in_progress' },
    { to: 'on_hold', needsReason: true },
    { to: 'cancelled', needsReason: true, leadOrAbove: true },
  ],
  in_progress: [
    { to: 'waiting_on_client' },
    { to: 'in_review' },
    { to: 'on_hold', needsReason: true },
    { to: 'completed' },
    { to: 'cancelled', needsReason: true, leadOrAbove: true },
  ],
  waiting_on_client: [
    { to: 'in_progress' },
    { to: 'on_hold', needsReason: true },
    { to: 'cancelled', needsReason: true, leadOrAbove: true },
  ],
  in_review: [
    { to: 'in_progress', needsReason: true }, // returned
    { to: 'completed' }, // approved
  ],
  on_hold: [
    { to: 'in_progress' },
    { to: 'not_started' },
    { to: 'cancelled', needsReason: true, leadOrAbove: true },
  ],
  completed: [
    { to: 'in_progress', needsReason: true }, // reopened with reason
  ],
  cancelled: [
    { to: 'not_started', needsReason: true, leadOrAbove: true },
  ],
};

export type ProjectPriority = 'low' | 'normal' | 'high';

export const PROJECT_PRIORITY_LABELS: Record<ProjectPriority, string> = {
  low: 'Low',
  normal: 'Normal',
  high: 'High',
};

export type RepeatUnit = 'none' | 'weekly' | 'monthly' | 'quarterly' | 'yearly';

export interface RepeatRule {
  unit: RepeatUnit;
  every?: number;
  dayOfMonth?: number;
  originalDay?: number;
  lastDayOfMonth?: boolean;
  weekdays?: number[];
}

export const TEMPLATE_CATEGORIES = [
  'Client onboarding',
  'Bookkeeping',
  'Payroll',
  'Business tax',
  'Individual tax',
  'Sales tax and compliance',
  'Advisory and notices',
] as const;

export type TemplateCategory = (typeof TEMPLATE_CATEGORIES)[number];

export type DueAnchor = 'before_project_due' | 'after_project_start' | 'after_previous';

export interface TemplateChecklistItemDef {
  id?: string;
  text: string;
  documentRequired: boolean;
  sortOrder: number;
}

export interface TemplateTaskDef {
  id?: string;
  tempKey?: string;
  parentTaskId?: string | null;
  title: string;
  instructions: string | null;
  place: string;
  required: boolean;
  dueAnchor: DueAnchor;
  dueDays: number | null;
  sortOrder: number;
  waitsForTitles?: string[];
  waitsForIds?: string[];
  checklist?: TemplateChecklistItemDef[];
}

export interface TemplateSectionDef {
  id?: string;
  title: string;
  sortOrder: number;
  firstTimeOnly: boolean;
  tasks: TemplateTaskDef[];
}

export interface TemplateClientItemDef {
  id?: string;
  name: string;
  instructions: string | null;
  required: boolean;
  dueRuleDays: number;
}

export interface TemplateSummary {
  id: string;
  name: string;
  category: string;
  serviceName: string | null;
  archivedAt: string | null;
  currentVersionId: string | null;
  versionNumber: number;
  versionStatus: 'draft' | 'published';
  repeatUnit: RepeatUnit;
  taskCount: number;
  timesUsed: number;
  updatedAt: string;
}

export interface TemplateDetail extends TemplateSummary {
  description: string | null;
  createAheadDays: number;
  projectDueRule: string | null;
  internalDueDaysBefore: number;
  reviewerPlace: string | null;
  repeatRule: RepeatRule | null;
  sections: TemplateSectionDef[];
  clientItems: TemplateClientItemDef[];
}

export interface TaskChecklistItem {
  id: string;
  text: string;
  done: boolean;
  documentRequired: boolean;
  sortOrder: number;
}

export interface TaskItem {
  id: string;
  projectId: string;
  projectName?: string;
  clientId?: string | null;
  clientName?: string | null;
  sectionId: string;
  parentTaskId: string | null;
  title: string;
  instructions: string | null;
  assigneeId: string;
  assigneeName: string;
  required: boolean;
  dueOn: string | null;
  dueSetByHand: boolean;
  status: 'open' | 'done';
  doneAt: string | null;
  doneByName: string | null;
  sortOrder: number;
  waitsForIds: string[];
  blockedBy: { taskId: string; title: string; assigneeName: string }[];
  isLocked: boolean;
  checklist: TaskChecklistItem[];
  subtasks: TaskItem[];
}

export interface ProjectSectionItem {
  id: string;
  title: string;
  sortOrder: number;
  tasks: TaskItem[];
}

export interface ReviewNoteItem {
  id: string;
  projectId: string;
  taskId: string | null;
  taskTitle: string | null;
  authorId: string;
  authorName: string;
  text: string;
  kind: 'must_fix' | 'comment';
  state: 'open' | 'fixed' | 'resolved';
  fixedAt: string | null;
  resolvedAt: string | null;
  createdAt: string;
}

export interface ProjectChatMessage {
  id: string;
  projectId: string;
  staffId: string;
  staffName: string;
  text: string;
  editedAt: string | null;
  history: { text: string; editedAt: string }[];
  createdAt: string;
}

export interface ProjectParticipant {
  staffId: string;
  staffName: string;
  access: 'view' | 'edit';
  editRequestedAt: string | null;
}

export interface ProjectListItem {
  id: string;
  name: string;
  clientId: string | null;
  clientName: string | null;
  clientPublicId: string | null;
  serviceName: string | null;
  periodLabel: string | null;
  status: ProjectStatus;
  priority: ProjectPriority;
  assigneeId: string;
  assigneeName: string;
  nextAssigneeName: string | null;
  nextStepTitle: string | null;
  reviewerId: string | null;
  reviewerName: string | null;
  internalDueOn: string | null;
  clientDueOn: string | null;
  isOverdue: boolean;
  doneTasks: number;
  totalTasks: number;
  openMustFixCount: number;
  repeats: boolean;
  tags: { id: string; name: string; color: string }[];
  updatedAt: string;
}

export interface ProjectDetail extends ProjectListItem {
  description: string | null;
  startOn: string | null;
  statusReason: string | null;
  completedAt: string | null;
  completedByName: string | null;
  assignedByName: string | null;
  repeatScheduleId: string | null;
  templateVersionId: string | null;
  version: number;
  sections: ProjectSectionItem[];
  reviewNotes: ReviewNoteItem[];
  participants: ProjectParticipant[];
  completionBlockers: { kind: string; id: string; label: string }[];
}

export interface SavedViewItem {
  id: string;
  ownerId: string;
  ownerName: string;
  name: string;
  page: string;
  filters: Record<string, unknown>;
  columns: string[];
  sort: { by: string; dir: 'asc' | 'desc' } | null;
  layout: 'list' | 'board' | 'calendar';
  sharedWith: 'me' | 'team' | 'tree' | 'firm';
  isDefault: boolean;
}

export type ApprovalKind =
  | 'client_activation'
  | 'transfer_request'
  | 'template_suggestion'
  | 'access_request';

export interface ApprovalItem {
  id: string;
  kind: ApprovalKind;
  recordType: string;
  recordId: string;
  clientId: string | null;
  clientName: string | null;
  requestedBy: string;
  requestedByName: string;
  reason: string;
  status: 'pending' | 'approved' | 'rejected' | 'withdrawn';
  decidedBy: string | null;
  decidedByName: string | null;
  decisionReason: string | null;
  decidedAt: string | null;
  createdAt: string;
  meta: Record<string, unknown>;
}

export interface NotificationItem {
  id: string;
  kind: string;
  text: string;
  recordType: string;
  recordId: string;
  readAt: string | null;
  createdAt: string;
}

export interface TodayResponse {
  scope: 'me' | 'team' | 'firm';
  summary: {
    overdue: number;
    dueToday: number;
    waitingOnClients: number;
    waitingForMyReview: number;
  };
  needsAttention: {
    id: string;
    kind: 'overdue' | 'returned_review' | 'must_fix';
    title: string;
    clientName: string | null;
    projectId: string;
    dueOn: string | null;
  }[];
  myTasks: {
    overdue: TaskItem[];
    today: TaskItem[];
    thisWeek: TaskItem[];
    later: TaskItem[];
  };
  approvals: ApprovalItem[];
  comingUp: ProjectListItem[];
}

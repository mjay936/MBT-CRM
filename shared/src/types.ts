import type { GrantableFeature, PermissionFeature, PermissionLevel, Role } from './roles.js';
import type { MenuGroupDef } from './menu.js';

export type Appearance = 'system' | 'light' | 'dark';
export type TableDensity = 'comfortable' | 'compact';
export type GrantScopeType = 'firm' | 'tree' | 'team' | 'clients';

export interface StaffMember {
  id: string;
  name: string;
  email: string;
  phone: string | null;
  role: Role;
  managerId: string | null;
  managerName: string | null;
  openTaskLimit: number;
  timeZone: string;
  appearance: Appearance;
  active: boolean;
  deactivatedAt: string | null;
  version: number;
}

export interface StaffPreferences {
  staffId: string;
  sidebarCollapsed: boolean;
  tableDensity: TableDensity;
  tableSettings: Record<string, unknown>;
  defaultViewId: string | null;
  notificationChoices: Record<string, boolean>;
  appearance: Appearance;
  version: number;
}

export interface AccessGrant {
  id: string;
  staffId: string;
  staffName: string;
  staffRole: Role;
  feature: GrantableFeature;
  level: 'view' | 'edit';
  scopeType: GrantScopeType;
  scopeId: string | null;
  scopeLabel: string | null;
  startsOn: string | null;
  endsOn: string | null;
  reason: string;
  revokedAt: string | null;
  revokedBy: string | null;
  revokedByName: string | null;
  createdAt: string;
  createdBy: string | null;
  createdByName: string | null;
  isCurrentlyActive: boolean;
  version: number;
}

export interface RolePermissionCell {
  role: Role;
  feature: PermissionFeature;
  level: PermissionLevel;
  locked: boolean;
  lockReason: string | null;
  version: number;
}

export interface FirmProfile {
  name: string;
  brandColor: string;
  address: string;
  timeZone: string;
  logoText: string;
  version: number;
  updatedAt: string;
  updatedByName: string | null;
}

export interface AuditLogEntry {
  id: string;
  actorId: string | null;
  actorName: string | null;
  actorRole: Role | null;
  action: string;
  recordType: string;
  recordId: string;
  oldValues: Record<string, unknown> | null;
  newValues: Record<string, unknown> | null;
  reason: string | null;
  at: string;
}

export interface JobRunEntry {
  id: string;
  job: string;
  runForDay: string;
  state: 'running' | 'completed' | 'failed';
  startedAt: string;
  finishedAt: string | null;
  counts: Record<string, number>;
  error: string | null;
}

export interface SessionInfo {
  user: StaffMember;
  preferences: StaffPreferences;
  activeGrants: AccessGrant[];
  effectivePermissions: Record<PermissionFeature, PermissionLevel>;
  phase1Menu: MenuGroupDef[];
  targetMenu: MenuGroupDef[];
  firm: FirmProfile;
  demoMode: true;
  sessionStartedAt: string;
  lastSeenAt: string;
}

export interface ApiErrorBody {
  code:
    | 'validation_error'
    | 'unauthenticated'
    | 'forbidden'
    | 'not_found'
    | 'version_conflict'
    | 'rate_limited'
    | 'internal_error';
  message: string;
  fieldErrors?: Record<string, string>;
  referenceId?: string;
  conflict?: {
    changedBy: string;
    changedAt: string;
    latest?: unknown;
  };
}

export interface PaginatedResponse<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}

export interface SimulatedActionRecord {
  id: string;
  channel: 'email' | 'sms' | 'signing' | 'payment' | 'accounting_export' | 'storage';
  label: 'Simulated, not sent';
  summary: string;
  createdAt: string;
}

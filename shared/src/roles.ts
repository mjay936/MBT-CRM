export type Role = 'administrator' | 'partner' | 'lead' | 'associate' | 'finance';

export const ROLES: readonly Role[] = [
  'administrator',
  'partner',
  'lead',
  'associate',
  'finance',
] as const;

export const ROLE_LABELS: Record<Role, string> = {
  administrator: 'Administrator',
  partner: 'Partner',
  lead: 'Team Lead',
  associate: 'Team Associate',
  finance: 'Finance & Accounting',
};

export const ROLE_SHORT_LABELS: Record<Role, string> = {
  administrator: 'Admin',
  partner: 'Partner',
  lead: 'Lead',
  associate: 'Associate',
  finance: 'Finance',
};

export const NON_ADMIN_ROLES: readonly Role[] = [
  'partner',
  'lead',
  'associate',
  'finance',
] as const;

export type PermissionLevel = 'off' | 'view' | 'edit';

export const BILLING_ROLES: readonly Role[] = [
  'administrator',
  'partner',
  'finance',
] as const;

export function isBillingRole(role: Role): boolean {
  return role === 'administrator' || role === 'partner' || role === 'finance';
}

export type PermissionFeature =
  | 'view_clients_in_scope'
  | 'create_or_draft_clients'
  | 'edit_client_details'
  | 'manage_groups_and_tags'
  | 'create_and_assign_projects'
  | 'work_on_assigned_tasks'
  | 'request_transfer'
  | 'edit_templates'
  | 'request_documents'
  | 'open_tax_identity_docs'
  | 'view_client_logins'
  | 'create_proposals'
  | 'view_prices_and_amounts'
  | 'create_invoices_and_payments'
  | 'approve_billing_requests'
  | 'export_lists'
  | 'manage_settings_people_access';

/** Additional grantable capabilities not shown as switches in 3.6 */
export type GrantableFeature = PermissionFeature | 'manage_unassigned_inbox';

export interface PermissionDefinition {
  feature: PermissionFeature;
  label: string;
  description: string;
  group: 'Clients' | 'Work' | 'Documents' | 'Billing' | 'System';
  /** Human-readable scope qualifier shown next to an On cell, matching Section 3.6 */
  scopeNote?: Partial<Record<Role, string>>;
}

export const PERMISSION_DEFINITIONS: readonly PermissionDefinition[] = [
  {
    feature: 'view_clients_in_scope',
    label: 'View clients in scope',
    description: 'Open client profiles permitted by the role’s tree, team, or assignment scope.',
    group: 'Clients',
  },
  {
    feature: 'create_or_draft_clients',
    label: 'Create or draft clients',
    description: 'Start onboarding drafts. Leads submit drafts to their Partner for activation.',
    group: 'Clients',
  },
  {
    feature: 'edit_client_details',
    label: 'Edit client details',
    description: 'Update profile information for clients in scope.',
    group: 'Clients',
    scopeNote: { finance: 'Billing fields only' },
  },
  {
    feature: 'manage_groups_and_tags',
    label: 'Manage client groups and tags',
    description: 'Create groups and apply tags across visible clients.',
    group: 'Clients',
  },
  {
    feature: 'create_and_assign_projects',
    label: 'Create and assign projects',
    description: 'Start projects from templates or manually and assign work.',
    group: 'Work',
  },
  {
    feature: 'work_on_assigned_tasks',
    label: 'Work on assigned tasks',
    description: 'Update task checklists, comments, and completion status.',
    group: 'Work',
  },
  {
    feature: 'request_transfer',
    label: 'Request a transfer',
    description: 'Ask a Lead or Partner to move assigned work to another person.',
    group: 'Work',
  },
  {
    feature: 'edit_templates',
    label: 'Edit templates',
    description: 'Create, edit, publish, and archive shared work templates.',
    group: 'Work',
  },
  {
    feature: 'request_documents',
    label: 'Request documents',
    description: 'Send document requests and manage missing client items.',
    group: 'Documents',
  },
  {
    feature: 'open_tax_identity_docs',
    label: 'Open tax and identity documents',
    description: 'Preview and download sensitive tax returns and identity files.',
    group: 'Documents',
    scopeNote: { finance: 'Names only' },
  },
  {
    feature: 'view_client_logins',
    label: 'View client logins',
    description: 'Access stored client portal credentials for permitted accounts.',
    group: 'Documents',
    scopeNote: { associate: 'Shared only' },
  },
  {
    feature: 'create_proposals',
    label: 'Create proposals',
    description: 'Draft and prepare client service proposals and agreements.',
    group: 'Billing',
  },
  {
    feature: 'view_prices_and_amounts',
    label: 'View prices and amounts',
    description: 'See service catalog prices, proposal totals, invoice amounts, and balances.',
    group: 'Billing',
    scopeNote: { partner: 'Own clients' },
  },
  {
    feature: 'create_invoices_and_payments',
    label: 'Create invoices and record payments',
    description: 'Issue invoices, allocate payments, and manage recurring billing.',
    group: 'Billing',
    scopeNote: { partner: 'Own clients' },
  },
  {
    feature: 'approve_billing_requests',
    label: 'Approve billing requests',
    description: 'Approve discounts over 10%, refunds, voids, credit memos, and extra charges.',
    group: 'Billing',
    scopeNote: { partner: 'Own clients' },
  },
  {
    feature: 'export_lists',
    label: 'Export lists',
    description: 'Export permitted lists and reports to CSV.',
    group: 'System',
  },
  {
    feature: 'manage_settings_people_access',
    label: 'Manage settings, people and access',
    description: 'Change firm settings, staff hierarchy, role permissions, and access grants.',
    group: 'System',
  },
] as const;

export const BILLING_FEATURES: readonly GrantableFeature[] = [
  'create_proposals',
  'view_prices_and_amounts',
  'create_invoices_and_payments',
  'approve_billing_requests',
] as const;

export interface HardRuleLock {
  lockedValue: PermissionLevel;
  reason: string;
  /** True if even an Administrator extra-access grant cannot override it */
  blocksGrants: boolean;
}

/**
 * Hard rules from Section 2.22, 2.23, 3.6, 3.8, and accepted answer #1.
 * Enforced in server code — database rows can never bypass these.
 */
export const HARD_RULE_LOCKS: Partial<Record<Role, Partial<Record<PermissionFeature, HardRuleLock>>>> = {
  administrator: Object.fromEntries(
    PERMISSION_DEFINITIONS.map((def) => [
      def.feature,
      {
        lockedValue: 'edit' as PermissionLevel,
        reason: 'Rule 2.22: Administrator permissions are locked on.',
        blocksGrants: false,
      },
    ])
  ),
  partner: {
    manage_settings_people_access: {
      lockedValue: 'off',
      reason: 'Rule 2.22: Only the Administrator changes settings, people, or access.',
      blocksGrants: true,
    },
  },
  lead: {
    view_prices_and_amounts: {
      lockedValue: 'off',
      reason: 'Rule 2.15 & 2.23: Team Leads never receive prices, amounts, or balances.',
      blocksGrants: true,
    },
    create_invoices_and_payments: {
      lockedValue: 'off',
      reason: 'Rule 2.15 & 2.23: Team Leads cannot create invoices or record payments.',
      blocksGrants: true,
    },
    approve_billing_requests: {
      lockedValue: 'off',
      reason: 'Rule 2.15 & 2.23: Team Leads cannot approve billing requests.',
      blocksGrants: true,
    },
    manage_settings_people_access: {
      lockedValue: 'off',
      reason: 'Rule 2.22: Only the Administrator changes settings, people, or access.',
      blocksGrants: true,
    },
  },
  associate: {
    create_or_draft_clients: {
      lockedValue: 'off',
      reason: 'Section 3.6: Associates cannot create or draft clients.',
      blocksGrants: false,
    },
    create_and_assign_projects: {
      lockedValue: 'off',
      reason: 'Section 3.6: Associates cannot create or assign projects.',
      blocksGrants: false,
    },
    view_prices_and_amounts: {
      lockedValue: 'off',
      reason: 'Rule 2.15 & 2.23: Associates never receive prices, amounts, or balances.',
      blocksGrants: true,
    },
    create_invoices_and_payments: {
      lockedValue: 'off',
      reason: 'Rule 2.15 & 2.23: Associates cannot create invoices or record payments.',
      blocksGrants: true,
    },
    approve_billing_requests: {
      lockedValue: 'off',
      reason: 'Rule 2.15 & 2.23: Associates cannot approve billing requests.',
      blocksGrants: true,
    },
    manage_settings_people_access: {
      lockedValue: 'off',
      reason: 'Rule 2.22: Only the Administrator changes settings, people, or access.',
      blocksGrants: true,
    },
  },
  finance: {
    open_tax_identity_docs: {
      lockedValue: 'off',
      reason: 'Rule 2.23 (confirmed): Finance sees file names only on tax and identity documents.',
      blocksGrants: true,
    },
    manage_settings_people_access: {
      lockedValue: 'off',
      reason: 'Rule 2.22: Only the Administrator changes settings, people, or access.',
      blocksGrants: true,
    },
  },
};

export function getHardRuleLock(role: Role, feature: PermissionFeature): HardRuleLock | undefined {
  return HARD_RULE_LOCKS[role]?.[feature];
}

export function isGrantBlockedByHardRule(role: Role, feature: GrantableFeature): string | null {
  if (role === 'lead' || role === 'associate') {
    if (BILLING_FEATURES.includes(feature)) {
      return 'Rule 2.15 & 3.8: Extra access grants cannot give Team Leads or Associates billing permissions or amounts.';
    }
  }
  if (role === 'finance' && feature === 'open_tax_identity_docs') {
    return 'Rule 2.23 (confirmed): Finance stays names-only on tax and identity documents even with a grant.';
  }
  if (feature === 'manage_settings_people_access' && role !== 'administrator') {
    return 'Rule 2.22: Only the Administrator may manage settings, people, and access.';
  }
  return null;
}

export const DEFAULT_ROLE_PERMISSIONS: Record<Role, Record<PermissionFeature, PermissionLevel>> = {
  administrator: {
    view_clients_in_scope: 'edit',
    create_or_draft_clients: 'edit',
    edit_client_details: 'edit',
    manage_groups_and_tags: 'edit',
    create_and_assign_projects: 'edit',
    work_on_assigned_tasks: 'edit',
    request_transfer: 'edit',
    edit_templates: 'edit',
    request_documents: 'edit',
    open_tax_identity_docs: 'edit',
    view_client_logins: 'edit',
    create_proposals: 'edit',
    view_prices_and_amounts: 'edit',
    create_invoices_and_payments: 'edit',
    approve_billing_requests: 'edit',
    export_lists: 'edit',
    manage_settings_people_access: 'edit',
  },
  partner: {
    view_clients_in_scope: 'edit',
    create_or_draft_clients: 'edit',
    edit_client_details: 'edit',
    manage_groups_and_tags: 'edit',
    create_and_assign_projects: 'edit',
    work_on_assigned_tasks: 'edit',
    request_transfer: 'edit',
    edit_templates: 'edit',
    request_documents: 'edit',
    open_tax_identity_docs: 'edit',
    view_client_logins: 'edit',
    create_proposals: 'edit',
    view_prices_and_amounts: 'edit',
    create_invoices_and_payments: 'edit',
    approve_billing_requests: 'edit',
    export_lists: 'edit',
    manage_settings_people_access: 'off',
  },
  lead: {
    view_clients_in_scope: 'edit',
    create_or_draft_clients: 'edit',
    edit_client_details: 'edit',
    manage_groups_and_tags: 'edit',
    create_and_assign_projects: 'edit',
    work_on_assigned_tasks: 'edit',
    request_transfer: 'edit',
    edit_templates: 'off',
    request_documents: 'edit',
    open_tax_identity_docs: 'edit',
    view_client_logins: 'edit',
    create_proposals: 'off',
    view_prices_and_amounts: 'off',
    create_invoices_and_payments: 'off',
    approve_billing_requests: 'off',
    export_lists: 'edit',
    manage_settings_people_access: 'off',
  },
  associate: {
    view_clients_in_scope: 'edit',
    create_or_draft_clients: 'off',
    edit_client_details: 'off',
    manage_groups_and_tags: 'off',
    create_and_assign_projects: 'off',
    work_on_assigned_tasks: 'edit',
    request_transfer: 'edit',
    edit_templates: 'off',
    request_documents: 'edit',
    open_tax_identity_docs: 'edit',
    view_client_logins: 'view',
    create_proposals: 'off',
    view_prices_and_amounts: 'off',
    create_invoices_and_payments: 'off',
    approve_billing_requests: 'off',
    export_lists: 'off',
    manage_settings_people_access: 'off',
  },
  finance: {
    view_clients_in_scope: 'edit',
    create_or_draft_clients: 'off',
    edit_client_details: 'edit',
    manage_groups_and_tags: 'off',
    create_and_assign_projects: 'edit',
    work_on_assigned_tasks: 'edit',
    request_transfer: 'edit',
    edit_templates: 'off',
    request_documents: 'off',
    open_tax_identity_docs: 'off',
    view_client_logins: 'off',
    create_proposals: 'off',
    view_prices_and_amounts: 'edit',
    create_invoices_and_payments: 'edit',
    approve_billing_requests: 'edit',
    export_lists: 'edit',
    manage_settings_people_access: 'off',
  },
};

export const HARD_SYSTEM_RULES = [
  { id: '2.1', title: 'No time tracking', note: 'No timers, hours, hourly rates, or utilization metrics.' },
  { id: '2.2', title: 'No prospects or leads', note: 'Relationships start at Onboarding.' },
  { id: '2.3', title: 'No client portal', note: 'Only the 72-hour single-use signing invitation exists.' },
  { id: '2.15', title: 'No billing for Leads & Associates', note: 'Amounts and balances are stripped on the server.' },
  { id: '2.22', title: 'Admin-only permissions', note: 'Only the Administrator changes permissions or grants access.' },
  { id: '2.23', title: 'Finance names-only on tax/ID docs', note: 'Locked off even against extra access grants.' },
] as const;

export const GRANTABLE_FEATURE_LABELS: Record<GrantableFeature, string> = {
  ...Object.fromEntries(PERMISSION_DEFINITIONS.map((d) => [d.feature, d.label])),
  manage_unassigned_inbox: 'Manage unassigned inbox',
} as Record<GrantableFeature, string>;

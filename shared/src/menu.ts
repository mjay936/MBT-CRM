import type { Role } from './roles.js';

export interface MenuItemDef {
  id: string;
  label: string;
  path: string;
  phase: number;
  roles: readonly Role[];
  /** True if shown in Phase 1 live sidebar */
  availableInPhase1?: boolean;
  /** Optional grantable capability that can unlock this item for non-default roles */
  unlockedByGrant?: 'manage_unassigned_inbox';
  /** Optional badge counter key (Section 6.4: Today, Approvals, Unassigned, Messages only) */
  badgeKey?: 'today' | 'approvals' | 'unassigned' | 'messages';
  /** Optional note shown in the Phase 1 target-menu preview */
  roleNote?: Partial<Record<Role, string>>;
}

export interface MenuGroupDef {
  id: string;
  label: string;
  icon: string;
  items: readonly MenuItemDef[];
}

const ALL_ROLES: readonly Role[] = ['administrator', 'partner', 'lead', 'associate', 'finance'];
const BILLING_AND_LEAD: readonly Role[] = ['administrator', 'partner', 'finance', 'lead'];
const BILLING_ONLY: readonly Role[] = ['administrator', 'partner', 'finance'];
const NO_FINANCE: readonly Role[] = ['administrator', 'partner', 'lead', 'associate'];
const NO_ASSOCIATE: readonly Role[] = ['administrator', 'partner', 'lead', 'finance'];

/**
 * Complete target menu from Section 6.1–6.5.
 * During Phase 1, the live sidebar renders ONLY items marked `availableInPhase1: true`
 * (Section 18.2: "Leave later pages out of the menu until they work").
 * The role matrix preview uses this same definition so every role's full menu can be verified.
 */
export const TARGET_MENU: readonly MenuGroupDef[] = [
  {
    id: 'my-work',
    label: 'My Work',
    icon: 'home',
    items: [
      { id: 'today', label: 'Today', path: '/today', phase: 3, roles: ALL_ROLES, badgeKey: 'today' },
      { id: 'approvals', label: 'Approvals', path: '/approvals', phase: 3, roles: NO_ASSOCIATE, badgeKey: 'approvals' },
    ],
  },
  {
    id: 'clients',
    label: 'Clients',
    icon: 'users',
    items: [
      { id: 'clients', label: 'All Clients', path: '/clients', phase: 2, roles: ALL_ROLES },
      { id: 'groups', label: 'Groups', path: '/groups', phase: 2, roles: NO_FINANCE },
      { id: 'files', label: 'Files', path: '/files', phase: 4, roles: ALL_ROLES },
    ],
  },
  {
    id: 'work',
    label: 'Work',
    icon: 'briefcase',
    items: [
      { id: 'projects', label: 'Projects', path: '/projects', phase: 3, roles: ALL_ROLES },
      { id: 'deadlines', label: 'Deadlines', path: '/deadlines', phase: 5, roles: ALL_ROLES },
      { id: 'payroll', label: 'Payroll', path: '/payroll', phase: 5, roles: ALL_ROLES, roleNote: { associate: 'Assigned only' } },
      { id: 'sales-tax', label: 'Sales Tax', path: '/sales-tax', phase: 5, roles: ALL_ROLES },
      { id: 'tax-planning', label: 'Tax Planning', path: '/tax-planning', phase: 5, roles: ALL_ROLES },
      { id: 'requests', label: 'Document Requests', path: '/requests', phase: 4, roles: NO_FINANCE },
      { id: 'review', label: 'Review', path: '/review', phase: 3, roles: ALL_ROLES, roleNote: { associate: 'Reviewers only' } },
      { id: 'templates', label: 'Templates', path: '/templates', phase: 3, roles: ALL_ROLES },
    ],
  },
  {
    id: 'billing',
    label: 'Billing',
    icon: 'receipt',
    items: [
      { id: 'invoices', label: 'Invoices', path: '/billing/invoices', phase: 6, roles: BILLING_ONLY },
      { id: 'ready-to-bill', label: 'Ready to Bill', path: '/billing/ready', phase: 6, roles: BILLING_ONLY },
      { id: 'recurring', label: 'Recurring Billing', path: '/billing/recurring', phase: 6, roles: BILLING_ONLY },
      {
        id: 'proposals',
        label: 'Proposals',
        path: '/billing/proposals',
        phase: 6,
        roles: BILLING_AND_LEAD,
        roleNote: { lead: 'Without amounts' },
      },
      { id: 'payments', label: 'Payments', path: '/billing/payments', phase: 6, roles: BILLING_ONLY },
      { id: 'credits', label: 'Credits', path: '/billing/credits', phase: 6, roles: BILLING_ONLY },
      { id: 'services', label: 'Services and Prices', path: '/billing/services', phase: 6, roles: BILLING_ONLY },
    ],
  },
  {
    id: 'inbox',
    label: 'Inbox',
    icon: 'inbox',
    items: [
      { id: 'messages', label: 'Messages', path: '/inbox', phase: 4, roles: ALL_ROLES, badgeKey: 'messages' },
      {
        id: 'unassigned',
        label: 'Unassigned',
        path: '/inbox/unassigned',
        phase: 4,
        roles: ['administrator'],
        unlockedByGrant: 'manage_unassigned_inbox',
        badgeKey: 'unassigned',
      },
      { id: 'contact-log', label: 'Contact Log', path: '/inbox/contact-log', phase: 2, roles: ALL_ROLES },
    ],
  },
  {
    id: 'calendar',
    label: 'Calendar',
    icon: 'calendar',
    items: [
      { id: 'calendar', label: 'Calendar', path: '/calendar', phase: 5, roles: ALL_ROLES },
    ],
  },
  {
    id: 'reports',
    label: 'Reports',
    icon: 'bar-chart',
    items: [
      { id: 'work-performance', label: 'Work Performance', path: '/reports/work', phase: 7, roles: ALL_ROLES },
      { id: 'team-workload', label: 'Team Workload', path: '/reports/workload', phase: 7, roles: NO_ASSOCIATE },
      { id: 'waiting-on-clients', label: 'Waiting on Clients', path: '/reports/waiting', phase: 7, roles: NO_FINANCE },
      { id: 'revenue', label: 'Revenue', path: '/reports/revenue', phase: 7, roles: BILLING_ONLY },
      { id: 'receivables', label: 'Accounts Receivable', path: '/reports/receivables', phase: 7, roles: BILLING_ONLY },
      { id: 'profitability', label: 'Profitability', path: '/reports/profitability', phase: 7, roles: BILLING_ONLY },
    ],
  },
  {
    id: 'firm',
    label: 'Firm',
    icon: 'building',
    items: [
      { id: 'team', label: 'Team', path: '/firm/team', phase: 7, roles: ALL_ROLES },
      { id: 'settings', label: 'Settings', path: '/firm/settings/firm', phase: 1, roles: ['administrator'], availableInPhase1: true },
      { id: 'deleted', label: 'Deleted Items', path: '/firm/deleted', phase: 7, roles: ['administrator'] },
    ],
  },
] as const;

/** Active sidebar items for completed phases (Section 18.2: no unbuilt pages in sidebar) */
export const PHASE1_MENU: readonly MenuGroupDef[] = [
  {
    id: 'foundation',
    label: 'My Work',
    icon: 'home',
    items: [
      { id: 'today', label: 'Today', path: '/today', phase: 3, roles: ALL_ROLES, availableInPhase1: true, badgeKey: 'today' },
      { id: 'approvals', label: 'Approvals', path: '/approvals', phase: 3, roles: NO_ASSOCIATE, availableInPhase1: true, badgeKey: 'approvals' },
      { id: 'my-work', label: 'Overview', path: '/my-work', phase: 1, roles: ALL_ROLES, availableInPhase1: true },
      { id: 'components', label: 'Component Showcase', path: '/components', phase: 1, roles: ALL_ROLES, availableInPhase1: true },
    ],
  },
  {
    id: 'clients',
    label: 'Clients',
    icon: 'users',
    items: [
      { id: 'clients', label: 'All Clients', path: '/clients', phase: 2, roles: ALL_ROLES, availableInPhase1: true },
      { id: 'groups', label: 'Groups', path: '/groups', phase: 2, roles: NO_FINANCE, availableInPhase1: true },
      { id: 'files', label: 'Files', path: '/files', phase: 4, roles: ALL_ROLES, availableInPhase1: true },
    ],
  },
  {
    id: 'work',
    label: 'Work',
    icon: 'briefcase',
    items: [
      { id: 'projects', label: 'Projects', path: '/projects', phase: 3, roles: ALL_ROLES, availableInPhase1: true },
      { id: 'deadlines', label: 'Deadlines', path: '/deadlines', phase: 5, roles: ALL_ROLES, availableInPhase1: true },
      { id: 'payroll', label: 'Payroll', path: '/payroll', phase: 5, roles: ALL_ROLES, availableInPhase1: true, roleNote: { associate: 'Assigned only' } },
      { id: 'sales-tax', label: 'Sales Tax', path: '/sales-tax', phase: 5, roles: ALL_ROLES, availableInPhase1: true },
      { id: 'tax-planning', label: 'Tax Planning', path: '/tax-planning', phase: 5, roles: ALL_ROLES, availableInPhase1: true },
      { id: 'requests', label: 'Document Requests', path: '/requests', phase: 4, roles: NO_FINANCE, availableInPhase1: true },
      { id: 'review', label: 'Review', path: '/review', phase: 3, roles: NO_FINANCE, availableInPhase1: true },
      { id: 'templates', label: 'Templates', path: '/templates', phase: 3, roles: ALL_ROLES, availableInPhase1: true },
    ],
  },
  {
    id: 'billing',
    label: 'Billing',
    icon: 'receipt',
    items: [
      { id: 'invoices', label: 'Invoices', path: '/billing/invoices', phase: 6, roles: BILLING_ONLY, availableInPhase1: true },
      { id: 'ready-to-bill', label: 'Ready to Bill', path: '/billing/ready', phase: 6, roles: BILLING_ONLY, availableInPhase1: true },
      { id: 'recurring', label: 'Recurring Billing', path: '/billing/recurring', phase: 6, roles: BILLING_ONLY, availableInPhase1: true },
      {
        id: 'proposals',
        label: 'Proposals',
        path: '/billing/proposals',
        phase: 6,
        roles: BILLING_AND_LEAD,
        availableInPhase1: true,
        roleNote: { lead: 'Without amounts' },
      },
      { id: 'payments', label: 'Payments', path: '/billing/payments', phase: 6, roles: BILLING_ONLY, availableInPhase1: true },
      { id: 'credits', label: 'Credits', path: '/billing/credits', phase: 6, roles: BILLING_ONLY, availableInPhase1: true },
      { id: 'services', label: 'Services and Prices', path: '/billing/services', phase: 6, roles: BILLING_ONLY, availableInPhase1: true },
    ],
  },
  {
    id: 'inbox',
    label: 'Inbox',
    icon: 'inbox',
    items: [
      { id: 'messages', label: 'Messages', path: '/inbox', phase: 4, roles: ALL_ROLES, availableInPhase1: true, badgeKey: 'messages' },
      {
        id: 'unassigned',
        label: 'Unassigned',
        path: '/inbox/unassigned',
        phase: 4,
        roles: ['administrator'],
        availableInPhase1: true,
        unlockedByGrant: 'manage_unassigned_inbox',
        badgeKey: 'unassigned',
      },
      { id: 'contact-log', label: 'Contact Log', path: '/inbox/contact-log', phase: 2, roles: ALL_ROLES, availableInPhase1: true },
    ],
  },
  {
    id: 'calendar',
    label: 'Calendar',
    icon: 'calendar',
    items: [
      { id: 'calendar', label: 'Calendar', path: '/calendar', phase: 5, roles: ALL_ROLES, availableInPhase1: true },
    ],
  },
  {
    id: 'reports',
    label: 'Reports',
    icon: 'bar-chart',
    items: [
      { id: 'work-performance', label: 'Work Performance', path: '/reports/work', phase: 7, roles: ALL_ROLES, availableInPhase1: true },
      { id: 'team-workload', label: 'Team Workload', path: '/reports/workload', phase: 7, roles: NO_ASSOCIATE, availableInPhase1: true },
      { id: 'waiting-on-clients', label: 'Waiting on Clients', path: '/reports/waiting', phase: 7, roles: NO_FINANCE, availableInPhase1: true },
      { id: 'revenue', label: 'Revenue', path: '/reports/revenue', phase: 7, roles: BILLING_ONLY, availableInPhase1: true },
      { id: 'receivables', label: 'Accounts Receivable', path: '/reports/receivables', phase: 7, roles: BILLING_ONLY, availableInPhase1: true },
      { id: 'profitability', label: 'Profitability', path: '/reports/profitability', phase: 7, roles: BILLING_ONLY, availableInPhase1: true },
    ],
  },
  {
    id: 'firm',
    label: 'Firm',
    icon: 'building',
    items: [
      { id: 'team', label: 'Team', path: '/firm/team', phase: 7, roles: ALL_ROLES, availableInPhase1: true },
      { id: 'settings-firm', label: 'Firm profile', path: '/firm/settings/firm', phase: 1, roles: ['administrator'], availableInPhase1: true },
      { id: 'settings-roles', label: 'Roles and permissions', path: '/firm/settings/roles', phase: 1, roles: ['administrator'], availableInPhase1: true },
      { id: 'settings-access', label: 'Extra access', path: '/firm/settings/access', phase: 1, roles: ['administrator'], availableInPhase1: true },
      { id: 'settings-fields', label: 'Client fields & tags', path: '/firm/settings/fields', phase: 2, roles: ['administrator'], availableInPhase1: true },
      { id: 'settings-connections', label: 'Connections', path: '/firm/settings/connections', phase: 7, roles: ['administrator'], availableInPhase1: true },
      { id: 'settings-audit', label: 'Audit log', path: '/firm/settings/audit', phase: 1, roles: ['administrator'], availableInPhase1: true },
      { id: 'settings-notifications', label: 'My notifications', path: '/firm/settings/notifications', phase: 7, roles: ALL_ROLES, availableInPhase1: true },
      { id: 'deleted', label: 'Deleted Items', path: '/firm/deleted', phase: 7, roles: ['administrator'], availableInPhase1: true },
    ],
  },
] as const;

export function getMenuForRole(
  menu: readonly MenuGroupDef[],
  role: Role,
  activeGrantFeatures: readonly string[] = []
): MenuGroupDef[] {
  const result: MenuGroupDef[] = [];
  for (const group of menu) {
    const items = group.items
      .filter((item) => {
        if (item.roles.includes(role)) return true;
        if (item.unlockedByGrant && activeGrantFeatures.includes(item.unlockedByGrant)) return true;
        return false;
      })
      .map((item) => {
        // Rule 6.3: Leads see Proposals without amounts as a top-level heading label
        if (group.id === 'billing' && role === 'lead' && item.id === 'proposals') {
          return { ...item, label: 'Proposals' };
        }
        return item;
      });

    if (items.length === 0) continue;

    // Rule 6.3: Leads see "Proposals" instead of "Billing"
    const label = group.id === 'billing' && role === 'lead' ? 'Proposals' : group.label;
    result.push({ ...group, label, items });
  }
  return result;
}

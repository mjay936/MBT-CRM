import type { Role } from './roles.js';

export interface WorkPerformanceReport {
  from: string;
  to: string;
  updatedAt: string;
  summary: {
    completed: number;
    prevCompleted: number;
    onTimeClientPct: number;
    onTimeInternalPct: number;
    avgDaysToFinish: number;
    overdueOpen: number;
  };
  byPerson: Array<{ staffId: string; name: string; role: Role; completed: number; onTimeClient: number; overdueOpen: number }>;
  byClient: Array<{ clientId: string; clientName: string; completed: number; onTimeClient: number; overdueOpen: number }>;
  byService: Array<{ serviceName: string; completed: number; onTimeClient: number; avgDays: number }>;
}

export interface TeamWorkloadRow {
  staffId: string;
  name: string;
  role: Role;
  openTasks: number;
  overdueTasks: number;
  dueThisWeek: number;
  dueNextWeek: number;
  waitingOnClients: number;
  notReadyYet: number;
  openTaskLimit: number;
  loadStatus: 'normal' | 'near_limit' | 'over_limit';
}

export interface WaitingOnClientRow {
  clientId: string;
  clientName: string;
  clientPublicId: string;
  missingItems: number;
  projectsHeldUp: number;
  oldestRequestAt: string | null;
  lastReminderAt: string | null;
  nextReminderNote: string;
  assigneeName: string | null;
  nearestDueOn: string | null;
  items: Array<{ id: string; itemName: string; status: string; dueOn: string | null; projectId: string | null }>;
}

export interface RevenueReport {
  from: string;
  to: string;
  updatedAt: string;
  totalRevenueCents: number;
  prevTotalRevenueCents: number;
  salesTaxExcludedCents: number;
  creditsAndRefundsNote: string;
  byService: Array<{ serviceName: string; revenueCents: number }>;
  byClient: Array<{ clientId: string; clientName: string; revenueCents: number }>;
  byEmployee: Array<{ staffId: string | null; staffName: string; revenueCents: number }>;
}

export interface ReceivablesBucket {
  notDueCents: number;
  days1To30Cents: number;
  days31To60Cents: number;
  days61To90Cents: number;
  over90Cents: number;
  totalCents: number;
}

export interface ReceivablesReport {
  updatedAt: string;
  totals: ReceivablesBucket;
  byClient: Array<ReceivablesBucket & { clientId: string; clientName: string; clientPublicId: string }>;
}

export interface ProfitabilityReport {
  from: string;
  to: string;
  updatedAt: string;
  label: 'Billed compared with collected';
  totalBilledCents: number;
  totalCollectedCents: number;
  collectedPct: number;
  byClient: Array<{ clientId: string; clientName: string; billedCents: number; collectedCents: number; diffCents: number; collectedPct: number }>;
  byService: Array<{ serviceName: string; billedCents: number; collectedCents: number; diffCents: number; collectedPct: number }>;
  byPartner: Array<{ partnerId: string; partnerName: string; billedCents: number; collectedCents: number; diffCents: number; collectedPct: number }>;
}

export interface DeletedItemDTO {
  recordType: 'client' | 'project' | 'template' | 'document' | 'custom_field' | 'tag';
  id: string;
  name: string;
  detail: string;
  deletedAt: string;
  deletedByName: string | null;
  expiresInDays: number;
}

export interface TeamMemberDTO {
  id: string;
  name: string;
  email: string;
  phone: string | null;
  role: Role;
  managerId: string | null;
  managerName: string | null;
  openTaskLimit: number;
  active: boolean;
  deactivatedAt: string | null;
  openWorkCount: number;
}

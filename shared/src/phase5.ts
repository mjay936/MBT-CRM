export const DEADLINE_STATUSES = [
  'not_started',
  'in_progress',
  'extension_filed',
  'filed',
  'not_required',
] as const;
export type DeadlineStatus = (typeof DEADLINE_STATUSES)[number];

export const DEADLINE_STATUS_LABELS: Record<DeadlineStatus, string> = {
  not_started: 'Not started',
  in_progress: 'In progress',
  extension_filed: 'Extension filed',
  filed: 'Filed',
  not_required: 'Not required',
};

export const DEADLINE_STATUS_TONES: Record<DeadlineStatus, 'gray' | 'blue' | 'amber' | 'purple' | 'green' | 'red'> = {
  not_started: 'gray',
  in_progress: 'blue',
  extension_filed: 'purple',
  filed: 'green',
  not_required: 'gray',
};

export const US_JURISDICTIONS: readonly { code: string; name: string }[] = [
  { code: 'FEDERAL', name: 'Federal (IRS)' },
  { code: 'AL', name: 'Alabama' }, { code: 'AK', name: 'Alaska' }, { code: 'AZ', name: 'Arizona' },
  { code: 'AR', name: 'Arkansas' }, { code: 'CA', name: 'California' }, { code: 'CO', name: 'Colorado' },
  { code: 'CT', name: 'Connecticut' }, { code: 'DE', name: 'Delaware' }, { code: 'DC', name: 'District of Columbia' },
  { code: 'FL', name: 'Florida' }, { code: 'GA', name: 'Georgia' }, { code: 'HI', name: 'Hawaii' },
  { code: 'ID', name: 'Idaho' }, { code: 'IL', name: 'Illinois' }, { code: 'IN', name: 'Indiana' },
  { code: 'IA', name: 'Iowa' }, { code: 'KS', name: 'Kansas' }, { code: 'KY', name: 'Kentucky' },
  { code: 'LA', name: 'Louisiana' }, { code: 'ME', name: 'Maine' }, { code: 'MD', name: 'Maryland' },
  { code: 'MA', name: 'Massachusetts' }, { code: 'MI', name: 'Michigan' }, { code: 'MN', name: 'Minnesota' },
  { code: 'MS', name: 'Mississippi' }, { code: 'MO', name: 'Missouri' }, { code: 'MT', name: 'Montana' },
  { code: 'NE', name: 'Nebraska' }, { code: 'NV', name: 'Nevada' }, { code: 'NH', name: 'New Hampshire' },
  { code: 'NJ', name: 'New Jersey' }, { code: 'NM', name: 'New Mexico' }, { code: 'NY', name: 'New York' },
  { code: 'NC', name: 'North Carolina' }, { code: 'ND', name: 'North Dakota' }, { code: 'OH', name: 'Ohio' },
  { code: 'OK', name: 'Oklahoma' }, { code: 'OR', name: 'Oregon' }, { code: 'PA', name: 'Pennsylvania' },
  { code: 'RI', name: 'Rhode Island' }, { code: 'SC', name: 'South Carolina' }, { code: 'SD', name: 'South Dakota' },
  { code: 'TN', name: 'Tennessee' }, { code: 'TX', name: 'Texas' }, { code: 'UT', name: 'Utah' },
  { code: 'VT', name: 'Vermont' }, { code: 'VA', name: 'Virginia' }, { code: 'WA', name: 'Washington' },
  { code: 'WV', name: 'West Virginia' }, { code: 'WI', name: 'Wisconsin' }, { code: 'WY', name: 'Wyoming' },
] as const;

export interface DeadlineRuleDTO {
  id: string;
  authority: string;
  formName: string;
  title: string;
  appliesToReturnTypes: string[];
  appliesToTaxes: string[];
  calcKind: string;
  extensionMonths: number;
  weekendHolidayRule: string;
  sourceUrl: string | null;
  taxYear: number;
  confirmed: boolean;
  confirmedByName: string | null;
  confirmedAt: string | null;
  notes: string | null;
  version: number;
}

export interface ClientDeadlineDTO {
  id: string;
  clientId: string;
  clientName: string;
  clientPublicId: string;
  ruleId: string;
  authority: string;
  formName: string;
  title: string;
  taxYear: number;
  periodLabel: string;
  originalDueOn: string | null;
  adjustedDueOn: string | null;
  dateConfirmed: boolean;
  holidayAdjustedReason: string | null;
  status: DeadlineStatus;
  projectId: string | null;
  projectName: string | null;
  assigneeId: string | null;
  assigneeName: string | null;
  extensionFiledOn: string | null;
  extensionConfirmation: string | null;
  extensionDueOn: string | null;
  filedOn: string | null;
  version: number;
  isOverdue: boolean;
  missingProjectSoon: boolean;
}

export interface JurisdictionRuleSummary {
  authority: string;
  name: string;
  confirmed: number;
  unconfirmed: number;
}

export const PAYROLL_FREQUENCIES = ['weekly', 'biweekly', 'semimonthly', 'monthly'] as const;
export type PayrollFrequency = (typeof PAYROLL_FREQUENCIES)[number];

export const PAYROLL_FREQUENCY_LABELS: Record<PayrollFrequency, string> = {
  weekly: 'Weekly',
  biweekly: 'Every two weeks',
  semimonthly: 'Twice a month',
  monthly: 'Monthly',
};

export const PAYROLL_RUN_STATUSES = ['draft', 'ready_to_verify', 'verified', 'released', 'cancelled'] as const;
export type PayrollRunStatus = (typeof PAYROLL_RUN_STATUSES)[number];

export const PAYROLL_RUN_STATUS_LABELS: Record<PayrollRunStatus, string> = {
  draft: 'Draft',
  ready_to_verify: 'Ready to verify',
  verified: 'Verified',
  released: 'Released',
  cancelled: 'Cancelled',
};

export const PAYROLL_RUN_STATUS_TONES: Record<PayrollRunStatus, 'gray' | 'blue' | 'amber' | 'purple' | 'green' | 'red'> = {
  draft: 'gray',
  ready_to_verify: 'purple',
  verified: 'blue',
  released: 'green',
  cancelled: 'red',
};

export interface PayrollScheduleDTO {
  id: string;
  clientId: string;
  clientName: string;
  frequency: PayrollFrequency;
  firstPeriodStart: string;
  firstPayDate: string;
  daysBeforePayDue: number;
  preparerId: string;
  preparerName: string;
  verifierId: string;
  verifierName: string;
  active: boolean;
  version: number;
}

export interface PayrollLineDTO {
  id: string;
  employeeLabel: string;
  grossCents: number;
  employeeTaxesCents: number;
  deductionsCents: number;
  netCents: number;
  employerTaxesCents: number;
  sortOrder: number;
}

export interface PayrollWarning {
  code: 'net_change_over_20' | 'new_employee' | 'missing_employee' | 'zero_or_negative_net';
  message: string;
}

export interface PayrollRunSummaryDTO {
  id: string;
  clientId: string;
  clientName: string;
  clientPublicId: string;
  scheduleId: string | null;
  kind: 'regular' | 'extra';
  periodStart: string;
  periodEnd: string;
  payDate: string;
  dueOn: string;
  status: PayrollRunStatus;
  preparerId: string;
  preparerName: string;
  verifierId: string;
  verifierName: string;
  employeeCount: number;
  grossCents: number;
  employeeTaxesCents: number;
  deductionsCents: number;
  netCents: number;
  employerTaxesCents: number;
  projectId: string | null;
  projectName: string | null;
  verifiedAt: string | null;
  releasedAt: string | null;
  cancelledReason: string | null;
  nextAction: string;
  version: number;
}

export interface PayrollRunDetailDTO extends PayrollRunSummaryDTO {
  lines: PayrollLineDTO[];
  warnings: PayrollWarning[];
  warningNote: string | null;
  notes: string | null;
  verificationInvalidatedAt: string | null;
  simulatedReleaseNote: string | null;
  updatedAt: string;
  arithmeticValid: boolean;
}

export interface AppointmentDTO {
  id: string;
  title: string;
  clientId: string;
  clientName: string;
  clientPublicId: string;
  hostId: string;
  hostName: string;
  attendeeIds: string[];
  attendeeNames: string[];
  startsAt: string;
  endsAt: string;
  locationKind: 'office' | 'phone' | 'video';
  locationDetail: string | null;
  note: string | null;
  status: 'scheduled' | 'cancelled';
  cancelReason: string | null;
  reminder1dSentAt: string | null;
  reminder1hSentAt: string | null;
  version: number;
}

export type CalendarEventKind = 'deadline' | 'internal_due' | 'client_due' | 'task' | 'appointment';

export interface CalendarEventDTO {
  id: string;
  kind: CalendarEventKind;
  title: string;
  date: string; // YYYY-MM-DD in firm TZ
  startsAt: string | null;
  endsAt: string | null;
  clientId: string | null;
  clientName: string | null;
  personId: string | null;
  personName: string | null;
  statusLabel: string;
  tone: 'gray' | 'blue' | 'amber' | 'purple' | 'green' | 'red';
  draggable: boolean;
  href: string;
  sourceId: string;
  originalDate: string | null;
}

export function formatMoneyCents(cents: number): string {
  const negative = cents < 0;
  const abs = Math.abs(cents);
  const dollars = (abs / 100).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return `${negative ? '-' : ''}$${dollars}`;
}

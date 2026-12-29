import type { Role } from './roles.js';

export type ClientType = 'individual' | 'business';

export type ClientStatus =
  | 'onboarding'
  | 'active'
  | 'on_hold'
  | 'inactive'
  | 'terminated'
  | 'archived';

export const CLIENT_STATUSES: readonly ClientStatus[] = [
  'onboarding',
  'active',
  'on_hold',
  'inactive',
  'terminated',
  'archived',
] as const;

export const CLIENT_STATUS_LABELS: Record<ClientStatus, string> = {
  onboarding: 'Onboarding',
  active: 'Active',
  on_hold: 'On hold',
  inactive: 'Inactive',
  terminated: 'Terminated',
  archived: 'Archived',
};

export const CLIENT_STATUS_TONES: Record<ClientStatus, 'gray' | 'blue' | 'amber' | 'purple' | 'green' | 'red'> = {
  onboarding: 'blue',
  active: 'green',
  on_hold: 'amber',
  inactive: 'gray',
  terminated: 'red',
  archived: 'gray',
};

/** Exact allowed client status moves from Section 14.3 */
export const ALLOWED_CLIENT_STATUS_MOVES: Record<
  ClientStatus,
  readonly { to: ClientStatus; adminOnly?: boolean; needsReason?: boolean }[]
> = {
  onboarding: [
    { to: 'active' },
    { to: 'inactive' },
    { to: 'archived' },
  ],
  active: [
    { to: 'on_hold' },
    { to: 'inactive' },
    { to: 'terminated', needsReason: true },
  ],
  on_hold: [
    { to: 'active' },
    { to: 'inactive' },
    { to: 'terminated', needsReason: true },
  ],
  inactive: [
    { to: 'active' },
    { to: 'archived' },
  ],
  terminated: [
    { to: 'active', adminOnly: true, needsReason: true },
    { to: 'archived' },
  ],
  archived: [
    { to: 'inactive', adminOnly: true, needsReason: true },
  ],
};

export function canTransitionClientStatus(
  from: ClientStatus,
  to: ClientStatus,
  role: Role
): { allowed: boolean; needsReason: boolean; error?: string } {
  const move = ALLOWED_CLIENT_STATUS_MOVES[from].find((m) => m.to === to);
  if (!move) {
    return {
      allowed: false,
      needsReason: false,
      error: `Cannot move a client from ${CLIENT_STATUS_LABELS[from]} to ${CLIENT_STATUS_LABELS[to]}.`,
    };
  }
  if (move.adminOnly && role !== 'administrator') {
    return {
      allowed: false,
      needsReason: Boolean(move.needsReason),
      error: 'Only the Administrator can make this status change.',
    };
  }
  return { allowed: true, needsReason: Boolean(move.needsReason) };
}

export type ClientTeamPlace =
  | 'partner'
  | 'lead'
  | 'preparer'
  | 'reviewer'
  | 'bookkeeper'
  | 'payroll_specialist';

export const CLIENT_TEAM_PLACES: readonly { place: ClientTeamPlace; label: string }[] = [
  { place: 'partner', label: 'Partner' },
  { place: 'lead', label: 'Team Lead' },
  { place: 'preparer', label: 'Preparer' },
  { place: 'reviewer', label: 'Reviewer' },
  { place: 'bookkeeper', label: 'Bookkeeper' },
  { place: 'payroll_specialist', label: 'Payroll specialist' },
] as const;

export const ENTITY_TYPES = [
  { value: 'sole_prop', label: 'Sole proprietorship' },
  { value: 'llc_single', label: 'Single-member LLC' },
  { value: 'llc_multi', label: 'Multi-member LLC' },
  { value: 's_corp', label: 'S corporation' },
  { value: 'c_corp', label: 'C corporation' },
  { value: 'partnership', label: 'Partnership' },
  { value: 'nonprofit', label: 'Nonprofit' },
  { value: 'trust_estate', label: 'Trust or estate' },
  { value: 'pc', label: 'Professional corporation (PC)' },
] as const;

export const TAX_RETURN_TYPES = [
  '1040',
  '1040 + Schedule C',
  '1120-S',
  '1065',
  '1120',
  '990',
  '1041',
] as const;

export const ACCOUNTING_SOFTWARE_OPTIONS = [
  'QuickBooks Online',
  'QuickBooks Desktop',
  'Xero',
  'FreshBooks',
  'Wave',
  'Other / spreadsheets',
] as const;

export const PAYMENT_METHOD_OPTIONS = [
  { value: 'check', label: 'Check' },
  { value: 'cash', label: 'Cash' },
  { value: 'wire', label: 'Wire transfer' },
] as const;

export const CONTACT_METHODS = [
  { value: 'email', label: 'Email' },
  { value: 'phone', label: 'Phone' },
  { value: 'sms', label: 'SMS (consent required)' },
] as const;

/** Appendix A service names ONLY — zero prices in Phase 2 (Rule 2.14) */
export const ONBOARDING_SERVICE_NAMES = [
  'Bookkeeping & General Ledger',
  'Payroll Services',
  'Cash Flow Management',
  'Business Tax Preparation',
  'Sales Tax Compliance',
  'New Business Formation',
  'Initial Consultation',
  'Individual Tax Preparation',
  'Estate & Trust Tax Preparation',
  'Nonprofit Tax Preparation',
  'Quarterly Estimated Taxes',
  '1099 Filing',
  'Tax Extension',
  'Amended Return',
  'Additional State Return',
  'Penalty Abatement',
  'Audit Representation',
  'Year End Payroll Filings',
] as const;

export const US_STATES = [
  'AL','AK','AZ','AR','CA','CO','CT','DE','DC','FL','GA','HI','ID','IL','IN','IA',
  'KS','KY','LA','ME','MD','MA','MI','MN','MS','MO','MT','NE','NV','NH','NJ','NM',
  'NY','NC','ND','OH','OK','OR','PA','RI','SC','SD','TN','TX','UT','VT','VA','WA',
  'WV','WI','WY',
] as const;

export type CustomFieldKind =
  | 'text'
  | 'number'
  | 'date'
  | 'boolean'
  | 'single_select'
  | 'multi_select'
  | 'url';

export const CUSTOM_FIELD_KIND_LABELS: Record<CustomFieldKind, string> = {
  text: 'Text',
  number: 'Number',
  date: 'Date',
  boolean: 'Yes / No',
  single_select: 'Choose one',
  multi_select: 'Choose several',
  url: 'Web link',
};

/** Rule 8.3: Reject custom field names suggesting tax IDs, bank numbers, or passwords */
export const FORBIDDEN_CUSTOM_FIELD_NAME_REGEX =
  /\b(ssn|social\s*security|ein|tax\s*id|tin|itin|ptin|bank\s*account|account\s*number|routing|iban|swift|password|passcode|pin\b|credit\s*card|card\s*number|cvv)\b/i;

export type RelationshipKind = 'owner' | 'spouse' | 'dependent';
export type ContactLogKind = 'call' | 'meeting' | 'text' | 'note';
export type AddressKind = 'mailing' | 'business' | 'home';
export type OwnerResultSource = 'K-1' | 'Schedule C' | 'Schedule D' | 'Schedule E' | 'books';

export interface ClientContact {
  id: string;
  name: string;
  relationship: string;
  email: string | null;
  mobile: string | null;
  isPrimary: boolean;
  isRegisteredSigner: boolean;
  smsConsentAt: string | null;
  smsOptOutAt: string | null;
}

export interface ClientAddress {
  id: string;
  kind: AddressKind;
  line1: string;
  line2: string | null;
  city: string;
  state: string;
  zip: string;
}

export interface ClientFilingState {
  id: string;
  state: string;
  taxes: string[];
  startsOn: string;
  endsOn: string | null;
}

export interface ClientTeamAssignment {
  place: ClientTeamPlace;
  staffId: string;
  staffName: string;
}

export interface ClientRelationshipItem {
  id: string;
  fromClientId: string;
  fromClientName: string;
  fromPublicId: string;
  toClientId: string;
  toClientName: string;
  toPublicId: string;
  kind: RelationshipKind;
  ownershipBp: number | null;
  startsOn: string;
  endsOn: string | null;
  canOpen: boolean;
}

export interface OwnerYearResult {
  id: string;
  ownerClientId: string;
  businessClientId: string;
  businessName: string;
  businessPublicId: string;
  ownershipBp: number | null;
  taxYear: number;
  estimateCents: number | null;
  finalCents: number | null;
  ownerShareCents: number | null;
  varianceCents: number | null;
  source: OwnerResultSource;
  version: number;
}

export interface TagDef {
  id: string;
  name: string;
  color: string;
  archivedAt: string | null;
  version: number;
}

export interface ClientGroup {
  id: string;
  name: string;
  description: string | null;
  memberCount: number;
  members?: { id: string; publicId: string; displayName: string; status: ClientStatus; type: ClientType; leadName: string }[];
  version: number;
}

export interface CustomFieldDef {
  id: string;
  name: string;
  helpText: string | null;
  kind: CustomFieldKind;
  choices: string[] | null;
  appliesTo: 'individual' | 'business' | 'both';
  requiredForActivation: boolean;
  sortOrder: number;
  archivedAt: string | null;
  usageCount?: number;
  version: number;
}

export interface PaymentAuthorization {
  id: string;
  allowedMethods: string[];
  authorizedByName: string | null;
  authorizedOn: string | null;
  status: 'none' | 'pending' | 'signed';
}

export interface PinnedNote {
  id: string;
  text: string;
  sortOrder: number;
  createdByName: string | null;
  updatedAt: string;
  version: number;
}

export interface ContactLogEntry {
  id: string;
  clientId: string;
  clientName: string;
  clientPublicId: string;
  kind: ContactLogKind;
  happenedAt: string;
  contactId: string | null;
  contactName: string | null;
  summary: string;
  history: { text: string; editedByName: string; editedAt: string }[];
  createdByName: string | null;
  version: number;
}

export interface ActivityEntry {
  id: string;
  clientId: string | null;
  actorName: string | null;
  kind: string;
  summary: string;
  recordType: string;
  recordId: string;
  createdAt: string;
}

export interface MissingActivationItem {
  key: string;
  label: string;
  step: number;
}

export interface ClientListItem {
  id: string;
  publicId: string;
  type: ClientType;
  legalName: string;
  displayName: string;
  status: ClientStatus;
  partnerId: string;
  partnerName: string;
  leadId: string;
  leadName: string;
  groups: { id: string; name: string }[];
  tags: TagDef[];
  openProjectsCount: number;
  nextDueDate: string | null;
  isFavorite: boolean;
  missingCount: number;
  extraAccessUntil: string | null;
}

export interface ClientDetail {
  id: string;
  publicId: string;
  type: ClientType;
  legalName: string;
  displayName: string;
  status: ClientStatus;
  entityType: string | null;
  taxReturnType: string | null;
  hasTaxId: boolean;
  maskedTaxId: string | null;
  yearEndMonth: number;
  yearEndDay: number;
  accountingSoftware: string | null;
  contactMethod: string;
  requestedServices: string[];
  partnerId: string;
  partnerName: string;
  leadId: string;
  leadName: string;
  personalTaxEnrolled: boolean;
  onboardingStep: number;
  submittedForApprovalAt: string | null;
  activatedAt: string | null;
  activatedByName: string | null;
  endedReason: string | null;
  isFavorite: boolean;
  extraAccessUntil: string | null;
  version: number;
  updatedAt: string;
  updatedByName: string | null;
  contacts: ClientContact[];
  addresses: ClientAddress[];
  filingStates: ClientFilingState[];
  team: ClientTeamAssignment[];
  groups: { id: string; name: string }[];
  tags: TagDef[];
  customValues: Record<string, unknown>;
  paymentAuthorization: PaymentAuthorization | null;
  pinnedNotes: PinnedNote[];
  relationships: ClientRelationshipItem[];
  ownerYearResults: OwnerYearResult[];
  totalOwnershipPercent: number | null;
  missingForActivation: MissingActivationItem[];
}

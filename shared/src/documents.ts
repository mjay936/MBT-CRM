export const DOC_TYPES = [
  'tax_return',
  'tax_source',
  'identity',
  'registration',
  'engagement_letter',
  'financial_statement',
  'bank_statement',
  'payroll',
  'correspondence',
  'receipt',
  'general',
] as const;

export type DocType = (typeof DOC_TYPES)[number];

/** Rule 2.23: Finance sees file names ONLY on these types (locked even against grants!) */
export const TAX_IDENTITY_DOC_TYPES: readonly DocType[] = ['tax_return', 'tax_source', 'identity'];

/** Rule 9.7: Engagement letters are restricted from Associates regardless of filename */
export const ASSOCIATE_RESTRICTED_DOC_TYPES: readonly DocType[] = ['engagement_letter'];

export const DOC_TYPE_LABELS: Record<DocType, string> = {
  tax_return: 'Tax return',
  tax_source: 'Tax source document',
  identity: 'Identity document',
  registration: 'Registration papers',
  engagement_letter: 'Engagement letter',
  financial_statement: 'Financial statement',
  bank_statement: 'Bank statement',
  payroll: 'Payroll',
  correspondence: 'Correspondence',
  receipt: 'Receipt',
  general: 'General',
};

export const ALLOWED_UPLOAD_EXTENSIONS = ['pdf', 'jpg', 'jpeg', 'png', 'heic', 'csv', 'xlsx', 'docx'] as const;
export const MAX_UPLOAD_BYTES = 25 * 1024 * 1024; // 25 MB (Rule 9.6)

export const REQUEST_ITEM_STATUSES = [
  'not_sent',
  'requested',
  'received',
  'accepted',
  'rejected',
  'waived',
  'not_applicable',
] as const;

export type RequestItemStatus = (typeof REQUEST_ITEM_STATUSES)[number];

export const REQUEST_STATUS_LABELS: Record<RequestItemStatus, string> = {
  not_sent: 'Not sent',
  requested: 'Requested',
  received: 'Received',
  accepted: 'Accepted',
  rejected: 'Rejected',
  waived: 'Waived',
  not_applicable: 'Not applicable',
};

export const REQUEST_STATUS_TONES: Record<RequestItemStatus, 'gray' | 'blue' | 'amber' | 'purple' | 'green' | 'red'> = {
  not_sent: 'gray',
  requested: 'amber',
  received: 'purple',
  accepted: 'green',
  rejected: 'red',
  waived: 'gray',
  not_applicable: 'gray',
};

export const REASON_REQUIRED_REQUEST_STATUSES: readonly RequestItemStatus[] = [
  'rejected',
  'waived',
  'not_applicable',
];

export const OUTSTANDING_REQUEST_STATUSES: readonly RequestItemStatus[] = [
  'not_sent',
  'requested',
  'received',
  'rejected',
];

export interface DocumentVersionInfo {
  id: string;
  number: number;
  originalName: string;
  sizeBytes: number;
  mimeType: string;
  sha256: string;
  uploadedByName: string | null;
  createdAt: string;
}

export interface DocumentRecord {
  id: string;
  clientId: string;
  clientName: string;
  clientPublicId: string;
  folderYear: number | null; // null = permanent Registration Papers folder
  folderLabel: string;
  docType: DocType;
  docTypeLabel: string;
  displayName: string;
  currentVersionNumber: number;
  sizeBytes: number;
  mimeType: string;
  projectId: string | null;
  projectName: string | null;
  addedByName: string | null;
  createdAt: string;
  updatedAt: string;
  /** True if caller may ONLY see the filename (Finance on tax/ID, Associate on engagement letters) */
  namesOnly: boolean;
  /** Reason shown when open/preview/download is restricted */
  restrictedReason: string | null;
  scanStatus: 'not_scanned_demo';
  versions?: DocumentVersionInfo[];
  linkedTaskCount?: number;
}

export interface FileSuggestion {
  originalName: string;
  suggestedName: string;
  suggestedYear: number | null;
  suggestedDocType: DocType;
  matchingRequestItemId: string | null;
  matchingRequestItemName: string | null;
  basis: 'Based on the file name';
  warnings: string[];
}

export interface DocumentRequestItemDTO {
  id: string;
  requestId: string;
  clientId: string;
  clientName: string;
  projectId: string | null;
  projectName: string | null;
  taskId: string | null;
  name: string;
  instructions: string | null;
  periodYear: number | null;
  dueOn: string;
  required: boolean;
  status: RequestItemStatus;
  statusReason: string | null;
  documentId: string | null;
  documentName: string | null;
  reminderCount: number;
  lastRemindedAt: string | null;
  nextReminderOn: string | null;
  remindersPaused: boolean;
  assigneeName: string | null;
  updatedAt: string;
}

export interface MessageAttachmentDTO {
  id: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  savedDocumentId: string | null;
}

export interface MessageDTO {
  id: string;
  threadId: string;
  clientId: string | null;
  clientName: string | null;
  channel: 'email' | 'sms';
  direction: 'in' | 'out';
  senderAddress: string;
  recipientAddress: string;
  subject: string | null;
  body: string;
  sentAt: string;
  simulatedLabel: string | null;
  read: boolean;
  notClientRelated: boolean;
  attachments: MessageAttachmentDTO[];
  linkedProjectId: string | null;
  linkedProjectName: string | null;
  sensitiveWarning: string | null;
}

export interface MessageThreadSummary {
  threadId: string;
  subject: string;
  clientId: string | null;
  clientName: string | null;
  channel: 'email' | 'sms';
  senderAddress: string;
  unreadCount: number;
  messageCount: number;
  hasAttachments: boolean;
  latestSnippet: string;
  latestAt: string;
  linkedProjectId: string | null;
  linkedProjectName: string | null;
  messages?: MessageDTO[];
}

export interface SenderRuleDTO {
  id: string;
  address: string;
  clientId: string;
  clientName: string;
  createdAt: string;
}

export interface ClientLoginSummary {
  id: string;
  clientId: string;
  name: string;
  category: string;
  url: string | null;
  username: string;
  accountHint: string | null;
  note: string | null;
  sharedStaffIds: string[];
  updatedAt: string;
  /** Password is NEVER returned in list responses (Rule 8.5) */
}

/** Rule 9.5 & 13.3: Detects potential SSN, EIN, or password text before saving/sending */
export function detectSensitiveTextWarning(text: string): string | null {
  if (!text) return null;
  if (/\b\d{3}-\d{2}-\d{4}\b/.test(text) || /\b\d{2}-\d{7}\b/.test(text)) {
    return 'This looks like it may contain an SSN or EIN. Do not send full tax IDs in messages or file names.';
  }
  if (/(?:password|passwd|pin\s*code|secret)\s*[:=]\s*\S+/i.test(text)) {
    return 'This looks like it may contain a password. Store client logins in the Client Logins vault instead.';
  }
  return null;
}

/** Rule 9.5: Generates safe filename `Type - Client - Period.ext` with no SSN/EIN */
export function buildSuggestedFilename(opts: {
  docType: DocType;
  clientName: string;
  period: string;
  originalName: string;
}): string {
  const extMatch = /\.([a-z0-9]{1,8})$/i.exec(opts.originalName.trim());
  const ext = extMatch ? `.${extMatch[1].toLowerCase()}` : '.pdf';
  const sanitize = (s: string) =>
    s
      .replace(/\b\d{3}-\d{2}-\d{4}\b/g, '')
      .replace(/\b\d{2}-\d{7}\b/g, '')
      .replace(/[^\w\s-]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 48);
  const parts = [DOC_TYPE_LABELS[opts.docType], sanitize(opts.clientName), sanitize(opts.period)].filter(Boolean);
  return `${parts.join(' - ')}${ext}`;
}

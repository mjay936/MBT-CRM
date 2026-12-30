export const BILLING_FREQUENCIES = [
  'one_time',
  'monthly',
  'quarterly',
  'yearly',
  'per_payroll',
] as const;
export type BillingFrequency = (typeof BILLING_FREQUENCIES)[number];

export const BILLING_FREQUENCY_LABELS: Record<BillingFrequency, string> = {
  one_time: 'One-time',
  monthly: 'Monthly',
  quarterly: 'Quarterly',
  yearly: 'Yearly',
  per_payroll: 'Per payroll run',
};

export const PROPOSAL_STATUSES = [
  'draft',
  'waiting_approval',
  'ready_to_send',
  'sent',
  'signed',
  'signed_waiting_activation',
  'expired',
  'declined',
  'withdrawn',
] as const;
export type ProposalStatus = (typeof PROPOSAL_STATUSES)[number];

export const PROPOSAL_STATUS_LABELS: Record<ProposalStatus, string> = {
  draft: 'Draft',
  waiting_approval: 'Waiting for approval',
  ready_to_send: 'Ready to send',
  sent: 'Sent',
  signed: 'Signed',
  signed_waiting_activation: 'Signed – waiting for activation',
  expired: 'Expired',
  declined: 'Declined',
  withdrawn: 'Withdrawn',
};

export const PROPOSAL_STATUS_TONES: Record<ProposalStatus, 'gray' | 'blue' | 'amber' | 'purple' | 'green' | 'red'> = {
  draft: 'gray',
  waiting_approval: 'amber',
  ready_to_send: 'blue',
  sent: 'purple',
  signed: 'green',
  signed_waiting_activation: 'amber',
  expired: 'red',
  declined: 'red',
  withdrawn: 'gray',
};

export const INVOICE_STATUSES = [
  'draft',
  'held_approval',
  'sent',
  'partly_paid',
  'paid',
  'overdue',
  'void',
] as const;
export type InvoiceStatus = (typeof INVOICE_STATUSES)[number];

export const INVOICE_STATUS_LABELS: Record<InvoiceStatus, string> = {
  draft: 'Draft',
  held_approval: 'Held for approval',
  sent: 'Sent',
  partly_paid: 'Partly paid',
  paid: 'Paid',
  overdue: 'Overdue',
  void: 'Void',
};

export const INVOICE_STATUS_TONES: Record<InvoiceStatus, 'gray' | 'blue' | 'amber' | 'purple' | 'green' | 'red'> = {
  draft: 'gray',
  held_approval: 'amber',
  sent: 'blue',
  partly_paid: 'purple',
  paid: 'green',
  overdue: 'red',
  void: 'gray',
};

export const PAYMENT_METHODS = ['check', 'cash', 'wire', 'ach_offline', 'card_offline'] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

export const PAYMENT_METHOD_LABELS: Record<PaymentMethod, string> = {
  check: 'Check',
  cash: 'Cash',
  wire: 'Wire transfer',
  ach_offline: 'ACH (recorded offline)',
  card_offline: 'Card (recorded offline)',
};

export type BillingCheckResult =
  | 'already_billed'
  | 'covered_by_package'
  | 'no_charge'
  | 'needs_price'
  | 'needs_approval'
  | 'not_finished'
  | 'ready_to_bill';

export interface ServiceCatalogDTO {
  id: string;
  name: string;
  category: string;
  billingFrequency: BillingFrequency;
  priceCents: number | null;
  priceState: 'priced' | 'zero' | 'needs_price';
  priceConfirmed: boolean;
  templateId: string | null;
  templateName: string | null;
  active: boolean;
  clientCount: number;
  version: number;
}

export interface CatalogTicketDTO {
  id: string;
  requestedName: string;
  reason: string;
  status: 'open' | 'resolved' | 'declined';
  requestedByName: string;
  resolvedByName: string | null;
  resolvedServiceId: string | null;
  resolutionNote: string | null;
  createdAt: string;
}

export interface ProposalPackageDTO {
  id: string;
  name: string;
  recommended: boolean;
  selected: boolean;
  services: Array<{ serviceId: string; serviceName: string; billingFrequency: BillingFrequency; priceCents?: number }>;
  subtotalCents?: number;
}

export interface ProposalAddonDTO {
  id: string;
  serviceId: string;
  serviceName: string;
  billingFrequency: BillingFrequency;
  selected: boolean;
  priceCents?: number;
}

export interface ProposalSummaryDTO {
  id: string;
  clientId: string;
  clientName: string;
  clientPublicId: string;
  title: string;
  status: ProposalStatus;
  startDate: string;
  signerName: string | null;
  signerEmail: string | null;
  sentAt: string | null;
  expiresAt: string | null;
  signedAt: string | null;
  selectedPackageName: string | null;
  serviceNames: string[];
  // Billing-only fields (strictly omitted for Leads!)
  subtotalCents?: number;
  discountPercentBp?: number;
  discountCents?: number;
  taxCents?: number;
  totalCents?: number;
  version: number;
}

export interface ProposalDetailDTO extends ProposalSummaryDTO {
  introMessage: string | null;
  allowedPaymentMethods: PaymentMethod[];
  invoiceTiming: string;
  engagementTerms: string;
  packages: ProposalPackageDTO[];
  addons: ProposalAddonDTO[];
  extraDiscountBp?: number;
  signingTokenPreview: string | null;
  missingActivationItems: string[];
  previousVersionId: string | null;
  signedAgreementDocId: string | null;
  updatedAt: string;
}

export interface InvoiceLineDTO {
  id: string;
  serviceId: string | null;
  serviceName: string;
  description: string;
  periodLabel: string | null;
  quantity: number;
  unitPriceCents: number;
  discountCents: number;
  lineTotalCents: number;
  taxCents: number;
  projectId: string | null;
  payrollRunId: string | null;
}

export interface InvoiceSummaryDTO {
  id: string;
  invoiceNumber: string;
  clientId: string;
  clientName: string;
  clientPublicId: string;
  issueDate: string;
  dueDate: string;
  status: InvoiceStatus;
  subtotalCents: number;
  discountCents: number;
  taxCents: number;
  totalCents: number;
  paidCents: number;
  creditCents: number;
  balanceCents: number;
  sentAt: string | null;
  voidReason: string | null;
  version: number;
}

export interface InvoiceDetailDTO extends InvoiceSummaryDTO {
  notes: string | null;
  discountPercentBp: number;
  lines: InvoiceLineDTO[];
  allocations: Array<{
    paymentId: string;
    paymentDate: string;
    method: PaymentMethod;
    reference: string | null;
    amountCents: number;
    voidedAt: string | null;
  }>;
  credits: Array<{
    id: string;
    kind: 'credit_memo' | 'refund';
    amountCents: number;
    reason: string;
    status: string;
    createdAt: string;
  }>;
}

export interface ReadyToBillItemDTO {
  sourceType: 'project' | 'payroll_run';
  sourceId: string;
  clientId: string;
  clientName: string;
  clientPublicId: string;
  title: string;
  serviceId: string | null;
  serviceName: string;
  periodLabel: string;
  finishedAt: string;
  result: BillingCheckResult;
  priceCents: number | null;
  reason: string;
  existingInvoiceId: string | null;
  existingInvoiceNumber: string | null;
}

export interface RecurringBillingDTO {
  id: string;
  clientId: string;
  clientName: string;
  clientPublicId: string;
  serviceId: string;
  serviceName: string;
  frequency: BillingFrequency;
  amountCents: number;
  discountPercentBp: number;
  nextBillDate: string;
  sendMode: 'send_automatically' | 'keep_as_draft';
  status: 'active' | 'paused' | 'ended';
  lastInvoiceId: string | null;
  lastInvoiceNumber: string | null;
  version: number;
}

export interface PaymentDTO {
  id: string;
  clientId: string;
  clientName: string;
  clientPublicId: string;
  method: PaymentMethod;
  amountCents: number;
  paymentDate: string;
  reference: string | null;
  note: string | null;
  voidedAt: string | null;
  voidReason: string | null;
  allocations: Array<{ invoiceId: string; invoiceNumber: string; amountCents: number }>;
  createdAt: string;
}

export interface CreditMemoDTO {
  id: string;
  clientId: string;
  clientName: string;
  clientPublicId: string;
  invoiceId: string | null;
  invoiceNumber: string | null;
  paymentId: string | null;
  kind: 'credit_memo' | 'refund';
  amountCents: number;
  reason: string;
  status: 'pending_approval' | 'applied' | 'rejected';
  requestedByName: string;
  approvedByName: string | null;
  createdAt: string;
}

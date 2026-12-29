import crypto from 'node:crypto';
import type { SimulatedActionRecord } from '@muse/shared';

/**
 * Replaceable provider interfaces (Section 1.5 & 2.4).
 * Every provider starts with a simulated implementation that sends nothing outbound.
 */

export interface EmailMessageInput {
  to: string;
  subject: string;
  body: string;
}

export interface EmailAdapter {
  readonly mode: 'simulated' | 'live';
  send(input: EmailMessageInput): Promise<SimulatedActionRecord>;
}

export interface SmsAdapter {
  readonly mode: 'simulated' | 'live';
  send(to: string, body: string): Promise<SimulatedActionRecord>;
}

export interface SigningAdapter {
  readonly mode: 'simulated' | 'live';
  createInvitation(proposalId: string, sentTo: string, expiresAt: Date): Promise<SimulatedActionRecord>;
}

export interface PaymentAdapter {
  readonly mode: 'simulated' | 'live';
  recordOfflinePayment(invoiceNumber: string, amountCents: number): Promise<SimulatedActionRecord>;
}

export interface AccountingExportAdapter {
  readonly mode: 'simulated' | 'live';
  exportBatch(batchName: string, rowCount: number): Promise<SimulatedActionRecord>;
}

export interface StorageAdapter {
  readonly mode: 'simulated' | 'live';
  put(key: string, sizeBytes: number): Promise<SimulatedActionRecord>;
}

function makeSimulatedRecord(
  channel: SimulatedActionRecord['channel'],
  summary: string
): SimulatedActionRecord {
  return {
    id: crypto.randomUUID(),
    channel,
    label: 'Simulated, not sent',
    summary,
    createdAt: new Date().toISOString(),
  };
}

export const simulatedEmailAdapter: EmailAdapter = {
  mode: 'simulated',
  async send(input) {
    return makeSimulatedRecord('email', `Email to ${input.to}: "${input.subject}"`);
  },
};

export const simulatedSmsAdapter: SmsAdapter = {
  mode: 'simulated',
  async send(to, body) {
    return makeSimulatedRecord('sms', `SMS to ${to} (${body.length} chars)`);
  },
};

export const simulatedSigningAdapter: SigningAdapter = {
  mode: 'simulated',
  async createInvitation(proposalId, sentTo, expiresAt) {
    return makeSimulatedRecord(
      'signing',
      `Signing invitation for ${proposalId} to ${sentTo} (expires ${expiresAt.toISOString()})`
    );
  },
};

export const simulatedPaymentAdapter: PaymentAdapter = {
  mode: 'simulated',
  async recordOfflinePayment(invoiceNumber, amountCents) {
    return makeSimulatedRecord('payment', `Offline payment logged for ${invoiceNumber} (${amountCents} cents)`);
  },
};

export const simulatedAccountingExportAdapter: AccountingExportAdapter = {
  mode: 'simulated',
  async exportBatch(batchName, rowCount) {
    return makeSimulatedRecord('accounting_export', `QuickBooks export batch "${batchName}" (${rowCount} rows)`);
  },
};

export const simulatedStorageAdapter: StorageAdapter = {
  mode: 'simulated',
  async put(key, sizeBytes) {
    return makeSimulatedRecord('storage', `Demo file stored at ${key} (${sizeBytes} bytes, no virus scan yet)`);
  },
};

export const adapters = {
  email: simulatedEmailAdapter,
  sms: simulatedSmsAdapter,
  signing: simulatedSigningAdapter,
  payments: simulatedPaymentAdapter,
  accountingExport: simulatedAccountingExportAdapter,
  storage: simulatedStorageAdapter,
};

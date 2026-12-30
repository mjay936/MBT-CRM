import {
  PAYMENT_METHOD_LABELS,
  PAYMENT_METHODS,
  formatDate,
  formatMoneyCents,
  todayInFirmTz,
  type InvoiceSummaryDTO,
  type PaymentDTO,
  type PaymentMethod,
} from '@muse/shared';
import { Plus, XCircle } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Modal, useToast } from '@/components/ui/Overlays';
import { AlertBanner, Button, EmptyState, StatusBadge, TableSkeleton } from '@/components/ui/Primitives';
import { ApiClientError, apiFetch } from '@/lib/api';

interface SimpleClient { id: string; displayName: string; }

export function PaymentsPage() {
  const toast = useToast();
  const toastRef = useRef(toast);
  toastRef.current = toast;

  const [items, setItems] = useState<PaymentDTO[] | null>(null);
  const [newOpen, setNewOpen] = useState(false);
  const [clients, setClients] = useState<SimpleClient[]>([]);
  const [clientInvoices, setClientInvoices] = useState<InvoiceSummaryDTO[]>([]);
  const [clientId, setClientId] = useState('');
  const [invoiceId, setInvoiceId] = useState('');
  const [method, setMethod] = useState<PaymentMethod>('check');
  const [amount, setAmount] = useState('');
  const [payDate, setPayDate] = useState(todayInFirmTz());
  const [reference, setReference] = useState('');

  const [voidTarget, setVoidTarget] = useState<PaymentDTO | null>(null);
  const [voidReason, setVoidReason] = useState('');

  const load = useCallback(async () => {
    try {
      const res = await apiFetch<{ items: PaymentDTO[] }>('/api/payments');
      setItems(res.items);
    } catch {
      setItems([]);
      toastRef.current.showError("Payments couldn't load. Try again.");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const loadOpenInvoicesForClient = async (cid: string) => {
    try {
      const res = await apiFetch<{ items: InvoiceSummaryDTO[] }>(`/api/invoices?clientId=${cid}`);
      const open = res.items.filter((i) => ['sent', 'partly_paid', 'overdue'].includes(i.status) && i.balanceCents > 0);
      setClientInvoices(open);
      if (open[0]) {
        setInvoiceId(open[0].id);
        setAmount((open[0].balanceCents / 100).toFixed(2));
      } else {
        setInvoiceId('');
        setAmount('');
      }
    } catch {
      setClientInvoices([]);
    }
  };

  const openModal = async () => {
    setNewOpen(true);
    try {
      const cRes = await apiFetch<{ items: SimpleClient[] }>('/api/clients?pageSize=100');
      setClients(cRes.items);
      if (cRes.items[0]) {
        setClientId(cRes.items[0].id);
        await loadOpenInvoicesForClient(cRes.items[0].id);
      }
    } catch {
      toastRef.current.showError('Could not load clients.');
    }
  };

  const handleRecord = async () => {
    try {
      const res = await apiFetch<{ duplicateWarning: string | null }>('/api/payments', {
        method: 'POST',
        body: JSON.stringify({
          clientId,
          method,
          paymentDate: payDate,
          reference: reference.trim() || null,
          allocations: [{ invoiceId, amountCents: Math.round(Number(amount) * 100) }],
        }),
      });
      setNewOpen(false);
      toastRef.current.showSuccess(res.duplicateWarning ? `Recorded. Warning: ${res.duplicateWarning}` : 'Payment recorded.');
      void load();
    } catch (err) {
      toastRef.current.showError(err instanceof ApiClientError ? err.message : 'Could not record payment.');
    }
  };

  const handleVoidRequest = async () => {
    if (!voidTarget) return;
    try {
      await apiFetch(`/api/payments/${voidTarget.id}/void`, {
        method: 'POST',
        body: JSON.stringify({ reason: voidReason.trim() }),
      });
      setVoidTarget(null);
      setVoidReason('');
      toastRef.current.showSuccess('Payment void sent to Approvals (requires a second approver).');
      void load();
    } catch (err) {
      toastRef.current.showError(err instanceof ApiClientError ? err.message : 'Could not request void.');
    }
  };

  return (
    <div className="stack-24">
      <div className="row-between">
        <div>
          <h2 className="t-page">Payments</h2>
          <p className="t-body t-muted">Offline payment recording (check, cash, wire). Voiding requires a second approver.</p>
        </div>
        <Button variant="primary" onClick={() => void openModal()}>
          <Plus size={16} strokeWidth={1.75} aria-hidden="true" />
          Record payment
        </Button>
      </div>

      <AlertBanner tone="blue">Online payments stay off in this workspace; record offline check, cash, or wire receipts here.</AlertBanner>

      {!items ? (
        <TableSkeleton rows={4} columns={6} />
      ) : items.length === 0 ? (
        <EmptyState title="No payments recorded yet." description="Record a check, cash, or wire payment against an open invoice." />
      ) : (
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>Date</th>
                <th>Client</th>
                <th>Method</th>
                <th>Reference</th>
                <th>Applied to</th>
                <th style={{ textAlign: 'right' }}>Amount</th>
                <th>Status</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {items.map((p) => (
                <tr key={p.id}>
                  <td className="tabular">{formatDate(p.paymentDate)}</td>
                  <td><Link to={`/clients/${p.clientId}`}>{p.clientName}</Link></td>
                  <td>{PAYMENT_METHOD_LABELS[p.method]}</td>
                  <td className="t-help">{p.reference ?? '—'}</td>
                  <td>
                    {p.allocations.map((a) => (
                      <Link key={a.invoiceId} to={`/billing/invoices/${a.invoiceId}`} style={{ marginRight: 8 }}>
                        {a.invoiceNumber}
                      </Link>
                    ))}
                  </td>
                  <td style={{ textAlign: 'right' }} className="tabular"><strong>{formatMoneyCents(p.amountCents)}</strong></td>
                  <td><StatusBadge tone={p.voidedAt ? 'red' : 'green'} label={p.voidedAt ? 'Void' : 'Recorded'} /></td>
                  <td>
                    {!p.voidedAt && (
                      <Button variant="outline" onClick={() => { setVoidTarget(p); setVoidReason(''); }}>
                        <XCircle size={14} aria-hidden="true" />
                        Void
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <Modal
        open={newOpen}
        title="Record payment"
        width={440}
        onClose={() => setNewOpen(false)}
        footer={
          <div className="row-8" style={{ justifyContent: 'flex-end' }}>
            <Button variant="outline" onClick={() => setNewOpen(false)}>Cancel</Button>
            <Button variant="primary" disabled={!invoiceId || Number(amount) <= 0} onClick={() => void handleRecord()}>Record payment</Button>
          </div>
        }
      >
        <div className="stack-12">
          <div className="field">
            <label className="field-label" htmlFor="pm-client">Client</label>
            <select
              id="pm-client"
              className="select"
              value={clientId}
              onChange={(e) => {
                setClientId(e.target.value);
                void loadOpenInvoicesForClient(e.target.value);
              }}
            >
              {clients.map((c) => <option key={c.id} value={c.id}>{c.displayName}</option>)}
            </select>
          </div>
          <div className="field">
            <label className="field-label" htmlFor="pm-inv">Open invoice</label>
            <select
              id="pm-inv"
              className="select"
              value={invoiceId}
              onChange={(e) => {
                setInvoiceId(e.target.value);
                const found = clientInvoices.find((i) => i.id === e.target.value);
                if (found) setAmount((found.balanceCents / 100).toFixed(2));
              }}
            >
              {clientInvoices.length === 0 && <option value="">No open invoices</option>}
              {clientInvoices.map((i) => (
                <option key={i.id} value={i.id}>{i.invoiceNumber} — Balance {formatMoneyCents(i.balanceCents)}</option>
              ))}
            </select>
          </div>
          <div className="row-12">
            <div className="field" style={{ flex: 1 }}>
              <label className="field-label" htmlFor="pm-method">Method</label>
              <select id="pm-method" className="select" value={method} onChange={(e) => setMethod(e.target.value as PaymentMethod)}>
                {PAYMENT_METHODS.map((m) => <option key={m} value={m}>{PAYMENT_METHOD_LABELS[m]}</option>)}
              </select>
            </div>
            <div className="field" style={{ flex: 1 }}>
              <label className="field-label" htmlFor="pm-amt">Amount ($)</label>
              <input id="pm-amt" type="number" step="0.01" min="0.01" className="input" value={amount} onChange={(e) => setAmount(e.target.value)} />
            </div>
          </div>
          <div className="row-12">
            <div className="field" style={{ flex: 1 }}>
              <label className="field-label" htmlFor="pm-date">Date</label>
              <input id="pm-date" type="date" className="input" value={payDate} onChange={(e) => setPayDate(e.target.value)} />
            </div>
            <div className="field" style={{ flex: 1 }}>
              <label className="field-label" htmlFor="pm-ref">Reference</label>
              <input id="pm-ref" className="input" value={reference} onChange={(e) => setReference(e.target.value)} />
            </div>
          </div>
        </div>
      </Modal>

      <Modal
        open={Boolean(voidTarget)}
        title="Request payment void"
        width={440}
        onClose={() => setVoidTarget(null)}
        footer={
          <div className="row-8" style={{ justifyContent: 'flex-end' }}>
            <Button variant="outline" onClick={() => setVoidTarget(null)}>Cancel</Button>
            <Button variant="danger" disabled={voidReason.trim().length < 3} onClick={() => void handleVoidRequest()}>Submit void request</Button>
          </div>
        }
      >
        <div className="field">
          <label className="field-label" htmlFor="pv-reason">Reason (requires a second approver)</label>
          <textarea id="pv-reason" className="textarea" value={voidReason} onChange={(e) => setVoidReason(e.target.value)} />
        </div>
      </Modal>
    </div>
  );
}

import { formatDateTime, formatMoneyCents, type CreditMemoDTO, type InvoiceSummaryDTO } from '@muse/shared';
import { Plus } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Modal, useToast } from '@/components/ui/Overlays';
import { AlertBanner, Button, EmptyState, StatusBadge, TableSkeleton } from '@/components/ui/Primitives';
import { ApiClientError, apiFetch } from '@/lib/api';

interface SimpleClient { id: string; displayName: string; }

export function CreditsPage() {
  const toast = useToast();
  const toastRef = useRef(toast);
  toastRef.current = toast;

  const [items, setItems] = useState<CreditMemoDTO[] | null>(null);
  const [newOpen, setNewOpen] = useState(false);
  const [clients, setClients] = useState<SimpleClient[]>([]);
  const [invoices, setInvoices] = useState<InvoiceSummaryDTO[]>([]);
  const [clientId, setClientId] = useState('');
  const [invoiceId, setInvoiceId] = useState('');
  const [kind, setKind] = useState<'credit_memo' | 'refund'>('credit_memo');
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');

  const load = useCallback(async () => {
    try {
      const res = await apiFetch<{ items: CreditMemoDTO[] }>('/api/credits');
      setItems(res.items);
    } catch {
      setItems([]);
      toastRef.current.showError("Credits couldn't load. Try again.");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const loadInvoices = async (cid: string) => {
    try {
      const res = await apiFetch<{ items: InvoiceSummaryDTO[] }>(`/api/invoices?clientId=${cid}`);
      setInvoices(res.items.filter((i) => i.status !== 'void'));
      setInvoiceId(res.items[0]?.id ?? '');
    } catch {
      setInvoices([]);
    }
  };

  const openModal = async () => {
    setNewOpen(true);
    try {
      const cRes = await apiFetch<{ items: SimpleClient[] }>('/api/clients?pageSize=100');
      setClients(cRes.items);
      if (cRes.items[0]) {
        setClientId(cRes.items[0].id);
        await loadInvoices(cRes.items[0].id);
      }
    } catch {
      toastRef.current.showError('Could not load clients.');
    }
  };

  const handleSubmit = async () => {
    try {
      await apiFetch('/api/credits', {
        method: 'POST',
        body: JSON.stringify({
          clientId,
          invoiceId: invoiceId || null,
          kind,
          amountCents: Math.round(Number(amount) * 100),
          reason: reason.trim(),
        }),
      });
      setNewOpen(false);
      setAmount('');
      setReason('');
      toastRef.current.showSuccess('Submitted to Approvals (requires a second approver).');
      void load();
    } catch (err) {
      toastRef.current.showError(err instanceof ApiClientError ? err.message : 'Could not submit credit memo.');
    }
  };

  return (
    <div className="stack-24">
      <div className="row-between">
        <div>
          <h2 className="t-page">Credits &amp; Refunds</h2>
          <p className="t-body t-muted">Every credit memo and refund requires a second approver before applying.</p>
        </div>
        <Button variant="primary" onClick={() => void openModal()}>
          <Plus size={16} strokeWidth={1.75} aria-hidden="true" />
          New credit memo
        </Button>
      </div>

      <AlertBanner tone="amber">
        Rule 2.16: Requesters can never approve their own credit memo or refund. Credit memos do not reopen billed work.
      </AlertBanner>

      {!items ? (
        <TableSkeleton rows={4} columns={6} />
      ) : items.length === 0 ? (
        <EmptyState title="No credit memos or refunds yet." description="Create a credit memo or refund request when an invoice adjustment is needed." />
      ) : (
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>Type</th>
                <th>Client</th>
                <th>Invoice</th>
                <th style={{ textAlign: 'right' }}>Amount</th>
                <th>Reason</th>
                <th>Status</th>
                <th>Requested by</th>
              </tr>
            </thead>
            <tbody>
              {items.map((c) => (
                <tr key={c.id}>
                  <td className="t-label">{c.kind === 'refund' ? 'Refund' : 'Credit memo'}</td>
                  <td><Link to={`/clients/${c.clientId}`}>{c.clientName}</Link></td>
                  <td>{c.invoiceId ? <Link to={`/billing/invoices/${c.invoiceId}`}>{c.invoiceNumber}</Link> : '—'}</td>
                  <td style={{ textAlign: 'right' }} className="tabular"><strong>{formatMoneyCents(c.amountCents)}</strong></td>
                  <td className="t-help">{c.reason}</td>
                  <td>
                    <StatusBadge
                      tone={c.status === 'applied' ? 'green' : c.status === 'pending_approval' ? 'amber' : 'red'}
                      label={c.status.replace('_', ' ')}
                    />
                  </td>
                  <td className="t-help">
                    {c.requestedByName} · {formatDateTime(c.createdAt)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <Modal
        open={newOpen}
        title="New credit memo or refund"
        width={440}
        onClose={() => setNewOpen(false)}
        footer={
          <div className="row-8" style={{ justifyContent: 'flex-end' }}>
            <Button variant="outline" onClick={() => setNewOpen(false)}>Cancel</Button>
            <Button variant="primary" disabled={Number(amount) <= 0 || reason.trim().length < 3} onClick={() => void handleSubmit()}>
              Submit for approval
            </Button>
          </div>
        }
      >
        <div className="stack-12">
          <div className="field">
            <label className="field-label" htmlFor="cm-kind">Type</label>
            <select id="cm-kind" className="select" value={kind} onChange={(e) => setKind(e.target.value as 'credit_memo' | 'refund')}>
              <option value="credit_memo">Credit memo</option>
              <option value="refund">Refund</option>
            </select>
          </div>
          <div className="field">
            <label className="field-label" htmlFor="cm-client">Client</label>
            <select
              id="cm-client"
              className="select"
              value={clientId}
              onChange={(e) => {
                setClientId(e.target.value);
                void loadInvoices(e.target.value);
              }}
            >
              {clients.map((c) => <option key={c.id} value={c.id}>{c.displayName}</option>)}
            </select>
          </div>
          <div className="field">
            <label className="field-label" htmlFor="cm-inv">Invoice (optional)</label>
            <select id="cm-inv" className="select" value={invoiceId} onChange={(e) => setInvoiceId(e.target.value)}>
              <option value="">None / client credit</option>
              {invoices.map((i) => <option key={i.id} value={i.id}>{i.invoiceNumber} — Balance {formatMoneyCents(i.balanceCents)}</option>)}
            </select>
          </div>
          <div className="field">
            <label className="field-label" htmlFor="cm-amt">Amount ($)</label>
            <input id="cm-amt" type="number" step="0.01" min="0.01" className="input" value={amount} onChange={(e) => setAmount(e.target.value)} />
          </div>
          <div className="field">
            <label className="field-label" htmlFor="cm-reason">Reason</label>
            <textarea id="cm-reason" className="textarea" value={reason} onChange={(e) => setReason(e.target.value)} />
          </div>
        </div>
      </Modal>
    </div>
  );
}

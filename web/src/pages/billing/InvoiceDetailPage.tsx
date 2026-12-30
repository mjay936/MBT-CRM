import {
  INVOICE_STATUS_LABELS,
  INVOICE_STATUS_TONES,
  PAYMENT_METHOD_LABELS,
  PAYMENT_METHODS,
  formatDate,
  formatDateTime,
  formatMoneyCents,
  todayInFirmTz,
  type InvoiceDetailDTO,
  type PaymentMethod,
} from '@muse/shared';
import { ArrowLeft, DollarSign, Send, XCircle } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Modal, useToast } from '@/components/ui/Overlays';
import { AlertBanner, Button, StatusBadge, TableSkeleton } from '@/components/ui/Primitives';
import { ApiClientError, apiFetch } from '@/lib/api';

export function InvoiceDetailPage() {
  const { id } = useParams<{ id: string }>();
  const toast = useToast();
  const toastRef = useRef(toast);
  toastRef.current = toast;

  const [inv, setInv] = useState<InvoiceDetailDTO | null>(null);
  const [notFound, setNotFound] = useState(false);

  // Payment modal
  const [payOpen, setPayOpen] = useState(false);
  const [payMethod, setPayMethod] = useState<PaymentMethod>('check');
  const [payAmount, setPayAmount] = useState('');
  const [payDate, setPayDate] = useState(todayInFirmTz());
  const [payRef, setPayRef] = useState('');

  // Void modal
  const [voidOpen, setVoidOpen] = useState(false);
  const [voidReason, setVoidReason] = useState('');

  const load = useCallback(async () => {
    if (!id) return;
    try {
      const data = await apiFetch<InvoiceDetailDTO>(`/api/invoices/${id}`);
      setInv(data);
      setPayAmount((data.balanceCents / 100).toFixed(2));
      setNotFound(false);
    } catch {
      setNotFound(true);
    }
  }, [id]);

  useEffect(() => {
    void load();
  }, [load]);

  if (notFound) {
    return (
      <div className="stack-16">
        <h2 className="t-page">You don&apos;t have access to this page</h2>
        <Link to="/billing/invoices"><Button variant="primary">Go to Invoices</Button></Link>
      </div>
    );
  }
  if (!inv) return <TableSkeleton rows={5} columns={4} />;

  const handleSend = async () => {
    try {
      await apiFetch(`/api/invoices/${inv.id}/send`, { method: 'POST' });
      toastRef.current.showSuccess('Invoice sent (simulated, not sent externally).');
      void load();
    } catch (err) {
      toastRef.current.showError(err instanceof ApiClientError ? err.message : 'Could not send invoice.');
    }
  };

  const handleRecordPayment = async () => {
    try {
      const cents = Math.round(Number(payAmount) * 100);
      const res = await apiFetch<{ duplicateWarning: string | null }>('/api/payments', {
        method: 'POST',
        body: JSON.stringify({
          clientId: inv.clientId,
          method: payMethod,
          paymentDate: payDate,
          reference: payRef.trim() || null,
          allocations: [{ invoiceId: inv.id, amountCents: cents }],
        }),
      });
      setPayOpen(false);
      toastRef.current.showSuccess(
        res.duplicateWarning ? `Payment recorded. Note: ${res.duplicateWarning}` : 'Payment recorded.'
      );
      void load();
    } catch (err) {
      toastRef.current.showError(err instanceof ApiClientError ? err.message : 'Could not record payment.');
    }
  };

  const handleRequestVoid = async () => {
    try {
      await apiFetch(`/api/invoices/${inv.id}/void`, {
        method: 'POST',
        body: JSON.stringify({ reason: voidReason.trim() }),
      });
      setVoidOpen(false);
      setVoidReason('');
      toastRef.current.showSuccess('Void request sent to Approvals (requires a second approver).');
      void load();
    } catch (err) {
      toastRef.current.showError(err instanceof ApiClientError ? err.message : 'Could not request void.');
    }
  };

  return (
    <div className="stack-24">
      <div className="row-between" style={{ flexWrap: 'wrap', gap: 12 }}>
        <div className="stack-4">
          <Link to="/billing/invoices" className="row-4 t-help">
            <ArrowLeft size={14} aria-hidden="true" />
            Back to Invoices
          </Link>
          <div className="row-12">
            <h2 className="t-page">{inv.invoiceNumber}</h2>
            <StatusBadge tone={INVOICE_STATUS_TONES[inv.status]} label={INVOICE_STATUS_LABELS[inv.status]} />
          </div>
          <p className="t-help">
            Client: <Link to={`/clients/${inv.clientId}`}>{inv.clientName}</Link> · Issued {formatDate(inv.issueDate)} · Due {formatDate(inv.dueDate)}
            {inv.sentAt && ` · Sent ${formatDateTime(inv.sentAt)}`}
          </p>
        </div>

        <div className="row-8">
          {inv.status === 'draft' && (
            <Button variant="primary" onClick={() => void handleSend()}>
              <Send size={16} strokeWidth={1.75} aria-hidden="true" />
              Send invoice (simulated)
            </Button>
          )}
          {['sent', 'partly_paid', 'overdue'].includes(inv.status) && inv.balanceCents > 0 && (
            <Button variant="primary" onClick={() => setPayOpen(true)}>
              <DollarSign size={16} strokeWidth={1.75} aria-hidden="true" />
              Record payment
            </Button>
          )}
          {inv.status !== 'void' && inv.paidCents === 0 && (
            <Button variant="outline" onClick={() => setVoidOpen(true)}>
              <XCircle size={16} strokeWidth={1.75} aria-hidden="true" />
              Request void
            </Button>
          )}
        </div>
      </div>

      {inv.status === 'held_approval' && (
        <AlertBanner tone="amber">
          This invoice is held for discount approval (&gt;10%). It will stay in draft and cannot be sent until approved.
        </AlertBanner>
      )}
      {inv.status === 'void' && (
        <AlertBanner tone="red">
          Voided: {inv.voidReason ?? 'No reason recorded.'}
        </AlertBanner>
      )}

      <div className="card stack-16">
        <h3 className="t-card">Line items</h3>
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>Service</th>
                <th>Description</th>
                <th>Period</th>
                <th style={{ textAlign: 'right' }}>Qty</th>
                <th style={{ textAlign: 'right' }}>Unit price</th>
                <th style={{ textAlign: 'right' }}>Total</th>
              </tr>
            </thead>
            <tbody>
              {inv.lines.map((l) => (
                <tr key={l.id}>
                  <td className="t-label">{l.serviceName}</td>
                  <td>{l.description}</td>
                  <td className="tabular t-help">{l.periodLabel ?? '—'}</td>
                  <td style={{ textAlign: 'right' }} className="tabular">{l.quantity}</td>
                  <td style={{ textAlign: 'right' }} className="tabular">{formatMoneyCents(l.unitPriceCents)}</td>
                  <td style={{ textAlign: 'right' }} className="tabular"><strong>{formatMoneyCents(l.lineTotalCents)}</strong></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="stack-4" style={{ maxWidth: 320, marginLeft: 'auto' }}>
          <div className="row-between"><span className="t-muted">Subtotal</span><span className="tabular">{formatMoneyCents(inv.subtotalCents)}</span></div>
          {inv.discountCents > 0 && (
            <div className="row-between"><span className="t-muted">Discount ({(inv.discountPercentBp / 100).toFixed(2)}%)</span><span className="tabular">-{formatMoneyCents(inv.discountCents)}</span></div>
          )}
          <div className="row-between"><span className="t-muted">Sales tax (not revenue)</span><span className="tabular">{formatMoneyCents(inv.taxCents)}</span></div>
          <div className="row-between"><strong>Total</strong><strong className="tabular">{formatMoneyCents(inv.totalCents)}</strong></div>
          <div className="row-between"><span className="t-muted">Paid</span><span className="tabular">-{formatMoneyCents(inv.paidCents)}</span></div>
          {inv.creditCents > 0 && (
            <div className="row-between"><span className="t-muted">Credits</span><span className="tabular">-{formatMoneyCents(inv.creditCents)}</span></div>
          )}
          <div className="row-between"><strong>Balance due</strong><strong className="tabular">{formatMoneyCents(inv.balanceCents)}</strong></div>
        </div>
      </div>

      {/* Record Payment Modal */}
      <Modal
        open={payOpen}
        title={`Record payment — ${inv.invoiceNumber}`}
        width={440}
        onClose={() => setPayOpen(false)}
        footer={
          <div className="row-8" style={{ justifyContent: 'flex-end' }}>
            <Button variant="outline" onClick={() => setPayOpen(false)}>Cancel</Button>
            <Button variant="primary" onClick={() => void handleRecordPayment()}>Record payment</Button>
          </div>
        }
      >
        <div className="stack-12">
          <div className="field">
            <label className="field-label" htmlFor="ip-method">Method (offline only)</label>
            <select id="ip-method" className="select" value={payMethod} onChange={(e) => setPayMethod(e.target.value as PaymentMethod)}>
              {PAYMENT_METHODS.map((m) => <option key={m} value={m}>{PAYMENT_METHOD_LABELS[m]}</option>)}
            </select>
          </div>
          <div className="row-12">
            <div className="field" style={{ flex: 1 }}>
              <label className="field-label" htmlFor="ip-amt">Amount ($)</label>
              <input id="ip-amt" type="number" step="0.01" min="0.01" className="input" value={payAmount} onChange={(e) => setPayAmount(e.target.value)} />
            </div>
            <div className="field" style={{ flex: 1 }}>
              <label className="field-label" htmlFor="ip-date">Date</label>
              <input id="ip-date" type="date" className="input" value={payDate} onChange={(e) => setPayDate(e.target.value)} />
            </div>
          </div>
          <div className="field">
            <label className="field-label" htmlFor="ip-ref">Reference (optional)</label>
            <input id="ip-ref" className="input" placeholder="Check # or wire ref" value={payRef} onChange={(e) => setPayRef(e.target.value)} />
          </div>
        </div>
      </Modal>

      {/* Request Void Modal */}
      <Modal
        open={voidOpen}
        title={`Request void — ${inv.invoiceNumber}`}
        width={440}
        onClose={() => setVoidOpen(false)}
        footer={
          <div className="row-8" style={{ justifyContent: 'flex-end' }}>
            <Button variant="outline" onClick={() => setVoidOpen(false)}>Cancel</Button>
            <Button variant="danger" disabled={voidReason.trim().length < 3} onClick={() => void handleRequestVoid()}>Submit void request</Button>
          </div>
        }
      >
        <div className="field">
          <label className="field-label" htmlFor="iv-reason">Reason (requires a second approver)</label>
          <textarea id="iv-reason" className="textarea" value={voidReason} onChange={(e) => setVoidReason(e.target.value)} />
        </div>
      </Modal>
    </div>
  );
}

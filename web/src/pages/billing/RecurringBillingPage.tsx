import { BILLING_FREQUENCY_LABELS, formatDate, formatMoneyCents, type RecurringBillingDTO } from '@muse/shared';
import { Play } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Modal, useToast } from '@/components/ui/Overlays';
import { Button, EmptyState, StatusBadge, TableSkeleton } from '@/components/ui/Primitives';
import { ApiClientError, apiFetch } from '@/lib/api';

export function RecurringBillingPage() {
  const toast = useToast();
  const toastRef = useRef(toast);
  toastRef.current = toast;

  const [items, setItems] = useState<RecurringBillingDTO[] | null>(null);
  const [actionTarget, setActionTarget] = useState<{ item: RecurringBillingDTO; action: 'pause' | 'resume' | 'skip' | 'end' } | null>(null);
  const [reason, setReason] = useState('');

  const load = useCallback(async () => {
    try {
      const res = await apiFetch<{ items: RecurringBillingDTO[] }>('/api/recurring-billing');
      setItems(res.items);
    } catch {
      setItems([]);
      toastRef.current.showError("Recurring billing couldn't load. Try again.");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleRunNow = async () => {
    try {
      const res = await apiFetch<{ created: number; paused: number; skipped: number }>('/api/recurring-billing/run', { method: 'POST' });
      toastRef.current.showSuccess(`Scheduler ran: ${res.created} created, ${res.paused} paused, ${res.skipped} skipped.`);
      void load();
    } catch {
      toastRef.current.showError('Could not run recurring billing scheduler.');
    }
  };

  const handleAction = async () => {
    if (!actionTarget) return;
    try {
      await apiFetch(`/api/recurring-billing/${actionTarget.item.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ action: actionTarget.action, reason: reason.trim() }),
      });
      setActionTarget(null);
      setReason('');
      toastRef.current.showSuccess('Recurring schedule updated.');
      void load();
    } catch (err) {
      toastRef.current.showError(err instanceof ApiClientError ? err.message : 'Could not update schedule.');
    }
  };

  return (
    <div className="stack-24">
      <div className="row-between">
        <div>
          <h2 className="t-page">Recurring Billing</h2>
          <p className="t-body t-muted">Schedules keep invoices in Draft for review by default and pause automatically if a client is inactive.</p>
        </div>
        <Button variant="outline" onClick={() => void handleRunNow()}>
          <Play size={16} strokeWidth={1.75} aria-hidden="true" />
          Run due schedules
        </Button>
      </div>

      {!items ? (
        <TableSkeleton rows={4} columns={7} />
      ) : items.length === 0 ? (
        <EmptyState title="No recurring schedules yet." description="Signed proposals with monthly, quarterly, or yearly services create schedules here." />
      ) : (
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>Client</th>
                <th>Service</th>
                <th>Frequency</th>
                <th>Next bill date</th>
                <th style={{ textAlign: 'right' }}>Amount</th>
                <th>Mode</th>
                <th>Status</th>
                <th>Last invoice</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {items.map((r) => (
                <tr key={r.id}>
                  <td><Link to={`/clients/${r.clientId}`}>{r.clientName}</Link></td>
                  <td className="t-label">{r.serviceName}</td>
                  <td>{BILLING_FREQUENCY_LABELS[r.frequency]}</td>
                  <td className="tabular">{formatDate(r.nextBillDate)}</td>
                  <td style={{ textAlign: 'right' }} className="tabular"><strong>{formatMoneyCents(r.amountCents)}</strong></td>
                  <td className="t-help">{r.sendMode === 'send_automatically' ? 'Send automatically' : 'Draft for review'}</td>
                  <td>
                    <StatusBadge tone={r.status === 'active' ? 'green' : r.status === 'paused' ? 'amber' : 'gray'} label={r.status} />
                  </td>
                  <td>
                    {r.lastInvoiceId ? <Link to={`/billing/invoices/${r.lastInvoiceId}`}>{r.lastInvoiceNumber}</Link> : '—'}
                  </td>
                  <td>
                    {r.status !== 'ended' && (
                      <div className="row-8">
                        {r.status === 'active' ? (
                          <Button variant="outline" onClick={() => { setActionTarget({ item: r, action: 'pause' }); setReason(''); }}>Pause</Button>
                        ) : (
                          <Button variant="outline" onClick={() => { setActionTarget({ item: r, action: 'resume' }); setReason(''); }}>Resume</Button>
                        )}
                        <Button variant="outline" onClick={() => { setActionTarget({ item: r, action: 'skip' }); setReason(''); }}>Skip</Button>
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <Modal
        open={Boolean(actionTarget)}
        title={actionTarget ? `${actionTarget.action.toUpperCase()} schedule — ${actionTarget.item.clientName}` : 'Update schedule'}
        width={440}
        onClose={() => setActionTarget(null)}
        footer={
          <div className="row-8" style={{ justifyContent: 'flex-end' }}>
            <Button variant="outline" onClick={() => setActionTarget(null)}>Cancel</Button>
            <Button variant="primary" disabled={reason.trim().length < 3} onClick={() => void handleAction()}>Save change</Button>
          </div>
        }
      >
        <div className="field">
          <label className="field-label" htmlFor="rb-reason">Reason (required)</label>
          <textarea id="rb-reason" className="textarea" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Why are you changing this schedule?" />
        </div>
      </Modal>
    </div>
  );
}

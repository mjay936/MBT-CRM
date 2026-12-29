import {
  REQUEST_STATUS_LABELS,
  REQUEST_STATUS_TONES,
  formatDate,
  todayInFirmTz,
  type ClientListItem,
  type DocumentRequestItemDTO,
  type PaginatedResponse,
  type RequestItemStatus,
} from '@muse/shared';
import { Bell, Plus } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Modal, useToast } from '@/components/ui/Overlays';
import {
  AlertBanner,
  Button,
  EmptyState,
  Field,
  StatusBadge,
  TableSkeleton,
} from '@/components/ui/Primitives';
import { ApiClientError, apiFetch } from '@/lib/api';
import { useAuth } from '@/lib/auth';

export function RequestsPage({ clientIdFilter }: { clientIdFilter?: string } = {}) {
  const { session } = useAuth();
  const toast = useToast();
  const toastRef = useRef(toast);
  toastRef.current = toast;
  const [items, setItems] = useState<DocumentRequestItemDTO[] | null>(null);
  const [clients, setClients] = useState<ClientListItem[]>([]);
  const [outstandingOnly, setOutstandingOnly] = useState(true);

  const [createOpen, setCreateOpen] = useState(false);
  const [cClientId, setCClientId] = useState(clientIdFilter ?? '');
  const [cItemsText, setCItemsText] = useState('');
  const [cInstructions, setCInstructions] = useState('');
  const [cDueOn, setCDueOn] = useState(() => todayInFirmTz());
  const [cRequired, setCRequired] = useState(true);

  const [reasonModal, setReasonModal] = useState<{ item: DocumentRequestItemDTO; status: RequestItemStatus } | null>(null);
  const [reasonText, setReasonText] = useState('');

  const load = useCallback(async () => {
    const params = new URLSearchParams();
    if (clientIdFilter) params.set('clientId', clientIdFilter);
    if (outstandingOnly) params.set('outstandingOnly', 'true');
    try {
      const res = await apiFetch<{ items: DocumentRequestItemDTO[] }>(`/api/requests?${params}`);
      setItems(res.items);
    } catch {
      toastRef.current.showError("Document requests couldn't load. Try again.");
      setItems([]);
    }
  }, [clientIdFilter, outstandingOnly]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (clientIdFilter) {
      setCClientId(clientIdFilter);
      return;
    }
    void apiFetch<PaginatedResponse<ClientListItem>>('/api/clients?pageSize=100')
      .then((r) => {
        setClients(r.items);
        if (r.items[0] && !cClientId) setCClientId(r.items[0].id);
      })
      .catch(() => {});
  }, [clientIdFilter, cClientId]);

  const handleCreate = async () => {
    if (!cClientId || !cItemsText.trim()) {
      toast.showError('Choose a client and enter at least one item.');
      return;
    }
    try {
      const res = await apiFetch<{ count: number }>('/api/requests', {
        method: 'POST',
        body: JSON.stringify({
          clientId: cClientId,
          itemsText: cItemsText,
          instructions: cInstructions || undefined,
          dueOn: cDueOn,
          required: cRequired,
          sendMode: 'now',
        }),
      });
      toast.showSuccess(`Requested ${res.count} item(s) — Simulated, not sent.`);
      setCreateOpen(false);
      setCItemsText('');
      setCInstructions('');
      void load();
    } catch (err) {
      toast.showError(err instanceof ApiClientError ? err.message : 'Could not create request.');
    }
  };

  const updateStatus = async (item: DocumentRequestItemDTO, status: RequestItemStatus, reason?: string) => {
    try {
      await apiFetch(`/api/request-items/${item.id}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ status, reason }),
      });
      toast.showSuccess(`Marked "${item.name}" as ${REQUEST_STATUS_LABELS[status]}.`);
      setReasonModal(null);
      setReasonText('');
      void load();
    } catch (err) {
      toast.showError(err instanceof ApiClientError ? err.message : 'Status update failed.');
    }
  };

  const runReminders = async () => {
    try {
      const res = await apiFetch<{ sent: number; paused: number; escalated: number; skippedWeekend: number }>(
        '/api/requests/run-reminders',
        { method: 'POST', body: JSON.stringify({}) }
      );
      if (res.skippedWeekend) {
        toast.showSuccess('Weekend skipped — reminders move to Monday (Rule 9.4).');
      } else {
        toast.showSuccess(`Simulated reminders: ${res.sent} sent, ${res.paused} paused, ${res.escalated} escalated.`);
      }
      void load();
    } catch (err) {
      toast.showError(err instanceof ApiClientError ? err.message : 'Could not run reminders.');
    }
  };

  const canRunReminders = ['administrator', 'partner', 'lead'].includes(session?.user.role ?? '');

  return (
    <div className="stack-24">
      <div className="row-between">
        <div>
          {clientIdFilter ? (
            <h3 className="t-card">Client items</h3>
          ) : (
            <>
              <h2 className="t-page">Document Requests</h2>
              <p className="t-body t-muted">
                All sends and reminders are simulated (no client portal; staff match incoming files).
              </p>
            </>
          )}
        </div>
        <div className="row-8">
          <Button variant="outline" onClick={() => setOutstandingOnly((v) => !v)}>
            {outstandingOnly ? 'Showing outstanding' : 'Showing all'}
          </Button>
          {canRunReminders && !clientIdFilter && (
            <Button variant="outline" onClick={() => void runReminders()}>
              <Bell size={16} strokeWidth={1.75} aria-hidden="true" />
              Run reminders (simulated)
            </Button>
          )}
          <Button variant="primary" onClick={() => setCreateOpen(true)}>
            <Plus size={16} strokeWidth={1.75} aria-hidden="true" />
            Request documents
          </Button>
        </div>
      </div>

      <AlertBanner tone="amber">
        Firm reminder default: 3 days before due date, then every 7 days (Mon–Fri 9:00 AM ET). Combined per client; stops on receipt or after 4 reminders. All recorded as “Simulated, not sent”.
      </AlertBanner>

      {!items ? (
        <TableSkeleton rows={5} columns={6} />
      ) : items.length === 0 ? (
        <EmptyState
          title="You're not waiting for any documents."
          description="Request items from a client to track missing paperwork and automated reminders."
          action={<Button variant="primary" onClick={() => setCreateOpen(true)}>Request documents</Button>}
        />
      ) : (
        <div className="card card-flush">
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Item</th>
                  {!clientIdFilter && <th>Client</th>}
                  <th>Status</th>
                  <th>Due date</th>
                  <th className="num">Reminders</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {items.map((it) => (
                  <tr key={it.id}>
                    <td>
                      <div className="t-label">
                        {it.name} {it.required && <span className="t-help">(Required)</span>}
                      </div>
                      <div className="t-help">{it.projectName ?? it.instructions ?? '—'}</div>
                    </td>
                    {!clientIdFilter && (
                      <td><Link to={`/clients/${it.clientId}`}>{it.clientName}</Link></td>
                    )}
                    <td>
                      <StatusBadge tone={REQUEST_STATUS_TONES[it.status]} label={REQUEST_STATUS_LABELS[it.status]} />
                      {it.status === 'received' && <div className="t-help" style={{ color: 'var(--status-purple-text)' }}>Check file</div>}
                      {it.remindersPaused && <div className="t-help">Paused (client inactive/on hold)</div>}
                    </td>
                    <td className="tabular">{formatDate(it.dueOn)}</td>
                    <td className="num">{it.reminderCount}</td>
                    <td>
                      <div className="row-8">
                        {['requested', 'received', 'rejected'].includes(it.status) && (
                          <Button variant="outline" style={{ height: 30, padding: '0 10px', fontSize: 13 }} onClick={() => void updateStatus(it, 'accepted')}>
                            Accept
                          </Button>
                        )}
                        {it.status !== 'rejected' && it.status !== 'accepted' && (
                          <Button variant="quiet" style={{ height: 30, padding: '0 8px', fontSize: 13 }} onClick={() => { setReasonModal({ item: it, status: 'rejected' }); setReasonText(''); }}>
                            Reject
                          </Button>
                        )}
                        {['requested', 'not_sent'].includes(it.status) && (
                          <Button variant="quiet" style={{ height: 30, padding: '0 8px', fontSize: 13 }} onClick={() => { setReasonModal({ item: it, status: 'waived' }); setReasonText(''); }}>
                            Waive
                          </Button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <Modal
        open={createOpen}
        title="Request documents"
        width={560}
        onClose={() => setCreateOpen(false)}
        footer={
          <>
            <Button variant="outline" onClick={() => setCreateOpen(false)}>Cancel</Button>
            <Button variant="primary" onClick={() => void handleCreate()}>Send request (simulated)</Button>
          </>
        }
      >
        <div className="stack-16">
          {!clientIdFilter && (
            <Field label="Client" htmlFor="req-client">
              <select id="req-client" className="select" value={cClientId} onChange={(e) => setCClientId(e.target.value)}>
                {clients.map((c) => <option key={c.id} value={c.id}>{c.displayName} ({c.publicId})</option>)}
              </select>
            </Field>
          )}
          <Field label="Items (one per line — paste a list to create several)" htmlFor="req-items">
            <textarea id="req-items" className="textarea" placeholder={'Bank statement - Dec 2026\nCredit card statement - Dec 2026'} value={cItemsText} onChange={(e) => setCItemsText(e.target.value)} />
          </Field>
          <Field label="Instructions" htmlFor="req-inst" optional>
            <input id="req-inst" className="input" placeholder="PDF format preferred." value={cInstructions} onChange={(e) => setCInstructions(e.target.value)} />
          </Field>
          <div className="grid-2">
            <Field label="Due date" htmlFor="req-due">
              <input id="req-due" type="date" className="input" value={cDueOn} onChange={(e) => setCDueOn(e.target.value)} />
            </Field>
            <Field label="Required" htmlFor="req-req">
              <label className="row-8" style={{ height: 36 }}>
                <input id="req-req" type="checkbox" checked={cRequired} onChange={(e) => setCRequired(e.target.checked)} />
                Blocks task/project completion
              </label>
            </Field>
          </div>
        </div>
      </Modal>

      <Modal
        open={Boolean(reasonModal)}
        title={reasonModal ? `${REQUEST_STATUS_LABELS[reasonModal.status]} — reason required` : ''}
        width={440}
        onClose={() => setReasonModal(null)}
        footer={
          <>
            <Button variant="outline" onClick={() => setReasonModal(null)}>Cancel</Button>
            <Button
              variant="primary"
              onClick={() => reasonModal && void updateStatus(reasonModal.item, reasonModal.status, reasonText)}
            >
              Save status
            </Button>
          </>
        }
      >
        <Field label="Reason" htmlFor="rr-text">
          <textarea id="rr-text" className="textarea" value={reasonText} onChange={(e) => setReasonText(e.target.value)} placeholder="Explain why this item is rejected, waived, or not applicable…" />
        </Field>
      </Modal>
    </div>
  );
}

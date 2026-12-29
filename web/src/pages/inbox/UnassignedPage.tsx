import { formatDateTime, type ClientListItem, type PaginatedResponse } from '@muse/shared';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Modal, useToast } from '@/components/ui/Overlays';
import { AlertBanner, Button, EmptyState, Field, TableSkeleton } from '@/components/ui/Primitives';
import { ApiClientError, apiFetch } from '@/lib/api';
import { NoAccessPage } from '../ErrorPages';

interface UnassignedItem {
  id: string;
  threadId: string;
  channel: 'email' | 'sms';
  senderAddress: string;
  subject: string;
  body: string;
  sentAt: string;
}

export function UnassignedPage() {
  const toast = useToast();
  const toastRef = useRef(toast);
  toastRef.current = toast;
  const [items, setItems] = useState<UnassignedItem[] | null>(null);
  const [denied, setDenied] = useState(false);
  const [clients, setClients] = useState<ClientListItem[]>([]);

  const [assigning, setAssigning] = useState<UnassignedItem | null>(null);
  const [targetClientId, setTargetClientId] = useState('');
  const [alwaysFile, setAlwaysFile] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await apiFetch<{ items: UnassignedItem[] }>('/api/unassigned');
      setItems(res.items);
      setDenied(false);
    } catch (err) {
      if (err instanceof ApiClientError && err.status === 403) {
        setDenied(true);
      } else {
        toastRef.current.showError("Unassigned messages couldn't load.");
        setItems([]);
      }
    }
  }, []);

  useEffect(() => {
    void load();
    void apiFetch<PaginatedResponse<ClientListItem>>('/api/clients?pageSize=100')
      .then((r) => {
        setClients(r.items);
        if (r.items[0]) setTargetClientId(r.items[0].id);
      })
      .catch(() => {});
  }, [load]);

  if (denied) return <NoAccessPage />;

  const handleAssign = async () => {
    if (!assigning || !targetClientId) return;
    try {
      await apiFetch(`/api/unassigned/${assigning.id}/assign`, {
        method: 'POST',
        body: JSON.stringify({ clientId: targetClientId, alwaysFileFromAddress: alwaysFile }),
      });
      toast.showSuccess(alwaysFile ? 'Assigned and sender rule saved.' : 'Assigned to client.');
      setAssigning(null);
      setAlwaysFile(false);
      void load();
    } catch (err) {
      toast.showError(err instanceof ApiClientError ? err.message : 'Could not assign message.');
    }
  };

  const dismiss = async (id: string, mode: 'not_client_related' | 'delete') => {
    try {
      await apiFetch(`/api/unassigned/${id}/dismiss`, {
        method: 'POST',
        body: JSON.stringify({ mode }),
      });
      toast.showSuccess(mode === 'delete' ? 'Moved to Deleted Items.' : 'Marked not client related.');
      void load();
    } catch (err) {
      toast.showError(err instanceof ApiClientError ? err.message : 'Action failed.');
    }
  };

  return (
    <div className="stack-24">
      <div>
        <h2 className="t-page">Unassigned</h2>
        <p className="t-body t-muted">
          Messages whose sender did not uniquely match a single client. Visible only to the Administrator and granted teammates.
        </p>
      </div>

      <AlertBanner tone="blue">
        Incoming messages never guess a client. Assign below or create a sender rule for future messages.
      </AlertBanner>

      {!items ? (
        <TableSkeleton rows={3} columns={4} />
      ) : items.length === 0 ? (
        <EmptyState title="No unassigned messages." description="All incoming messages are matched to clients." />
      ) : (
        <div className="stack-12">
          {items.map((m) => (
            <div key={m.id} className="card stack-8">
              <div className="row-between">
                <div>
                  <span className="t-label">{m.subject}</span>
                  <div className="t-help">{m.senderAddress} · {m.channel.toUpperCase()} · {formatDateTime(m.sentAt)}</div>
                </div>
                <div className="row-8">
                  <Button variant="primary" onClick={() => setAssigning(m)}>Assign client</Button>
                  <Button variant="outline" onClick={() => void dismiss(m.id, 'not_client_related')}>Not client related</Button>
                  <Button variant="quiet" onClick={() => void dismiss(m.id, 'delete')}>Delete</Button>
                </div>
              </div>
              <p className="t-body">{m.body}</p>
            </div>
          ))}
        </div>
      )}

      <Modal
        open={Boolean(assigning)}
        title="Assign to client"
        width={560}
        onClose={() => setAssigning(null)}
        footer={
          <>
            <Button variant="outline" onClick={() => setAssigning(null)}>Cancel</Button>
            <Button variant="primary" onClick={() => void handleAssign()}>Assign</Button>
          </>
        }
      >
        <div className="stack-16">
          <Field label="Client" htmlFor="ua-cli">
            <select id="ua-cli" className="select" value={targetClientId} onChange={(e) => setTargetClientId(e.target.value)}>
              {clients.map((c) => <option key={c.id} value={c.id}>{c.displayName} ({c.publicId})</option>)}
            </select>
          </Field>
          <label className="row-8">
            <input type="checkbox" checked={alwaysFile} onChange={(e) => setAlwaysFile(e.target.checked)} />
            <span>Always file messages from <strong>{assigning?.senderAddress}</strong> here</span>
          </label>
        </div>
      </Modal>
    </div>
  );
}

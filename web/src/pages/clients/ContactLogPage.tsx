import {
  formatDateTime,
  type ClientListItem,
  type ContactLogEntry,
  type ContactLogKind,
  type PaginatedResponse,
} from '@muse/shared';
import { Plus } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Modal, useToast } from '@/components/ui/Overlays';
import {
  Button,
  EmptyState,
  Field,
  StatusBadge,
  TableSkeleton,
} from '@/components/ui/Primitives';
import { ApiClientError, apiFetch } from '@/lib/api';

export function ContactLogPage() {
  const toast = useToast();
  const [data, setData] = useState<PaginatedResponse<ContactLogEntry> | null>(null);
  const [kindFilter, setKindFilter] = useState('');
  const [q, setQ] = useState('');
  const [clients, setClients] = useState<ClientListItem[]>([]);

  const [createOpen, setCreateOpen] = useState(false);
  const [clientId, setClientId] = useState('');
  const [kind, setKind] = useState<ContactLogKind>('call');
  const [happenedAt, setHappenedAt] = useState(() => new Date().toISOString().slice(0, 16));
  const [summary, setSummary] = useState('');

  const [editTarget, setEditTarget] = useState<ContactLogEntry | null>(null);
  const [editSummary, setEditSummary] = useState('');

  const load = useCallback(async () => {
    const params = new URLSearchParams();
    if (kindFilter) params.set('kind', kindFilter);
    if (q.trim()) params.set('q', q.trim());
    const res = await apiFetch<PaginatedResponse<ContactLogEntry>>(`/api/contact-log?${params}`);
    setData(res);
  }, [kindFilter, q]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    void apiFetch<PaginatedResponse<ClientListItem>>('/api/clients?pageSize=100')
      .then((r) => {
        setClients(r.items);
        if (r.items[0]) setClientId(r.items[0].id);
      })
      .catch(() => {});
  }, []);

  const handleCreate = async () => {
    try {
      await apiFetch('/api/contact-log', {
        method: 'POST',
        body: JSON.stringify({
          clientId,
          kind,
          happenedAt: new Date(happenedAt).toISOString(),
          summary,
        }),
      });
      setCreateOpen(false);
      setSummary('');
      toast.showSuccess('Contact logged.');
      void load();
    } catch (err) {
      toast.showError(err instanceof ApiClientError ? err.message : 'Could not log contact.');
    }
  };

  const handleEdit = async () => {
    if (!editTarget) return;
    try {
      await apiFetch(`/api/contact-log/${editTarget.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ summary: editSummary }),
      });
      setEditTarget(null);
      toast.showSuccess('Contact entry updated (earlier text preserved in history).');
      void load();
    } catch (err) {
      toast.showError(err instanceof ApiClientError ? err.message : 'Could not update entry.');
    }
  };

  return (
    <div className="stack-24">
      <div className="page-header" style={{ marginBottom: 0 }}>
        <div>
          <h2 className="t-page">Contact Log</h2>
          <p className="t-body t-muted">
            Calls, meetings, texts, and notes across your accessible clients. Dates cannot be in the future.
          </p>
        </div>
        <Button variant="primary" disabled={clients.length === 0} disabledReason="No accessible clients to log against." onClick={() => setCreateOpen(true)}>
          <Plus size={16} strokeWidth={1.75} aria-hidden="true" />
          Log contact
        </Button>
      </div>

      <div className="row-8">
        <input
          className="input"
          style={{ maxWidth: 320 }}
          placeholder="Search client or summary…"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        <select className="select" style={{ width: 160 }} value={kindFilter} onChange={(e) => setKindFilter(e.target.value)}>
          <option value="">All types</option>
          <option value="call">Calls</option>
          <option value="meeting">Meetings</option>
          <option value="text">Texts</option>
          <option value="note">Notes</option>
        </select>
      </div>

      {!data ? (
        <TableSkeleton rows={5} columns={5} />
      ) : data.items.length === 0 ? (
        <EmptyState
          title="No contact entries yet."
          description="Log a call, meeting, or note to build the client's timeline."
        />
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th className="sticky-col">When (ET)</th>
                <th>Client</th>
                <th>Type</th>
                <th style={{ minWidth: 260 }}>Summary</th>
                <th>Logged by</th>
                <th>Action</th>
              </tr>
            </thead>
            <tbody>
              {data.items.map((e) => (
                <tr key={e.id}>
                  <td className="sticky-col t-help tabular" style={{ whiteSpace: 'nowrap' }}>{formatDateTime(e.happenedAt)}</td>
                  <td>
                    <Link to={`/clients/${e.clientId}`} className="t-label">{e.clientName}</Link>
                  </td>
                  <td><StatusBadge tone="gray" label={e.kind} showIcon={false} /></td>
                  <td>
                    <div className="t-body">{e.summary}</div>
                    {e.history.length > 0 && <div className="t-help">Edited {e.history.length}× (earlier text kept)</div>}
                  </td>
                  <td className="t-muted">{e.createdByName ?? 'Staff'}</td>
                  <td>
                    <Button variant="quiet" onClick={() => { setEditTarget(e); setEditSummary(e.summary); }}>
                      Edit
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <Modal
        open={createOpen}
        title="Log contact"
        width={560}
        onClose={() => setCreateOpen(false)}
        footer={
          <>
            <Button variant="outline" onClick={() => setCreateOpen(false)}>Cancel</Button>
            <Button variant="primary" onClick={() => void handleCreate()}>Save contact</Button>
          </>
        }
      >
        <div className="stack-16">
          <Field label="Client" htmlFor="cl-client">
            <select id="cl-client" className="select" value={clientId} onChange={(e) => setClientId(e.target.value)}>
              {clients.map((c) => <option key={c.id} value={c.id}>{c.displayName} ({c.publicId})</option>)}
            </select>
          </Field>
          <div className="grid-2">
            <Field label="Type" htmlFor="cl-kind">
              <select id="cl-kind" className="select" value={kind} onChange={(e) => setKind(e.target.value as ContactLogKind)}>
                <option value="call">Call</option>
                <option value="meeting">Meeting</option>
                <option value="text">Text</option>
                <option value="note">Note</option>
              </select>
            </Field>
            <Field label="When" htmlFor="cl-when">
              <input id="cl-when" type="datetime-local" className="input" value={happenedAt} onChange={(e) => setHappenedAt(e.target.value)} />
            </Field>
          </div>
          <Field label="Summary" htmlFor="cl-summary">
            <textarea id="cl-summary" className="textarea" value={summary} onChange={(e) => setSummary(e.target.value)} />
          </Field>
        </div>
      </Modal>

      <Modal
        open={Boolean(editTarget)}
        title="Edit contact summary"
        width={560}
        onClose={() => setEditTarget(null)}
        footer={
          <>
            <Button variant="outline" onClick={() => setEditTarget(null)}>Cancel</Button>
            <Button variant="primary" onClick={() => void handleEdit()}>Save correction</Button>
          </>
        }
      >
        <div className="stack-12">
          <p className="t-help">Earlier text is kept in history for auditability.</p>
          <Field label="Summary" htmlFor="edit-cl-sum">
            <textarea id="edit-cl-sum" className="textarea" value={editSummary} onChange={(e) => setEditSummary(e.target.value)} />
          </Field>
        </div>
      </Modal>
    </div>
  );
}

import {
  CLIENT_STATUS_LABELS,
  CLIENT_STATUS_TONES,
  type ClientGroup,
  type ClientListItem,
  type PaginatedResponse,
} from '@muse/shared';
import { Plus, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Drawer, Modal, useToast } from '@/components/ui/Overlays';
import {
  Button,
  EmptyState,
  Field,
  StatusBadge,
  TableSkeleton,
} from '@/components/ui/Primitives';
import { ApiClientError, apiFetch } from '@/lib/api';
import { useAuth } from '@/lib/auth';

export function GroupsPage() {
  const { session } = useAuth();
  const toast = useToast();
  const canEdit = ['administrator', 'partner', 'lead'].includes(session?.user.role ?? '');

  const [groups, setGroups] = useState<ClientGroup[] | null>(null);
  const [selected, setSelected] = useState<ClientGroup | null>(null);
  const [allClients, setAllClients] = useState<ClientListItem[]>([]);
  const [addClientId, setAddClientId] = useState('');

  const [createOpen, setCreateOpen] = useState(false);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');

  const load = useCallback(async () => {
    try {
      const res = await apiFetch<{ items: ClientGroup[] }>('/api/groups');
      setGroups(res.items);
    } catch {
      toast.showError("Groups couldn't load.");
    }
  }, [toast]);

  useEffect(() => {
    void load();
    void apiFetch<PaginatedResponse<ClientListItem>>('/api/clients?pageSize=100')
      .then((r) => setAllClients(r.items))
      .catch(() => {});
  }, [load]);

  const openGroup = async (id: string) => {
    const g = await apiFetch<ClientGroup>(`/api/groups/${id}`);
    setSelected(g);
    setAddClientId(allClients[0]?.id ?? '');
  };

  const handleCreate = async () => {
    try {
      await apiFetch('/api/groups', {
        method: 'POST',
        body: JSON.stringify({ name, description }),
      });
      setCreateOpen(false);
      setName('');
      setDescription('');
      toast.showSuccess('Group created.');
      void load();
    } catch (err) {
      toast.showError(err instanceof ApiClientError ? err.message : 'Could not create group.');
    }
  };

  const addMember = async () => {
    if (!selected || !addClientId) return;
    await apiFetch(`/api/groups/${selected.id}/members`, {
      method: 'POST',
      body: JSON.stringify({ clientId: addClientId }),
    });
    toast.showSuccess('Member added.');
    await openGroup(selected.id);
    void load();
  };

  const removeMember = async (clientId: string) => {
    if (!selected) return;
    await apiFetch(`/api/groups/${selected.id}/members/${clientId}`, { method: 'DELETE' });
    toast.showSuccess('Member removed.');
    await openGroup(selected.id);
    void load();
  };

  return (
    <div className="stack-24">
      <div className="page-header" style={{ marginBottom: 0 }}>
        <div>
          <h2 className="t-page">Groups</h2>
          <p className="t-body t-muted">
            Organize clients into reusable groups. Member counts include only clients within your access.
          </p>
        </div>
        {canEdit && (
          <Button variant="primary" onClick={() => setCreateOpen(true)}>
            <Plus size={16} strokeWidth={1.75} aria-hidden="true" />
            New group
          </Button>
        )}
      </div>

      {!groups ? (
        <TableSkeleton rows={4} columns={3} />
      ) : groups.length === 0 ? (
        <EmptyState
          title="No groups yet."
          description="Create a group to organize related clients or industries."
          action={canEdit ? <Button variant="primary" onClick={() => setCreateOpen(true)}>New group</Button> : undefined}
        />
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th className="sticky-col">Group</th>
                <th>Description</th>
                <th className="num">Visible members</th>
              </tr>
            </thead>
            <tbody>
              {groups.map((g) => (
                <tr key={g.id} className="clickable" onClick={() => void openGroup(g.id)}>
                  <td className="sticky-col t-label">{g.name}</td>
                  <td className="t-muted">{g.description ?? '—'}</td>
                  <td className="num">{g.memberCount}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <Drawer
        open={Boolean(selected)}
        title={selected?.name ?? 'Group'}
        width={480}
        onClose={() => setSelected(null)}
      >
        {selected && (
          <div className="stack-16">
            {selected.description && <p className="t-body t-muted">{selected.description}</p>}
            {canEdit && allClients.length > 0 && (
              <div className="row-8" style={{ flexWrap: 'nowrap' }}>
                <select className="select" value={addClientId} onChange={(e) => setAddClientId(e.target.value)} aria-label="Choose client to add">
                  {allClients.map((c) => (
                    <option key={c.id} value={c.id}>{c.displayName} ({c.publicId})</option>
                  ))}
                </select>
                <Button variant="outline" onClick={() => void addMember()}>Add</Button>
              </div>
            )}
            <div className="stack-8">
              {(selected.members ?? []).length === 0 ? (
                <p className="t-help">No visible clients in this group.</p>
              ) : (
                (selected.members ?? []).map((m) => (
                  <div key={m.id} className="row-between" style={{ paddingBottom: 8, borderBottom: '1px solid var(--divider)' }}>
                    <div className="stack-4">
                      <Link to={`/clients/${m.id}`} className="t-label">{m.displayName}</Link>
                      <span className="t-help tabular">{m.publicId} · Lead: {m.leadName}</span>
                    </div>
                    <div className="row-8">
                      <StatusBadge tone={CLIENT_STATUS_TONES[m.status]} label={CLIENT_STATUS_LABELS[m.status]} />
                      {canEdit && (
                        <button type="button" className="icon-btn" aria-label={`Remove ${m.displayName}`} onClick={() => void removeMember(m.id)}>
                          <Trash2 size={14} strokeWidth={1.75} />
                        </button>
                      )}
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        )}
      </Drawer>

      <Modal
        open={createOpen}
        title="New group"
        width={440}
        onClose={() => setCreateOpen(false)}
        footer={
          <>
            <Button variant="outline" onClick={() => setCreateOpen(false)}>Cancel</Button>
            <Button variant="primary" onClick={() => void handleCreate()}>Create group</Button>
          </>
        }
      >
        <div className="stack-16">
          <Field label="Group name" htmlFor="grp-name">
            <input id="grp-name" className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="NJ Retail & Food" />
          </Field>
          <Field label="Description" htmlFor="grp-desc" optional>
            <textarea id="grp-desc" className="textarea" value={description} onChange={(e) => setDescription(e.target.value)} />
          </Field>
        </div>
      </Modal>
    </div>
  );
}

import { ROLE_LABELS, ROLES, type Role, type TeamMemberDTO } from '@muse/shared';
import { Plus, UserX } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Modal, useToast } from '@/components/ui/Overlays';
import { Button, StatusBadge, TableSkeleton } from '@/components/ui/Primitives';
import { ApiClientError, apiFetch } from '@/lib/api';
import { useAuth } from '@/lib/auth';

export function TeamPage() {
  const { session } = useAuth();
  const toast = useToast();
  const toastRef = useRef(toast);
  toastRef.current = toast;

  const isAdmin = session?.user.role === 'administrator';

  const [view, setView] = useState<'list' | 'tree'>('list');
  const [members, setMembers] = useState<TeamMemberDTO[] | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<Role>('associate');
  const [managerId, setManagerId] = useState('');
  const [limit, setLimit] = useState('25');

  const load = useCallback(async () => {
    try {
      const res = await apiFetch<{ items: TeamMemberDTO[] }>('/api/firm/team');
      setMembers(res.items);
      if (!managerId && res.items[0]) setManagerId(res.items[0].id);
    } catch {
      setMembers([]);
      toastRef.current.showError("Team couldn't load. Try again.");
    }
  }, [managerId]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleAdd = async () => {
    try {
      await apiFetch('/api/firm/team', {
        method: 'POST',
        body: JSON.stringify({
          name: name.trim(),
          email: email.trim(),
          role,
          managerId: role === 'administrator' ? null : managerId,
          openTaskLimit: Number(limit) || 25,
        }),
      });
      setAddOpen(false);
      setName('');
      setEmail('');
      toastRef.current.showSuccess('Person added to firm.');
      void load();
    } catch (err) {
      toastRef.current.showError(err instanceof ApiClientError ? err.message : 'Could not add person.');
    }
  };

  const handleDeactivate = async (m: TeamMemberDTO) => {
    try {
      await apiFetch(`/api/firm/team/${m.id}/deactivate`, { method: 'POST' });
      toastRef.current.showSuccess(`${m.name} deactivated.`);
      void load();
    } catch (err) {
      toastRef.current.showError(err instanceof ApiClientError ? err.message : 'Could not deactivate person.');
    }
  };

  const list = members ?? [];
  const partners = list.filter((m) => m.role === 'partner' && m.active);

  return (
    <div className="stack-24">
      <div className="row-between">
        <div>
          <h2 className="t-page">Team</h2>
          <p className="t-body t-muted">Firm hierarchy, roles, and open-task limits.</p>
        </div>
        <div className="row-8">
          <Button variant={view === 'list' ? 'primary' : 'outline'} onClick={() => setView('list')}>List</Button>
          <Button variant={view === 'tree' ? 'primary' : 'outline'} onClick={() => setView('tree')}>Firm tree</Button>
          {isAdmin && (
            <Button variant="primary" onClick={() => setAddOpen(true)}>
              <Plus size={16} strokeWidth={1.75} aria-hidden="true" />
              Add person
            </Button>
          )}
        </div>
      </div>

      {!members ? (
        <TableSkeleton rows={6} columns={5} />
      ) : view === 'list' ? (
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>Name</th>
                <th>Role</th>
                <th>Reports to</th>
                {isAdmin && <th style={{ textAlign: 'right' }}>Open / Limit</th>}
                <th>Status</th>
                {isAdmin && <th />}
              </tr>
            </thead>
            <tbody>
              {list.map((m) => (
                <tr key={m.id}>
                  <td>
                    <div className="t-label">{m.name}</div>
                    <div className="t-help">{m.email}</div>
                  </td>
                  <td>{ROLE_LABELS[m.role]}</td>
                  <td className="t-help">{m.managerName ?? '—'}</td>
                  {isAdmin && (
                    <td style={{ textAlign: 'right' }} className="tabular">{m.openWorkCount} / {m.openTaskLimit}</td>
                  )}
                  <td><StatusBadge tone={m.active ? 'green' : 'gray'} label={m.active ? 'Active' : 'Inactive'} /></td>
                  {isAdmin && (
                    <td>
                      {m.active && m.id !== session?.user.id && (
                        <Button variant="outline" onClick={() => void handleDeactivate(m)}>
                          <UserX size={14} aria-hidden="true" />
                          Deactivate
                        </Button>
                      )}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="stack-16">
          {partners.map((partner) => {
            const leads = list.filter((l) => l.role === 'lead' && l.managerId === partner.id);
            return (
              <div key={partner.id} className="card stack-12">
                <div className="row-8">
                  <strong>{partner.name}</strong>
                  <StatusBadge tone="blue" label="Partner" />
                </div>
                {leads.map((lead) => {
                  const associates = list.filter((a) => a.role === 'associate' && a.managerId === lead.id);
                  return (
                    <div key={lead.id} className="stack-8" style={{ paddingLeft: 20, borderLeft: '2px solid var(--divider)' }}>
                      <div className="row-8">
                        <span className="t-label">{lead.name}</span>
                        <StatusBadge tone="purple" label="Team Lead" />
                      </div>
                      <div className="row-8" style={{ flexWrap: 'wrap', paddingLeft: 16 }}>
                        {associates.map((a) => (
                          <StatusBadge key={a.id} tone="gray" label={`${a.name} (Associate)`} />
                        ))}
                      </div>
                    </div>
                  );
                })}
              </div>
            );
          })}
        </div>
      )}

      <Modal
        open={addOpen}
        title="Add person"
        width={440}
        onClose={() => setAddOpen(false)}
        footer={
          <div className="row-8" style={{ justifyContent: 'flex-end' }}>
            <Button variant="outline" onClick={() => setAddOpen(false)}>Cancel</Button>
            <Button variant="primary" disabled={name.trim().length < 2 || !email.includes('@')} onClick={() => void handleAdd()}>Add person</Button>
          </div>
        }
      >
        <div className="stack-12">
          <div className="field">
            <label className="field-label" htmlFor="tm-name">Full name</label>
            <input id="tm-name" className="input" value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <div className="field">
            <label className="field-label" htmlFor="tm-email">Work email</label>
            <input id="tm-email" type="email" className="input" value={email} onChange={(e) => setEmail(e.target.value)} />
          </div>
          <div className="row-12">
            <div className="field" style={{ flex: 1 }}>
              <label className="field-label" htmlFor="tm-role">Role</label>
              <select id="tm-role" className="select" value={role} onChange={(e) => setRole(e.target.value as Role)}>
                {ROLES.map((r) => <option key={r} value={r}>{ROLE_LABELS[r]}</option>)}
              </select>
            </div>
            <div className="field" style={{ flex: 1 }}>
              <label className="field-label" htmlFor="tm-limit">Open task limit</label>
              <input id="tm-limit" type="number" min="1" max="200" className="input" value={limit} onChange={(e) => setLimit(e.target.value)} />
            </div>
          </div>
          {role !== 'administrator' && (
            <div className="field">
              <label className="field-label" htmlFor="tm-mgr">Reports to</label>
              <select id="tm-mgr" className="select" value={managerId} onChange={(e) => setManagerId(e.target.value)}>
                {list.filter((m) => m.active).map((m) => <option key={m.id} value={m.id}>{m.name} ({ROLE_LABELS[m.role]})</option>)}
              </select>
            </div>
          )}
        </div>
      </Modal>
    </div>
  );
}

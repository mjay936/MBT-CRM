import { type ClientLoginSummary } from '@muse/shared';
import { Copy, Eye, EyeOff, Plus } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Modal, useToast } from '@/components/ui/Overlays';
import { AlertBanner, Button, EmptyState, Field, TableSkeleton } from '@/components/ui/Primitives';
import { ApiClientError, apiFetch } from '@/lib/api';
import { useAuth } from '@/lib/auth';

export function ClientLoginsTab({ clientId }: { clientId: string }) {
  const { session } = useAuth();
  const toast = useToast();
  const [items, setItems] = useState<ClientLoginSummary[] | null>(null);
  const [revealed, setRevealed] = useState<Record<string, string>>({});

  const [addOpen, setAddOpen] = useState(false);
  const [name, setName] = useState('');
  const [category, setCategory] = useState('State tax');
  const [url, setUrl] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [hint, setHint] = useState('');

  const canAdd = ['administrator', 'partner', 'lead'].includes(session?.user.role ?? '');

  const load = useCallback(async () => {
    try {
      const res = await apiFetch<{ items: ClientLoginSummary[] }>(`/api/clients/${clientId}/logins`);
      setItems(res.items);
    } catch {
      setItems([]);
    }
  }, [clientId]);

  useEffect(() => {
    void load();
  }, [load]);

  const revealOne = async (loginId: string, copyOnly = false) => {
    try {
      const res = await apiFetch<{ password: string; hideAfterSeconds: number }>(`/api/logins/${loginId}/reveal`, {
        method: 'POST',
      });
      if (copyOnly) {
        await navigator.clipboard?.writeText(res.password);
        toast.showSuccess('Password copied (logged to Audit log).');
      } else {
        setRevealed((p) => ({ ...p, [loginId]: res.password }));
        toast.showSuccess('Revealed for 30 seconds (logged to Audit log).');
        window.setTimeout(() => {
          setRevealed((p) => {
            const next = { ...p };
            delete next[loginId];
            return next;
          });
        }, res.hideAfterSeconds * 1000);
      }
    } catch (err) {
      toast.showError(err instanceof ApiClientError ? err.message : 'Access denied.');
    }
  };

  const handleAdd = async () => {
    if (!name.trim() || !username.trim() || !password) {
      toast.showError('Enter name, username, and password.');
      return;
    }
    try {
      await apiFetch(`/api/clients/${clientId}/logins`, {
        method: 'POST',
        body: JSON.stringify({
          name: name.trim(),
          category,
          url: url.trim() || undefined,
          username: username.trim(),
          password,
          accountHint: hint.trim() || undefined,
        }),
      });
      setAddOpen(false);
      setName(''); setUrl(''); setUsername(''); setPassword(''); setHint('');
      toast.showSuccess('Login saved (encrypted demo vault).');
      void load();
    } catch (err) {
      toast.showError(err instanceof ApiClientError ? err.message : 'Could not save login.');
    }
  };

  return (
    <div className="stack-16">
      <div className="row-between">
        <h3 className="t-card">Client logins</h3>
        {canAdd && (
          <Button variant="primary" onClick={() => setAddOpen(true)}>
            <Plus size={16} strokeWidth={1.75} aria-hidden="true" />
            Add login
          </Button>
        )}
      </div>

      <AlertBanner tone="amber">
        Demo only. Use made-up logins. Passwords never appear in lists, search, or exports; every reveal is logged.
      </AlertBanner>

      {!items ? (
        <TableSkeleton rows={3} columns={4} />
      ) : items.length === 0 ? (
        <EmptyState title="No saved logins." description="Store fictional portal logins for banks, payroll, or state tax sites." />
      ) : (
        <div className="card card-flush">
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Category</th>
                  <th>Username</th>
                  <th>Password</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {items.map((l) => (
                  <tr key={l.id}>
                    <td>
                      <div className="t-label">{l.name}</div>
                      {l.accountHint && <div className="t-help tabular">Hint: ••••{l.accountHint}</div>}
                    </td>
                    <td>{l.category}</td>
                    <td>{l.username}</td>
                    <td className="tabular">{revealed[l.id] ?? '••••••••••••'}</td>
                    <td>
                      <div className="row-8">
                        <Button
                          variant="outline"
                          style={{ height: 30, padding: '0 10px', fontSize: 13 }}
                          onClick={() => {
                            if (revealed[l.id]) {
                              setRevealed((p) => { const n = { ...p }; delete n[l.id]; return n; });
                            } else {
                              void revealOne(l.id, false);
                            }
                          }}
                        >
                          {revealed[l.id] ? <EyeOff size={14} /> : <Eye size={14} />}
                          {revealed[l.id] ? 'Hide' : 'Show'}
                        </Button>
                        <Button
                          variant="quiet"
                          style={{ height: 30, padding: '0 10px', fontSize: 13 }}
                          onClick={() => void revealOne(l.id, true)}
                        >
                          <Copy size={14} />
                          Copy
                        </Button>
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
        open={addOpen}
        title="Add demo login"
        width={560}
        onClose={() => setAddOpen(false)}
        footer={
          <>
            <Button variant="outline" onClick={() => setAddOpen(false)}>Cancel</Button>
            <Button variant="primary" onClick={() => void handleAdd()}>Save login</Button>
          </>
        }
      >
        <div className="stack-16">
          <div className="grid-2">
            <Field label="Name" htmlFor="cl-name"><input id="cl-name" className="input" value={name} onChange={(e) => setName(e.target.value)} /></Field>
            <Field label="Category" htmlFor="cl-cat"><input id="cl-cat" className="input" value={category} onChange={(e) => setCategory(e.target.value)} /></Field>
          </div>
          <Field label="Username" htmlFor="cl-user"><input id="cl-user" className="input" value={username} onChange={(e) => setUsername(e.target.value)} /></Field>
          <Field label="Password (made-up demo only)" htmlFor="cl-pw"><input id="cl-pw" type="password" className="input" value={password} onChange={(e) => setPassword(e.target.value)} /></Field>
          <Field label="Account hint (last 4 only)" htmlFor="cl-hint" optional><input id="cl-hint" maxLength={4} className="input" value={hint} onChange={(e) => setHint(e.target.value)} /></Field>
        </div>
      </Modal>
    </div>
  );
}

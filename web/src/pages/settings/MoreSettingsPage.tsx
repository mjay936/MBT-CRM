import { useCallback, useEffect, useRef, useState } from 'react';
import { useToast } from '@/components/ui/Overlays';
import { AlertBanner, Button, StatusBadge, TableSkeleton } from '@/components/ui/Primitives';
import { apiFetch } from '@/lib/api';

export function NotificationsSettingsPage() {
  const toast = useToast();
  const toastRef = useRef(toast);
  toastRef.current = toast;

  const [choices, setChoices] = useState<Record<string, boolean> | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await apiFetch<{ choices: Record<string, boolean> }>('/api/settings/section/notifications');
      setChoices(res.choices);
    } catch {
      setChoices({ clientItemReceived: true, dueTomorrowOrOverdue: true, chatAndMentions: true });
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleSave = async () => {
    if (!choices) return;
    await apiFetch('/api/settings/section/notifications', { method: 'PATCH', body: JSON.stringify(choices) });
    toastRef.current.showSuccess('Notification preferences saved.');
  };

  return (
    <div className="stack-24" style={{ maxWidth: 720 }}>
      <div>
        <h2 className="t-page">My notifications</h2>
        <p className="t-body t-muted">Choose which optional alerts you receive. Required assignments, reviews, and approvals cannot be muted.</p>
      </div>
      {!choices ? (
        <TableSkeleton rows={3} columns={2} />
      ) : (
        <div className="card stack-16">
          {[
            { key: 'clientItemReceived', label: 'Client item received' },
            { key: 'dueTomorrowOrOverdue', label: 'Due tomorrow or overdue (daily digest)' },
            { key: 'chatAndMentions', label: 'Project chat messages & @mentions' },
          ].map((opt) => (
            <label key={opt.key} className="row-between" style={{ cursor: 'pointer' }}>
              <span className="t-label">{opt.label}</span>
              <input
                type="checkbox"
                checked={Boolean(choices[opt.key])}
                onChange={(e) => setChoices((prev) => ({ ...(prev ?? {}), [opt.key]: e.target.checked }))}
                style={{ width: 18, height: 18, accentColor: 'var(--brand)' }}
              />
            </label>
          ))}
          <div>
            <Button variant="primary" onClick={() => void handleSave()}>Save</Button>
          </div>
        </div>
      )}
    </div>
  );
}

export function ConnectionsSettingsPage() {
  const [adapters, setAdapters] = useState<Array<{ key: string; name: string; state: string; detail: string }> | null>(null);

  useEffect(() => {
    void apiFetch<{ items: Array<{ key: string; name: string; state: string; detail: string }> }>('/api/adapters/status')
      .then((r) => setAdapters(r.items))
      .catch(() => setAdapters([]));
  }, []);

  return (
    <div className="stack-24" style={{ maxWidth: 720 }}>
      <div>
        <h2 className="t-page">Connections</h2>
        <p className="t-body t-muted">External providers remain simulated or not connected until production integration is approved.</p>
      </div>
      <AlertBanner tone="amber">
        No Connect buttons are shown until real providers are configured. Zero outbound emails, texts, or payments are sent.
      </AlertBanner>
      {!adapters ? (
        <TableSkeleton rows={6} columns={3} />
      ) : (
        <div className="table-wrap">
          <table className="data-table">
            <thead><tr><th>Integration</th><th>Status</th><th>Behavior</th></tr></thead>
            <tbody>
              {adapters.map((a) => (
                <tr key={a.key}>
                  <td className="t-label">{a.name}</td>
                  <td><StatusBadge tone={a.state === 'Simulated' ? 'amber' : 'gray'} label={a.state} /></td>
                  <td className="t-help">{a.detail}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

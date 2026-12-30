import { formatDate, formatDateTime, type WaitingOnClientRow } from '@muse/shared';
import { Bell, Phone } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useToast } from '@/components/ui/Overlays';
import { Button, EmptyState, TableSkeleton } from '@/components/ui/Primitives';
import { apiFetch } from '@/lib/api';

export function WaitingOnClientsPage() {
  const navigate = useNavigate();
  const toast = useToast();
  const toastRef = useRef(toast);
  toastRef.current = toast;

  const [items, setItems] = useState<WaitingOnClientRow[] | null>(null);
  const [updatedAt, setUpdatedAt] = useState('');

  const load = useCallback(async () => {
    try {
      const res = await apiFetch<{ updatedAt: string; items: WaitingOnClientRow[] }>('/api/reports/waiting');
      setItems(res.items);
      setUpdatedAt(res.updatedAt);
    } catch {
      setItems([]);
      toastRef.current.showError("Waiting on Clients couldn't load. Try again.");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleReminder = async () => {
    try {
      await apiFetch('/api/requests/run-reminders', { method: 'POST' });
      toastRef.current.showSuccess('Simulated reminders logged (nothing sent externally).');
      void load();
    } catch {
      toastRef.current.showError('Could not run simulated reminders.');
    }
  };

  return (
    <div className="stack-24">
      <div>
        <h2 className="t-page">Waiting on Clients</h2>
        <p className="t-body t-muted">
          Outstanding client items sorted by nearest deadline.
          {updatedAt && <span> Updated {formatDateTime(updatedAt)}</span>}
        </p>
      </div>

      {!items ? (
        <TableSkeleton rows={4} columns={6} />
      ) : items.length === 0 ? (
        <EmptyState title="Not waiting on any clients." description="All requested documents have been accepted, waived, or marked not applicable." />
      ) : (
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>Client</th>
                <th style={{ textAlign: 'right' }}>Missing items</th>
                <th style={{ textAlign: 'right' }}>Projects held up</th>
                <th>Nearest due</th>
                <th>Last reminder</th>
                <th>Lead / Assignee</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {items.map((r) => (
                <tr key={r.clientId}>
                  <td>
                    <Link to={`/clients/${r.clientId}`} className="t-label">{r.clientName}</Link>
                    <div className="t-help">{r.items.map((i) => i.itemName).join(', ')}</div>
                  </td>
                  <td style={{ textAlign: 'right' }} className="tabular"><strong>{r.missingItems}</strong></td>
                  <td style={{ textAlign: 'right' }} className="tabular">{r.projectsHeldUp}</td>
                  <td className="tabular">{formatDate(r.nearestDueOn)}</td>
                  <td className="t-help">{r.lastReminderAt ? formatDateTime(r.lastReminderAt) : 'None yet'}</td>
                  <td>{r.assigneeName ?? '—'}</td>
                  <td>
                    <div className="row-8">
                      <Button variant="outline" onClick={() => void handleReminder()}>
                        <Bell size={14} aria-hidden="true" />
                        Send reminder
                      </Button>
                      <Button variant="outline" onClick={() => navigate('/inbox/contact-log')}>
                        <Phone size={14} aria-hidden="true" />
                        Log call
                      </Button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

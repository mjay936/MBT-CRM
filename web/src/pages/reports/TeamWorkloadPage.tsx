import { formatDateTime, type TeamWorkloadRow } from '@muse/shared';
import { ArrowRightLeft } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Modal, useToast } from '@/components/ui/Overlays';
import { Button, StatusBadge, TableSkeleton } from '@/components/ui/Primitives';
import { ApiClientError, apiFetch } from '@/lib/api';

export function TeamWorkloadPage() {
  const toast = useToast();
  const toastRef = useRef(toast);
  toastRef.current = toast;

  const [rows, setRows] = useState<TeamWorkloadRow[] | null>(null);
  const [updatedAt, setUpdatedAt] = useState<string>('');
  const [fromPerson, setFromPerson] = useState<TeamWorkloadRow | null>(null);
  const [toStaffId, setToStaffId] = useState('');

  const load = useCallback(async () => {
    try {
      const res = await apiFetch<{ updatedAt: string; items: TeamWorkloadRow[] }>('/api/reports/workload');
      setRows(res.items);
      setUpdatedAt(res.updatedAt);
    } catch {
      setRows([]);
      toastRef.current.showError("Team Workload couldn't load. Try again.");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleReassign = async () => {
    if (!fromPerson || !toStaffId) return;
    try {
      const res = await apiFetch<{ tasksMoved: number }>('/api/reports/workload/reassign', {
        method: 'POST',
        body: JSON.stringify({ fromStaffId: fromPerson.staffId, toStaffId }),
      });
      setFromPerson(null);
      toastRef.current.showSuccess(`Moved ${res.tasksMoved} open task(s).`);
      void load();
    } catch (err) {
      toastRef.current.showError(err instanceof ApiClientError ? err.message : 'Could not reassign tasks.');
    }
  };

  return (
    <div className="stack-24">
      <div>
        <h2 className="t-page">Team Workload</h2>
        <p className="t-body t-muted">
          Open tasks vs. each person&apos;s limit (tasks locked behind an earlier step are counted separately as Not ready yet). Never shows hours.
          {updatedAt && <span> Updated {formatDateTime(updatedAt)}</span>}
        </p>
      </div>

      {!rows ? (
        <TableSkeleton rows={6} columns={8} />
      ) : (
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>Person</th>
                <th style={{ textAlign: 'right' }}>Open tasks</th>
                <th style={{ textAlign: 'right' }}>Overdue</th>
                <th style={{ textAlign: 'right' }}>Due this week</th>
                <th style={{ textAlign: 'right' }}>Due next week</th>
                <th style={{ textAlign: 'right' }}>Waiting on clients</th>
                <th style={{ textAlign: 'right' }}>Not ready yet</th>
                <th style={{ textAlign: 'right' }}>Limit</th>
                <th>Capacity</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.staffId}>
                  <td>
                    <div className="t-label">{r.name}</div>
                    <div className="t-help">{r.role}</div>
                  </td>
                  <td style={{ textAlign: 'right' }} className="tabular">
                    <Link to={`/projects?assigneeId=${r.staffId}`}>{r.openTasks}</Link>
                  </td>
                  <td style={{ textAlign: 'right' }} className="tabular">{r.overdueTasks}</td>
                  <td style={{ textAlign: 'right' }} className="tabular">{r.dueThisWeek}</td>
                  <td style={{ textAlign: 'right' }} className="tabular">{r.dueNextWeek}</td>
                  <td style={{ textAlign: 'right' }} className="tabular">{r.waitingOnClients}</td>
                  <td style={{ textAlign: 'right' }} className="tabular t-help">{r.notReadyYet}</td>
                  <td style={{ textAlign: 'right' }} className="tabular">{r.openTaskLimit}</td>
                  <td>
                    <StatusBadge
                      tone={r.loadStatus === 'over_limit' ? 'red' : r.loadStatus === 'near_limit' ? 'amber' : 'green'}
                      label={r.loadStatus === 'over_limit' ? 'Over limit' : r.loadStatus === 'near_limit' ? 'Near limit' : 'Normal'}
                    />
                  </td>
                  <td>
                    {r.openTasks > 0 && (
                      <Button
                        variant="outline"
                        onClick={() => {
                          setFromPerson(r);
                          const other = rows.find((x) => x.staffId !== r.staffId);
                          setToStaffId(other?.staffId ?? '');
                        }}
                      >
                        <ArrowRightLeft size={14} aria-hidden="true" />
                        Reassign…
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <Modal
        open={Boolean(fromPerson)}
        title={fromPerson ? `Reassign open tasks from ${fromPerson.name}` : 'Reassign tasks'}
        width={440}
        onClose={() => setFromPerson(null)}
        footer={
          <div className="row-8" style={{ justifyContent: 'flex-end' }}>
            <Button variant="outline" onClick={() => setFromPerson(null)}>Cancel</Button>
            <Button variant="primary" disabled={!toStaffId} onClick={() => void handleReassign()}>Reassign tasks</Button>
          </div>
        }
      >
        <div className="field">
          <label className="field-label" htmlFor="tw-to">New assignee</label>
          <select id="tw-to" className="select" value={toStaffId} onChange={(e) => setToStaffId(e.target.value)}>
            {(rows ?? []).filter((x) => x.staffId !== fromPerson?.staffId).map((x) => (
              <option key={x.staffId} value={x.staffId}>
                {x.name} ({x.role}) — {x.openTasks}/{x.openTaskLimit} open
              </option>
            ))}
          </select>
        </div>
      </Modal>
    </div>
  );
}

import { formatDate, PROJECT_STATUS_LABELS, PROJECT_STATUS_TONES, type TaskItem, type TodayResponse } from '@muse/shared';
import { Lock } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useToast } from '@/components/ui/Overlays';
import { Button, EmptyState, StatusBadge, SummaryMetric, TableSkeleton } from '@/components/ui/Primitives';
import { ApiClientError, apiFetch } from '@/lib/api';
import { useAuth } from '@/lib/auth';

export function TodayPage() {
  const { session } = useAuth();
  const navigate = useNavigate();
  const toast = useToast();
  const role = session?.user.role ?? 'associate';

  const [scope, setScope] = useState<'me' | 'team' | 'firm'>('me');
  const [data, setData] = useState<TodayResponse | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await apiFetch<TodayResponse>(`/api/today?scope=${scope}`);
      setData(res);
    } catch {
      toast.showError("Today couldn't load. Try again.");
    }
  }, [scope, toast]);

  useEffect(() => {
    void load();
  }, [load]);

  const toggleTask = async (task: TaskItem) => {
    try {
      await apiFetch(`/api/tasks/${task.id}/toggle`, { method: 'POST' });
      toast.showSuccess(`Marked "${task.title}" done.`, () => {
        void apiFetch(`/api/tasks/${task.id}/toggle`, { method: 'POST' })
          .then(() => void load())
          .catch(() => toast.showError('Could not undo task update.'));
      });
      void load();
    } catch (err) {
      toast.showError(err instanceof ApiClientError ? err.message : 'Could not update task.');
    }
  };

  const renderTaskGroup = (label: string, tasks: TaskItem[]) => {
    if (tasks.length === 0) return null;
    return (
      <div className="stack-8">
        <h4 className="t-label t-muted">{label} ({tasks.length})</h4>
        <div className="card card-flush">
          {tasks.map((t) => (
            <div
              key={t.id}
              className="row-between"
              style={{ padding: '10px 16px', borderBottom: '1px solid var(--divider)', gap: 12 }}
            >
              <div className="row-12" style={{ minWidth: 0, flex: 1 }}>
                {t.isLocked ? (
                  <Lock size={16} strokeWidth={1.75} style={{ color: 'var(--text-2)', flexShrink: 0 }} aria-label="Locked" />
                ) : (
                  <input
                    type="checkbox"
                    aria-label={`Mark ${t.title} done`}
                    onChange={() => void toggleTask(t)}
                    style={{ width: 18, height: 18, accentColor: 'var(--brand)', cursor: 'pointer' }}
                  />
                )}
                <div style={{ minWidth: 0, flex: 1 }}>
                  <Link to={`/projects/${t.projectId}`} className="t-label truncate" style={{ display: 'block' }}>
                    {t.title}
                  </Link>
                  <div className="t-help truncate">
                    {t.isLocked && t.blockedBy[0]
                      ? `Waiting on ${t.blockedBy[0].assigneeName}: ${t.blockedBy[0].title}`
                      : `${t.clientName ?? 'Internal'} · ${t.projectName ?? ''}`}
                  </div>
                </div>
              </div>
              <span className="t-help tabular" style={{ whiteSpace: 'nowrap' }}>
                {formatDate(t.dueOn)}
              </span>
            </div>
          ))}
        </div>
      </div>
    );
  };

  const totalMyTasks = data
    ? data.myTasks.overdue.length + data.myTasks.today.length + data.myTasks.thisWeek.length + data.myTasks.later.length
    : 0;

  return (
    <div className="stack-24">
      <div className="row-between">
        <div>
          <h2 className="t-page">Today</h2>
          <p className="t-body t-muted">Your priorities, waiting handoffs, and upcoming deadlines.</p>
        </div>
        {['administrator', 'partner', 'lead', 'finance'].includes(role) && (
          <div className="row-8">
            <Button variant={scope === 'me' ? 'primary' : 'outline'} onClick={() => setScope('me')}>Me</Button>
            <Button variant={scope === 'team' ? 'primary' : 'outline'} onClick={() => setScope('team')}>My team</Button>
            {['administrator', 'finance'].includes(role) && (
              <Button variant={scope === 'firm' ? 'primary' : 'outline'} onClick={() => setScope('firm')}>Firm</Button>
            )}
          </div>
        )}
      </div>

      {!data ? (
        <TableSkeleton rows={5} columns={4} />
      ) : (
        <>
          {/* 1. Summary row (clickable) */}
          <div className="summary-grid">
            <div style={{ cursor: 'pointer' }} onClick={() => navigate('/projects?dueWindow=overdue')}>
              <SummaryMetric label="Overdue" value={data.summary.overdue} />
            </div>
            <div style={{ cursor: 'pointer' }} onClick={() => navigate('/projects?dueWindow=today')}>
              <SummaryMetric label="Due today" value={data.summary.dueToday} />
            </div>
            <div style={{ cursor: 'pointer' }} onClick={() => navigate('/projects?status=waiting_on_client')}>
              <SummaryMetric label="Waiting on clients" value={data.summary.waitingOnClients} />
            </div>
            <div style={{ cursor: 'pointer' }} onClick={() => navigate('/review')}>
              <SummaryMetric label="Waiting for my review" value={data.summary.waitingForMyReview} />
            </div>
          </div>

          {/* 2. Needs attention */}
          {data.needsAttention.length > 0 && (
            <section className="stack-12">
              <h3 className="t-section">Needs attention</h3>
              <div className="card card-flush">
                {data.needsAttention.map((item) => (
                  <Link
                    key={item.id}
                    to={`/projects/${item.projectId}`}
                    className="row-between"
                    style={{ padding: '10px 16px', borderBottom: '1px solid var(--divider)', textDecoration: 'none', color: 'inherit' }}
                  >
                    <div className="row-8">
                      <StatusBadge
                        tone={item.kind === 'overdue' ? 'red' : 'amber'}
                        label={item.kind === 'overdue' ? 'Overdue' : 'Must fix'}
                      />
                      <span className="t-label">{item.title}</span>
                      {item.clientName && <span className="t-help">· {item.clientName}</span>}
                    </div>
                    <span className="t-help tabular">{formatDate(item.dueOn)}</span>
                  </Link>
                ))}
              </div>
            </section>
          )}

          {/* 3. My tasks */}
          <section className="stack-16">
            <h3 className="t-section">{scope === 'me' ? 'My tasks' : scope === 'team' ? 'Team tasks' : 'Firm tasks'}</h3>
            {totalMyTasks === 0 ? (
              <EmptyState
                title="You're all caught up."
                description="No open tasks in this view right now."
                action={<Link to="/projects" className="btn btn-outline">View projects</Link>}
              />
            ) : (
              <div className="stack-16">
                {renderTaskGroup('Overdue', data.myTasks.overdue)}
                {renderTaskGroup('Today', data.myTasks.today)}
                {renderTaskGroup('This week', data.myTasks.thisWeek)}
                {renderTaskGroup('Later', data.myTasks.later)}
              </div>
            )}
          </section>

          {/* 4. Approvals waiting on you */}
          {data.approvals.length > 0 && (
            <section className="stack-12">
              <div className="row-between">
                <h3 className="t-section">Approvals waiting on you</h3>
                <Link to="/approvals" className="t-label">Open queue</Link>
              </div>
              <div className="card card-flush">
                {data.approvals.map((ap) => (
                  <Link
                    key={ap.id}
                    to="/approvals"
                    className="row-between"
                    style={{ padding: '10px 16px', borderBottom: '1px solid var(--divider)', textDecoration: 'none', color: 'inherit' }}
                  >
                    <div className="stack-4">
                      <span className="t-label">{ap.kind.replace('_', ' ')} · {ap.clientName ?? 'Firm'}</span>
                      <span className="t-help">Requested by {ap.requestedByName}: {ap.reason}</span>
                    </div>
                    <StatusBadge tone="amber" label="Pending" />
                  </Link>
                ))}
              </div>
            </section>
          )}

          {/* 5. Coming up (next 14 days) */}
          <section className="stack-12">
            <h3 className="t-section">Coming up (next 14 days)</h3>
            {data.comingUp.length === 0 ? (
              <div className="card"><p className="t-help">No projects due in the next 14 days.</p></div>
            ) : (
              <div className="table-wrap">
                <table className="table compact">
                  <thead>
                    <tr>
                      <th>Project</th>
                      <th>Client</th>
                      <th>Status</th>
                      <th className="num">Client due</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.comingUp.map((p) => (
                      <tr key={p.id} className="clickable" onClick={() => navigate(`/projects/${p.id}`)}>
                        <td className="t-label">{p.name}</td>
                        <td className="t-muted">{p.clientName ?? 'Internal'}</td>
                        <td><StatusBadge tone={PROJECT_STATUS_TONES[p.status]} label={PROJECT_STATUS_LABELS[p.status]} /></td>
                        <td className="num tabular">{formatDate(p.clientDueOn)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
}

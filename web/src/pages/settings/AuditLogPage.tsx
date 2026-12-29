import {
  formatDateTime,
  type AuditLogEntry,
  type JobRunEntry,
  type PaginatedResponse,
} from '@muse/shared';
import { ArrowDown, ArrowUp, Download, Play } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { useToast } from '@/components/ui/Overlays';
import { AlertBanner, Button, EmptyState, StatusBadge, TableSkeleton } from '@/components/ui/Primitives';
import { ApiClientError, apiFetch } from '@/lib/api';
import { SettingsLayout } from './SettingsLayout';

interface JobMeta {
  job: string;
  label: string;
  schedule: string;
  description: string;
}

interface AdapterStatus {
  key: string;
  name: string;
  state: 'Simulated' | 'Not connected';
  detail: string;
}

export function AuditLogPage() {
  const toast = useToast();
  const [tab, setTab] = useState<'audit' | 'jobs' | 'connections'>('audit');

  // Audit state
  const [audit, setAudit] = useState<PaginatedResponse<AuditLogEntry> | null>(null);
  const [search, setSearch] = useState('');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);
  const [auditError, setAuditError] = useState<string | null>(null);

  // Jobs state
  const [jobsData, setJobsData] = useState<{ jobs: JobMeta[]; runs: JobRunEntry[] } | null>(null);
  const [runningJob, setRunningJob] = useState<string | null>(null);

  // Adapters state
  const [adapters, setAdapters] = useState<AdapterStatus[] | null>(null);

  const loadAudit = useCallback(async () => {
    setAuditError(null);
    const params = new URLSearchParams({
      page: String(page),
      pageSize: String(pageSize),
      sortDir,
    });
    if (search.trim()) params.set('q', search.trim());
    try {
      const res = await apiFetch<PaginatedResponse<AuditLogEntry>>(`/api/audit?${params}`);
      setAudit(res);
    } catch (err) {
      setAuditError(err instanceof ApiClientError ? err.message : "Audit log couldn't load. Try again.");
    }
  }, [page, pageSize, sortDir, search]);

  const loadJobs = useCallback(async () => {
    try {
      const res = await apiFetch<{ jobs: JobMeta[]; runs: JobRunEntry[] }>('/api/jobs');
      setJobsData(res);
    } catch {
      toast.showError("Scheduled jobs couldn't load.");
    }
  }, [toast]);

  const loadAdapters = useCallback(async () => {
    try {
      const res = await apiFetch<{ items: AdapterStatus[] }>('/api/adapters/status');
      setAdapters(res.items);
    } catch {
      toast.showError("Connections couldn't load.");
    }
  }, [toast]);

  useEffect(() => {
    if (tab === 'audit') void loadAudit();
    if (tab === 'jobs') void loadJobs();
    if (tab === 'connections') void loadAdapters();
  }, [tab, loadAudit, loadJobs, loadAdapters]);

  const handleRunJob = async (job: string) => {
    setRunningJob(job);
    try {
      await apiFetch(`/api/jobs/${job}/run`, {
        method: 'POST',
        body: JSON.stringify({ forceRerun: true }),
      });
      toast.showSuccess(`Ran job "${job}".`);
      await loadJobs();
    } catch (err) {
      toast.showError(err instanceof ApiClientError ? err.message : 'Job failed to run.');
    } finally {
      setRunningJob(null);
    }
  };

  return (
    <SettingsLayout>
      <div className="stack-24">
        <div className="row-between">
          <div>
            <h2 className="t-page">Audit log</h2>
            <p className="t-body t-muted">
              Add-only history protected by a database trigger (Rule 5.8). Sensitive secrets and tax IDs are redacted.
            </p>
          </div>
          {tab === 'audit' && (
            <a href="/api/audit/export" className="btn btn-outline">
              <Download size={16} strokeWidth={1.75} aria-hidden="true" />
              Export CSV
            </a>
          )}
        </div>

        <div className="tabs" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'audit'}
            className={`tab-btn${tab === 'audit' ? ' active' : ''}`}
            onClick={() => setTab('audit')}
          >
            Activity history
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'jobs'}
            className={`tab-btn${tab === 'jobs' ? ' active' : ''}`}
            onClick={() => setTab('jobs')}
          >
            Scheduled jobs
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'connections'}
            className={`tab-btn${tab === 'connections' ? ' active' : ''}`}
            onClick={() => setTab('connections')}
          >
            Connections
          </button>
        </div>

        {tab === 'audit' && (
          <div className="stack-16">
            <div className="row-8">
              <input
                type="text"
                className="input"
                style={{ maxWidth: 320 }}
                placeholder="Search action, person, or reason…"
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setPage(1);
                }}
                aria-label="Search audit log"
              />
              {search && (
                <Button variant="quiet" onClick={() => { setSearch(''); setPage(1); }}>
                  Clear filters
                </Button>
              )}
            </div>

            {auditError ? (
              <AlertBanner
                tone="red"
                action={<Button variant="outline" onClick={() => void loadAudit()}>Try again</Button>}
              >
                {auditError}
              </AlertBanner>
            ) : !audit ? (
              <TableSkeleton rows={6} columns={5} />
            ) : audit.items.length === 0 ? (
              <EmptyState
                title={search ? 'No matching audit entries.' : 'No audit entries yet.'}
                description={search ? `Active search: “${search}”.` : 'Every change will appear here automatically.'}
                action={search ? <Button variant="outline" onClick={() => setSearch('')}>Clear filters</Button> : undefined}
              />
            ) : (
              <div>
                <div className="table-wrap">
                  <table className="table">
                    <thead>
                      <tr>
                        <th className="sticky-col" style={{ minWidth: 180 }}>
                          <button
                            type="button"
                            className="sort-btn"
                            onClick={() => setSortDir((d) => (d === 'desc' ? 'asc' : 'desc'))}
                          >
                            Time (ET)
                            {sortDir === 'desc' ? <ArrowDown size={14} strokeWidth={1.75} /> : <ArrowUp size={14} strokeWidth={1.75} />}
                          </button>
                        </th>
                        <th style={{ minWidth: 140 }}>Person</th>
                        <th style={{ minWidth: 190 }}>Action</th>
                        <th>Record</th>
                        <th style={{ minWidth: 240 }}>Reason / change</th>
                      </tr>
                    </thead>
                    <tbody>
                      {audit.items.map((entry) => (
                        <tr key={entry.id}>
                          <td className="sticky-col t-help tabular" style={{ whiteSpace: 'nowrap' }}>
                            {formatDateTime(entry.at)}
                          </td>
                          <td>{entry.actorName ?? 'System'}</td>
                          <td>
                            <span className="status-badge status-gray">{entry.action}</span>
                          </td>
                          <td className="t-muted">{entry.recordType}</td>
                          <td className="t-help">
                            <span
                              className="truncate"
                              style={{ display: 'block', maxWidth: 320 }}
                              title={entry.reason ?? JSON.stringify(entry.newValues ?? {})}
                            >
                              {entry.reason ?? JSON.stringify(entry.newValues ?? {})}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                <div className="pagination-bar">
                  <span>
                    {(audit.page - 1) * audit.pageSize + 1}–
                    {Math.min(audit.page * audit.pageSize, audit.total)} of {audit.total}
                  </span>
                  <div className="row-8">
                    <select
                      className="select"
                      aria-label="Rows per page"
                      style={{ width: 80, height: 32 }}
                      value={pageSize}
                      onChange={(e) => {
                        setPageSize(Number(e.target.value));
                        setPage(1);
                      }}
                    >
                      <option value={25}>25</option>
                      <option value={50}>50</option>
                      <option value={100}>100</option>
                    </select>
                    <Button variant="outline" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
                      Previous
                    </Button>
                    <Button
                      variant="outline"
                      disabled={page * pageSize >= audit.total}
                      onClick={() => setPage((p) => p + 1)}
                    >
                      Next
                    </Button>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        {tab === 'jobs' && (
          <div className="stack-16">
            {!jobsData ? (
              <TableSkeleton rows={3} columns={4} />
            ) : (
              <>
                <div className="grid-2">
                  {jobsData.jobs.map((j) => {
                    const lastRun = jobsData.runs.find((r) => r.job === j.job);
                    return (
                      <div key={j.job} className="card stack-12">
                        <div className="row-between">
                          <div>
                            <h3 className="t-card">{j.label}</h3>
                            <p className="t-help">{j.schedule}</p>
                          </div>
                          {lastRun && (
                            <StatusBadge
                              tone={lastRun.state === 'completed' ? 'green' : lastRun.state === 'failed' ? 'red' : 'blue'}
                              label={lastRun.state}
                            />
                          )}
                        </div>
                        <p className="t-body t-muted">{j.description}</p>
                        <div className="row-between">
                          <span className="t-help">
                            {lastRun ? `Last run: ${formatDateTime(lastRun.startedAt)}` : 'Not run yet'}
                          </span>
                          <Button
                            variant="outline"
                            loading={runningJob === j.job}
                            onClick={() => void handleRunJob(j.job)}
                          >
                            <Play size={14} strokeWidth={1.75} aria-hidden="true" />
                            Run now
                          </Button>
                        </div>
                      </div>
                    );
                  })}
                </div>

                <div className="table-wrap">
                  <table className="table compact">
                    <thead>
                      <tr>
                        <th>Job</th>
                        <th>Day</th>
                        <th>State</th>
                        <th>Started (ET)</th>
                        <th>Counts</th>
                      </tr>
                    </thead>
                    <tbody>
                      {jobsData.runs.map((r) => (
                        <tr key={r.id}>
                          <td className="t-label">{r.job}</td>
                          <td className="tabular">{r.runForDay}</td>
                          <td>
                            <StatusBadge
                              tone={r.state === 'completed' ? 'green' : r.state === 'failed' ? 'red' : 'blue'}
                              label={r.state}
                            />
                          </td>
                          <td className="t-help tabular">{formatDateTime(r.startedAt)}</td>
                          <td className="t-help tabular">{JSON.stringify(r.counts)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </div>
        )}

        {tab === 'connections' && (
          <div className="stack-16">
            <AlertBanner tone="amber">
              All external providers are simulated or not connected during Phases 1–8. Real providers connect only in Phase 9 after your approval (Section 11.8).
            </AlertBanner>
            {!adapters ? (
              <TableSkeleton rows={6} columns={3} />
            ) : (
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th className="sticky-col">Provider</th>
                      <th>Status</th>
                      <th>Details</th>
                    </tr>
                  </thead>
                  <tbody>
                    {adapters.map((a) => (
                      <tr key={a.key}>
                        <td className="sticky-col t-label">{a.name}</td>
                        <td>
                          <StatusBadge
                            tone={a.state === 'Simulated' ? 'amber' : 'gray'}
                            label={a.state}
                          />
                        </td>
                        <td className="t-muted">{a.detail}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </div>
    </SettingsLayout>
  );
}

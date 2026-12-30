import { formatDateTime, todayInFirmTz, type WorkPerformanceReport } from '@muse/shared';
import { Download } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useToast } from '@/components/ui/Overlays';
import { EmptyState, SummaryMetric, TableSkeleton } from '@/components/ui/Primitives';
import { apiFetch } from '@/lib/api';

function addDays(iso: string, days: number): string {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + days, 12, 0, 0)).toISOString().slice(0, 10);
}

export function WorkPerformancePage() {
  const toast = useToast();
  const toastRef = useRef(toast);
  toastRef.current = toast;

  const today = todayInFirmTz();
  const [from, setFrom] = useState(addDays(today, -29));
  const [to, setTo] = useState(today);
  const [tab, setTab] = useState<'team' | 'clients' | 'services'>('team');
  const [data, setData] = useState<WorkPerformanceReport | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await apiFetch<WorkPerformanceReport>(`/api/reports/work?from=${from}&to=${to}`);
      setData(res);
    } catch {
      setData(null);
      toastRef.current.showError("Work Performance couldn't load. Try again.");
    }
  }, [from, to]);

  useEffect(() => {
    void load();
  }, [load]);

  const maxPersonCompleted = Math.max(1, ...(data?.byPerson ?? []).map((p) => p.completed));

  return (
    <div className="stack-24">
      <div className="row-between" style={{ flexWrap: 'wrap', gap: 12 }}>
        <div>
          <h2 className="t-page">Work Performance</h2>
          <p className="t-body t-muted">
            Completion and on-time delivery (excludes Cancelled work; never tracks hours).
            {data && <span> Updated {formatDateTime(data.updatedAt)}</span>}
          </p>
        </div>
        <a href="/api/reports/work/export" className="btn btn-outline">
          <Download size={16} strokeWidth={1.75} aria-hidden="true" />
          Export CSV
        </a>
      </div>

      <div className="row-8" style={{ flexWrap: 'wrap' }}>
        <input type="date" className="input" style={{ width: 160 }} value={from} onChange={(e) => setFrom(e.target.value)} aria-label="From date" />
        <input type="date" className="input" style={{ width: 160 }} value={to} onChange={(e) => setTo(e.target.value)} aria-label="To date" />
      </div>

      {!data ? (
        <TableSkeleton rows={4} columns={4} />
      ) : (
        <>
          <div className="summary-grid">
            <SummaryMetric label={`Completed (prev: ${data.summary.prevCompleted})`} value={data.summary.completed} />
            <SummaryMetric label="On time (client due)" value={`${data.summary.onTimeClientPct}%`} />
            <SummaryMetric label="Avg days to finish" value={data.summary.avgDaysToFinish} />
            <SummaryMetric label="Currently overdue" value={data.summary.overdueOpen} />
          </div>

          <div className="tabs" role="tablist">
            <button type="button" role="tab" aria-selected={tab === 'team'} className={`tab-btn${tab === 'team' ? ' active' : ''}`} onClick={() => setTab('team')}>Team</button>
            <button type="button" role="tab" aria-selected={tab === 'clients'} className={`tab-btn${tab === 'clients' ? ' active' : ''}`} onClick={() => setTab('clients')}>Clients</button>
            <button type="button" role="tab" aria-selected={tab === 'services'} className={`tab-btn${tab === 'services' ? ' active' : ''}`} onClick={() => setTab('services')}>Services</button>
          </div>

          {tab === 'team' && (
            data.byPerson.length === 0 ? (
              <EmptyState title="There's no data for these dates." description="Try a longer date range." />
            ) : (
              <div className="stack-16">
                <div className="card stack-8">
                  <h3 className="t-card">Completed projects by person</h3>
                  {data.byPerson.slice(0, 6).map((p) => (
                    <div key={p.staffId} className="row-12">
                      <span style={{ width: 160 }} className="truncate">{p.name}</span>
                      <div style={{ flex: 1, background: 'var(--divider)', height: 10, borderRadius: 4, overflow: 'hidden' }}>
                        <div style={{ width: `${(p.completed / maxPersonCompleted) * 100}%`, background: 'var(--brand)', height: '100%' }} />
                      </div>
                      <span className="tabular" style={{ width: 32, textAlign: 'right' }}>{p.completed}</span>
                    </div>
                  ))}
                </div>
                <div className="table-wrap">
                  <table className="data-table">
                    <thead>
                      <tr><th>Person</th><th>Role</th><th style={{ textAlign: 'right' }}>Completed</th><th style={{ textAlign: 'right' }}>On time</th><th style={{ textAlign: 'right' }}>Overdue open</th></tr>
                    </thead>
                    <tbody>
                      {data.byPerson.map((p) => (
                        <tr key={p.staffId}>
                          <td className="t-label">{p.name}</td>
                          <td className="t-help">{p.role}</td>
                          <td style={{ textAlign: 'right' }} className="tabular">{p.completed}</td>
                          <td style={{ textAlign: 'right' }} className="tabular">{p.onTimeClient}</td>
                          <td style={{ textAlign: 'right' }} className="tabular">{p.overdueOpen}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )
          )}

          {tab === 'clients' && (
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr><th>Client</th><th style={{ textAlign: 'right' }}>Completed</th><th style={{ textAlign: 'right' }}>On time</th><th style={{ textAlign: 'right' }}>Overdue open</th></tr>
                </thead>
                <tbody>
                  {data.byClient.map((c) => (
                    <tr key={c.clientId}>
                      <td className="t-label">{c.clientName}</td>
                      <td style={{ textAlign: 'right' }} className="tabular">{c.completed}</td>
                      <td style={{ textAlign: 'right' }} className="tabular">{c.onTimeClient}</td>
                      <td style={{ textAlign: 'right' }} className="tabular">{c.overdueOpen}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {tab === 'services' && (
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr><th>Service</th><th style={{ textAlign: 'right' }}>Completed</th><th style={{ textAlign: 'right' }}>On time</th><th style={{ textAlign: 'right' }}>Avg days</th></tr>
                </thead>
                <tbody>
                  {data.byService.map((s) => (
                    <tr key={s.serviceName}>
                      <td className="t-label">{s.serviceName}</td>
                      <td style={{ textAlign: 'right' }} className="tabular">{s.completed}</td>
                      <td style={{ textAlign: 'right' }} className="tabular">{s.onTimeClient}</td>
                      <td style={{ textAlign: 'right' }} className="tabular">{s.avgDays}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </div>
  );
}

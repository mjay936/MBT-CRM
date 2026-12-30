import { formatDateTime, formatMoneyCents, type ReceivablesReport } from '@muse/shared';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useToast } from '@/components/ui/Overlays';
import { SummaryMetric, TableSkeleton } from '@/components/ui/Primitives';
import { apiFetch } from '@/lib/api';

export function ReceivablesPage() {
  const toast = useToast();
  const toastRef = useRef(toast);
  toastRef.current = toast;

  const [data, setData] = useState<ReceivablesReport | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await apiFetch<ReceivablesReport>('/api/reports/receivables');
      setData(res);
    } catch {
      setData(null);
      toastRef.current.showError("Accounts Receivable couldn't load. Try again.");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div className="stack-24">
      <div>
        <h2 className="t-page">Accounts Receivable</h2>
        <p className="t-body t-muted">
          Unpaid invoices grouped by aging bucket (buckets sum to total unpaid balance).
          {data && <span> Updated {formatDateTime(data.updatedAt)}</span>}
        </p>
      </div>

      {!data ? (
        <TableSkeleton rows={4} columns={7} />
      ) : (
        <>
          <div className="summary-grid">
            <SummaryMetric label="Total unpaid" value={formatMoneyCents(data.totals.totalCents)} />
            <SummaryMetric label="Not due" value={formatMoneyCents(data.totals.notDueCents)} />
            <SummaryMetric label="1–30 days" value={formatMoneyCents(data.totals.days1To30Cents)} />
            <SummaryMetric label="Over 30 days" value={formatMoneyCents(data.totals.days31To60Cents + data.totals.days61To90Cents + data.totals.over90Cents)} />
          </div>

          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Client</th>
                  <th style={{ textAlign: 'right' }}>Not due</th>
                  <th style={{ textAlign: 'right' }}>1–30</th>
                  <th style={{ textAlign: 'right' }}>31–60</th>
                  <th style={{ textAlign: 'right' }}>61–90</th>
                  <th style={{ textAlign: 'right' }}>Over 90</th>
                  <th style={{ textAlign: 'right' }}>Total</th>
                </tr>
              </thead>
              <tbody>
                {data.byClient.map((c) => (
                  <tr key={c.clientId}>
                    <td><Link to={`/clients/${c.clientId}`} className="t-label">{c.clientName}</Link></td>
                    <td style={{ textAlign: 'right' }} className="tabular">{formatMoneyCents(c.notDueCents)}</td>
                    <td style={{ textAlign: 'right' }} className="tabular">{formatMoneyCents(c.days1To30Cents)}</td>
                    <td style={{ textAlign: 'right' }} className="tabular">{formatMoneyCents(c.days31To60Cents)}</td>
                    <td style={{ textAlign: 'right' }} className="tabular">{formatMoneyCents(c.days61To90Cents)}</td>
                    <td style={{ textAlign: 'right' }} className="tabular">{formatMoneyCents(c.over90Cents)}</td>
                    <td style={{ textAlign: 'right' }} className="tabular"><strong>{formatMoneyCents(c.totalCents)}</strong></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}

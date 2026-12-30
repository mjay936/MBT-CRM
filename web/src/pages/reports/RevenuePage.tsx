import { formatDateTime, formatMoneyCents, todayInFirmTz, type RevenueReport } from '@muse/shared';
import { Download } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useToast } from '@/components/ui/Overlays';
import { AlertBanner, SummaryMetric, TableSkeleton } from '@/components/ui/Primitives';
import { apiFetch } from '@/lib/api';

function addDays(iso: string, days: number): string {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + days, 12, 0, 0)).toISOString().slice(0, 10);
}

export function RevenuePage() {
  const toast = useToast();
  const toastRef = useRef(toast);
  toastRef.current = toast;

  const today = todayInFirmTz();
  const [from, setFrom] = useState(addDays(today, -364));
  const [to, setTo] = useState(today);
  const [data, setData] = useState<RevenueReport | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await apiFetch<RevenueReport>(`/api/reports/revenue?from=${from}&to=${to}`);
      setData(res);
    } catch {
      setData(null);
      toastRef.current.showError("Revenue couldn't load. Try again.");
    }
  }, [from, to]);

  useEffect(() => {
    void load();
  }, [load]);

  const maxSvc = Math.max(1, ...(data?.byService ?? []).map((s) => s.revenueCents));

  return (
    <div className="stack-24">
      <div className="row-between" style={{ flexWrap: 'wrap', gap: 12 }}>
        <div>
          <h2 className="t-page">Revenue</h2>
          <p className="t-body t-muted">
            Billed revenue excluding sales tax. Service totals equal total revenue to the cent.
            {data && <span> Updated {formatDateTime(data.updatedAt)}</span>}
          </p>
        </div>
        <a href="/api/reports/revenue/export" className="btn btn-outline">
          <Download size={16} strokeWidth={1.75} aria-hidden="true" />
          Export CSV
        </a>
      </div>

      <div className="row-8">
        <input type="date" className="input" style={{ width: 160 }} value={from} onChange={(e) => setFrom(e.target.value)} />
        <input type="date" className="input" style={{ width: 160 }} value={to} onChange={(e) => setTo(e.target.value)} />
      </div>

      {!data ? (
        <TableSkeleton rows={4} columns={3} />
      ) : (
        <>
          <div className="summary-grid">
            <SummaryMetric label="Billed revenue (excl. tax)" value={formatMoneyCents(data.totalRevenueCents)} />
            <SummaryMetric label="Previous period" value={formatMoneyCents(data.prevTotalRevenueCents)} />
            <SummaryMetric label="Sales tax excluded" value={formatMoneyCents(data.salesTaxExcludedCents)} />
          </div>
          <AlertBanner tone="blue">{data.creditsAndRefundsNote}</AlertBanner>

          <div className="card stack-8">
            <h3 className="t-card">Revenue by service (sum = {formatMoneyCents(data.totalRevenueCents)})</h3>
            {data.byService.slice(0, 6).map((s) => (
              <div key={s.serviceName} className="row-12">
                <span style={{ width: 220 }} className="truncate">{s.serviceName}</span>
                <div style={{ flex: 1, background: 'var(--divider)', height: 10, borderRadius: 4, overflow: 'hidden' }}>
                  <div style={{ width: `${(s.revenueCents / maxSvc) * 100}%`, background: 'var(--brand)', height: '100%' }} />
                </div>
                <strong className="tabular" style={{ width: 100, textAlign: 'right' }}>{formatMoneyCents(s.revenueCents)}</strong>
              </div>
            ))}
          </div>

          <div className="table-wrap">
            <table className="data-table">
              <thead><tr><th>Client</th><th style={{ textAlign: 'right' }}>Revenue (excl. tax)</th></tr></thead>
              <tbody>
                {data.byClient.map((c) => (
                  <tr key={c.clientId}>
                    <td className="t-label">{c.clientName}</td>
                    <td style={{ textAlign: 'right' }} className="tabular"><strong>{formatMoneyCents(c.revenueCents)}</strong></td>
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

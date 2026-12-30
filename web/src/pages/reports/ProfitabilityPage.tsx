import { formatDateTime, formatMoneyCents, todayInFirmTz, type ProfitabilityReport } from '@muse/shared';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useToast } from '@/components/ui/Overlays';
import { AlertBanner, SummaryMetric, TableSkeleton } from '@/components/ui/Primitives';
import { apiFetch } from '@/lib/api';

function addDays(iso: string, days: number): string {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + days, 12, 0, 0)).toISOString().slice(0, 10);
}

export function ProfitabilityPage() {
  const toast = useToast();
  const toastRef = useRef(toast);
  toastRef.current = toast;

  const today = todayInFirmTz();
  const [from, setFrom] = useState(addDays(today, -364));
  const [to, setTo] = useState(today);
  const [tab, setTab] = useState<'client' | 'service' | 'partner'>('client');
  const [data, setData] = useState<ProfitabilityReport | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await apiFetch<ProfitabilityReport>(`/api/reports/profitability?from=${from}&to=${to}`);
      setData(res);
    } catch {
      setData(null);
      toastRef.current.showError("Profitability couldn't load. Try again.");
    }
  }, [from, to]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div className="stack-24">
      <div>
        <h2 className="t-page">Profitability</h2>
        <p className="t-body t-muted">
          <strong>Billed compared with collected</strong> (never estimates staff cost or hours).
          {data && <span> Updated {formatDateTime(data.updatedAt)}</span>}
        </p>
      </div>

      <AlertBanner tone="blue">
        Billed compared with collected — sales tax is excluded and hours are never tracked.
      </AlertBanner>

      <div className="row-8">
        <input type="date" className="input" style={{ width: 160 }} value={from} onChange={(e) => setFrom(e.target.value)} />
        <input type="date" className="input" style={{ width: 160 }} value={to} onChange={(e) => setTo(e.target.value)} />
      </div>

      {!data ? (
        <TableSkeleton rows={4} columns={5} />
      ) : (
        <>
          <div className="summary-grid">
            <SummaryMetric label="Billed (excl. tax)" value={formatMoneyCents(data.totalBilledCents)} />
            <SummaryMetric label="Collected" value={formatMoneyCents(data.totalCollectedCents)} />
            <SummaryMetric label="Difference" value={formatMoneyCents(data.totalBilledCents - data.totalCollectedCents)} />
            <SummaryMetric label="Collected %" value={`${data.collectedPct}%`} />
          </div>

          <div className="tabs" role="tablist">
            <button type="button" role="tab" aria-selected={tab === 'client'} className={`tab-btn${tab === 'client' ? ' active' : ''}`} onClick={() => setTab('client')}>By client</button>
            <button type="button" role="tab" aria-selected={tab === 'service'} className={`tab-btn${tab === 'service' ? ' active' : ''}`} onClick={() => setTab('service')}>By service</button>
            <button type="button" role="tab" aria-selected={tab === 'partner'} className={`tab-btn${tab === 'partner' ? ' active' : ''}`} onClick={() => setTab('partner')}>By Partner</button>
          </div>

          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>{tab === 'client' ? 'Client' : tab === 'service' ? 'Service' : 'Partner'}</th>
                  <th style={{ textAlign: 'right' }}>Billed</th>
                  <th style={{ textAlign: 'right' }}>Collected</th>
                  <th style={{ textAlign: 'right' }}>Difference</th>
                  <th style={{ textAlign: 'right' }}>Collected %</th>
                </tr>
              </thead>
              <tbody>
                {(tab === 'client' ? data.byClient : tab === 'service' ? data.byService : data.byPartner).map((r, i) => (
                  <tr key={i}>
                    <td className="t-label">
                      {'clientName' in r ? r.clientName : 'serviceName' in r ? r.serviceName : r.partnerName}
                    </td>
                    <td style={{ textAlign: 'right' }} className="tabular">{formatMoneyCents(r.billedCents)}</td>
                    <td style={{ textAlign: 'right' }} className="tabular">{formatMoneyCents(r.collectedCents)}</td>
                    <td style={{ textAlign: 'right' }} className="tabular">{formatMoneyCents(r.diffCents)}</td>
                    <td style={{ textAlign: 'right' }} className="tabular"><strong>{r.collectedPct}%</strong></td>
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

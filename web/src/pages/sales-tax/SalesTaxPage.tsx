import { formatDate, formatMoneyCents, todayInFirmTz } from '@muse/shared';
import { AlertTriangle, CheckCircle2, FileCheck2, Plus, Send } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Modal, useToast } from '@/components/ui/Overlays';
import { AlertBanner, Button, EmptyState, Field, StatusBadge, TableSkeleton } from '@/components/ui/Primitives';
import { ApiClientError, apiFetch } from '@/lib/api';
import { useAuth } from '@/lib/auth';

interface SimpleClient {
  id: string;
  displayName: string;
}

interface SalesTaxProfileItem {
  id: string;
  clientId: string;
  clientName: string;
  state: string;
  permitNumber: string | null;
  filingFrequency: 'monthly' | 'quarterly' | 'semi_annual' | 'annual';
  dueDayOfMonth: number;
  combinedRateBp: number;
  vendorDiscountBp: number;
  vendorDiscountCapCents: number;
  active: boolean;
}

interface SalesTaxNexusItem {
  id: string;
  clientId: string;
  clientName: string;
  state: string;
  rolling12mSalesCents: number;
  rolling12mTxns: number;
  salesThresholdCents: number;
  txnThreshold: number;
  status: 'below' | 'approaching' | 'triggered' | 'registered';
  asOfDate: string;
}

interface SalesTaxFilingItem {
  id: string;
  clientId: string;
  clientName: string;
  state: string;
  taxYear: number;
  periodKey: string;
  isZeroReturn: boolean;
  grossSalesCents: number;
  marketplaceSalesCents: number;
  exemptSalesCents: number;
  taxableSalesCents: number;
  expectedTaxCents: number;
  collectedTaxCents: number;
  varianceCents: number;
  vendorDiscountCents: number;
  netRemittanceCents: number;
  exemptionCertOnFile: boolean;
  ruleConfirmed: boolean;
  dueOn: string;
  status: 'draft' | 'in_review' | 'approved' | 'filed' | 'cancelled';
  confirmationRef: string | null;
}

const NEXUS_TONES: Record<SalesTaxNexusItem['status'], 'gray' | 'amber' | 'red' | 'green'> = {
  below: 'gray',
  approaching: 'amber',
  triggered: 'red',
  registered: 'green',
};

const NEXUS_LABELS: Record<SalesTaxNexusItem['status'], string> = {
  below: 'Below threshold',
  approaching: 'Approaching (80%+)',
  triggered: 'Nexus triggered',
  registered: 'Registered',
};

const FILING_TONES: Record<SalesTaxFilingItem['status'], 'gray' | 'purple' | 'amber' | 'green' | 'red'> = {
  draft: 'gray',
  in_review: 'purple',
  approved: 'amber',
  filed: 'green',
  cancelled: 'red',
};

export function SalesTaxPage() {
  const { session } = useAuth();
  const toast = useToast();
  const canApprove = ['administrator', 'partner', 'lead', 'finance'].includes(session?.user.role ?? '');

  const [tab, setTab] = useState<'filings' | 'nexus' | 'registrations'>('filings');
  const [filings, setFilings] = useState<SalesTaxFilingItem[] | null>(null);
  const [nexus, setNexus] = useState<SalesTaxNexusItem[] | null>(null);
  const [profiles, setProfiles] = useState<SalesTaxProfileItem[] | null>(null);
  const [clients, setClients] = useState<SimpleClient[]>([]);

  // Worksheet modal
  const [wsOpen, setWsOpen] = useState(false);
  const [wsClientId, setWsClientId] = useState('');
  const [wsState, setWsState] = useState('NJ');
  const [wsPeriodKey, setWsPeriodKey] = useState('2026-01');
  const [wsDueOn, setWsDueOn] = useState(todayInFirmTz());
  const [wsZero, setWsZero] = useState(false);
  const [wsGross, setWsGross] = useState('25000');
  const [wsMarketplace, setWsMarketplace] = useState('0');
  const [wsExempt, setWsExempt] = useState('0');
  const [wsCollected, setWsCollected] = useState('1656.25');
  const [savingWs, setSavingWs] = useState(false);

  const loadAll = useCallback(async () => {
    try {
      const [fRes, nRes, pRes] = await Promise.all([
        apiFetch<{ items: SalesTaxFilingItem[] }>('/api/sales-tax/filings'),
        apiFetch<{ items: SalesTaxNexusItem[] }>('/api/sales-tax/nexus'),
        apiFetch<{ items: SalesTaxProfileItem[] }>('/api/sales-tax/profiles'),
      ]);
      setFilings(fRes.items);
      setNexus(nRes.items);
      setProfiles(pRes.items);
    } catch {
      setFilings([]);
      setNexus([]);
      setProfiles([]);
      toast.showError("Sales tax data couldn't load.");
    }
  }, [toast]);

  useEffect(() => {
    void loadAll();
    void apiFetch<{ items: SimpleClient[] }>('/api/clients?pageSize=100')
      .then((res) => {
        setClients(res.items);
        if (res.items[0]) setWsClientId(res.items[0].id);
      })
      .catch(() => {});
  }, [loadAll]);

  const handleSaveWorksheet = async () => {
    if (!wsClientId) return;
    setSavingWs(true);
    try {
      await apiFetch('/api/sales-tax/filings', {
        method: 'POST',
        body: JSON.stringify({
          clientId: wsClientId,
          state: wsState,
          taxYear: Number(wsPeriodKey.slice(0, 4)) || 2026,
          periodKey: wsPeriodKey,
          dueOn: wsDueOn,
          isZeroReturn: wsZero,
          grossSalesCents: Math.round((Number(wsGross) || 0) * 100),
          marketplaceSalesCents: Math.round((Number(wsMarketplace) || 0) * 100),
          exemptSalesCents: Math.round((Number(wsExempt) || 0) * 100),
          collectedTaxCents: Math.round((Number(wsCollected) || 0) * 100),
        }),
      });
      setWsOpen(false);
      toast.showSuccess(wsZero ? '$0 sales tax return prepared.' : 'Sales tax worksheet saved.');
      void loadAll();
    } catch (err) {
      toast.showError(err instanceof ApiClientError ? err.message : 'Could not save worksheet.');
    } finally {
      setSavingWs(false);
    }
  };

  const handleTransition = async (id: string, action: 'submit_review' | 'approve' | 'file') => {
    try {
      await apiFetch(`/api/sales-tax/filings/${id}/transition`, {
        method: 'POST',
        body: JSON.stringify({ action }),
      });
      toast.showSuccess(
        action === 'submit_review'
          ? 'Submitted for review.'
          : action === 'approve'
            ? 'Sales tax return approved.'
            : 'Simulated state filing recorded.'
      );
      void loadAll();
    } catch (err) {
      toast.showError(err instanceof ApiClientError ? err.message : 'Action failed.');
    }
  };

  return (
    <div className="stack-24">
      <div className="row-between">
        <div>
          <h2 className="t-page">Sales Tax</h2>
          <p className="t-body t-muted">
            Economic nexus tracking, jurisdiction worksheets, $0 returns, and simulated state filings. Client sales tax is never firm revenue (Rule 2.21).
          </p>
        </div>
        <Button variant="primary" onClick={() => setWsOpen(true)}>
          <Plus size={16} strokeWidth={1.75} aria-hidden="true" />
          New worksheet
        </Button>
      </div>

      <AlertBanner tone="blue">
        All state sales tax filings are <strong>simulated</strong>. Unverified state rates display a warning until confirmed in Settings &gt; Tax Rules.
      </AlertBanner>

      <div className="tabs" role="tablist">
        <button type="button" role="tab" aria-selected={tab === 'filings'} className={`tab-btn${tab === 'filings' ? ' active' : ''}`} onClick={() => setTab('filings')}>
          Worksheets &amp; Filings
        </button>
        <button type="button" role="tab" aria-selected={tab === 'nexus'} className={`tab-btn${tab === 'nexus' ? ' active' : ''}`} onClick={() => setTab('nexus')}>
          Economic Nexus Monitor
        </button>
        <button type="button" role="tab" aria-selected={tab === 'registrations'} className={`tab-btn${tab === 'registrations' ? ' active' : ''}`} onClick={() => setTab('registrations')}>
          State Registrations
        </button>
      </div>

      {tab === 'filings' && (
        !filings ? (
          <TableSkeleton rows={4} columns={7} />
        ) : filings.length === 0 ? (
          <EmptyState
            title="No sales tax worksheets yet."
            description="Create a monthly/quarterly worksheet or file a $0 return."
            action={<Button variant="primary" onClick={() => setWsOpen(true)}>New worksheet</Button>}
          />
        ) : (
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Client</th>
                  <th>State / Period</th>
                  <th>Due date</th>
                  <th className="num">Taxable sales</th>
                  <th className="num">Expected / Collected</th>
                  <th className="num">Net remittance</th>
                  <th>Status</th>
                  <th className="num">Actions</th>
                </tr>
              </thead>
              <tbody>
                {filings.map((f) => (
                  <tr key={f.id}>
                    <td className="t-label">{f.clientName}</td>
                    <td>
                      <div className="row-8">
                        <StatusBadge tone="gray" label={f.state} />
                        <span className="tabular">{f.periodKey}</span>
                        {f.isZeroReturn && <StatusBadge tone="blue" label="$0 Return" />}
                      </div>
                      {!f.ruleConfirmed && (
                        <div className="t-help" style={{ color: 'var(--amber-text)' }}>Rates/rules not verified</div>
                      )}
                      {f.exemptSalesCents > 0 && !f.exemptionCertOnFile && (
                        <div className="row-4 t-help" style={{ color: 'var(--red-text)' }}>
                          <AlertTriangle size={12} strokeWidth={1.75} />
                          Missing exemption cert
                        </div>
                      )}
                    </td>
                    <td className="tabular">{formatDate(f.dueOn)}</td>
                    <td className="num tabular">{formatMoneyCents(f.taxableSalesCents)}</td>
                    <td className="num tabular">
                      <div>{formatMoneyCents(f.expectedTaxCents)} / {formatMoneyCents(f.collectedTaxCents)}</div>
                      {f.varianceCents !== 0 && (
                        <div className="t-help" style={{ color: 'var(--amber-text)' }}>
                          Var: {formatMoneyCents(f.varianceCents)}
                        </div>
                      )}
                    </td>
                    <td className="num tabular t-label">{formatMoneyCents(f.netRemittanceCents)}</td>
                    <td>
                      <div className="stack-4">
                        <StatusBadge tone={FILING_TONES[f.status]} label={f.status.replace('_', ' ')} />
                        {f.confirmationRef && <span className="t-help tabular">{f.confirmationRef}</span>}
                      </div>
                    </td>
                    <td className="num">
                      {f.status === 'draft' && (
                        <Button variant="outline" onClick={() => void handleTransition(f.id, 'submit_review')}>
                          <Send size={14} strokeWidth={1.75} aria-hidden="true" />
                          Submit review
                        </Button>
                      )}
                      {f.status === 'in_review' && canApprove && (
                        <Button variant="primary" onClick={() => void handleTransition(f.id, 'approve')}>
                          <CheckCircle2 size={14} strokeWidth={1.75} aria-hidden="true" />
                          Approve
                        </Button>
                      )}
                      {f.status === 'approved' && (
                        <Button variant="primary" onClick={() => void handleTransition(f.id, 'file')}>
                          <FileCheck2 size={14} strokeWidth={1.75} aria-hidden="true" />
                          Simulate file
                        </Button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )
      )}

      {tab === 'nexus' && (
        !nexus ? (
          <TableSkeleton rows={4} columns={5} />
        ) : nexus.length === 0 ? (
          <EmptyState title="No economic nexus snapshots yet." description="Nexus snapshots monitor rolling 12-month sales and transaction counts against state thresholds." />
        ) : (
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Client</th>
                  <th>State</th>
                  <th className="num">Rolling 12m sales</th>
                  <th className="num">Rolling 12m txns</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {nexus.map((n) => (
                  <tr key={n.id}>
                    <td className="t-label">{n.clientName}</td>
                    <td><StatusBadge tone="gray" label={n.state} /></td>
                    <td className="num tabular">{formatMoneyCents(n.rolling12mSalesCents)} / {formatMoneyCents(n.salesThresholdCents)}</td>
                    <td className="num tabular">{n.rolling12mTxns} / {n.txnThreshold}</td>
                    <td><StatusBadge tone={NEXUS_TONES[n.status]} label={NEXUS_LABELS[n.status]} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )
      )}

      {tab === 'registrations' && (
        !profiles ? (
          <TableSkeleton rows={4} columns={5} />
        ) : profiles.length === 0 ? (
          <EmptyState title="No state sales tax registrations yet." description="State registrations define permit IDs, filing frequency, combined rates, and vendor discounts." />
        ) : (
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Client</th>
                  <th>State</th>
                  <th>Permit</th>
                  <th>Frequency</th>
                  <th className="num">Combined rate</th>
                </tr>
              </thead>
              <tbody>
                {profiles.map((p) => (
                  <tr key={p.id}>
                    <td className="t-label">{p.clientName}</td>
                    <td><StatusBadge tone="gray" label={p.state} /></td>
                    <td className="tabular">{p.permitNumber ?? '—'}</td>
                    <td>{p.filingFrequency} (due day {p.dueDayOfMonth})</td>
                    <td className="num tabular">{(p.combinedRateBp / 100).toFixed(3)}%</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )
      )}

      <Modal open={wsOpen} title="New sales tax worksheet" width={560} onClose={() => setWsOpen(false)}>
        <div className="stack-16">
          <Field label="Client">
            <select className="input" value={wsClientId} onChange={(e) => setWsClientId(e.target.value)}>
              {clients.map((c) => (
                <option key={c.id} value={c.id}>{c.displayName}</option>
              ))}
            </select>
          </Field>
          <div className="row-12">
            <Field label="State">
              <input type="text" className="input" maxLength={2} value={wsState} onChange={(e) => setWsState(e.target.value.toUpperCase())} style={{ width: 90 }} />
            </Field>
            <Field label="Period (e.g. 2026-01)">
              <input type="text" className="input" value={wsPeriodKey} onChange={(e) => setWsPeriodKey(e.target.value)} style={{ width: 140 }} />
            </Field>
            <Field label="Due date">
              <input type="date" className="input" value={wsDueOn} onChange={(e) => setWsDueOn(e.target.value)} />
            </Field>
          </div>
          <label className="row-8 t-body" style={{ cursor: 'pointer' }}>
            <input type="checkbox" checked={wsZero} onChange={(e) => setWsZero(e.target.checked)} style={{ width: 18, height: 18, accentColor: 'var(--brand)' }} />
            Zero-activity period ($0 Return)
          </label>
          {!wsZero && (
            <div className="row-12" style={{ flexWrap: 'wrap' }}>
              <Field label="Gross sales ($)">
                <input type="text" className="input" value={wsGross} onChange={(e) => setWsGross(e.target.value)} style={{ width: 140 }} />
              </Field>
              <Field label="Marketplace ($)">
                <input type="text" className="input" value={wsMarketplace} onChange={(e) => setWsMarketplace(e.target.value)} style={{ width: 140 }} />
              </Field>
              <Field label="Exempt sales ($)">
                <input type="text" className="input" value={wsExempt} onChange={(e) => setWsExempt(e.target.value)} style={{ width: 140 }} />
              </Field>
              <Field label="Actual tax collected ($)">
                <input type="text" className="input" value={wsCollected} onChange={(e) => setWsCollected(e.target.value)} style={{ width: 160 }} />
              </Field>
            </div>
          )}
          <div className="row-8" style={{ justifyContent: 'flex-end' }}>
            <Button variant="outline" onClick={() => setWsOpen(false)}>Cancel</Button>
            <Button variant="primary" loading={savingWs} onClick={() => void handleSaveWorksheet()}>
              {wsZero ? 'Prepare $0 return' : 'Save worksheet'}
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  );
}

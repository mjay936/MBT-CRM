import { formatDate, formatMoneyCents } from '@muse/shared';
import { AlertTriangle, Calculator, CheckCircle2, FileCheck2, Plus, Send } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Modal, useToast } from '@/components/ui/Overlays';
import { AlertBanner, Button, EmptyState, Field, StatusBadge, TableSkeleton } from '@/components/ui/Primitives';
import { ApiClientError, apiFetch } from '@/lib/api';
import { useAuth } from '@/lib/auth';

interface SimpleClient {
  id: string;
  displayName: string;
}

interface SimpleStaff {
  id: string;
  name: string;
  role: string;
  active: boolean;
}

interface PayrollTaxFilingItem {
  id: string;
  clientId: string;
  clientName: string;
  taxYear: number;
  periodKind: 'monthly_deposit' | 'quarterly_941' | 'quarterly_state' | 'annual_940';
  periodKey: string;
  jurisdiction: string;
  runCount: number;
  grossWagesCents: number;
  fitwCents: number;
  ssEmployeeCents: number;
  ssEmployerCents: number;
  medicareEmployeeCents: number;
  medicareEmployerCents: number;
  futaCents: number;
  sutaCents: number;
  stateWithholdingCents: number;
  totalLiabilityCents: number;
  depositedCents: number;
  balanceDueCents: number;
  nextDayAlert: boolean;
  dueOn: string;
  status: 'draft' | 'ready_to_verify' | 'verified' | 'filed' | 'cancelled';
  preparerId: string;
  preparerName: string;
  verifierId: string;
  verifierName: string;
  confirmationRef: string | null;
  simulated: boolean;
}

interface TaxCalcPreview {
  rulesConfirmed: boolean;
  totals: {
    grossCents: number;
    fitwCents: number;
    ssEmployeeCents: number;
    ssEmployerCents: number;
    medicareEmployeeCents: number;
    medicareEmployerCents: number;
    additionalMedicareCents: number;
    stateWithholdingCents: number;
    futaCents: number;
    sutaCents: number;
    employeeTaxesCents: number;
    employerTaxesCents: number;
    deductionsCents: number;
    netCents: number;
    totalTaxLiabilityCents: number;
  };
}

const PERIOD_KIND_LABELS: Record<PayrollTaxFilingItem['periodKind'], string> = {
  monthly_deposit: 'Monthly Deposit',
  quarterly_941: 'Quarterly Form 941',
  quarterly_state: 'Quarterly State WH/SUTA',
  annual_940: 'Annual Form 940',
};

const FILING_STATUS_TONES: Record<PayrollTaxFilingItem['status'], 'gray' | 'amber' | 'purple' | 'green' | 'red'> = {
  draft: 'gray',
  ready_to_verify: 'purple',
  verified: 'amber',
  filed: 'green',
  cancelled: 'red',
};

const FILING_STATUS_LABELS: Record<PayrollTaxFilingItem['status'], string> = {
  draft: 'Draft',
  ready_to_verify: 'Ready to verify',
  verified: 'Verified',
  filed: 'Filed (Simulated)',
  cancelled: 'Cancelled',
};

export function PayrollTaxesTab({
  mode,
  clientIdFilter,
}: {
  mode: 'filings' | 'calculator';
  clientIdFilter?: string;
}) {
  const { session } = useAuth();
  const toast = useToast();
  const canCreate = ['administrator', 'partner', 'lead', 'finance'].includes(session?.user.role ?? '');

  const [filings, setFilings] = useState<PayrollTaxFilingItem[] | null>(null);
  const [clients, setClients] = useState<SimpleClient[]>([]);
  const [staff, setStaff] = useState<SimpleStaff[]>([]);

  // Generate filing modal
  const [genOpen, setGenOpen] = useState(false);
  const [genClientId, setGenClientId] = useState(clientIdFilter ?? '');
  const [genYear, setGenYear] = useState(2026);
  const [genKind, setGenKind] = useState<PayrollTaxFilingItem['periodKind']>('quarterly_941');
  const [genKey, setGenKey] = useState('2026-Q1');
  const [genPrep, setGenPrep] = useState('');
  const [genVer, setGenVer] = useState('');
  const [generating, setGenerating] = useState(false);

  // Tax calculator state
  const [calcClientId, setCalcClientId] = useState(clientIdFilter ?? '');
  const [calcEmpLabel, setCalcEmpLabel] = useState('Employee #1');
  const [calcGrossDollars, setCalcGrossDollars] = useState('8500');
  const [calcYtdDollars, setCalcYtdDollars] = useState('180000');
  const [calcPreTaxDollars, setCalcPreTaxDollars] = useState('500');
  const [calcResult, setCalcResult] = useState<TaxCalcPreview | null>(null);
  const [calculating, setCalculating] = useState(false);

  const loadFilings = useCallback(async () => {
    try {
      const qs = new URLSearchParams();
      if (clientIdFilter) qs.set('clientId', clientIdFilter);
      const res = await apiFetch<{ items: PayrollTaxFilingItem[] }>(`/api/payroll/tax-filings?${qs.toString()}`);
      setFilings(res.items);
    } catch {
      setFilings([]);
      toast.showError("Payroll tax filings couldn't load.");
    }
  }, [clientIdFilter, toast]);

  useEffect(() => {
    if (mode === 'filings') {
      void loadFilings();
    }
  }, [mode, loadFilings]);

  useEffect(() => {
    void apiFetch<{ items: SimpleClient[] }>('/api/clients?pageSize=100')
      .then((res) => {
        setClients(res.items);
        if (!genClientId && res.items[0]) setGenClientId(res.items[0].id);
        if (!calcClientId && res.items[0]) setCalcClientId(res.items[0].id);
      })
      .catch(() => {});
    void apiFetch<{ items: SimpleStaff[] }>('/api/staff')
      .then((res) => {
        const active = res.items.filter((s) => s.active);
        setStaff(active);
        if (!genPrep && active[0]) setGenPrep(active[0].id);
        if (!genVer && active[1]) setGenVer(active[1].id);
      })
      .catch(() => {});
  }, [genClientId, calcClientId, genPrep, genVer]);

  const handleGenerate = async () => {
    if (genPrep === genVer) {
      toast.showError('Rule 2.10: The preparer can never verify the same payroll tax filing.');
      return;
    }
    setGenerating(true);
    try {
      await apiFetch('/api/payroll/tax-filings/generate', {
        method: 'POST',
        body: JSON.stringify({
          clientId: genClientId,
          taxYear: genYear,
          periodKind: genKind,
          periodKey: genKey,
          preparerId: genPrep,
          verifierId: genVer,
        }),
      });
      setGenOpen(false);
      toast.showSuccess('Payroll tax filing generated from verified/released runs.');
      void loadFilings();
    } catch (err) {
      toast.showError(err instanceof ApiClientError ? err.message : 'Could not generate filing.');
    } finally {
      setGenerating(false);
    }
  };

  const handleTransition = async (
    id: string,
    action: 'send_for_verification' | 'verify' | 'file'
  ) => {
    try {
      await apiFetch(`/api/payroll/tax-filings/${id}/transition`, {
        method: 'POST',
        body: JSON.stringify({ action }),
      });
      toast.showSuccess(
        action === 'send_for_verification'
          ? 'Sent for independent verification.'
          : action === 'verify'
            ? 'Payroll tax filing verified.'
            : 'Simulated e-file & deposit recorded.'
      );
      void loadFilings();
    } catch (err) {
      toast.showError(err instanceof ApiClientError ? err.message : 'Action failed.');
    }
  };

  const handleCalculate = async () => {
    if (!calcClientId) {
      toast.showError('Select a client first.');
      return;
    }
    setCalculating(true);
    try {
      const res = await apiFetch<TaxCalcPreview>('/api/payroll/tax-calculate-preview', {
        method: 'POST',
        body: JSON.stringify({
          clientId: calcClientId,
          taxYear: 2026,
          lines: [
            {
              employeeLabel: calcEmpLabel || 'Employee #1',
              grossCents: Math.round((Number(calcGrossDollars) || 0) * 100),
              ytdGrossCents: Math.round((Number(calcYtdDollars) || 0) * 100),
              preTaxDeductionsCents: Math.round((Number(calcPreTaxDollars) || 0) * 100),
            },
          ],
        }),
      });
      setCalcResult(res);
    } catch (err) {
      toast.showError(err instanceof ApiClientError ? err.message : 'Calculation failed.');
    } finally {
      setCalculating(false);
    }
  };

  if (mode === 'calculator') {
    return (
      <div className="card stack-16" style={{ maxWidth: 720 }}>
        <div className="row-8">
          <Calculator size={18} strokeWidth={1.75} aria-hidden="true" />
          <h3 className="t-section">Per-Run Payroll Tax Calculator (2026 Whole-Cent Engine)</h3>
        </div>
        <p className="t-help">
          Computes FITW, Social Security (with annual wage base cap), Medicare + Additional Medicare (0.9% over $200k YTD), FUTA, SUTA, and State Withholding.
        </p>

        <div className="row-12" style={{ flexWrap: 'wrap', alignItems: 'flex-end' }}>
          {!clientIdFilter && (
            <Field label="Client">
              <select
                className="input"
                value={calcClientId}
                onChange={(e) => setCalcClientId(e.target.value)}
                style={{ width: 220 }}
              >
                {clients.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.displayName}
                  </option>
                ))}
              </select>
            </Field>
          )}
          <Field label="Employee label">
            <input
              type="text"
              className="input"
              value={calcEmpLabel}
              onChange={(e) => setCalcEmpLabel(e.target.value)}
              style={{ width: 160 }}
            />
          </Field>
          <Field label="Current gross ($)">
            <input
              type="text"
              className="input"
              value={calcGrossDollars}
              onChange={(e) => setCalcGrossDollars(e.target.value)}
              style={{ width: 140 }}
            />
          </Field>
          <Field label="Prior YTD gross ($)">
            <input
              type="text"
              className="input"
              value={calcYtdDollars}
              onChange={(e) => setCalcYtdDollars(e.target.value)}
              style={{ width: 150 }}
            />
          </Field>
          <Field label="Pre-tax 401k/§125 ($)">
            <input
              type="text"
              className="input"
              value={calcPreTaxDollars}
              onChange={(e) => setCalcPreTaxDollars(e.target.value)}
              style={{ width: 150 }}
            />
          </Field>
        </div>

        <div>
          <Button variant="primary" loading={calculating} onClick={() => void handleCalculate()}>
            Calculate taxes
          </Button>
        </div>

        {calcResult && (
          <div className="stack-12" style={{ borderTop: '1px solid var(--divider)', paddingTop: 12 }}>
            <div className="row-24" style={{ flexWrap: 'wrap' }}>
              <div>
                <div className="t-help">FITW</div>
                <div className="t-label tabular">{formatMoneyCents(calcResult.totals.fitwCents)}</div>
              </div>
              <div>
                <div className="t-help">SS (EE / ER)</div>
                <div className="t-label tabular">
                  {formatMoneyCents(calcResult.totals.ssEmployeeCents)} / {formatMoneyCents(calcResult.totals.ssEmployerCents)}
                </div>
              </div>
              <div>
                <div className="t-help">Medicare (+Add&apos;l)</div>
                <div className="t-label tabular">
                  {formatMoneyCents(calcResult.totals.medicareEmployeeCents + calcResult.totals.additionalMedicareCents)}
                </div>
              </div>
              <div>
                <div className="t-help">State WH / SUTA / FUTA</div>
                <div className="t-label tabular">
                  {formatMoneyCents(calcResult.totals.stateWithholdingCents)} / {formatMoneyCents(calcResult.totals.sutaCents)} / {formatMoneyCents(calcResult.totals.futaCents)}
                </div>
              </div>
              <div>
                <div className="t-help">Employee net pay</div>
                <div className="t-section tabular">{formatMoneyCents(calcResult.totals.netCents)}</div>
              </div>
            </div>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="stack-16">
      <AlertBanner tone="blue">
        Monthly EFTPS deposits, Quarterly Form 941, State WH/SUTA, and Annual Form 940 are <strong>simulated</strong> (no live ACH/e-file).
        Preparers can never verify their own filing (Rule 2.10).
      </AlertBanner>

      {canCreate && (
        <div className="row-between">
          <span className="t-help">Aggregates verified and released payroll runs by deposit/return period.</span>
          <Button variant="primary" onClick={() => setGenOpen(true)}>
            <Plus size={16} strokeWidth={1.75} aria-hidden="true" />
            Generate tax filing
          </Button>
        </div>
      )}

      {!filings ? (
        <TableSkeleton rows={4} columns={7} />
      ) : filings.length === 0 ? (
        <EmptyState
          title="No monthly or quarterly payroll tax filings yet."
          description="Generate a monthly deposit, Form 941, state quarterly return, or Form 940 from verified payroll runs."
        />
      ) : (
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                {!clientIdFilter && <th>Client</th>}
                <th>Period</th>
                <th>Jurisdiction</th>
                <th>Due date</th>
                <th className="num">Gross wages</th>
                <th className="num">Total liability</th>
                <th>Preparer / Verifier</th>
                <th>Status</th>
                <th className="num">Actions</th>
              </tr>
            </thead>
            <tbody>
              {filings.map((f) => {
                const isPreparer = session?.user.id === f.preparerId;
                return (
                  <tr key={f.id}>
                    {!clientIdFilter && <td className="t-label">{f.clientName}</td>}
                    <td>
                      <div className="t-label">{PERIOD_KIND_LABELS[f.periodKind]}</div>
                      <div className="t-help tabular">
                        {f.periodKey} · {f.runCount} run(s)
                      </div>
                    </td>
                    <td>
                      <StatusBadge tone={f.jurisdiction === 'FED' ? 'blue' : 'gray'} label={f.jurisdiction} />
                    </td>
                    <td className="tabular">{formatDate(f.dueOn)}</td>
                    <td className="num tabular">{formatMoneyCents(f.grossWagesCents)}</td>
                    <td className="num tabular">
                      <div>{formatMoneyCents(f.totalLiabilityCents)}</div>
                      {f.nextDayAlert && (
                        <div className="row-4 t-help" style={{ color: 'var(--red-text)', justifyContent: 'flex-end' }}>
                          <AlertTriangle size={12} strokeWidth={1.75} />
                          $100k next-day rule
                        </div>
                      )}
                    </td>
                    <td>
                      <div className="t-label">{f.preparerName}</div>
                      <div className="t-help">Verify: {f.verifierName}</div>
                    </td>
                    <td>
                      <div className="stack-4">
                        <StatusBadge tone={FILING_STATUS_TONES[f.status]} label={FILING_STATUS_LABELS[f.status]} />
                        {f.confirmationRef && <span className="t-help tabular">{f.confirmationRef}</span>}
                      </div>
                    </td>
                    <td className="num">
                      {f.status === 'draft' && (
                        <Button variant="outline" onClick={() => void handleTransition(f.id, 'send_for_verification')}>
                          <Send size={14} strokeWidth={1.75} aria-hidden="true" />
                          Send to verify
                        </Button>
                      )}
                      {f.status === 'ready_to_verify' && !isPreparer && (
                        <Button variant="primary" onClick={() => void handleTransition(f.id, 'verify')}>
                          <CheckCircle2 size={14} strokeWidth={1.75} aria-hidden="true" />
                          Verify
                        </Button>
                      )}
                      {f.status === 'ready_to_verify' && isPreparer && (
                        <span className="t-help">Waiting on {f.verifierName}</span>
                      )}
                      {f.status === 'verified' && (
                        <Button variant="primary" onClick={() => void handleTransition(f.id, 'file')}>
                          <FileCheck2 size={14} strokeWidth={1.75} aria-hidden="true" />
                          Simulate file &amp; deposit
                        </Button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <Modal open={genOpen} title="Generate payroll tax filing" width={560} onClose={() => setGenOpen(false)}>
        <div className="stack-16">
          {!clientIdFilter && (
            <Field label="Client">
              <select className="input" value={genClientId} onChange={(e) => setGenClientId(e.target.value)}>
                {clients.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.displayName}
                  </option>
                ))}
              </select>
            </Field>
          )}
          <div className="row-12">
            <Field label="Filing type">
              <select
                className="input"
                value={genKind}
                onChange={(e) => {
                  const k = e.target.value as PayrollTaxFilingItem['periodKind'];
                  setGenKind(k);
                  if (k === 'monthly_deposit') setGenKey(`${genYear}-01`);
                  else if (k === 'annual_940') setGenKey(`${genYear}`);
                  else setGenKey(`${genYear}-Q1`);
                }}
              >
                <option value="monthly_deposit">Monthly Deposit (EFTPS)</option>
                <option value="quarterly_941">Quarterly Form 941</option>
                <option value="quarterly_state">Quarterly State WH / SUTA</option>
                <option value="annual_940">Annual Form 940 (FUTA)</option>
              </select>
            </Field>
            <Field label="Tax year">
              <input
                type="number"
                className="input"
                value={genYear}
                onChange={(e) => setGenYear(Number(e.target.value) || 2026)}
                style={{ width: 110 }}
              />
            </Field>
            <Field label="Period key (e.g. 2026-Q1 or 2026-01)">
              <input
                type="text"
                className="input"
                value={genKey}
                onChange={(e) => setGenKey(e.target.value)}
                style={{ width: 150 }}
              />
            </Field>
          </div>
          <div className="row-12">
            <Field label="Preparer">
              <select className="input" value={genPrep} onChange={(e) => setGenPrep(e.target.value)}>
                {staff.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Verifier (must differ from Preparer)">
              <select className="input" value={genVer} onChange={(e) => setGenVer(e.target.value)}>
                {staff.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </Field>
          </div>
          <div className="row-8" style={{ justifyContent: 'flex-end' }}>
            <Button variant="outline" onClick={() => setGenOpen(false)}>
              Cancel
            </Button>
            <Button variant="primary" loading={generating} onClick={() => void handleGenerate()}>
              Generate filing
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  );
}

import { formatDate, formatMoneyCents, todayInFirmTz } from '@muse/shared';
import { Briefcase, CalendarCheck2, CheckCircle2, Plus, Sparkles } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Modal, useToast } from '@/components/ui/Overlays';
import { AlertBanner, Button, EmptyState, Field, StatusBadge, TableSkeleton } from '@/components/ui/Primitives';
import { ApiClientError, apiFetch } from '@/lib/api';

interface SimpleClient {
  id: string;
  displayName: string;
}

interface TaxScenarioItem {
  id: string;
  name: string;
  isBaseline: boolean;
  entityStructure: 'sole_prop' | 's_corp' | 'c_corp';
  w2WagesCents: number;
  businessNetIncomeCents: number;
  reasonableCompCents: number;
  section179Cents: number;
  retirementContribCents: number;
  ptetElectionCents: number;
  rothConversionCents: number;
  qbiDeductionCents: number;
  taxableIncomeCents: number;
  federalIncomeTaxCents: number;
  seOrPayrollTaxCents: number;
  niitTaxCents: number;
  stateTaxCents: number;
  totalTaxCents: number;
  effectiveRateBp: number;
  marginalRateBp: number;
  savingsVsBaselineCents: number;
  safeHarborCents: number;
  linkedProjectId: string | null;
}

interface EstimatedVoucherItem {
  id: string;
  jurisdiction: string;
  quarter: 'Q1' | 'Q2' | 'Q3' | 'Q4' | 'YE_BAL';
  dueOn: string;
  recommendedCents: number;
  paidCents: number;
  paidOn: string | null;
  confirmationRef: string | null;
  status: 'scheduled' | 'paid' | 'waived';
}

interface TaxPlanItem {
  id: string;
  clientId: string;
  clientName: string;
  taxYear: number;
  title: string;
  filingStatus: 'single' | 'mfj';
  status: string;
  scenarios: TaxScenarioItem[];
  vouchers: EstimatedVoucherItem[];
}

export function TaxPlanningPage() {
  const toast = useToast();
  const [plans, setPlans] = useState<TaxPlanItem[] | null>(null);
  const [selectedPlanId, setSelectedPlanId] = useState<string>('');
  const [clients, setClients] = useState<SimpleClient[]>([]);

  // New plan modal
  const [planOpen, setPlanOpen] = useState(false);
  const [newClientId, setNewClientId] = useState('');
  const [newTitle, setNewTitle] = useState('2026 Year-End Tax Plan');
  const [newYear, setNewYear] = useState(2026);
  const [newStatus, setNewStatus] = useState<'single' | 'mfj'>('mfj');
  const [baseW2, setBaseW2] = useState('120000');
  const [baseBiz, setBaseBiz] = useState('250000');
  const [creatingPlan, setCreatingPlan] = useState(false);

  // Add scenario modal
  const [scenOpen, setScenOpen] = useState(false);
  const [scenName, setScenName] = useState('Plan A: S-Corp + Solo 401(k)');
  const [scenEntity, setScenEntity] = useState<'sole_prop' | 's_corp' | 'c_corp'>('s_corp');
  const [scenComp, setScenComp] = useState('95000');
  const [scen179, setScen179] = useState('25000');
  const [scenRetire, setScenRetire] = useState('45000');
  const [scenPtet, setScenPtet] = useState('12000');
  const [savingScen, setSavingScen] = useState(false);

  // Record payment modal
  const [payVoucher, setPayVoucher] = useState<EstimatedVoucherItem | null>(null);
  const [payDollars, setPayDollars] = useState('');
  const [payDate, setPayDate] = useState(todayInFirmTz());
  const [payRef, setPayRef] = useState('');

  const loadPlans = useCallback(async () => {
    try {
      const res = await apiFetch<{ items: TaxPlanItem[] }>('/api/tax-plans');
      setPlans(res.items);
      if (res.items.length > 0 && !res.items.some((p) => p.id === selectedPlanId)) {
        setSelectedPlanId(res.items[0].id);
      }
    } catch {
      setPlans([]);
      toast.showError("Tax plans couldn't load.");
    }
  }, [selectedPlanId, toast]);

  useEffect(() => {
    void loadPlans();
    void apiFetch<{ items: SimpleClient[] }>('/api/clients?pageSize=100')
      .then((res) => {
        setClients(res.items);
        if (res.items[0]) setNewClientId(res.items[0].id);
      })
      .catch(() => {});
  }, [loadPlans]);

  const activePlan = plans?.find((p) => p.id === selectedPlanId) ?? plans?.[0] ?? null;

  const handleCreatePlan = async () => {
    if (!newClientId) return;
    setCreatingPlan(true);
    try {
      const created = await apiFetch<TaxPlanItem>('/api/tax-plans', {
        method: 'POST',
        body: JSON.stringify({
          clientId: newClientId,
          taxYear: newYear,
          title: newTitle,
          filingStatus: newStatus,
          baseline: {
            w2WagesCents: Math.round((Number(baseW2) || 0) * 100),
            businessNetIncomeCents: Math.round((Number(baseBiz) || 0) * 100),
            entityStructure: 'sole_prop',
          },
        }),
      });
      setPlanOpen(false);
      setSelectedPlanId(created.id);
      toast.showSuccess('Tax plan created with Baseline projection.');
      void loadPlans();
    } catch (err) {
      toast.showError(err instanceof ApiClientError ? err.message : 'Could not create tax plan.');
    } finally {
      setCreatingPlan(false);
    }
  };

  const handleAddScenario = async () => {
    if (!activePlan) return;
    const base = activePlan.scenarios[0];
    setSavingScen(true);
    try {
      await apiFetch(`/api/tax-plans/${activePlan.id}/scenarios`, {
        method: 'POST',
        body: JSON.stringify({
          name: scenName,
          w2WagesCents: base?.w2WagesCents ?? 0,
          businessNetIncomeCents: base?.businessNetIncomeCents ?? 0,
          entityStructure: scenEntity,
          reasonableCompCents: Math.round((Number(scenComp) || 0) * 100),
          section179Cents: Math.round((Number(scen179) || 0) * 100),
          retirementContribCents: Math.round((Number(scenRetire) || 0) * 100),
          ptetElectionCents: Math.round((Number(scenPtet) || 0) * 100),
        }),
      });
      setScenOpen(false);
      toast.showSuccess('Strategy scenario added.');
      void loadPlans();
    } catch (err) {
      toast.showError(err instanceof ApiClientError ? err.message : 'Could not add scenario.');
    } finally {
      setSavingScen(false);
    }
  };

  const handlePushProject = async (scenarioId: string) => {
    if (!activePlan) return;
    try {
      const res = await apiFetch<{ projectId: string; alreadyExisted: boolean }>(
        `/api/tax-plans/${activePlan.id}/scenarios/${scenarioId}/push-project`,
        { method: 'POST', body: JSON.stringify({}) }
      );
      toast.showSuccess(res.alreadyExisted ? 'Opened existing action project.' : 'Action plan pushed to Projects.');
      void loadPlans();
    } catch (err) {
      toast.showError(err instanceof ApiClientError ? err.message : 'Could not push to Projects.');
    }
  };

  const handleGenVouchers = async (scenarioId: string) => {
    if (!activePlan) return;
    try {
      await apiFetch(`/api/tax-plans/${activePlan.id}/scenarios/${scenarioId}/vouchers`, {
        method: 'POST',
        body: JSON.stringify({}),
      });
      toast.showSuccess('Safe-harbor Q1–Q4 & Year-End tax payment schedule generated.');
      void loadPlans();
    } catch (err) {
      toast.showError(err instanceof ApiClientError ? err.message : 'Could not generate vouchers.');
    }
  };

  const handlePayVoucher = async () => {
    if (!payVoucher) return;
    try {
      await apiFetch(`/api/tax-vouchers/${payVoucher.id}/pay`, {
        method: 'POST',
        body: JSON.stringify({
          paidCents: Math.round((Number(payDollars) || 0) * 100),
          paidOn: payDate,
          confirmationRef: payRef || `IRS-EFTPS-${Date.now().toString().slice(-6)}`,
        }),
      });
      setPayVoucher(null);
      toast.showSuccess('Client tax payment recorded.');
      void loadPlans();
    } catch (err) {
      toast.showError(err instanceof ApiClientError ? err.message : 'Could not record payment.');
    }
  };

  return (
    <div className="stack-24">
      <div className="row-between">
        <div>
          <h2 className="t-page">Tax Planning &amp; Client Tax Payments</h2>
          <p className="t-body t-muted">
            Business &amp; Individual scenario modeling, §199A QBI, S-Corp vs. Sole Prop, Push-to-Projects, and Safe-Harbor Q1–Q4 vouchers.
          </p>
        </div>
        <Button variant="primary" onClick={() => setPlanOpen(true)}>
          <Plus size={16} strokeWidth={1.75} aria-hidden="true" />
          New tax plan
        </Button>
      </div>

      <AlertBanner tone="blue">
        Projections use whole-cent math from Settings &gt; Tax Rules and exclude firm advisory fees from Leads and Associates (Rule 2.15).
      </AlertBanner>

      {!plans ? (
        <TableSkeleton rows={4} columns={5} />
      ) : plans.length === 0 ? (
        <EmptyState
          title="No tax plans yet."
          description="Create a Business + Individual tax plan to compare scenarios and generate Q1–Q4 estimated payment vouchers."
          action={<Button variant="primary" onClick={() => setPlanOpen(true)}>New tax plan</Button>}
        />
      ) : (
        <div className="stack-24">
          <div className="row-12" style={{ flexWrap: 'wrap', alignItems: 'center' }}>
            <select
              className="input"
              aria-label="Select tax plan"
              value={activePlan?.id ?? ''}
              onChange={(e) => setSelectedPlanId(e.target.value)}
              style={{ maxWidth: 420 }}
            >
              {plans.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.clientName} — {p.title} ({p.taxYear})
                </option>
              ))}
            </select>
            {activePlan && (
              <Button variant="outline" onClick={() => setScenOpen(true)}>
                <Sparkles size={16} strokeWidth={1.75} aria-hidden="true" />
                Add strategy scenario
              </Button>
            )}
          </div>

          {activePlan && (
            <>
              {/* Side-by-Side Scenario Comparison */}
              <div className="table-wrap">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Scenario</th>
                      <th>Entity</th>
                      <th className="num">QBI (§199A)</th>
                      <th className="num">Fed Income Tax</th>
                      <th className="num">SE / FICA Tax</th>
                      <th className="num">Total Tax</th>
                      <th className="num">Savings vs. Base</th>
                      <th className="num">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {activePlan.scenarios.map((s) => (
                      <tr key={s.id}>
                        <td>
                          <div className="t-label">{s.name}</div>
                          <div className="t-help tabular">
                            Eff {(s.effectiveRateBp / 100).toFixed(1)}% · Marg {(s.marginalRateBp / 100).toFixed(0)}%
                          </div>
                        </td>
                        <td>
                          <StatusBadge tone={s.isBaseline ? 'gray' : 'blue'} label={s.entityStructure.replace('_', '-').toUpperCase()} />
                        </td>
                        <td className="num tabular">{formatMoneyCents(s.qbiDeductionCents)}</td>
                        <td className="num tabular">{formatMoneyCents(s.federalIncomeTaxCents)}</td>
                        <td className="num tabular">{formatMoneyCents(s.seOrPayrollTaxCents)}</td>
                        <td className="num tabular t-label">{formatMoneyCents(s.totalTaxCents)}</td>
                        <td className="num tabular">
                          {s.isBaseline ? (
                            <span className="t-help">Baseline</span>
                          ) : (
                            <StatusBadge
                              tone={s.savingsVsBaselineCents > 0 ? 'green' : 'gray'}
                              label={formatMoneyCents(s.savingsVsBaselineCents)}
                            />
                          )}
                        </td>
                        <td className="num">
                          <div className="row-8" style={{ justifyContent: 'flex-end' }}>
                            {s.linkedProjectId ? (
                              <Link to={`/projects/${s.linkedProjectId}`} className="t-help" style={{ color: 'var(--brand)' }}>
                                Open project
                              </Link>
                            ) : (
                              <Button variant="outline" onClick={() => void handlePushProject(s.id)}>
                                <Briefcase size={14} strokeWidth={1.75} aria-hidden="true" />
                                Push to project
                              </Button>
                            )}
                            <Button variant="outline" onClick={() => void handleGenVouchers(s.id)}>
                              <CalendarCheck2 size={14} strokeWidth={1.75} aria-hidden="true" />
                              Set Q1–Q4
                            </Button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {/* Estimated Tax Vouchers & Year-End Balance Payment */}
              <div className="stack-12">
                <h3 className="t-section">Client Tax Payments &amp; Safe-Harbor Vouchers</h3>
                {activePlan.vouchers.length === 0 ? (
                  <p className="t-help">Click &quot;Set Q1–Q4&quot; on any scenario above to generate the quarterly &amp; year-end payment schedule.</p>
                ) : (
                  <div className="table-wrap">
                    <table className="data-table">
                      <thead>
                        <tr>
                          <th>Quarter</th>
                          <th>Jurisdiction</th>
                          <th>Due date</th>
                          <th className="num">Recommended</th>
                          <th className="num">Paid</th>
                          <th>Status</th>
                          <th className="num">Action</th>
                        </tr>
                      </thead>
                      <tbody>
                        {activePlan.vouchers.map((v) => (
                          <tr key={v.id}>
                            <td className="t-label">{v.quarter === 'YE_BAL' ? 'Year-End Balance' : v.quarter}</td>
                            <td><StatusBadge tone="blue" label={v.jurisdiction} /></td>
                            <td className="tabular">{formatDate(v.dueOn)}</td>
                            <td className="num tabular">{formatMoneyCents(v.recommendedCents)}</td>
                            <td className="num tabular">{formatMoneyCents(v.paidCents)}</td>
                            <td>
                              <div className="stack-4">
                                <StatusBadge tone={v.status === 'paid' ? 'green' : 'amber'} label={v.status} />
                                {v.confirmationRef && <span className="t-help tabular">{v.confirmationRef}</span>}
                              </div>
                            </td>
                            <td className="num">
                              {v.status !== 'paid' && (
                                <Button
                                  variant="outline"
                                  onClick={() => {
                                    setPayVoucher(v);
                                    setPayDollars((v.recommendedCents / 100).toFixed(2));
                                    setPayRef('');
                                  }}
                                >
                                  <CheckCircle2 size={14} strokeWidth={1.75} aria-hidden="true" />
                                  Record payment
                                </Button>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      )}

      {/* New Tax Plan Modal */}
      <Modal open={planOpen} title="New business & individual tax plan" width={560} onClose={() => setPlanOpen(false)}>
        <div className="stack-16">
          <Field label="Client">
            <select className="input" value={newClientId} onChange={(e) => setNewClientId(e.target.value)}>
              {clients.map((c) => (
                <option key={c.id} value={c.id}>{c.displayName}</option>
              ))}
            </select>
          </Field>
          <div className="row-12">
            <Field label="Plan title">
              <input type="text" className="input" value={newTitle} onChange={(e) => setNewTitle(e.target.value)} style={{ width: 240 }} />
            </Field>
            <Field label="Tax year">
              <input type="number" className="input" value={newYear} onChange={(e) => setNewYear(Number(e.target.value) || 2026)} style={{ width: 100 }} />
            </Field>
            <Field label="Filing status">
              <select className="input" value={newStatus} onChange={(e) => setNewStatus(e.target.value as 'single' | 'mfj')}>
                <option value="mfj">MFJ</option>
                <option value="single">Single</option>
              </select>
            </Field>
          </div>
          <div className="row-12">
            <Field label="Baseline W-2 wages ($)">
              <input type="text" className="input" value={baseW2} onChange={(e) => setBaseW2(e.target.value)} />
            </Field>
            <Field label="Baseline business net ($)">
              <input type="text" className="input" value={baseBiz} onChange={(e) => setBaseBiz(e.target.value)} />
            </Field>
          </div>
          <div className="row-8" style={{ justifyContent: 'flex-end' }}>
            <Button variant="outline" onClick={() => setPlanOpen(false)}>Cancel</Button>
            <Button variant="primary" loading={creatingPlan} onClick={() => void handleCreatePlan()}>Create tax plan</Button>
          </div>
        </div>
      </Modal>

      {/* Add Strategy Scenario Modal */}
      <Modal open={scenOpen} title="Add strategy scenario" width={560} onClose={() => setScenOpen(false)}>
        <div className="stack-16">
          <div className="row-12">
            <Field label="Scenario name">
              <input type="text" className="input" value={scenName} onChange={(e) => setScenName(e.target.value)} style={{ width: 260 }} />
            </Field>
            <Field label="Entity structure">
              <select className="input" value={scenEntity} onChange={(e) => setScenEntity(e.target.value as 'sole_prop' | 's_corp' | 'c_corp')}>
                <option value="s_corp">S-Corp</option>
                <option value="sole_prop">Sole Prop / LLC</option>
                <option value="c_corp">C-Corp</option>
              </select>
            </Field>
          </div>
          <div className="row-12" style={{ flexWrap: 'wrap' }}>
            <Field label="Reasonable comp ($)">
              <input type="text" className="input" value={scenComp} onChange={(e) => setScenComp(e.target.value)} style={{ width: 150 }} />
            </Field>
            <Field label="§179 / Bonus ($)">
              <input type="text" className="input" value={scen179} onChange={(e) => setScen179(e.target.value)} style={{ width: 150 }} />
            </Field>
            <Field label="Solo 401k / SEP ($)">
              <input type="text" className="input" value={scenRetire} onChange={(e) => setScenRetire(e.target.value)} style={{ width: 150 }} />
            </Field>
            <Field label="PTET election ($)">
              <input type="text" className="input" value={scenPtet} onChange={(e) => setScenPtet(e.target.value)} style={{ width: 150 }} />
            </Field>
          </div>
          <div className="row-8" style={{ justifyContent: 'flex-end' }}>
            <Button variant="outline" onClick={() => setScenOpen(false)}>Cancel</Button>
            <Button variant="primary" loading={savingScen} onClick={() => void handleAddScenario()}>Calculate &amp; add</Button>
          </div>
        </div>
      </Modal>

      {/* Record Client Tax Payment Modal */}
      <Modal open={!!payVoucher} title="Record client tax payment" width={440} onClose={() => setPayVoucher(null)}>
        <div className="stack-16">
          <Field label="Paid amount ($)">
            <input type="text" className="input" value={payDollars} onChange={(e) => setPayDollars(e.target.value)} />
          </Field>
          <Field label="Payment date">
            <input type="date" className="input" value={payDate} onChange={(e) => setPayDate(e.target.value)} />
          </Field>
          <Field label="Confirmation reference">
            <input type="text" className="input" placeholder="e.g. IRS-EFTPS-982311" value={payRef} onChange={(e) => setPayRef(e.target.value)} />
          </Field>
          <div className="row-8" style={{ justifyContent: 'flex-end' }}>
            <Button variant="outline" onClick={() => setPayVoucher(null)}>Cancel</Button>
            <Button variant="primary" onClick={() => void handlePayVoucher()}>Save payment</Button>
          </div>
        </div>
      </Modal>
    </div>
  );
}

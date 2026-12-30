import {
  PAYROLL_FREQUENCY_LABELS,
  PAYROLL_RUN_STATUSES,
  PAYROLL_RUN_STATUS_LABELS,
  PAYROLL_RUN_STATUS_TONES,
  formatDate,
  formatMoneyCents,
  todayInFirmTz,
  type PayrollRunSummaryDTO,
  type PayrollScheduleDTO,
} from '@muse/shared';
import { Plus } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Modal, useToast } from '@/components/ui/Overlays';
import { AlertBanner, Button, EmptyState, StatusBadge, TableSkeleton } from '@/components/ui/Primitives';
import { ApiClientError, apiFetch } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { PayrollTaxesTab } from './PayrollTaxesTab';

interface SimpleClient { id: string; displayName: string; }
interface SimpleStaff { id: string; name: string; role: string; active: boolean; }

export function PayrollPage({ clientIdFilter }: { clientIdFilter?: string }) {
  const { session } = useAuth();
  const navigate = useNavigate();
  const toast = useToast();
  const toastRef = useRef(toast);
  toastRef.current = toast;

  const canCreate = ['administrator', 'partner', 'lead', 'finance'].includes(session?.user.role ?? '');

  const [tab, setTab] = useState<'runs' | 'schedules' | 'tax_filings' | 'tax_calc'>('runs');
  const [runs, setRuns] = useState<PayrollRunSummaryDTO[] | null>(null);
  const [schedules, setSchedules] = useState<PayrollScheduleDTO[]>([]);
  const [statusFilter, setStatusFilter] = useState('');
  const [windowFilter, setWindowFilter] = useState<'next30' | 'all'>('all');

  // New run modal
  const [createOpen, setCreateOpen] = useState(false);
  const [clients, setClients] = useState<SimpleClient[]>([]);
  const [staff, setStaff] = useState<SimpleStaff[]>([]);
  const [clientId, setClientId] = useState(clientIdFilter ?? '');
  const [kind, setKind] = useState<'regular' | 'extra'>('regular');
  const [periodStart, setPeriodStart] = useState(todayInFirmTz());
  const [periodEnd, setPeriodEnd] = useState(todayInFirmTz());
  const [payDate, setPayDate] = useState(todayInFirmTz());
  const [preparerId, setPreparerId] = useState('');
  const [verifierId, setVerifierId] = useState('');
  const [creating, setCreating] = useState(false);

  const loadRuns = useCallback(async () => {
    try {
      const qs = new URLSearchParams();
      if (clientIdFilter) qs.set('clientId', clientIdFilter);
      if (statusFilter) qs.set('status', statusFilter);
      qs.set('window', windowFilter);
      const res = await apiFetch<{ items: PayrollRunSummaryDTO[] }>(`/api/payroll?${qs.toString()}`);
      setRuns(res.items);
    } catch {
      setRuns([]);
      toastRef.current.showError("Payroll runs couldn't load. Try again.");
    }
  }, [clientIdFilter, statusFilter, windowFilter]);

  const loadSchedules = useCallback(async () => {
    try {
      const res = await apiFetch<{ items: PayrollScheduleDTO[] }>('/api/payroll/schedules');
      setSchedules(clientIdFilter ? res.items.filter((s) => s.clientId === clientIdFilter) : res.items);
    } catch {
      // ignore
    }
  }, [clientIdFilter]);

  useEffect(() => {
    void loadRuns();
  }, [loadRuns]);

  useEffect(() => {
    if (tab === 'schedules') void loadSchedules();
  }, [tab, loadSchedules]);

  const openCreateModal = async () => {
    setCreateOpen(true);
    try {
      const [cRes, sRes] = await Promise.all([
        apiFetch<{ items: SimpleClient[] }>('/api/clients?pageSize=100'),
        apiFetch<{ items: SimpleStaff[] }>('/api/staff'),
      ]);
      setClients(cRes.items);
      const activeStaff = sRes.items.filter((s) => s.active);
      setStaff(activeStaff);
      if (!clientId && cRes.items[0]) setClientId(cRes.items[0].id);
      if (!preparerId && activeStaff[0]) setPreparerId(activeStaff[0].id);
      if (!verifierId && activeStaff[1]) setVerifierId(activeStaff[1].id);
    } catch {
      toastRef.current.showError('Could not load client or staff lists.');
    }
  };

  const handleCreate = async () => {
    if (preparerId === verifierId) {
      toastRef.current.showError('Rule 2.10: The payroll preparer can never verify the same payroll.');
      return;
    }
    setCreating(true);
    try {
      const created = await apiFetch<{ id: string }>('/api/payroll', {
        method: 'POST',
        body: JSON.stringify({
          clientId,
          kind,
          periodStart,
          periodEnd,
          payDate,
          dueOn: payDate,
          preparerId,
          verifierId,
        }),
      });
      setCreateOpen(false);
      toastRef.current.showSuccess('Payroll run created.');
      navigate(`/payroll/${created.id}`);
    } catch (err) {
      toastRef.current.showError(err instanceof ApiClientError ? err.message : 'Could not create payroll run.');
    } finally {
      setCreating(false);
    }
  };

  return (
    <div className="stack-24">
      {!clientIdFilter ? (
        <div className="row-between">
          <div>
            <h2 className="t-page">Payroll</h2>
            <p className="t-body t-muted">
              Track payroll preparation, independent verification, and simulated release. No SSNs or bank numbers are stored.
            </p>
          </div>
          {canCreate && (
            <Button variant="primary" onClick={() => void openCreateModal()}>
              <Plus size={16} strokeWidth={1.75} aria-hidden="true" />
              New payroll run
            </Button>
          )}
        </div>
      ) : (
        <div className="row-between">
          <h3 className="t-card">Payroll runs</h3>
          {canCreate && (
            <Button variant="primary" onClick={() => void openCreateModal()}>
              <Plus size={16} strokeWidth={1.75} aria-hidden="true" />
              New payroll run
            </Button>
          )}
        </div>
      )}

      <AlertBanner tone="blue">
        Manual totals / CSV import only — no tax withholding is calculated and releasing is <strong>simulated</strong> (no money moves).
        Preparers can never verify their own payroll run.
      </AlertBanner>

      <div className="tabs" role="tablist">
        <button type="button" role="tab" aria-selected={tab === 'runs'} className={`tab-btn${tab === 'runs' ? ' active' : ''}`} onClick={() => setTab('runs')}>
          Payroll runs
        </button>
        <button type="button" role="tab" aria-selected={tab === 'schedules'} className={`tab-btn${tab === 'schedules' ? ' active' : ''}`} onClick={() => setTab('schedules')}>
          Pay schedules
        </button>
        <button type="button" role="tab" aria-selected={tab === 'tax_filings'} className={`tab-btn${tab === 'tax_filings' ? ' active' : ''}`} onClick={() => setTab('tax_filings')}>
          Monthly &amp; Quarterly Taxes
        </button>
        <button type="button" role="tab" aria-selected={tab === 'tax_calc'} className={`tab-btn${tab === 'tax_calc' ? ' active' : ''}`} onClick={() => setTab('tax_calc')}>
          Tax calculator
        </button>
      </div>

      {tab === 'tax_filings' ? (
        <PayrollTaxesTab mode="filings" clientIdFilter={clientIdFilter} />
      ) : tab === 'tax_calc' ? (
        <PayrollTaxesTab mode="calculator" clientIdFilter={clientIdFilter} />
      ) : tab === 'runs' ? (
        <div className="stack-16">
          <div className="row-8" style={{ flexWrap: 'wrap' }}>
            <select className="select" style={{ width: 180 }} value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
              <option value="">All statuses</option>
              {PAYROLL_RUN_STATUSES.map((s) => (
                <option key={s} value={s}>{PAYROLL_RUN_STATUS_LABELS[s]}</option>
              ))}
            </select>
            <select className="select" style={{ width: 160 }} value={windowFilter} onChange={(e) => setWindowFilter(e.target.value as 'next30' | 'all')}>
              <option value="all">All dates</option>
              <option value="next30">Next 30 days</option>
            </select>
          </div>

          {!runs ? (
            <TableSkeleton rows={4} columns={7} />
          ) : runs.length === 0 ? (
            <EmptyState
              title="No payroll runs found."
              description="Create a draft payroll run or adjust your filters."
            />
          ) : (
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    {!clientIdFilter && <th>Client</th>}
                    <th>Pay period</th>
                    <th>Pay date</th>
                    <th style={{ textAlign: 'right' }}>Employees</th>
                    <th style={{ textAlign: 'right' }}>Net pay (client)</th>
                    <th>Preparer / Verifier</th>
                    <th>Status</th>
                    <th>Next action</th>
                  </tr>
                </thead>
                <tbody>
                  {runs.map((r) => (
                    <tr key={r.id} style={{ cursor: 'pointer' }} onClick={() => navigate(`/payroll/${r.id}`)}>
                      {!clientIdFilter && (
                        <td>
                          <Link to={`/clients/${r.clientId}`} onClick={(e) => e.stopPropagation()}>
                            {r.clientName}
                          </Link>
                        </td>
                      )}
                      <td className="tabular">
                        {formatDate(r.periodStart)} – {formatDate(r.periodEnd)}
                        {r.kind === 'extra' && <span className="t-help"> · Extra run</span>}
                      </td>
                      <td className="tabular">{formatDate(r.payDate)}</td>
                      <td style={{ textAlign: 'right' }} className="tabular">{r.employeeCount}</td>
                      <td style={{ textAlign: 'right' }} className="tabular">{formatMoneyCents(r.netCents)}</td>
                      <td>
                        <div className="t-label">{r.preparerName}</div>
                        <div className="t-help">Verify: {r.verifierName}</div>
                      </td>
                      <td>
                        <StatusBadge tone={PAYROLL_RUN_STATUS_TONES[r.status]} label={PAYROLL_RUN_STATUS_LABELS[r.status]} />
                      </td>
                      <td className="t-help">{r.nextAction}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      ) : (
        <div className="table-wrap">
          {schedules.length === 0 ? (
            <EmptyState title="No pay schedules yet." description="Pay schedules define frequency and default preparer/verifier pairs." />
          ) : (
            <table className="data-table">
              <thead>
                <tr>
                  <th>Client</th>
                  <th>Frequency</th>
                  <th>Due before pay</th>
                  <th>Preparer</th>
                  <th>Verifier</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {schedules.map((s) => (
                  <tr key={s.id}>
                    <td><Link to={`/clients/${s.clientId}`}>{s.clientName}</Link></td>
                    <td>{PAYROLL_FREQUENCY_LABELS[s.frequency]}</td>
                    <td className="tabular">{s.daysBeforePayDue} days</td>
                    <td>{s.preparerName}</td>
                    <td>{s.verifierName}</td>
                    <td><StatusBadge tone={s.active ? 'green' : 'gray'} label={s.active ? 'Active' : 'Paused'} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}

      {/* New Payroll Run Modal */}
      <Modal
        open={createOpen}
        title="New payroll run"
        width={560}
        onClose={() => setCreateOpen(false)}
        footer={
          <div className="row-8" style={{ justifyContent: 'flex-end' }}>
            <Button variant="outline" onClick={() => setCreateOpen(false)}>Cancel</Button>
            <Button variant="primary" disabled={creating || !clientId || !preparerId || !verifierId} onClick={() => void handleCreate()}>
              Create payroll run
            </Button>
          </div>
        }
      >
        <div className="stack-16">
          <div className="field">
            <label className="field-label" htmlFor="pr-client">Client</label>
            <select id="pr-client" className="select" value={clientId} onChange={(e) => setClientId(e.target.value)}>
              {clients.map((c) => <option key={c.id} value={c.id}>{c.displayName}</option>)}
            </select>
          </div>
          <div className="row-12">
            <div className="field" style={{ flex: 1 }}>
              <label className="field-label" htmlFor="pr-kind">Run type</label>
              <select id="pr-kind" className="select" value={kind} onChange={(e) => setKind(e.target.value as 'regular' | 'extra')}>
                <option value="regular">Regular</option>
                <option value="extra">Extra / correction</option>
              </select>
            </div>
            <div className="field" style={{ flex: 1 }}>
              <label className="field-label" htmlFor="pr-paydate">Pay date</label>
              <input id="pr-paydate" type="date" className="input" value={payDate} onChange={(e) => setPayDate(e.target.value)} />
            </div>
          </div>
          <div className="row-12">
            <div className="field" style={{ flex: 1 }}>
              <label className="field-label" htmlFor="pr-start">Period start</label>
              <input id="pr-start" type="date" className="input" value={periodStart} onChange={(e) => setPeriodStart(e.target.value)} />
            </div>
            <div className="field" style={{ flex: 1 }}>
              <label className="field-label" htmlFor="pr-end">Period end</label>
              <input id="pr-end" type="date" className="input" value={periodEnd} onChange={(e) => setPeriodEnd(e.target.value)} />
            </div>
          </div>
          <div className="row-12">
            <div className="field" style={{ flex: 1 }}>
              <label className="field-label" htmlFor="pr-prep">Preparer</label>
              <select id="pr-prep" className="select" value={preparerId} onChange={(e) => {
                const next = e.target.value;
                setPreparerId(next);
                if (verifierId === next) {
                  const other = staff.find((s) => s.id !== next);
                  if (other) setVerifierId(other.id);
                }
              }}>
                {staff.map((s) => <option key={s.id} value={s.id}>{s.name} ({s.role})</option>)}
              </select>
            </div>
            <div className="field" style={{ flex: 1 }}>
              <label className="field-label" htmlFor="pr-ver">Verifier (never the preparer)</label>
              <select id="pr-ver" className="select" value={verifierId} onChange={(e) => setVerifierId(e.target.value)}>
                {staff.filter((s) => s.id !== preparerId).map((s) => <option key={s.id} value={s.id}>{s.name} ({s.role})</option>)}
              </select>
            </div>
          </div>
        </div>
      </Modal>
    </div>
  );
}

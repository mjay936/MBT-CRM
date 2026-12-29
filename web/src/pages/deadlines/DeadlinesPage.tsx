import {
  DEADLINE_STATUSES,
  DEADLINE_STATUS_LABELS,
  DEADLINE_STATUS_TONES,
  formatDate,
  todayInFirmTz,
  type ClientDeadlineDTO,
  type DeadlineRuleDTO,
  type JurisdictionRuleSummary,
} from '@muse/shared';
import { CalendarClock, CheckCircle2, ExternalLink, Plus, RefreshCw, ShieldAlert } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Modal, useToast } from '@/components/ui/Overlays';
import { AlertBanner, Button, EmptyState, StatusBadge, TableSkeleton } from '@/components/ui/Primitives';
import { ApiClientError, apiFetch } from '@/lib/api';
import { useAuth } from '@/lib/auth';

interface RuleImpact {
  ruleId: string;
  authority: string;
  formName: string;
  affectedClients: number;
  openDeadlinesUpdated: number;
  filedDeadlinesProtected: number;
  linkedProjectsAffected: number;
}

export function DeadlinesPage({ clientIdFilter }: { clientIdFilter?: string }) {
  const { session } = useAuth();
  const navigate = useNavigate();
  const toast = useToast();
  const toastRef = useRef(toast);
  toastRef.current = toast;

  const isAdmin = session?.user.role === 'administrator';
  const canCreateProject = ['administrator', 'partner', 'lead', 'finance'].includes(session?.user.role ?? '');

  const [tab, setTab] = useState<'deadlines' | 'rules'>('deadlines');
  const [items, setItems] = useState<ClientDeadlineDTO[] | null>(null);
  const [search, setSearch] = useState('');
  const [authority, setAuthority] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [unconfirmedOnly, setUnconfirmedOnly] = useState(false);

  const [jurisdictions, setJurisdictions] = useState<JurisdictionRuleSummary[]>([]);
  const [jurTotals, setJurTotals] = useState<{ jurisdictions: number; confirmed: number; unconfirmed: number } | null>(null);
  const [rules, setRules] = useState<DeadlineRuleDTO[]>([]);

  // Extension modal
  const [extTarget, setExtTarget] = useState<ClientDeadlineDTO | null>(null);
  const [extDate, setExtDate] = useState(todayInFirmTz());
  const [extConf, setExtConf] = useState('');
  const [submittingExt, setSubmittingExt] = useState(false);

  // Rule impact modal
  const [ruleTarget, setRuleTarget] = useState<DeadlineRuleDTO | null>(null);
  const [impact, setImpact] = useState<RuleImpact | null>(null);
  const [confirmingRule, setConfirmingRule] = useState(false);

  const loadDeadlines = useCallback(async () => {
    try {
      const qs = new URLSearchParams();
      if (clientIdFilter) qs.set('clientId', clientIdFilter);
      if (search.trim()) qs.set('search', search.trim());
      if (authority.trim()) qs.set('authority', authority.trim());
      if (statusFilter) qs.set('status', statusFilter);
      if (unconfirmedOnly) qs.set('unconfirmedOnly', 'true');
      const res = await apiFetch<{ items: ClientDeadlineDTO[] }>(`/api/deadlines?${qs.toString()}`);
      setItems(res.items);
    } catch {
      setItems([]);
      toastRef.current.showError("Deadlines couldn't load. Try again.");
    }
  }, [clientIdFilter, search, authority, statusFilter, unconfirmedOnly]);

  const loadJurisdictions = useCallback(async () => {
    try {
      const res = await apiFetch<{
        items: JurisdictionRuleSummary[];
        totals: { jurisdictions: number; confirmed: number; unconfirmed: number };
      }>('/api/deadlines/jurisdictions');
      setJurisdictions(res.items);
      setJurTotals(res.totals);
      if (isAdmin && tab === 'rules') {
        const rRes = await apiFetch<{ items: DeadlineRuleDTO[] }>('/api/deadlines/rules');
        setRules(rRes.items);
      }
    } catch {
      // ignore
    }
  }, [isAdmin, tab]);

  useEffect(() => {
    void loadDeadlines();
  }, [loadDeadlines]);

  useEffect(() => {
    void loadJurisdictions();
  }, [loadJurisdictions]);

  const handleCreateProject = async (dl: ClientDeadlineDTO) => {
    try {
      const res = await apiFetch<{ projectId: string; alreadyLinked: boolean }>(`/api/deadlines/${dl.id}/create-project`, {
        method: 'POST',
        body: JSON.stringify({}),
      });
      toastRef.current.showSuccess(res.alreadyLinked ? 'Opened linked project.' : 'Project created from deadline.');
      navigate(`/projects/${res.projectId}`);
    } catch (err) {
      toastRef.current.showError(err instanceof ApiClientError ? err.message : 'Could not create project.');
    }
  };

  const handleMarkFiled = async (dl: ClientDeadlineDTO) => {
    try {
      await apiFetch(`/api/deadlines/${dl.id}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ status: 'filed', filedOn: todayInFirmTz() }),
      });
      toastRef.current.showSuccess(`Marked ${dl.authority} ${dl.formName} as filed.`);
      void loadDeadlines();
    } catch (err) {
      toastRef.current.showError(err instanceof ApiClientError ? err.message : 'Could not update deadline.');
    }
  };

  const submitExtension = async () => {
    if (!extTarget) return;
    setSubmittingExt(true);
    try {
      const res = await apiFetch<{ warning: string }>(`/api/deadlines/${extTarget.id}/extension`, {
        method: 'POST',
        body: JSON.stringify({ extensionFiledOn: extDate, confirmationNumber: extConf.trim() }),
      });
      toastRef.current.showSuccess(`Extension recorded. ${res.warning}`);
      setExtTarget(null);
      setExtConf('');
      void loadDeadlines();
    } catch (err) {
      toastRef.current.showError(err instanceof ApiClientError ? err.message : 'Could not record extension.');
    } finally {
      setSubmittingExt(false);
    }
  };

  const openRuleConfirm = async (rule: DeadlineRuleDTO) => {
    setRuleTarget(rule);
    setImpact(null);
    try {
      const imp = await apiFetch<RuleImpact>(`/api/deadlines/rules/${rule.id}/impact`);
      setImpact(imp);
    } catch {
      toastRef.current.showError('Could not load rule impact preview.');
    }
  };

  const confirmRuleToggle = async () => {
    if (!ruleTarget) return;
    setConfirmingRule(true);
    try {
      await apiFetch(`/api/deadlines/rules/${ruleTarget.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ confirmed: !ruleTarget.confirmed }),
      });
      toastRef.current.showSuccess(
        ruleTarget.confirmed ? 'Rule marked unconfirmed.' : 'Rule confirmed. Filed deadlines were not changed.'
      );
      setRuleTarget(null);
      void loadJurisdictions();
      void loadDeadlines();
    } catch (err) {
      toastRef.current.showError(err instanceof ApiClientError ? err.message : 'Could not update rule.');
    } finally {
      setConfirmingRule(false);
    }
  };

  const handleRegenerate = async () => {
    try {
      const res = await apiFetch<{ clientsProcessed: number; created: number; updated: number }>('/api/deadlines/regenerate', {
        method: 'POST',
        body: JSON.stringify({ taxYears: [2026] }),
      });
      toastRef.current.showSuccess(`Checked ${res.clientsProcessed} clients (${res.created} added, ${res.updated} refreshed).`);
      void loadDeadlines();
    } catch {
      toastRef.current.showError('Could not refresh deadlines.');
    }
  };

  return (
    <div className="stack-24">
      {!clientIdFilter && (
        <div className="row-between">
          <div>
            <h2 className="t-page">Deadlines</h2>
            <p className="t-body t-muted">
              Federal deadlines plus each client&apos;s own filing states, adjusted for fiscal year-end, weekends, and federal holidays.
            </p>
          </div>
          {isAdmin && (
            <Button variant="outline" onClick={() => void handleRegenerate()}>
              <RefreshCw size={16} strokeWidth={1.75} aria-hidden="true" />
              Refresh client dates
            </Button>
          )}
        </div>
      )}

      <AlertBanner tone="amber">
        <strong>Demo dates, not verified.</strong> A named tax professional must sign off on federal and state rules before real use.
        {jurTotals && !clientIdFilter && (
          <span>
            {' '}Coverage: {jurTotals.jurisdictions} jurisdictions ({jurTotals.confirmed} confirmed starter rules, {jurTotals.unconfirmed} unconfirmed).
          </span>
        )}
      </AlertBanner>

      {!clientIdFilter && isAdmin && (
        <div className="tabs" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'deadlines'}
            className={`tab-btn${tab === 'deadlines' ? ' active' : ''}`}
            onClick={() => setTab('deadlines')}
          >
            Client deadlines
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'rules'}
            className={`tab-btn${tab === 'rules' ? ' active' : ''}`}
            onClick={() => setTab('rules')}
          >
            Rules &amp; jurisdictions ({jurTotals?.jurisdictions ?? 52})
          </button>
        </div>
      )}

      {tab === 'deadlines' ? (
        <div className="stack-16">
          <div className="row-8" style={{ flexWrap: 'wrap' }}>
            {!clientIdFilter && (
              <input
                className="input"
                style={{ flex: '1 1 220px', maxWidth: 320 }}
                placeholder="Search client, form, or state…"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            )}
            <select className="select" style={{ width: 170 }} value={authority} onChange={(e) => setAuthority(e.target.value)}>
              <option value="">All authorities</option>
              <option value="FEDERAL">Federal (IRS)</option>
              {jurisdictions.filter((j) => j.authority !== 'FEDERAL').map((j) => (
                <option key={j.authority} value={j.authority}>{j.authority} — {j.name}</option>
              ))}
            </select>
            <select className="select" style={{ width: 170 }} value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
              <option value="">All statuses</option>
              {DEADLINE_STATUSES.map((s) => (
                <option key={s} value={s}>{DEADLINE_STATUS_LABELS[s]}</option>
              ))}
            </select>
            <label className="row-8 t-label" style={{ cursor: 'pointer', padding: '0 8px' }}>
              <input
                type="checkbox"
                checked={unconfirmedOnly}
                onChange={(e) => setUnconfirmedOnly(e.target.checked)}
                style={{ width: 16, height: 16, accentColor: 'var(--brand)' }}
              />
              Unconfirmed only
            </label>
          </div>

          {!items ? (
            <TableSkeleton rows={6} columns={6} />
          ) : items.length === 0 ? (
            <EmptyState
              title="No matching deadlines."
              description="Adjust filters or confirm the client has a tax return type and filing states configured."
            />
          ) : (
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Due date</th>
                    {!clientIdFilter && <th>Client</th>}
                    <th>Filing</th>
                    <th>Authority</th>
                    <th>Status</th>
                    <th>Linked project</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((dl) => (
                    <tr key={dl.id}>
                      <td>
                        {dl.adjustedDueOn ? (
                          <div className="stack-4">
                            <span className="tabular t-label" style={{ color: dl.isOverdue ? 'var(--red-fg)' : undefined }}>
                              {formatDate(dl.adjustedDueOn)}
                            </span>
                            {dl.originalDueOn && dl.originalDueOn !== dl.adjustedDueOn && (
                              <span className="t-help">Orig: {formatDate(dl.originalDueOn)}</span>
                            )}
                            {!dl.dateConfirmed && (
                              <StatusBadge tone="amber" label="Date not confirmed" />
                            )}
                          </div>
                        ) : (
                          <StatusBadge tone="amber" label="Date not confirmed" />
                        )}
                      </td>
                      {!clientIdFilter && (
                        <td>
                          <Link to={`/clients/${dl.clientId}`}>{dl.clientName}</Link>
                          <div className="t-help">{dl.clientPublicId}</div>
                        </td>
                      )}
                      <td>
                        <div className="t-label">{dl.formName}</div>
                        <div className="t-help">{dl.periodLabel} · {dl.title}</div>
                        {dl.status === 'extension_filed' && (
                          <div className="t-help" style={{ color: 'var(--amber-fg)' }}>
                            Payment may still be due on the original date.
                          </div>
                        )}
                      </td>
                      <td>
                        <StatusBadge tone={dl.authority === 'FEDERAL' ? 'blue' : 'gray'} label={dl.authority} />
                      </td>
                      <td>
                        <div className="stack-4">
                          <StatusBadge tone={DEADLINE_STATUS_TONES[dl.status]} label={DEADLINE_STATUS_LABELS[dl.status]} />
                          {dl.missingProjectSoon && (
                            <span className="t-help" style={{ color: 'var(--red-fg)', display: 'flex', alignItems: 'center', gap: 4 }}>
                              <ShieldAlert size={13} aria-hidden="true" />
                              No project (due &lt; 30 days)
                            </span>
                          )}
                        </div>
                      </td>
                      <td>
                        {dl.projectId ? (
                          <Link to={`/projects/${dl.projectId}`} className="row-4">
                            <ExternalLink size={14} aria-hidden="true" />
                            {dl.projectName ?? 'Open project'}
                          </Link>
                        ) : canCreateProject && dl.status !== 'filed' && dl.status !== 'not_required' ? (
                          <Button variant="outline" onClick={() => void handleCreateProject(dl)}>
                            <Plus size={14} aria-hidden="true" />
                            Create project
                          </Button>
                        ) : (
                          <span className="t-help">None</span>
                        )}
                      </td>
                      <td>
                        {dl.status !== 'filed' && dl.status !== 'not_required' && (
                          <div className="row-8" style={{ flexWrap: 'wrap' }}>
                            {dl.originalDueOn && dl.status !== 'extension_filed' && (
                              <Button variant="outline" onClick={() => { setExtTarget(dl); setExtDate(todayInFirmTz()); setExtConf(''); }}>
                                <CalendarClock size={14} aria-hidden="true" />
                                Extension
                              </Button>
                            )}
                            <Button variant="outline" onClick={() => void handleMarkFiled(dl)}>
                              <CheckCircle2 size={14} aria-hidden="true" />
                              Mark filed
                            </Button>
                          </div>
                        )}
                        {dl.status === 'filed' && dl.filedOn && (
                          <span className="t-help">Filed {formatDate(dl.filedOn)}</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      ) : (
        <div className="stack-24">
          <div className="card stack-12">
            <h3 className="t-card">All 52 US jurisdictions (Federal, 50 states, DC)</h3>
            <p className="t-help">Unconfirmed state dates show &ldquo;Date not confirmed&rdquo; until verified from each state&apos;s official source.</p>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
              {jurisdictions.map((j) => (
                <div
                  key={j.authority}
                  className="row-8"
                  style={{
                    padding: '4px 10px',
                    borderRadius: 6,
                    border: '1px solid var(--divider)',
                    fontSize: 12,
                  }}
                >
                  <strong>{j.authority}</strong>
                  <span style={{ color: j.confirmed > 0 && j.unconfirmed === 0 ? 'var(--green-fg)' : 'var(--amber-fg)' }}>
                    {j.confirmed}c / {j.unconfirmed}u
                  </span>
                </div>
              ))}
            </div>
          </div>

          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Authority</th>
                  <th>Form</th>
                  <th>Formula</th>
                  <th>Status</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody>
                {rules.map((r) => (
                  <tr key={r.id}>
                    <td><StatusBadge tone={r.authority === 'FEDERAL' ? 'blue' : 'gray'} label={r.authority} /></td>
                    <td>
                      <div className="t-label">{r.formName}</div>
                      <div className="t-help">{r.title}</div>
                    </td>
                    <td className="t-help">{r.calcKind}</td>
                    <td>
                      <StatusBadge
                        tone={r.confirmed ? 'green' : 'amber'}
                        label={r.confirmed ? 'Confirmed (demo)' : 'Date not confirmed'}
                      />
                    </td>
                    <td>
                      <Button variant="outline" onClick={() => void openRuleConfirm(r)}>
                        {r.confirmed ? 'Mark unconfirmed' : 'Confirm rule'}
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Extension Modal */}
      <Modal
        open={Boolean(extTarget)}
        title={extTarget ? `File extension — ${extTarget.authority} ${extTarget.formName}` : 'File extension'}
        width={440}
        onClose={() => setExtTarget(null)}
        footer={
          <div className="row-8" style={{ justifyContent: 'flex-end' }}>
            <Button variant="outline" onClick={() => setExtTarget(null)}>Cancel</Button>
            <Button variant="primary" disabled={submittingExt || extConf.trim().length < 3} onClick={() => void submitExtension()}>
              Save extension
            </Button>
          </div>
        }
      >
        <div className="stack-16">
          <AlertBanner tone="amber">
            Payment may still be due on the original date ({formatDate(extTarget?.originalDueOn)}).
          </AlertBanner>
          <div className="field">
            <label className="field-label" htmlFor="ext-date">Extension filed date</label>
            <input id="ext-date" type="date" className="input" value={extDate} onChange={(e) => setExtDate(e.target.value)} />
          </div>
          <div className="field">
            <label className="field-label" htmlFor="ext-conf">Confirmation number or reference</label>
            <input id="ext-conf" className="input" placeholder="e.g., IRS-EXT-2026-00412" value={extConf} onChange={(e) => setExtConf(e.target.value)} />
          </div>
        </div>
      </Modal>

      {/* Rule Change Impact Modal */}
      <Modal
        open={Boolean(ruleTarget)}
        title={ruleTarget ? `${ruleTarget.confirmed ? 'Mark unconfirmed' : 'Confirm rule'}: ${ruleTarget.authority} ${ruleTarget.formName}` : 'Rule impact'}
        width={440}
        onClose={() => setRuleTarget(null)}
        footer={
          <div className="row-8" style={{ justifyContent: 'flex-end' }}>
            <Button variant="outline" onClick={() => setRuleTarget(null)}>Cancel</Button>
            <Button variant="primary" disabled={confirmingRule || !impact} onClick={() => void confirmRuleToggle()}>
              Apply rule change
            </Button>
          </div>
        }
      >
        {!impact ? (
          <p className="t-body t-muted">Calculating affected clients and deadlines…</p>
        ) : (
          <div className="stack-12">
            <p className="t-body">
              Before applying, review what this change affects:
            </p>
            <div className="card stack-8">
              <div className="row-between"><span className="t-muted">Affected clients</span><strong className="tabular">{impact.affectedClients}</strong></div>
              <div className="row-between"><span className="t-muted">Open deadlines updated</span><strong className="tabular">{impact.openDeadlinesUpdated}</strong></div>
              <div className="row-between"><span className="t-muted">Linked open projects</span><strong className="tabular">{impact.linkedProjectsAffected}</strong></div>
              <div className="row-between"><span className="t-muted">Filed deadlines protected</span><strong className="tabular">{impact.filedDeadlinesProtected}</strong></div>
            </div>
            <p className="t-help">Filed deadlines are never altered by a rule change.</p>
          </div>
        )}
      </Modal>
    </div>
  );
}

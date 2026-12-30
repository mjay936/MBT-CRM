import {
  ALLOWED_CLIENT_STATUS_MOVES,
  CLIENT_STATUS_LABELS,
  CLIENT_STATUS_TONES,
  CLIENT_TEAM_PLACES,
  PROJECT_STATUS_LABELS,
  PROJECT_STATUS_TONES,
  formatDate,
  formatDateTime,
  formatGrantLabel,
  type ActivityEntry,
  type ClientDetail,
  type ClientListItem,
  type ClientStatus,
  type ContactLogKind,
  type OwnerResultSource,
  type PaginatedResponse,
  type ProjectListItem,
  type RelationshipKind,
  type Role,
} from '@muse/shared';
import { ArrowLeft, Copy, Phone, Plus, Star, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Modal, useToast } from '@/components/ui/Overlays';
import {
  AlertBanner,
  Button,
  EmptyState,
  Field,
  StatusBadge,
  TableSkeleton,
  Tag,
} from '@/components/ui/Primitives';
import { ApiClientError, apiFetch } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { NoAccessPage } from '../ErrorPages';
import { FilesPage } from '../documents/FilesPage';
import { RequestsPage } from '../documents/RequestsPage';
import { DeadlinesPage } from '../deadlines/DeadlinesPage';
import { PayrollPage } from '../payroll/PayrollPage';
import { InvoicesPage } from '../billing/InvoicesPage';
import { ClientLoginsTab } from './ClientLoginsTab';

function fmtUsd(cents: number | null): string {
  if (cents === null) return '—';
  const sign = cents < 0 ? '-' : '';
  return `${sign}$${(Math.abs(cents) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function ClientPage() {
  const { id } = useParams<{ id: string }>();
  const { session } = useAuth();
  const navigate = useNavigate();
  const toast = useToast();

  const [detail, setDetail] = useState<ClientDetail | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [tab, setTab] = useState<'overview' | 'work' | 'deadlines' | 'payroll' | 'files' | 'items' | 'logins' | 'billing' | 'timeline' | 'related' | 'team'>('overview');
  const [clientProjects, setClientProjects] = useState<ProjectListItem[] | null>(null);
  const [timeline, setTimeline] = useState<PaginatedResponse<ActivityEntry> | null>(null);
  const [timelineSearch, setTimelineSearch] = useState('');
  const [staff, setStaff] = useState<{ id: string; name: string; role: Role; active: boolean }[]>([]);
  const [otherClients, setOtherClients] = useState<ClientListItem[]>([]);

  // Modals
  const [statusModal, setStatusModal] = useState(false);
  const [nextStatus, setNextStatus] = useState<ClientStatus>('active');
  const [statusReason, setStatusReason] = useState('');

  const [logModal, setLogModal] = useState(false);
  const [logKind, setLogKind] = useState<ContactLogKind>('call');
  const [logWhen, setLogWhen] = useState(() => new Date().toISOString().slice(0, 16));
  const [logSummary, setLogSummary] = useState('');

  const [noteText, setNoteText] = useState('');

  const [relModal, setRelModal] = useState(false);
  const [relOtherId, setRelOtherId] = useState('');
  const [relKind, setRelKind] = useState<RelationshipKind>('owner');
  const [relDir, setRelDir] = useState<'other_owns_this' | 'this_owns_other'>('other_owns_this');
  const [relPct, setRelPct] = useState('100');

  const [plModal, setPlModal] = useState(false);
  const [plYear, setPlYear] = useState(2025);
  const [plEst, setPlEst] = useState('');
  const [plFinal, setPlFinal] = useState('');
  const [plSource, setPlSource] = useState<OwnerResultSource>('K-1');
  const [plBizId, setPlBizId] = useState('');

  const [teamDraft, setTeamDraft] = useState<Record<string, string>>({});

  const canEdit = ['administrator', 'partner', 'lead'].includes(session?.user.role ?? '');
  const canSeePl = ['administrator', 'partner', 'finance'].includes(session?.user.role ?? '');

  const load = useCallback(async () => {
    if (!id) return;
    try {
      const d = await apiFetch<ClientDetail>(`/api/clients/${id}`);
      setDetail(d);
      setNotFound(false);
      const tm: Record<string, string> = {};
      for (const t of d.team) tm[t.place] = t.staffId;
      setTeamDraft(tm);
    } catch (err) {
      if (err instanceof ApiClientError && (err.status === 403 || err.status === 404)) {
        setNotFound(true);
      }
    }
  }, [id]);

  const loadTimeline = useCallback(async () => {
    if (!id) return;
    const params = new URLSearchParams();
    if (timelineSearch.trim()) params.set('q', timelineSearch.trim());
    try {
      const res = await apiFetch<PaginatedResponse<ActivityEntry>>(`/api/clients/${id}/timeline?${params}`);
      setTimeline(res);
    } catch {
      // ignore
    }
  }, [id, timelineSearch]);

  useEffect(() => {
    void load();
    void apiFetch<{ items: { id: string; name: string; role: Role; active: boolean }[] }>('/api/staff')
      .then((r) => setStaff(r.items.filter((s) => s.active)))
      .catch(() => {});
  }, [load]);

  useEffect(() => {
    if (tab === 'work' && id) {
      void apiFetch<{ items: ProjectListItem[] }>(`/api/projects?clientId=${encodeURIComponent(id)}`)
        .then((r) => setClientProjects(r.items))
        .catch(() => setClientProjects([]));
    }
    if (tab === 'timeline') void loadTimeline();
    if (tab === 'related') {
      void apiFetch<PaginatedResponse<ClientListItem>>('/api/clients?pageSize=100')
        .then((r) => setOtherClients(r.items.filter((c) => c.id !== id)))
        .catch(() => {});
    }
  }, [tab, loadTimeline, id]);

  if (notFound) return <NoAccessPage />;
  if (!detail) return <TableSkeleton rows={6} columns={3} />;

  const allowedMoves = ALLOWED_CLIENT_STATUS_MOVES[detail.status].filter(
    (m) => !m.adminOnly || session?.user.role === 'administrator'
  );

  const toggleFavorite = async () => {
    const res = await apiFetch<{ isFavorite: boolean }>(`/api/clients/${detail.id}/favorite`, { method: 'POST' });
    setDetail((prev) => (prev ? { ...prev, isFavorite: res.isFavorite } : prev));
    toast.showSuccess(res.isFavorite ? 'Added to favorites.' : 'Removed from favorites.');
  };

  const copyId = async () => {
    await navigator.clipboard?.writeText(detail.publicId);
    toast.showSuccess(`Copied ${detail.publicId}.`);
  };

  const handleStatusChange = async () => {
    try {
      const updated = await apiFetch<ClientDetail>(`/api/clients/${detail.id}/status`, {
        method: 'POST',
        body: JSON.stringify({ status: nextStatus, reason: statusReason || undefined }),
      });
      setDetail(updated);
      setStatusModal(false);
      setStatusReason('');
      toast.showSuccess(`Status updated to ${CLIENT_STATUS_LABELS[updated.status]}.`);
    } catch (err) {
      toast.showError(err instanceof ApiClientError ? err.message : 'Status change failed.');
    }
  };

  const handleLogContact = async () => {
    try {
      await apiFetch('/api/contact-log', {
        method: 'POST',
        body: JSON.stringify({
          clientId: detail.id,
          kind: logKind,
          happenedAt: new Date(logWhen).toISOString(),
          summary: logSummary,
        }),
      });
      setLogModal(false);
      setLogSummary('');
      toast.showSuccess('Contact logged.');
      void loadTimeline();
    } catch (err) {
      toast.showError(err instanceof ApiClientError ? err.message : 'Could not log contact.');
    }
  };

  const addNote = async () => {
    if (!noteText.trim()) return;
    try {
      const updated = await apiFetch<ClientDetail>(`/api/clients/${detail.id}/notes`, {
        method: 'POST',
        body: JSON.stringify({ text: noteText }),
      });
      setDetail(updated);
      setNoteText('');
      toast.showSuccess('Note pinned.');
    } catch (err) {
      toast.showError(err instanceof ApiClientError ? err.message : 'Could not pin note.');
    }
  };

  const handleLinkRel = async () => {
    try {
      const updated = await apiFetch<ClientDetail>(`/api/clients/${detail.id}/relationships`, {
        method: 'POST',
        body: JSON.stringify({
          otherClientId: relOtherId,
          kind: relKind,
          direction: relKind === 'owner' ? relDir : 'peer',
          ownershipPercent: relKind === 'owner' && relPct ? Number(relPct) : null,
        }),
      });
      setDetail(updated);
      setRelModal(false);
      toast.showSuccess('Relationship linked.');
    } catch (err) {
      toast.showError(err instanceof ApiClientError ? err.message : 'Could not link relationship.');
    }
  };

  const handleSaveTeam = async () => {
    const assignments = Object.entries(teamDraft)
      .filter(([, sid]) => Boolean(sid))
      .map(([place, staffId]) => ({ place, staffId }));
    try {
      const updated = await apiFetch<ClientDetail>(`/api/clients/${detail.id}/team`, {
        method: 'PUT',
        body: JSON.stringify({ assignments }),
      });
      setDetail(updated);
      toast.showSuccess('Team saved.');
    } catch (err) {
      toast.showError(err instanceof ApiClientError ? err.message : 'Could not update team.');
    }
  };

  const handleSavePl = async () => {
    try {
      const ownerId = detail.type === 'individual' ? detail.id : detail.relationships.find((r) => r.kind === 'owner' && r.toClientId === detail.id)?.fromClientId ?? detail.id;
      const bizId = detail.type === 'business' ? detail.id : plBizId;
      const updated = await apiFetch<ClientDetail>(`/api/clients/${detail.id}/owner-results`, {
        method: 'POST',
        body: JSON.stringify({
          ownerClientId: ownerId,
          businessClientId: bizId,
          taxYear: Number(plYear),
          estimateCents: plEst.trim() ? Math.round(Number(plEst) * 100) : null,
          finalCents: plFinal.trim() ? Math.round(Number(plFinal) * 100) : null,
          source: plSource,
        }),
      });
      setDetail(updated);
      setPlModal(false);
      toast.showSuccess('Year result saved.');
    } catch (err) {
      toast.showError(err instanceof ApiClientError ? err.message : 'Could not save result.');
    }
  };

  return (
    <div className="stack-24">
      <div className="stack-12">
        <Link to="/clients" className="row-8 t-label" style={{ width: 'fit-content' }}>
          <ArrowLeft size={16} strokeWidth={1.75} aria-hidden="true" />
          All Clients
        </Link>

        {/* Header */}
        <div className="row-between">
          <div className="stack-4">
            <div className="row-12">
              <h2 className="t-page">{detail.displayName}</h2>
              <button
                type="button"
                className="icon-btn"
                aria-label={detail.isFavorite ? 'Remove favorite' : 'Add favorite'}
                onClick={() => void toggleFavorite()}
              >
                <Star
                  size={18}
                  strokeWidth={1.75}
                  fill={detail.isFavorite ? 'currentColor' : 'none'}
                  style={{ color: detail.isFavorite ? 'var(--status-amber-text)' : 'var(--text-2)' }}
                />
              </button>
              <StatusBadge tone={CLIENT_STATUS_TONES[detail.status]} label={CLIENT_STATUS_LABELS[detail.status]} />
              {detail.extraAccessUntil && <StatusBadge tone="amber" label={formatGrantLabel(detail.extraAccessUntil)} />}
            </div>
            <div className="row-12 t-help">
              <button type="button" className="sort-btn tabular" onClick={() => void copyId()} title="Copy Client ID">
                <span>ID: {detail.publicId}</span>
                <Copy size={12} strokeWidth={1.75} aria-hidden="true" />
              </button>
              <span style={{ textTransform: 'capitalize' }}>{detail.type}</span>
              <span>Partner: {detail.partnerName}</span>
              <span>Lead: {detail.leadName}</span>
              {detail.groups.map((g) => <Tag key={g.id} label={g.name} color="#23598F" />)}
              {detail.tags.map((t) => <Tag key={t.id} label={t.name} color={t.color} />)}
            </div>
          </div>

          <div className="row-8">
            <Button variant="outline" onClick={() => setLogModal(true)}>
              <Phone size={16} strokeWidth={1.75} aria-hidden="true" />
              Log contact
            </Button>
            {canEdit && detail.status === 'onboarding' && (
              <Link to={`/clients/new?id=${detail.id}`} className="btn btn-outline">
                Resume onboarding
              </Link>
            )}
            {canEdit && allowedMoves.length > 0 && (
              <Button
                variant="primary"
                onClick={() => {
                  setNextStatus(allowedMoves[0].to);
                  setStatusReason('');
                  setStatusModal(true);
                }}
              >
                Change status
              </Button>
            )}
          </div>
        </div>
      </div>

      {/* Tabs (only working Phase 1–6 tabs shown per Section 18.2) */}
      <div className="tabs" role="tablist">
        {[
          { id: 'overview', label: 'Overview' },
          { id: 'work', label: 'Work' },
          { id: 'deadlines', label: 'Deadlines' },
          { id: 'payroll', label: 'Payroll' },
          { id: 'files', label: 'Files' },
          ...(session?.user.role !== 'finance' ? [{ id: 'items', label: 'Client items' }] : []),
          ...(session?.user.role !== 'finance' ? [{ id: 'logins', label: 'Logins' }] : []),
          ...(['administrator', 'partner', 'finance'].includes(session?.user.role ?? '') ? [{ id: 'billing', label: 'Billing' }] : []),
          { id: 'timeline', label: 'Timeline' },
          { id: 'related', label: 'Related' },
          { id: 'team', label: 'Team' },
        ].map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={tab === t.id}
            className={`tab-btn${tab === t.id ? ' active' : ''}`}
            onClick={() => setTab(t.id as typeof tab)}
          >
            {t.label}
          </button>
        ))}
      </div>

      {tab === 'deadlines' && <DeadlinesPage clientIdFilter={detail.id} />}
      {tab === 'payroll' && <PayrollPage clientIdFilter={detail.id} />}
      {tab === 'files' && <FilesPage clientIdFilter={detail.id} />}
      {tab === 'items' && session?.user.role !== 'finance' && <RequestsPage clientIdFilter={detail.id} />}
      {tab === 'logins' && session?.user.role !== 'finance' && <ClientLoginsTab clientId={detail.id} />}
      {tab === 'billing' && ['administrator', 'partner', 'finance'].includes(session?.user.role ?? '') && (
        <InvoicesPage clientIdFilter={detail.id} />
      )}

      {tab === 'work' && (
        <div className="stack-16">
          <div className="row-between">
            <h3 className="t-card">Projects for {detail.displayName}</h3>
            {canEdit && (
              <Link to="/projects" className="btn btn-primary">
                Open projects
              </Link>
            )}
          </div>
          {!clientProjects ? (
            <TableSkeleton rows={4} columns={5} />
          ) : clientProjects.length === 0 ? (
            <EmptyState
              title="No projects yet for this client."
              description="Create a project from a template on the Projects page."
              action={<Link to="/projects" className="btn btn-outline">Go to Projects</Link>}
            />
          ) : (
            <div className="card card-flush">
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th>Project</th>
                      <th>Status</th>
                      <th>Progress</th>
                      <th>Assignee</th>
                      <th>Client due</th>
                    </tr>
                  </thead>
                  <tbody>
                    {clientProjects.map((p) => (
                      <tr key={p.id}>
                        <td>
                          <Link to={`/projects/${p.id}`} className="t-label">
                            {p.name}
                          </Link>
                          <div className="t-help">{p.serviceName ?? 'Internal'}</div>
                        </td>
                        <td>
                          <StatusBadge tone={PROJECT_STATUS_TONES[p.status]} label={PROJECT_STATUS_LABELS[p.status]} />
                        </td>
                        <td className="tabular">{p.doneTasks} of {p.totalTasks}</td>
                        <td>{p.assigneeName}</td>
                        <td className="tabular">{formatDate(p.clientDueOn)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}

      {tab === 'overview' && (
        <div className="grid-2" style={{ alignItems: 'start' }}>
          <div className="stack-16">
            {detail.missingForActivation.length > 0 && (
              <AlertBanner tone="amber">
                <strong>Missing info:</strong> {detail.missingForActivation.map((m) => m.label).join(', ')}
              </AlertBanner>
            )}

            <section className="card stack-12">
              <h3 className="t-card">Key facts</h3>
              <dl style={{ display: 'grid', gridTemplateColumns: '140px 1fr', gap: '8px 12px', margin: 0 }}>
                <dt className="t-help">Legal name</dt><dd className="t-body" style={{ margin: 0 }}>{detail.legalName}</dd>
                <dt className="t-help">Tax ID</dt><dd className="t-body tabular" style={{ margin: 0 }}>{detail.maskedTaxId ?? 'Not entered'}</dd>
                <dt className="t-help">Return type</dt><dd className="t-body" style={{ margin: 0 }}>{detail.taxReturnType ?? '—'}</dd>
                <dt className="t-help">Fiscal year-end</dt><dd className="t-body tabular" style={{ margin: 0 }}>{detail.yearEndMonth}/{detail.yearEndDay}</dd>
                <dt className="t-help">Filing states</dt><dd className="t-body" style={{ margin: 0 }}>{detail.filingStates.map((s) => s.state).join(', ') || 'None'}</dd>
                <dt className="t-help">Accounting software</dt><dd className="t-body" style={{ margin: 0 }}>{detail.accountingSoftware ?? '—'}</dd>
                <dt className="t-help">Personal tax enrolled</dt><dd className="t-body" style={{ margin: 0 }}>{detail.personalTaxEnrolled ? 'Yes' : 'No'}</dd>
                <dt className="t-help">Requested services</dt><dd className="t-body" style={{ margin: 0 }}>{detail.requestedServices.join(', ') || 'None'}</dd>
              </dl>
            </section>

            <section className="card stack-12">
              <h3 className="t-card">Contacts</h3>
              {detail.contacts.length === 0 ? (
                <p className="t-help">No contacts added yet.</p>
              ) : (
                detail.contacts.map((c) => (
                  <div key={c.id} className="stack-4" style={{ paddingBottom: 8, borderBottom: '1px solid var(--divider)' }}>
                    <div className="row-between">
                      <span className="t-label">{c.name}</span>
                      <div className="row-8">
                        {c.isPrimary && <StatusBadge tone="gray" label="Primary" showIcon={false} />}
                        {c.isRegisteredSigner && <StatusBadge tone="blue" label="Signer" showIcon={false} />}
                      </div>
                    </div>
                    <span className="t-help">
                      {c.email ?? 'No email'} · {c.mobile ?? 'No mobile'} · SMS consent: {c.smsConsentAt ? 'Yes' : 'No'}
                    </span>
                  </div>
                ))
              )}
            </section>
          </div>

          <div className="stack-16">
            <section className="card stack-12">
              <h3 className="t-card">Pinned notes</h3>
              {detail.pinnedNotes.length === 0 ? (
                <p className="t-help">No pinned notes yet.</p>
              ) : (
                detail.pinnedNotes.map((n) => (
                  <div key={n.id} className="row-between" style={{ alignItems: 'flex-start', paddingBottom: 8, borderBottom: '1px solid var(--divider)' }}>
                    <div className="stack-4">
                      <p className="t-body">{n.text}</p>
                      <span className="t-help">{n.createdByName ?? 'Staff'} · {formatDateTime(n.updatedAt)}</span>
                    </div>
                    {canEdit && (
                      <button
                        type="button"
                        className="icon-btn"
                        aria-label="Remove pinned note"
                        onClick={() => void apiFetch<ClientDetail>(`/api/clients/${detail.id}/notes/${n.id}`, { method: 'DELETE' }).then(setDetail)}
                      >
                        <Trash2 size={14} strokeWidth={1.75} />
                      </button>
                    )}
                  </div>
                ))
              )}
              {canEdit && (
                <div className="row-8" style={{ flexWrap: 'nowrap' }}>
                  <input
                    className="input"
                    placeholder="Add a pinned note…"
                    value={noteText}
                    onChange={(e) => setNoteText(e.target.value)}
                  />
                  <Button variant="outline" onClick={() => void addNote()}>Pin</Button>
                </div>
              )}
            </section>

            <section className="card stack-8">
              <h3 className="t-card">Payment Authorization</h3>
              <span className="t-body">
                Allowed methods: {detail.paymentAuthorization?.allowedMethods.join(', ') || 'Not set'}
              </span>
              <span className="t-help">
                Status: {detail.paymentAuthorization?.status ?? 'none'} (no card or bank numbers stored).
              </span>
            </section>
          </div>
        </div>
      )}

      {tab === 'timeline' && (
        <div className="stack-16">
          <div className="row-between">
            <input
              className="input"
              style={{ maxWidth: 320 }}
              placeholder="Search timeline…"
              value={timelineSearch}
              onChange={(e) => setTimelineSearch(e.target.value)}
            />
            <Button variant="primary" onClick={() => setLogModal(true)}>
              Log contact
            </Button>
          </div>
          {!timeline ? (
            <TableSkeleton rows={5} columns={3} />
          ) : timeline.items.length === 0 ? (
            <EmptyState title="No activity yet." description="Logged calls, meetings, notes, and status changes appear here." />
          ) : (
            <div className="card stack-12">
              {timeline.items.map((a) => (
                <div key={a.id} style={{ paddingBottom: 10, borderBottom: '1px solid var(--divider)' }} className="stack-4">
                  <div className="row-between">
                    <span className="t-body">{a.summary}</span>
                    <StatusBadge tone="gray" label={a.kind} showIcon={false} />
                  </div>
                  <span className="t-help tabular">
                    {a.actorName ?? 'System'} · {formatDateTime(a.createdAt)}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {tab === 'related' && (
        <div className="stack-24">
          <section className="card stack-12">
            <div className="row-between">
              <div>
                <h3 className="t-card">Linked people and businesses</h3>
                {detail.totalOwnershipPercent !== null && detail.totalOwnershipPercent < 100 && (
                  <p className="t-help">
                    Recorded ownership totals {detail.totalOwnershipPercent}% (under 100% is allowed if external owners are outside the firm).
                  </p>
                )}
              </div>
              {canEdit && (
                <Button variant="outline" onClick={() => { setRelOtherId(otherClients[0]?.id ?? ''); setRelModal(true); }}>
                  <Plus size={16} strokeWidth={1.75} aria-hidden="true" />
                  Link client
                </Button>
              )}
            </div>

            {detail.relationships.length === 0 ? (
              <p className="t-help">No linked owners, businesses, spouse, or dependents yet.</p>
            ) : (
              <div className="table-wrap">
                <table className="table compact">
                  <thead>
                    <tr>
                      <th>Related client</th>
                      <th>Relationship</th>
                      <th className="num">Ownership</th>
                      <th>Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {detail.relationships.map((r) => {
                      const isFrom = r.fromClientId === detail.id;
                      const otherId = isFrom ? r.toClientId : r.fromClientId;
                      const otherName = isFrom ? r.toClientName : r.fromClientName;
                      const otherPub = isFrom ? r.toPublicId : r.fromPublicId;
                      const label =
                        r.kind === 'owner'
                          ? isFrom
                            ? 'Owns'
                            : 'Owned by'
                          : r.kind === 'spouse'
                            ? 'Spouse'
                            : 'Dependent';
                      return (
                        <tr key={r.id}>
                          <td>
                            {r.canOpen ? (
                              <Link to={`/clients/${otherId}`} className="t-label">
                                {otherName} <span className="t-help tabular">({otherPub})</span>
                              </Link>
                            ) : (
                              <span className="t-muted">Restricted record</span>
                            )}
                          </td>
                          <td>{label}</td>
                          <td className="num">{r.ownershipBp !== null ? `${r.ownershipBp / 100}%` : '—'}</td>
                          <td>
                            {canEdit && (
                              <Button
                                variant="quiet"
                                onClick={() =>
                                  void apiFetch<ClientDetail>(`/api/clients/${detail.id}/relationships/${r.id}`, {
                                    method: 'DELETE',
                                  }).then(setDetail)
                                }
                              >
                                Unlink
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
          </section>

          {canSeePl && (
            <section className="card stack-12">
              <div className="row-between">
                <div>
                  <h3 className="t-card">Profit/loss roll-up</h3>
                  <p className="t-help">
                    Bookkeeping estimate vs. final K-1 / Schedule figure and owner share. Personal return included only when enrolled ({detail.personalTaxEnrolled ? 'enrolled' : 'not enrolled'}).
                  </p>
                </div>
                {canEdit && (
                  <Button
                    variant="outline"
                    onClick={() => {
                      const biz = detail.type === 'business'
                        ? detail.id
                        : detail.relationships.find((r) => r.kind === 'owner' && r.fromClientId === detail.id)?.toClientId ?? '';
                      setPlBizId(biz);
                      setPlModal(true);
                    }}
                  >
                    Add year result
                  </Button>
                )}
              </div>

              {detail.ownerYearResults.length === 0 ? (
                <p className="t-help">No year results recorded yet.</p>
              ) : (
                <div className="table-wrap">
                  <table className="table compact">
                    <thead>
                      <tr>
                        <th>Year</th>
                        <th>Business</th>
                        <th>Source</th>
                        <th className="num">Estimate</th>
                        <th className="num">Final</th>
                        <th className="num">Owner share</th>
                        <th className="num">Variance</th>
                      </tr>
                    </thead>
                    <tbody>
                      {detail.ownerYearResults.map((row) => (
                        <tr key={row.id}>
                          <td className="tabular">{row.taxYear}</td>
                          <td>{row.businessName}</td>
                          <td>{row.source}</td>
                          <td className="num">{fmtUsd(row.estimateCents)}</td>
                          <td className="num">{fmtUsd(row.finalCents)}</td>
                          <td className="num">{fmtUsd(row.ownerShareCents)}</td>
                          <td className="num">{fmtUsd(row.varianceCents)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          )}
        </div>
      )}

      {tab === 'team' && (
        <section className="card page-narrow stack-16">
          <h3 className="t-card">Client team places (Section 8.7)</h3>
          <div className="grid-2">
            {CLIENT_TEAM_PLACES.map(({ place, label }) => (
              <Field key={place} label={label} htmlFor={`ct-${place}`}>
                <select
                  id={`ct-${place}`}
                  className="select"
                  disabled={!canEdit}
                  value={teamDraft[place] ?? ''}
                  onChange={(e) => setTeamDraft((p) => ({ ...p, [place]: e.target.value }))}
                >
                  <option value="">Unassigned</option>
                  {staff.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                </select>
              </Field>
            ))}
          </div>
          {canEdit && (
            <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
              <Button variant="primary" onClick={() => void handleSaveTeam()}>Save team</Button>
            </div>
          )}
        </section>
      )}

      {/* Modals */}
      <Modal
        open={statusModal}
        title="Change client status"
        width={440}
        onClose={() => setStatusModal(false)}
        footer={
          <>
            <Button variant="outline" onClick={() => setStatusModal(false)}>Cancel</Button>
            <Button variant="primary" onClick={() => void handleStatusChange()}>Save status</Button>
          </>
        }
      >
        <div className="stack-16">
          <Field label="New status" htmlFor="st-new">
            <select id="st-new" className="select" value={nextStatus} onChange={(e) => setNextStatus(e.target.value as ClientStatus)}>
              {allowedMoves.map((m) => (
                <option key={m.to} value={m.to}>{CLIENT_STATUS_LABELS[m.to]}</option>
              ))}
            </select>
          </Field>
          <Field label="Reason" htmlFor="st-reason" optional={!allowedMoves.find((m) => m.to === nextStatus)?.needsReason}>
            <textarea id="st-reason" className="textarea" value={statusReason} onChange={(e) => setStatusReason(e.target.value)} placeholder="Explain the status change…" />
          </Field>
        </div>
      </Modal>

      <Modal
        open={logModal}
        title="Log contact"
        width={560}
        onClose={() => setLogModal(false)}
        footer={
          <>
            <Button variant="outline" onClick={() => setLogModal(false)}>Cancel</Button>
            <Button variant="primary" onClick={() => void handleLogContact()}>Save contact</Button>
          </>
        }
      >
        <div className="stack-16">
          <div className="grid-2">
            <Field label="Type" htmlFor="lc-kind">
              <select id="lc-kind" className="select" value={logKind} onChange={(e) => setLogKind(e.target.value as ContactLogKind)}>
                <option value="call">Call</option>
                <option value="meeting">Meeting</option>
                <option value="text">Text</option>
                <option value="note">Note</option>
              </select>
            </Field>
            <Field label="Date & time (cannot be future)" htmlFor="lc-when">
              <input id="lc-when" type="datetime-local" className="input" value={logWhen} onChange={(e) => setLogWhen(e.target.value)} />
            </Field>
          </div>
          <Field label="Summary" htmlFor="lc-summary">
            <textarea id="lc-summary" className="textarea" value={logSummary} onChange={(e) => setLogSummary(e.target.value)} placeholder="What did you discuss or agree on?" />
          </Field>
        </div>
      </Modal>

      <Modal
        open={relModal}
        title="Link related client"
        width={440}
        onClose={() => setRelModal(false)}
        footer={
          <>
            <Button variant="outline" onClick={() => setRelModal(false)}>Cancel</Button>
            <Button variant="primary" onClick={() => void handleLinkRel()}>Link</Button>
          </>
        }
      >
        <div className="stack-16">
          <Field label="Relationship" htmlFor="rel-kind">
            <select id="rel-kind" className="select" value={relKind} onChange={(e) => setRelKind(e.target.value as RelationshipKind)}>
              <option value="owner">Owner / Business</option>
              <option value="spouse">Spouse</option>
              <option value="dependent">Dependent</option>
            </select>
          </Field>
          {relKind === 'owner' && (
            <>
              <Field label="Direction" htmlFor="rel-dir">
                <select id="rel-dir" className="select" value={relDir} onChange={(e) => setRelDir(e.target.value as typeof relDir)}>
                  <option value="other_owns_this">Other client owns {detail.displayName}</option>
                  <option value="this_owns_other">{detail.displayName} owns other client</option>
                </select>
              </Field>
              <Field label="Ownership %" htmlFor="rel-pct">
                <input id="rel-pct" type="number" min={0} max={100} className="input" value={relPct} onChange={(e) => setRelPct(e.target.value)} />
              </Field>
            </>
          )}
          <Field label="Client" htmlFor="rel-other">
            <select id="rel-other" className="select" value={relOtherId} onChange={(e) => setRelOtherId(e.target.value)}>
              {otherClients.map((c) => (
                <option key={c.id} value={c.id}>{c.displayName} ({c.publicId})</option>
              ))}
            </select>
          </Field>
        </div>
      </Modal>

      <Modal
        open={plModal}
        title="Add / update year result"
        width={440}
        onClose={() => setPlModal(false)}
        footer={
          <>
            <Button variant="outline" onClick={() => setPlModal(false)}>Cancel</Button>
            <Button variant="primary" onClick={() => void handleSavePl()}>Save result</Button>
          </>
        }
      >
        <div className="stack-16">
          <div className="grid-2">
            <Field label="Tax year" htmlFor="pl-year">
              <input id="pl-year" type="number" className="input" value={plYear} onChange={(e) => setPlYear(Number(e.target.value))} />
            </Field>
            <Field label="Source" htmlFor="pl-src">
              <select id="pl-src" className="select" value={plSource} onChange={(e) => setPlSource(e.target.value as OwnerResultSource)}>
                <option value="books">Books estimate</option>
                <option value="K-1">K-1</option>
                <option value="Schedule C">Schedule C</option>
                <option value="Schedule D">Schedule D</option>
                <option value="Schedule E">Schedule E</option>
              </select>
            </Field>
          </div>
          <Field label="Estimate ($)" htmlFor="pl-est" optional>
            <input id="pl-est" type="number" step="0.01" className="input" value={plEst} onChange={(e) => setPlEst(e.target.value)} />
          </Field>
          <Field label="Final ($)" htmlFor="pl-fin" optional>
            <input id="pl-fin" type="number" step="0.01" className="input" value={plFinal} onChange={(e) => setPlFinal(e.target.value)} />
          </Field>
          <Button variant="quiet" onClick={() => navigate(`/clients/${detail.id}`)}>Refresh</Button>
        </div>
      </Modal>
    </div>
  );
}

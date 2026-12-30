import {
  ONBOARDING_SERVICE_NAMES,
  PROJECT_STATUSES,
  PROJECT_STATUS_LABELS,
  PROJECT_STATUS_TONES,
  formatDate,
  type ClientListItem,
  type PaginatedResponse,
  type ProjectListItem,
  type Role,
  type SavedViewItem,
  type TemplateSummary,
} from '@muse/shared';
import { Filter, Plus, Search } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Drawer, Modal, useToast } from '@/components/ui/Overlays';
import {
  Button,
  EmptyState,
  Field,
  ProgressBar,
  StatusBadge,
  Switch,
  TableSkeleton,
} from '@/components/ui/Primitives';
import { ApiClientError, apiFetch } from '@/lib/api';
import { useAuth } from '@/lib/auth';

export function ProjectsPage() {
  const { session } = useAuth();
  const navigate = useNavigate();
  const toast = useToast();
  const [params] = useSearchParams();

  const canCreate = ['administrator', 'partner', 'lead', 'finance'].includes(session?.user.role ?? '');
  const density = session?.preferences.tableDensity ?? 'comfortable';

  const [layout, setLayout] = useState<'list' | 'board'>('list');
  const [showNext, setShowNext] = useState(false);
  const [q, setQ] = useState('');
  const [statusFilter, setStatusFilter] = useState(params.get('status') ?? '');
  const [dueWindow, setDueWindow] = useState(params.get('dueWindow') ?? '');
  const [whosNext, setWhosNext] = useState(false);
  const [filterOpen, setFilterOpen] = useState(false);

  const [views, setViews] = useState<SavedViewItem[]>([]);
  const [data, setData] = useState<PaginatedResponse<ProjectListItem> | null>(null);
  const [templates, setTemplates] = useState<TemplateSummary[]>([]);
  const [clients, setClients] = useState<ClientListItem[]>([]);
  const [staff, setStaff] = useState<{ id: string; name: string; role: Role; active: boolean }[]>([]);

  // New project modal (zero prices/hours!)
  const [createOpen, setCreateOpen] = useState(false);
  const [newName, setNewName] = useState('');
  const [newClientId, setNewClientId] = useState('');
  const [newService, setNewService] = useState<string>(ONBOARDING_SERVICE_NAMES[0]);
  const [newTemplateId, setNewTemplateId] = useState('');
  const [newPeriod, setNewPeriod] = useState('Jan 2027');
  const [newClientDue, setNewClientDue] = useState('2027-01-31');
  const [newAssigneeId, setNewAssigneeId] = useState('');

  const load = useCallback(async () => {
    const sp = new URLSearchParams({ pageSize: '100' });
    if (q.trim()) sp.set('q', q.trim());
    if (statusFilter) sp.set('status', statusFilter);
    if (dueWindow) sp.set('dueWindow', dueWindow);
    if (whosNext) sp.set('whosNext', 'true');
    const res = await apiFetch<PaginatedResponse<ProjectListItem>>(`/api/projects?${sp}`);
    setData(res);
  }, [q, statusFilter, dueWindow, whosNext]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    void apiFetch<{ items: SavedViewItem[] }>('/api/saved-views?page=projects').then((r) => setViews(r.items)).catch(() => {});
    if (canCreate) {
      void apiFetch<{ items: TemplateSummary[] }>('/api/templates').then((r) => setTemplates(r.items)).catch(() => {});
      void apiFetch<PaginatedResponse<ClientListItem>>('/api/clients?pageSize=100').then((r) => {
        setClients(r.items);
        if (r.items[0]) setNewClientId(r.items[0].id);
      }).catch(() => {});
      void apiFetch<{ items: { id: string; name: string; role: Role; active: boolean }[] }>('/api/staff').then((r) => {
        setStaff(r.items.filter((s) => s.active));
        if (session?.user.id) setNewAssigneeId(session.user.id);
      }).catch(() => {});
    }
  }, [canCreate, session?.user.id]);

  const applyView = (v: SavedViewItem) => {
    const f = v.filters as { status?: string; dueWindow?: string; whosNext?: boolean };
    setStatusFilter(f.status ?? '');
    setDueWindow(f.dueWindow ?? '');
    setWhosNext(Boolean(f.whosNext));
    toast.showSuccess(`Applied view: ${v.name}`);
  };

  const handleCreate = async () => {
    try {
      const created = await apiFetch<ProjectListItem>('/api/projects', {
        method: 'POST',
        body: JSON.stringify({
          name: newName || `${newService} – ${newPeriod}`,
          clientId: newClientId || null,
          serviceName: newService,
          templateId: newTemplateId || null,
          periodLabel: newPeriod,
          clientDueOn: newClientDue,
          assigneeId: newAssigneeId || undefined,
        }),
      });
      setCreateOpen(false);
      setNewName('');
      toast.showSuccess('Project created.');
      navigate(`/projects/${created.id}`);
    } catch (err) {
      toast.showError(err instanceof ApiClientError ? err.message : 'Could not create project.');
    }
  };

  const boardStatuses = ['not_started', 'in_progress', 'waiting_on_client', 'in_review', 'completed'] as const;

  return (
    <div className="stack-24">
      <div className="page-header" style={{ marginBottom: 0 }}>
        <div>
          <h2 className="t-page">Projects</h2>
          <p className="t-body t-muted">Track client work, next steps, and due dates. Never hours or prices.</p>
        </div>
        {canCreate && (
          <Button variant="primary" onClick={() => setCreateOpen(true)}>
            <Plus size={16} strokeWidth={1.75} aria-hidden="true" />
            New project
          </Button>
        )}
      </div>

      {/* Saved Views Bar (Section 7.3) */}
      {views.length > 0 && (
        <div className="row-8">
          <Button
            variant={!statusFilter && !dueWindow && !whosNext ? 'primary' : 'outline'}
            style={{ height: 30, fontSize: 12 }}
            onClick={() => { setStatusFilter(''); setDueWindow(''); setWhosNext(false); }}
          >
            All
          </Button>
          {views.map((v) => (
            <Button
              key={v.id}
              variant="outline"
              style={{ height: 30, fontSize: 12 }}
              onClick={() => applyView(v)}
            >
              {v.name}
            </Button>
          ))}
        </div>
      )}

      {/* Search, layout & switches */}
      <div className="row-between">
        <div className="row-8" style={{ flex: 1 }}>
          <div style={{ position: 'relative', flex: '1 1 220px', maxWidth: 360 }}>
            <Search size={16} strokeWidth={1.75} style={{ position: 'absolute', left: 12, top: '50%', transform: 'translateY(-50%)', color: 'var(--text-2)' }} aria-hidden="true" />
            <input
              className="input"
              style={{ paddingLeft: 36 }}
              placeholder="Search project, client, or Client ID…"
              value={q}
              onChange={(e) => setQ(e.target.value)}
            />
          </div>
          <Button variant="outline" onClick={() => setFilterOpen(true)}>
            <Filter size={16} strokeWidth={1.75} aria-hidden="true" />
            Filters
          </Button>
        </div>

        <div className="row-12">
          <div className="row-8">
            <Switch checked={showNext} onChange={setShowNext} label="Show who's next" />
            <span className="t-help">Show who's next</span>
          </div>
          <div className="row-8">
            <Button variant={layout === 'list' ? 'primary' : 'outline'} onClick={() => setLayout('list')}>List</Button>
            <Button variant={layout === 'board' ? 'primary' : 'outline'} onClick={() => setLayout('board')}>Board</Button>
          </div>
        </div>
      </div>

      {!data ? (
        <TableSkeleton rows={6} columns={7} />
      ) : data.items.length === 0 ? (
        <EmptyState
          title="No projects yet."
          description={statusFilter || dueWindow || q ? 'No results match your active filters.' : 'Create one from a template to get started.'}
          action={
            statusFilter || dueWindow || q ? (
              <Button variant="outline" onClick={() => { setQ(''); setStatusFilter(''); setDueWindow(''); setWhosNext(false); }}>Clear filters</Button>
            ) : canCreate ? (
              <Button variant="primary" onClick={() => setCreateOpen(true)}>New project</Button>
            ) : undefined
          }
        />
      ) : layout === 'list' ? (
        <div className="table-wrap">
          <table className={`table${density === 'compact' ? ' compact' : ''}`}>
            <thead>
              <tr>
                <th className="sticky-col" style={{ minWidth: 230 }}>Project</th>
                <th>Client</th>
                <th>Status</th>
                <th style={{ minWidth: 130 }}>Progress</th>
                <th>{showNext ? "Who's next" : 'Assignee'}</th>
                <th className="num">Internal due</th>
                <th className="num">Client due</th>
              </tr>
            </thead>
            <tbody>
              {data.items.map((p) => (
                <tr key={p.id} className="clickable" onClick={() => navigate(`/projects/${p.id}`)}>
                  <td className="sticky-col">
                    <span className="t-label truncate" style={{ display: 'block', maxWidth: 260 }} title={p.name}>
                      {p.name}
                    </span>
                  </td>
                  <td className="t-muted">{p.clientName ?? 'Internal'}</td>
                  <td onClick={(e) => e.stopPropagation()}>
                    <div className="row-8" style={{ flexWrap: 'nowrap' }}>
                      {canCreate && !['completed', 'cancelled', 'on_hold'].includes(p.status) ? (
                        <select
                          aria-label={`Change status for ${p.name}`}
                          className="input"
                          value={p.status}
                          style={{ height: 28, padding: '0 8px', fontSize: 12, width: 'auto', minWidth: 124 }}
                          onChange={(e) => {
                            const nextStatus = e.target.value as ProjectListItem['status'];
                            const prevStatus = p.status;
                            if (nextStatus === prevStatus) return;
                            void apiFetch(`/api/projects/${p.id}/status`, {
                              method: 'POST',
                              body: JSON.stringify({ status: nextStatus, reason: 'Inline status update' }),
                            })
                              .then(() => {
                                toast.showSuccess(`Saved status: ${PROJECT_STATUS_LABELS[nextStatus]}`, () => {
                                  void apiFetch(`/api/projects/${p.id}/status`, {
                                    method: 'POST',
                                    body: JSON.stringify({ status: prevStatus, reason: 'Undo inline status update' }),
                                  }).then(() => void load());
                                });
                                void load();
                              })
                              .catch((err) => {
                                toast.showError(err instanceof ApiClientError ? err.message : 'Could not change status.');
                              });
                          }}
                        >
                          {(['not_started', 'in_progress', 'waiting_on_client', 'in_review'] as const).map((st) => (
                            <option key={st} value={st}>
                              {PROJECT_STATUS_LABELS[st]}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <StatusBadge tone={PROJECT_STATUS_TONES[p.status]} label={PROJECT_STATUS_LABELS[p.status]} />
                      )}
                      {p.isOverdue && <StatusBadge tone="red" label="Overdue" />}
                    </div>
                  </td>
                  <td><ProgressBar value={p.doneTasks} max={Math.max(1, p.totalTasks)} label={`${p.doneTasks} of ${p.totalTasks}`} /></td>
                  <td>{showNext ? (p.nextAssigneeName ?? '—') : p.assigneeName}</td>
                  <td className="num tabular t-help">{formatDate(p.internalDueOn)}</td>
                  <td className="num tabular">{formatDate(p.clientDueOn)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 12, alignItems: 'start' }}>
          {boardStatuses.map((st) => {
            const colItems = data.items.filter((p) => p.status === st);
            return (
              <div key={st} className="stack-8" style={{ background: 'var(--sidebar)', padding: 12, borderRadius: 8, border: '1px solid var(--divider)' }}>
                <div className="row-between">
                  <span className="t-label">{PROJECT_STATUS_LABELS[st]}</span>
                  <span className="t-help tabular">{colItems.length}</span>
                </div>
                {colItems.map((p) => (
                  <div
                    key={p.id}
                    className="card stack-4"
                    style={{ cursor: 'pointer', padding: 12 }}
                    onClick={() => navigate(`/projects/${p.id}`)}
                  >
                    <div className="t-label">{p.name}</div>
                    <div className="t-help">{p.clientName ?? 'Internal'}</div>
                    <div className="row-between">
                      <span className="t-help tabular">{p.doneTasks} of {p.totalTasks}</span>
                      <span className="t-help tabular">{formatDate(p.clientDueOn)}</span>
                    </div>
                  </div>
                ))}
              </div>
            );
          })}
        </div>
      )}

      <Drawer open={filterOpen} title="Filters" width={360} onClose={() => setFilterOpen(false)}>
        <div className="stack-16">
          <Field label="Status" htmlFor="pf-status">
            <select id="pf-status" className="select" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
              <option value="">All statuses</option>
              {PROJECT_STATUSES.map((s) => <option key={s} value={s}>{PROJECT_STATUS_LABELS[s]}</option>)}
            </select>
          </Field>
          <Field label="Due window" htmlFor="pf-due">
            <select id="pf-due" className="select" value={dueWindow} onChange={(e) => setDueWindow(e.target.value)}>
              <option value="">Any date</option>
              <option value="overdue">Overdue</option>
              <option value="today">Today</option>
              <option value="this_week">This week</option>
              <option value="next_14">Next 14 days</option>
            </select>
          </Field>
          <Button variant="outline" onClick={() => { setStatusFilter(''); setDueWindow(''); setWhosNext(false); setFilterOpen(false); }}>
            Clear filters
          </Button>
        </div>
      </Drawer>

      <Modal
        open={createOpen}
        title="New project"
        width={560}
        onClose={() => setCreateOpen(false)}
        footer={
          <>
            <Button variant="outline" onClick={() => setCreateOpen(false)}>Cancel</Button>
            <Button variant="primary" onClick={() => void handleCreate()}>Create project</Button>
          </>
        }
      >
        <div className="stack-16">
          <Field label="Client" htmlFor="np-client">
            <select id="np-client" className="select" value={newClientId} onChange={(e) => setNewClientId(e.target.value)}>
              {clients.map((c) => <option key={c.id} value={c.id}>{c.displayName} ({c.publicId})</option>)}
            </select>
          </Field>
          <Field label="Service (required, no price shown)" htmlFor="np-svc">
            <select id="np-svc" className="select" value={newService} onChange={(e) => setNewService(e.target.value)}>
              {ONBOARDING_SERVICE_NAMES.map((s) => <option key={s} value={s}>{s}</option>)}
            </select>
          </Field>
          <Field label="Start from template" htmlFor="np-tmpl" optional>
            <select id="np-tmpl" className="select" value={newTemplateId} onChange={(e) => setNewTemplateId(e.target.value)}>
              <option value="">Blank project</option>
              {templates.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
          </Field>
          <div className="grid-2">
            <Field label="Period" htmlFor="np-period">
              <input id="np-period" className="input" value={newPeriod} onChange={(e) => setNewPeriod(e.target.value)} />
            </Field>
            <Field label="Client due date" htmlFor="np-due">
              <input id="np-due" type="date" className="input" value={newClientDue} onChange={(e) => setNewClientDue(e.target.value)} />
            </Field>
          </div>
          <Field label="Assignee" htmlFor="np-assignee">
            <select id="np-assignee" className="select" value={newAssigneeId} onChange={(e) => setNewAssigneeId(e.target.value)}>
              {staff.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </Field>
          <Field label="Project name" htmlFor="np-name" optional help="Defaults to Service – Period.">
            <input id="np-name" className="input" value={newName} onChange={(e) => setNewName(e.target.value)} placeholder={`${newService} – ${newPeriod}`} />
          </Field>
        </div>
      </Modal>
    </div>
  );
}

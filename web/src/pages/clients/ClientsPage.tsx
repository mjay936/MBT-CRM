import {
  CLIENT_STATUSES,
  CLIENT_STATUS_LABELS,
  CLIENT_STATUS_TONES,
  US_STATES,
  type ClientGroup,
  type ClientListItem,
  type PaginatedResponse,
  type Role,
  type TagDef,
} from '@muse/shared';
import {
  ArrowDown,
  ArrowUp,
  Download,
  Filter,
  Plus,
  Search,
  Star,
} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { Drawer, Modal, useToast } from '@/components/ui/Overlays';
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

interface StaffOpt {
  id: string;
  name: string;
  role: Role;
  active: boolean;
}

export function ClientsPage() {
  const { session } = useAuth();
  const navigate = useNavigate();
  const toast = useToast();
  const [searchParams, setSearchParams] = useSearchParams();

  const canCreate = ['administrator', 'partner', 'lead'].includes(session?.user.role ?? '');
  const canExport = session?.user.role !== 'associate';
  const density = session?.preferences.tableDensity ?? 'comfortable';

  // Search-first mode unless browse=1 or search/filters active (Section 8.1)
  const [browseAll, setBrowseAll] = useState(searchParams.get('browse') === '1');
  const [query, setQuery] = useState(searchParams.get('q') ?? '');
  const [statusFilter, setStatusFilter] = useState(searchParams.get('status') ?? '');
  const [typeFilter, setTypeFilter] = useState(searchParams.get('type') ?? '');
  const [leadFilter, setLeadFilter] = useState(searchParams.get('leadId') ?? '');
  const [groupFilter, setGroupFilter] = useState(searchParams.get('groupId') ?? '');
  const [tagFilter, setTagFilter] = useState(searchParams.get('tagId') ?? '');
  const [stateFilter, setStateFilter] = useState(searchParams.get('filingState') ?? '');
  const [missingOnly, setMissingOnly] = useState(searchParams.get('missingOnly') === 'true');
  const [sortBy, setSortBy] = useState<'name' | 'public_id' | 'status' | 'partner' | 'lead' | 'type'>('name');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);

  const [filterOpen, setFilterOpen] = useState(false);
  const [favorites, setFavorites] = useState<ClientListItem[]>([]);
  const [recents, setRecents] = useState<ClientListItem[]>([]);
  const [tableData, setTableData] = useState<PaginatedResponse<ClientListItem> | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [staff, setStaff] = useState<StaffOpt[]>([]);
  const [groups, setGroups] = useState<ClientGroup[]>([]);
  const [tags, setTags] = useState<TagDef[]>([]);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [bulkModal, setBulkModal] = useState<'tag' | 'group' | 'lead' | null>(null);
  const [bulkChoice, setBulkChoice] = useState('');

  const hasFilters = Boolean(query.trim() || statusFilter || typeFilter || leadFilter || groupFilter || tagFilter || stateFilter || missingOnly);
  const showTable = browseAll || hasFilters;

  // Load lookup options once
  useEffect(() => {
    void apiFetch<{ items: StaffOpt[] }>('/api/staff').then((r) => setStaff(r.items.filter((s) => s.active))).catch(() => {});
    void apiFetch<{ items: TagDef[] }>('/api/tags').then((r) => setTags(r.items)).catch(() => {});
    if (session?.user.role !== 'finance') {
      void apiFetch<{ items: ClientGroup[] }>('/api/groups').then((r) => setGroups(r.items)).catch(() => {});
    }
  }, [session?.user.role]);

  // Load favorites & recents for search-first landing
  useEffect(() => {
    if (showTable) return;
    setLoading(true);
    Promise.all([
      apiFetch<PaginatedResponse<ClientListItem>>('/api/clients?favoritesOnly=true&pageSize=25'),
      apiFetch<PaginatedResponse<ClientListItem>>('/api/clients?recentsOnly=true&pageSize=25'),
    ])
      .then(([fav, rec]) => {
        setFavorites(fav.items);
        setRecents(rec.items);
        setError(null);
      })
      .catch((err) => setError(err instanceof ApiClientError ? err.message : "Clients couldn't load. Try again."))
      .finally(() => setLoading(false));
  }, [showTable]);

  const loadTable = useCallback(async () => {
    if (!showTable) return;
    setLoading(true);
    setError(null);
    const params = new URLSearchParams({
      sortBy,
      sortDir,
      page: String(page),
      pageSize: String(pageSize),
    });
    if (query.trim()) params.set('q', query.trim());
    if (statusFilter) params.set('status', statusFilter);
    if (typeFilter) params.set('type', typeFilter);
    if (leadFilter) params.set('leadId', leadFilter);
    if (groupFilter) params.set('groupId', groupFilter);
    if (tagFilter) params.set('tagId', tagFilter);
    if (stateFilter) params.set('filingState', stateFilter);
    if (missingOnly) params.set('missingOnly', 'true');
    try {
      const res = await apiFetch<PaginatedResponse<ClientListItem>>(`/api/clients?${params}`);
      setTableData(res);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Clients couldn't load. Try again.");
    } finally {
      setLoading(false);
    }
  }, [showTable, sortBy, sortDir, page, pageSize, query, statusFilter, typeFilter, leadFilter, groupFilter, tagFilter, stateFilter, missingOnly]);

  useEffect(() => {
    void loadTable();
  }, [loadTable]);

  const clearFilters = () => {
    setQuery('');
    setStatusFilter('');
    setTypeFilter('');
    setLeadFilter('');
    setGroupFilter('');
    setTagFilter('');
    setStateFilter('');
    setMissingOnly(false);
    setPage(1);
    setSearchParams(browseAll ? { browse: '1' } : {});
  };

  const toggleSort = (col: typeof sortBy) => {
    if (sortBy === col) setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    else {
      setSortBy(col);
      setSortDir('asc');
    }
  };

  const runBulk = async () => {
    if (!bulkModal || !bulkChoice) return;
    try {
      const body =
        bulkModal === 'tag'
          ? { clientIds: selectedIds, action: 'add_tag', tagId: bulkChoice }
          : bulkModal === 'group'
            ? { clientIds: selectedIds, action: 'add_to_group', groupId: bulkChoice }
            : { clientIds: selectedIds, action: 'change_lead', leadId: bulkChoice };
      const res = await apiFetch<{ changed: number; skipped: number }>('/api/clients/bulk', {
        method: 'POST',
        body: JSON.stringify(body),
      });
      toast.showSuccess(`Updated ${res.changed} client${res.changed === 1 ? '' : 's'}${res.skipped ? ` (${res.skipped} skipped)` : ''}.`);
      setSelectedIds([]);
      setBulkModal(null);
      setBulkChoice('');
      void loadTable();
    } catch (err) {
      toast.showError(err instanceof ApiClientError ? err.message : 'Bulk action failed.');
    }
  };

  const SortIcon = ({ col }: { col: typeof sortBy }) =>
    sortBy === col ? (sortDir === 'asc' ? <ArrowUp size={14} strokeWidth={1.75} /> : <ArrowDown size={14} strokeWidth={1.75} />) : null;

  return (
    <div className="stack-24">
      <div className="page-header" style={{ marginBottom: 0 }}>
        <div>
          <h2 className="t-page">All Clients</h2>
          <p className="t-body t-muted">
            Search by name or Client ID. Tax IDs are masked and never searched here.
          </p>
        </div>
        <div className="row-8">
          {canExport && showTable && (
            <a href="/api/clients/export" className="btn btn-outline">
              <Download size={16} strokeWidth={1.75} aria-hidden="true" />
              Export CSV
            </a>
          )}
          {canCreate && (
            <Link to="/clients/new" className="btn btn-primary">
              <Plus size={16} strokeWidth={1.75} aria-hidden="true" />
              New client
            </Link>
          )}
        </div>
      </div>

      {/* Search & Controls */}
      <div className="row-between">
        <div className="row-8" style={{ flex: 1, minWidth: 240 }}>
          <div style={{ position: 'relative', flex: '1 1 220px', minWidth: 200, maxWidth: 420 }}>
            <Search
              size={16}
              strokeWidth={1.75}
              style={{ position: 'absolute', left: 12, top: '50%', transform: 'translateY(-50%)', color: 'var(--text-2)' }}
              aria-hidden="true"
            />
            <input
              type="text"
              className="input"
              style={{ paddingLeft: 36 }}
              placeholder="Search client name or 8-character ID…"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setPage(1);
              }}
              aria-label="Search clients"
            />
          </div>
          <Button variant="outline" onClick={() => setFilterOpen(true)}>
            <Filter size={16} strokeWidth={1.75} aria-hidden="true" />
            Filters
          </Button>
          {!showTable ? (
            <Button
              variant="outline"
              onClick={() => {
                setBrowseAll(true);
                setSearchParams({ browse: '1' });
              }}
            >
              Browse all
            </Button>
          ) : (
            <Button
              variant="quiet"
              onClick={() => {
                setBrowseAll(false);
                clearFilters();
                setSearchParams({});
              }}
            >
              Back to search
            </Button>
          )}
        </div>
      </div>

      {/* Active Filter Chips */}
      {hasFilters && (
        <div className="row-8">
          {statusFilter && <Tag label={`Status: ${CLIENT_STATUS_LABELS[statusFilter as keyof typeof CLIENT_STATUS_LABELS] ?? statusFilter}`} color="#23598F" />}
          {typeFilter && <Tag label={`Type: ${typeFilter}`} color="#0B6E63" />}
          {stateFilter && <Tag label={`State: ${stateFilter}`} color="#6B3FA0" />}
          {missingOnly && <Tag label="Missing info" color="#7A4F00" />}
          <Button variant="quiet" onClick={clearFilters}>Clear filters</Button>
        </div>
      )}

      {error && (
        <AlertBanner tone="red" action={<Button variant="outline" onClick={() => void loadTable()}>Try again</Button>}>
          {error}
        </AlertBanner>
      )}

      {/* Search-first landing (Section 8.1) */}
      {!showTable && !error && (
        <div className="stack-24">
          <section className="stack-12">
            <h3 className="t-section">Favorites</h3>
            {favorites.length === 0 ? (
              <div className="card">
                <p className="t-body t-muted">
                  No favorite clients yet. Click <strong>Browse all</strong> to open a client and star it.
                </p>
              </div>
            ) : (
              <div className="grid-3">
                {favorites.map((c) => (
                  <Link
                    key={c.id}
                    to={`/clients/${c.id}`}
                    className="card stack-8"
                    style={{ textDecoration: 'none', color: 'inherit' }}
                  >
                    <div className="row-between">
                      <span className="t-label truncate">{c.displayName}</span>
                      <Star size={14} strokeWidth={1.75} fill="currentColor" style={{ color: 'var(--status-amber-text)', flexShrink: 0 }} aria-hidden="true" />
                    </div>
                    <div className="row-between">
                      <span className="t-help tabular">{c.publicId}</span>
                      <StatusBadge tone={CLIENT_STATUS_TONES[c.status]} label={CLIENT_STATUS_LABELS[c.status]} />
                    </div>
                  </Link>
                ))}
              </div>
            )}
          </section>

          <section className="stack-12">
            <h3 className="t-section">Recent clients</h3>
            {recents.length === 0 ? (
              <EmptyState
                title="No recent clients yet."
                description={
                  session?.user.role === 'associate'
                    ? 'Associates see clients from assigned work or temporary access grants.'
                    : 'Search above or click Browse all to view your clients.'
                }
                action={
                  <Button variant="primary" onClick={() => setBrowseAll(true)}>
                    Browse all
                  </Button>
                }
              />
            ) : (
              <div className="grid-3">
                {recents.map((c) => (
                  <Link
                    key={c.id}
                    to={`/clients/${c.id}`}
                    className="card stack-8"
                    style={{ textDecoration: 'none', color: 'inherit' }}
                  >
                    <div className="t-label truncate">{c.displayName}</div>
                    <div className="row-between">
                      <span className="t-help tabular">{c.publicId}</span>
                      <StatusBadge tone={CLIENT_STATUS_TONES[c.status]} label={CLIENT_STATUS_LABELS[c.status]} />
                    </div>
                  </Link>
                ))}
              </div>
            )}
          </section>
        </div>
      )}

      {/* Full Table View */}
      {showTable && !error && (
        loading && !tableData ? (
          <TableSkeleton rows={6} columns={8} />
        ) : tableData && tableData.items.length === 0 ? (
          <EmptyState
            title={hasFilters ? 'No results match your filters.' : 'No clients yet.'}
            description={
              hasFilters
                ? 'Try clearing your search or filters.'
                : session?.user.role === 'associate'
                  ? 'You have no assigned clients right now.'
                  : 'Add your first client to start their work.'
            }
            action={
              hasFilters ? (
                <Button variant="outline" onClick={clearFilters}>Clear filters</Button>
              ) : canCreate ? (
                <Link to="/clients/new" className="btn btn-primary">New client</Link>
              ) : undefined
            }
          />
        ) : tableData ? (
          <div>
            {selectedIds.length > 0 && canCreate && (
              <div className="bulk-bar">
                <div className="row-8">
                  <strong>{selectedIds.length} selected</strong>
                  <Button variant="quiet" onClick={() => setSelectedIds(tableData.items.map((c) => c.id))}>
                    Select all {tableData.items.length}
                  </Button>
                </div>
                <div className="row-8">
                  <Button variant="outline" onClick={() => { setBulkModal('tag'); setBulkChoice(tags[0]?.id ?? ''); }}>Add tag</Button>
                  <Button variant="outline" onClick={() => { setBulkModal('group'); setBulkChoice(groups[0]?.id ?? ''); }}>Add to group</Button>
                  <Button variant="outline" onClick={() => { setBulkModal('lead'); setBulkChoice(staff.find((s) => s.role === 'lead')?.id ?? ''); }}>Change Lead</Button>
                  <Button variant="quiet" onClick={() => setSelectedIds([])}>Clear</Button>
                </div>
              </div>
            )}

            <div className="table-wrap">
              <table className={`table${density === 'compact' ? ' compact' : ''}`}>
                <thead>
                  <tr>
                    {canCreate && (
                      <th className="sticky-col" style={{ width: 44 }}>
                        <input
                          type="checkbox"
                          aria-label="Select visible clients"
                          checked={selectedIds.length === tableData.items.length && tableData.items.length > 0}
                          onChange={(e) => setSelectedIds(e.target.checked ? tableData.items.map((c) => c.id) : [])}
                        />
                      </th>
                    )}
                    <th className="sticky-col" style={{ left: canCreate ? 44 : 0, minWidth: 220 }}>
                      <button type="button" className="sort-btn" onClick={() => toggleSort('name')}>
                        Name <SortIcon col="name" />
                      </button>
                    </th>
                    <th>
                      <button type="button" className="sort-btn" onClick={() => toggleSort('public_id')}>
                        Client ID <SortIcon col="public_id" />
                      </button>
                    </th>
                    <th>
                      <button type="button" className="sort-btn" onClick={() => toggleSort('type')}>
                        Type <SortIcon col="type" />
                      </button>
                    </th>
                    <th>
                      <button type="button" className="sort-btn" onClick={() => toggleSort('status')}>
                        Status <SortIcon col="status" />
                      </button>
                    </th>
                    <th>
                      <button type="button" className="sort-btn" onClick={() => toggleSort('partner')}>
                        Partner <SortIcon col="partner" />
                      </button>
                    </th>
                    <th>
                      <button type="button" className="sort-btn" onClick={() => toggleSort('lead')}>
                        Lead <SortIcon col="lead" />
                      </button>
                    </th>
                    <th>Group</th>
                    <th className="num">Open projects</th>
                    <th>Next due</th>
                  </tr>
                </thead>
                <tbody>
                  {tableData.items.map((c) => (
                    <tr
                      key={c.id}
                      className="clickable"
                      onClick={() => navigate(`/clients/${c.id}`)}
                    >
                      {canCreate && (
                        <td className="sticky-col" onClick={(e) => e.stopPropagation()}>
                          <input
                            type="checkbox"
                            aria-label={`Select ${c.displayName}`}
                            checked={selectedIds.includes(c.id)}
                            onChange={() =>
                              setSelectedIds((prev) =>
                                prev.includes(c.id) ? prev.filter((x) => x !== c.id) : [...prev, c.id]
                              )
                            }
                          />
                        </td>
                      )}
                      <td className="sticky-col" style={{ left: canCreate ? 44 : 0 }}>
                        <div className="row-8" style={{ flexWrap: 'nowrap' }}>
                          {c.isFavorite && (
                            <Star size={14} strokeWidth={1.75} fill="currentColor" style={{ color: 'var(--status-amber-text)', flexShrink: 0 }} aria-label="Favorite" />
                          )}
                          <span className="t-label truncate" style={{ maxWidth: 210 }} title={c.displayName}>
                            {c.displayName}
                          </span>
                        </div>
                      </td>
                      <td className="tabular t-help">{c.publicId}</td>
                      <td style={{ textTransform: 'capitalize' }}>{c.type}</td>
                      <td>
                        <StatusBadge tone={CLIENT_STATUS_TONES[c.status]} label={CLIENT_STATUS_LABELS[c.status]} />
                      </td>
                      <td className="t-muted">{c.partnerName}</td>
                      <td className="t-muted">{c.leadName}</td>
                      <td className="t-help">
                        {c.groups[0]?.name ?? '—'}
                      </td>
                      <td className="num t-muted">{c.openProjectsCount}</td>
                      <td className="t-help">{c.nextDueDate ?? '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="pagination-bar">
              <span>
                {(tableData.page - 1) * tableData.pageSize + 1}–
                {Math.min(tableData.page * tableData.pageSize, tableData.total)} of {tableData.total}
              </span>
              <div className="row-8">
                <select
                  className="select"
                  aria-label="Rows per page"
                  style={{ width: 80, height: 32 }}
                  value={pageSize}
                  onChange={(e) => {
                    setPageSize(Number(e.target.value));
                    setPage(1);
                  }}
                >
                  <option value={25}>25</option>
                  <option value={50}>50</option>
                  <option value={100}>100</option>
                </select>
                <Button variant="outline" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>Previous</Button>
                <Button variant="outline" disabled={page * pageSize >= tableData.total} onClick={() => setPage((p) => p + 1)}>Next</Button>
              </div>
            </div>
          </div>
        ) : null
      )}

      {/* 360px Filter Drawer */}
      <Drawer
        open={filterOpen}
        title="Filters"
        width={360}
        onClose={() => setFilterOpen(false)}
        footer={
          <>
            <Button variant="quiet" onClick={() => { clearFilters(); setFilterOpen(false); }}>Clear filters</Button>
            <Button variant="primary" onClick={() => { setBrowseAll(true); setFilterOpen(false); }}>Apply filters</Button>
          </>
        }
      >
        <div className="stack-16">
          <Field label="Status" htmlFor="cf-status">
            <select id="cf-status" className="select" value={statusFilter} onChange={(e) => { setStatusFilter(e.target.value); setPage(1); }}>
              <option value="">All statuses</option>
              {CLIENT_STATUSES.map((s) => (
                <option key={s} value={s}>{CLIENT_STATUS_LABELS[s]}</option>
              ))}
            </select>
          </Field>
          <Field label="Type" htmlFor="cf-type">
            <select id="cf-type" className="select" value={typeFilter} onChange={(e) => { setTypeFilter(e.target.value); setPage(1); }}>
              <option value="">All types</option>
              <option value="individual">Individual</option>
              <option value="business">Business</option>
            </select>
          </Field>
          <Field label="Team Lead" htmlFor="cf-lead">
            <select id="cf-lead" className="select" value={leadFilter} onChange={(e) => { setLeadFilter(e.target.value); setPage(1); }}>
              <option value="">Any Lead</option>
              {staff.filter((s) => s.role === 'lead').map((s) => (
                <option key={s.id} value={s.id}>{s.name}</option>
              ))}
            </select>
          </Field>
          {groups.length > 0 && (
            <Field label="Group" htmlFor="cf-group">
              <select id="cf-group" className="select" value={groupFilter} onChange={(e) => { setGroupFilter(e.target.value); setPage(1); }}>
                <option value="">Any group</option>
                {groups.map((g) => (
                  <option key={g.id} value={g.id}>{g.name}</option>
                ))}
              </select>
            </Field>
          )}
          <Field label="Tag" htmlFor="cf-tag">
            <select id="cf-tag" className="select" value={tagFilter} onChange={(e) => { setTagFilter(e.target.value); setPage(1); }}>
              <option value="">Any tag</option>
              {tags.map((t) => (
                <option key={t.id} value={t.id}>{t.name}</option>
              ))}
            </select>
          </Field>
          <Field label="Filing state" htmlFor="cf-state">
            <select id="cf-state" className="select" value={stateFilter} onChange={(e) => { setStateFilter(e.target.value); setPage(1); }}>
              <option value="">Any state</option>
              {US_STATES.map((st) => (
                <option key={st} value={st}>{st}</option>
              ))}
            </select>
          </Field>
          <label className="choice-label">
            <input type="checkbox" checked={missingOnly} onChange={(e) => { setMissingOnly(e.target.checked); setPage(1); }} />
            Missing activation info only
          </label>
        </div>
      </Drawer>

      {/* Bulk Action Modal */}
      <Modal
        open={Boolean(bulkModal)}
        title={bulkModal === 'tag' ? 'Add tag' : bulkModal === 'group' ? 'Add to group' : 'Change Team Lead'}
        width={440}
        onClose={() => setBulkModal(null)}
        footer={
          <>
            <Button variant="outline" onClick={() => setBulkModal(null)}>Cancel</Button>
            <Button variant="primary" onClick={() => void runBulk()}>Apply</Button>
          </>
        }
      >
        <Field label={`Choose ${bulkModal}`} htmlFor="bulk-select">
          <select id="bulk-select" className="select" value={bulkChoice} onChange={(e) => setBulkChoice(e.target.value)}>
            {bulkModal === 'tag' && tags.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            {bulkModal === 'group' && groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
            {bulkModal === 'lead' && staff.filter((s) => s.role === 'lead').map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        </Field>
      </Modal>
    </div>
  );
}

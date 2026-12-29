import { formatDate } from '@muse/shared';
import { ArrowDown, ArrowUp, Filter, SlidersHorizontal } from 'lucide-react';
import { useMemo, useState } from 'react';
import { HorizontalBarChart, LineChart } from '@/components/ui/Charts';
import { Drawer, Modal, useToast } from '@/components/ui/Overlays';
import { DateField, SearchablePicker } from '@/components/ui/Pickers';
import {
  AlertBanner,
  Avatar,
  Button,
  EmptyState,
  Field,
  ProgressBar,
  StatusBadge,
  SummaryMetric,
  Switch,
  TableSkeleton,
  Tag,
  Tooltip,
  type StatusTone,
} from '@/components/ui/Primitives';
import { useAuth } from '@/lib/auth';

interface SampleRow {
  id: string;
  name: string;
  client: string;
  statusTone: StatusTone;
  statusLabel: string;
  done: number;
  total: number;
  dueDate: string;
  tag: string;
  tagColor: string;
}

const SAMPLE_ROWS: SampleRow[] = [
  { id: '1', name: 'Monthly bookkeeping close – Dec 2026', client: 'Harbor Lane Dental LLC', statusTone: 'blue', statusLabel: 'In progress', done: 4, total: 6, dueDate: '2027-01-15', tag: 'Monthly', tagColor: '#0B6E63' },
  { id: '2', name: 'Weekly payroll run – Week 52', client: 'Bluebird Bakery LLC', statusTone: 'purple', statusLabel: 'In review', done: 3, total: 4, dueDate: '2027-01-03', tag: 'Payroll', tagColor: '#6B3FA0' },
  { id: '3', name: 'Sales tax filing – Q4 2026', client: 'Northgate Gas Station LLC', statusTone: 'red', statusLabel: 'Overdue', done: 1, total: 5, dueDate: '2026-12-20', tag: 'Urgent', tagColor: '#B03421' },
  { id: '4', name: 'New business onboarding', client: 'Riverbend Cafe LLC', statusTone: 'amber', statusLabel: 'Waiting', done: 2, total: 4, dueDate: '2027-01-10', tag: 'Onboarding', tagColor: '#7A4F00' },
  { id: '5', name: 'Corporate return (1120)', client: 'Summit Legal PC', statusTone: 'green', statusLabel: 'Done', done: 5, total: 5, dueDate: '2026-12-15', tag: 'Tax', tagColor: '#1E6B3A' },
  { id: '6', name: 'Quarterly estimated taxes', client: 'Dana Whitfield', statusTone: 'gray', statusLabel: 'Not started', done: 0, total: 4, dueDate: '2027-01-15', tag: 'Tax', tagColor: '#1E6B3A' },
];

const PICKER_OPTIONS = [
  { id: 'harbor', label: 'Harbor Lane Dental LLC', sublabel: 'BKDZ4812' },
  { id: 'bluebird', label: 'Bluebird Bakery LLC', sublabel: 'QPTM9031' },
  { id: 'riverbend', label: 'Riverbend Cafe LLC', sublabel: 'WXYN5420' },
  { id: 'northgate', label: 'Northgate Gas Station LLC', sublabel: 'FJKL7163' },
  { id: 'summit', label: 'Summit Legal PC', sublabel: 'VRGP2948' },
  { id: 'patel', label: 'Patel Retail Group LLC', sublabel: 'HMCX6305' },
];

export function ComponentShowcasePage() {
  const { session, updatePreferences } = useAuth();
  const toast = useToast();

  const [tab, setTab] = useState<'controls' | 'table' | 'overlays' | 'charts'>('controls');
  const [pickerVal, setPickerVal] = useState('');
  const [dateVal, setDateVal] = useState('2027-01-15');
  const [switchVal, setSwitchVal] = useState(true);
  const [checkA, setCheckA] = useState(true);
  const [radioVal, setRadioVal] = useState('normal');
  const [inputErr, setInputErr] = useState('');

  // Table states
  const [tableState, setTableState] = useState<'data' | 'loading' | 'empty' | 'no-results' | 'error'>('data');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [pageSize, setPageSize] = useState(25);

  // Overlays
  const [filterDrawer, setFilterDrawer] = useState(false);
  const [editDrawer, setEditDrawer] = useState(false);
  const [editNote, setEditNote] = useState('Initial note');
  const [editDirty, setEditDirty] = useState(false);
  const [confirmModal, setConfirmModal] = useState(false);
  const [formModal, setFormModal] = useState(false);

  const density = session?.preferences.tableDensity ?? 'comfortable';

  const sortedRows = useMemo(() => {
    const copy = [...SAMPLE_ROWS];
    copy.sort((a, b) => (sortDir === 'asc' ? a.dueDate.localeCompare(b.dueDate) : b.dueDate.localeCompare(a.dueDate)));
    return copy;
  }, [sortDir]);

  const toggleRow = (id: string) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  return (
    <div className="stack-24">
      <div className="page-header" style={{ marginBottom: 0 }}>
        <div>
          <h2 className="t-page">Component Showcase</h2>
          <p className="t-body t-muted">
            Interactive reference for the MUSE MBT CRM design system (Section 4). Sample labels only — no real records.
          </p>
        </div>
        <div className="row-8">
          <Button
            variant="outline"
            onClick={() => toast.showSuccess('Changes saved.', () => toast.showSuccess('Undone.'))}
          >
            Trigger success toast
          </Button>
          <Button
            variant="outline"
            onClick={() => toast.showError('The internal due date must be on or before the client due date.')}
          >
            Trigger error toast
          </Button>
        </div>
      </div>

      {/* Tabs (40px, 2px brand underline) */}
      <div className="tabs" role="tablist" aria-label="Component sections">
        {[
          { id: 'controls', label: 'Controls & tokens' },
          { id: 'table', label: 'Table & states' },
          { id: 'overlays', label: 'Drawers & modals' },
          { id: 'charts', label: 'Charts & metrics' },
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

      {tab === 'controls' && (
        <div className="stack-24">
          <section className="card stack-12">
            <h3 className="t-card">Typography scale (Source Sans 3, sentence case, min 12 px)</h3>
            <div className="stack-8">
              <div className="t-page">Page title — 24 / 32 px, weight 600</div>
              <div className="t-section">Section title — 18 / 26 px, weight 600</div>
              <div className="t-card">Card or drawer title — 16 / 24 px, weight 600</div>
              <div className="t-body">Body, table cells, inputs — 14 / 20 px, weight 400</div>
              <div className="t-label">Table headers, labels — 13 / 18 px, weight 500</div>
              <div className="t-help">Helper text, timestamps — 12 / 16 px, weight 400</div>
            </div>
          </section>

          <section className="card stack-16">
            <h3 className="t-card">Buttons & states</h3>
            <div className="row-12">
              <Button variant="primary">Create project</Button>
              <Button variant="outline">Cancel</Button>
              <Button variant="quiet">Reset view</Button>
              <Button variant="danger">Delete item</Button>
              <Button variant="danger-outline">Revoke grant</Button>
              <Button variant="primary" loading>Saving…</Button>
              <Tooltip text="Finish the required task first">
                <Button variant="outline" disabled disabledReason="Finish the required task first">
                  Disabled
                </Button>
              </Tooltip>
            </div>
          </section>

          <section className="card stack-16">
            <h3 className="t-card">Status labels, tags, avatars & progress</h3>
            <div className="row-12">
              <StatusBadge tone="gray" label="Not started" />
              <StatusBadge tone="blue" label="In progress" />
              <StatusBadge tone="amber" label="Waiting" />
              <StatusBadge tone="purple" label="In review" />
              <StatusBadge tone="green" label="Done" />
              <StatusBadge tone="red" label="Overdue" />
            </div>
            <div className="row-12">
              <Tag label="Bookkeeping" color="#0B6E63" />
              <Tag label="Payroll" color="#6B3FA0" />
              <Tag label="Priority" color="#B03421" />
              <Avatar name="Alex Morgan" size={24} />
              <Avatar name="Maya Chen" size={32} />
              <Avatar name="Priya Nair" size={40} />
            </div>
            <div style={{ maxWidth: 320 }}>
              <ProgressBar value={4} max={7} />
            </div>
          </section>

          <section className="card stack-16 page-narrow">
            <h3 className="t-card">Form controls (36 px desktop, 44 px phone)</h3>
            <Field label="Project name" htmlFor="demo-name" help="Suggest: Service – Period">
              <input id="demo-name" className="input" placeholder="Monthly bookkeeping – Jan 2027" />
            </Field>
            <Field
              label="Internal due date"
              htmlFor="demo-date"
              help="Type a date or click the calendar icon. Displays as Jan 15, 2027."
            >
              <DateField id="demo-date" value={dateVal} onChange={setDateVal} />
            </Field>
            <Field
              label="Client picker"
              htmlFor="demo-picker"
              optional
              help="Starts after 2 characters, up to 10 matches, supports arrow keys, Enter, and Esc."
            >
              <SearchablePicker
                id="demo-picker"
                options={PICKER_OPTIONS}
                value={pickerVal}
                onChange={setPickerVal}
                placeholder="Type “ha” or “bl”…"
              />
            </Field>
            <Field
              label="Validation error example"
              htmlFor="demo-err"
              error={inputErr || 'The internal due date must be on or before the client due date.'}
            >
              <input
                id="demo-err"
                className="input has-error"
                value={inputErr}
                onChange={(e) => setInputErr(e.target.value)}
                placeholder="Type to test error display"
              />
            </Field>
            <Field label="Description" htmlFor="demo-desc" optional>
              <textarea id="demo-desc" className="textarea" placeholder="Add context for the assigned team…" />
            </Field>
            <div className="row-16">
              <label className="choice-label">
                <input type="checkbox" checked={checkA} onChange={(e) => setCheckA(e.target.checked)} />
                Required step
              </label>
              <label className="choice-label">
                <input type="radio" name="prio" checked={radioVal === 'normal'} onChange={() => setRadioVal('normal')} />
                Normal
              </label>
              <label className="choice-label">
                <input type="radio" name="prio" checked={radioVal === 'high'} onChange={() => setRadioVal('high')} />
                High
              </label>
              <div className="row-8">
                <Switch checked={switchVal} onChange={setSwitchVal} label="Toggle immediate setting" />
                <span className="t-body">Immediate switch ({switchVal ? 'On' : 'Off'})</span>
              </div>
            </div>
          </section>
        </div>
      )}

      {tab === 'table' && (
        <div className="stack-16">
          <div className="row-between">
            <div className="row-8">
              <span className="t-label">State:</span>
              {(['data', 'loading', 'empty', 'no-results', 'error'] as const).map((s) => (
                <Button key={s} variant={tableState === s ? 'primary' : 'outline'} onClick={() => setTableState(s)}>
                  {s === 'no-results' ? 'No results' : s.charAt(0).toUpperCase() + s.slice(1)}
                </Button>
              ))}
            </div>
            <div className="row-8">
              <Button
                variant="outline"
                onClick={() => void updatePreferences({ tableDensity: density === 'compact' ? 'comfortable' : 'compact' })}
              >
                <SlidersHorizontal size={16} strokeWidth={1.75} aria-hidden="true" />
                Density: {density}
              </Button>
            </div>
          </div>

          {tableState === 'loading' && <TableSkeleton rows={5} columns={6} />}

          {tableState === 'empty' && (
            <EmptyState
              title="No projects yet."
              description="Create one from a template to get started."
              action={<Button variant="primary" onClick={() => setTableState('data')}>Create project</Button>}
            />
          )}

          {tableState === 'no-results' && (
            <EmptyState
              title="No results match your filters."
              description="Active filter: Status is Overdue."
              action={<Button variant="outline" onClick={() => setTableState('data')}>Clear filters</Button>}
            />
          )}

          {tableState === 'error' && (
            <AlertBanner
              tone="red"
              action={<Button variant="outline" onClick={() => setTableState('data')}>Try again</Button>}
            >
              Projects couldn't load. Try again.
            </AlertBanner>
          )}

          {tableState === 'data' && (
            <div>
              {selectedIds.length > 0 && (
                <div className="bulk-bar">
                  <div className="row-8">
                    <strong>{selectedIds.length} selected</strong>
                    <Button variant="quiet" onClick={() => setSelectedIds(sortedRows.map((r) => r.id))}>
                      Select all {sortedRows.length}
                    </Button>
                  </div>
                  <div className="row-8">
                    <Button variant="outline" onClick={() => toast.showSuccess('Bulk tag simulated.')}>Add tag</Button>
                    <Button variant="quiet" onClick={() => setSelectedIds([])}>Clear</Button>
                  </div>
                </div>
              )}

              <div className="table-wrap">
                <table className={`table${density === 'compact' ? ' compact' : ''}`}>
                  <thead>
                    <tr>
                      <th className="sticky-col" style={{ width: 44 }}>
                        <input
                          type="checkbox"
                          aria-label="Select visible rows"
                          checked={selectedIds.length === sortedRows.length}
                          onChange={(e) => setSelectedIds(e.target.checked ? sortedRows.map((r) => r.id) : [])}
                        />
                      </th>
                      <th className="sticky-col" style={{ left: 44, minWidth: 240 }}>Project</th>
                      <th style={{ minWidth: 180 }}>Client</th>
                      <th>Status</th>
                      <th style={{ minWidth: 140 }}>Progress</th>
                      <th>Tag</th>
                      <th className="num">
                        <button
                          type="button"
                          className="sort-btn"
                          onClick={() => setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'))}
                        >
                          Client due
                          {sortDir === 'asc' ? <ArrowUp size={14} strokeWidth={1.75} /> : <ArrowDown size={14} strokeWidth={1.75} />}
                        </button>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {sortedRows.map((row) => (
                      <tr
                        key={row.id}
                        className="clickable"
                        onClick={() => toast.showSuccess(`Opened sample row: ${row.name}`)}
                      >
                        <td
                          className="sticky-col"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <input
                            type="checkbox"
                            aria-label={`Select ${row.name}`}
                            checked={selectedIds.includes(row.id)}
                            onChange={() => toggleRow(row.id)}
                          />
                        </td>
                        <td className="sticky-col" style={{ left: 44, maxWidth: 260 }}>
                          <span className="truncate" style={{ display: 'block', fontWeight: 500 }} title={row.name}>
                            {row.name}
                          </span>
                        </td>
                        <td className="t-muted">{row.client}</td>
                        <td><StatusBadge tone={row.statusTone} label={row.statusLabel} /></td>
                        <td><ProgressBar value={row.done} max={row.total} /></td>
                        <td><Tag label={row.tag} color={row.tagColor} /></td>
                        <td className="num">{formatDate(row.dueDate)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="pagination-bar">
                <span>1–{sortedRows.length} of {sortedRows.length}</span>
                <div className="row-8">
                  <label htmlFor="demo-pagesize" className="t-help">Rows per page</label>
                  <select
                    id="demo-pagesize"
                    className="select"
                    style={{ width: 84, height: 32 }}
                    value={pageSize}
                    onChange={(e) => setPageSize(Number(e.target.value))}
                  >
                    <option value={25}>25</option>
                    <option value={50}>50</option>
                    <option value={100}>100</option>
                  </select>
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {tab === 'overlays' && (
        <section className="card stack-16 page-narrow">
          <h3 className="t-card">Drawers and pop-ups (Section 4.7)</h3>
          <p className="t-body t-muted">
            Filters open in a 360 px right drawer. Quick edits open in a 480 px right drawer with an unsaved-changes guard on Esc or close.
          </p>
          <div className="row-12">
            <Button variant="outline" onClick={() => setFilterDrawer(true)}>
              <Filter size={16} strokeWidth={1.75} aria-hidden="true" />
              Open filter drawer (360 px)
            </Button>
            <Button variant="outline" onClick={() => { setEditDirty(false); setEditDrawer(true); }}>
              Open edit drawer (480 px)
            </Button>
            <Button variant="outline" onClick={() => setConfirmModal(true)}>
              Open confirm pop-up (440 px)
            </Button>
            <Button variant="outline" onClick={() => setFormModal(true)}>
              Open form pop-up (560 px)
            </Button>
          </div>
        </section>
      )}

      {tab === 'charts' && (
        <div className="stack-24">
          <div className="summary-grid">
            <SummaryMetric label="Overdue" value={3} note="Sample metric" />
            <SummaryMetric label="Due today" value={7} note="Sample metric" />
            <SummaryMetric label="Waiting on clients" value={5} note="Sample metric" />
            <SummaryMetric label="In review" value={2} note="Sample metric" />
          </div>
          <div className="grid-2">
            <HorizontalBarChart
              title="Open tasks by person (sample)"
              data={[
                { label: 'Maya Chen', value: 18 },
                { label: 'Priya Nair', value: 12 },
                { label: 'Sam Ortiz', value: 27, color: 'var(--status-red-text)' },
                { label: 'Lena Park', value: 9 },
              ]}
            />
            <LineChart
              title="Completed projects by month (sample)"
              data={[
                { label: 'Aug', value: 28 },
                { label: 'Sep', value: 34 },
                { label: 'Oct', value: 31 },
                { label: 'Nov', value: 42 },
                { label: 'Dec', value: 39 },
              ]}
            />
          </div>
          <p className="t-help">
            Section 4.15: horizontal bars and line charts only (no pie, 3D, or gauge charts). Every chart offers a table view of the exact numbers.
          </p>
        </div>
      )}

      {/* Drawers & Modals */}
      <Drawer
        open={filterDrawer}
        title="Filters"
        width={360}
        onClose={() => setFilterDrawer(false)}
        footer={
          <>
            <Button variant="quiet" onClick={() => setFilterDrawer(false)}>Clear filters</Button>
            <Button variant="primary" onClick={() => setFilterDrawer(false)}>Apply filters</Button>
          </>
        }
      >
        <div className="stack-16">
          <Field label="Status" htmlFor="f-status">
            <select id="f-status" className="select" defaultValue="">
              <option value="">All statuses</option>
              <option value="in_progress">In progress</option>
              <option value="waiting">Waiting on client</option>
              <option value="in_review">In review</option>
            </select>
          </Field>
          <Field label="Tag" htmlFor="f-tag" optional>
            <input id="f-tag" className="input" placeholder="Monthly, Payroll…" />
          </Field>
        </div>
      </Drawer>

      <Drawer
        open={editDrawer}
        title="Quick edit"
        width={480}
        dirty={editDirty}
        onClose={() => setEditDrawer(false)}
        footer={
          <>
            <Button variant="outline" onClick={() => setEditDrawer(false)}>Cancel</Button>
            <Button
              variant="primary"
              onClick={() => {
                setEditDirty(false);
                setEditDrawer(false);
                toast.showSuccess('Quick edit saved.');
              }}
            >
              Save changes
            </Button>
          </>
        }
      >
        <div className="stack-16">
          <p className="t-help">Type in the note below and press Esc to test the “Discard changes?” confirmation.</p>
          <Field label="Note" htmlFor="qe-note">
            <textarea
              id="qe-note"
              className="textarea"
              value={editNote}
              onChange={(e) => {
                setEditNote(e.target.value);
                setEditDirty(true);
              }}
            />
          </Field>
        </div>
      </Drawer>

      <Modal
        open={confirmModal}
        title="Revoke extra access?"
        width={440}
        onClose={() => setConfirmModal(false)}
        footer={
          <>
            <Button variant="outline" onClick={() => setConfirmModal(false)}>Cancel</Button>
            <Button
              variant="danger"
              onClick={() => {
                setConfirmModal(false);
                toast.showSuccess('Sample confirmation completed.');
              }}
            >
              Revoke access
            </Button>
          </>
        }
      >
        <p className="t-body t-muted">Revoking takes effect immediately on the person’s next action.</p>
      </Modal>

      <Modal
        open={formModal}
        title="Short form example"
        width={560}
        onClose={() => setFormModal(false)}
        footer={
          <>
            <Button variant="outline" onClick={() => setFormModal(false)}>Cancel</Button>
            <Button variant="primary" onClick={() => setFormModal(false)}>Save</Button>
          </>
        }
      >
        <div className="stack-16">
          <Field label="Reason" htmlFor="m-reason">
            <textarea id="m-reason" className="textarea" placeholder="Explain why this change is needed…" />
          </Field>
        </div>
      </Modal>
    </div>
  );
}

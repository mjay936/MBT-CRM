import {
  formatDate,
  formatDateTime,
  todayInFirmTz,
  type CalendarEventDTO,
  type CalendarEventKind,
} from '@muse/shared';
import { Calendar as CalendarIcon, CheckSquare, Clock, Lock, Plus, ShieldAlert } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Modal, useToast } from '@/components/ui/Overlays';
import { AlertBanner, Button, EmptyState, StatusBadge, TableSkeleton } from '@/components/ui/Primitives';
import { ApiClientError, apiFetch } from '@/lib/api';
import { useAuth } from '@/lib/auth';

const KIND_LABELS: Record<CalendarEventKind, string> = {
  deadline: 'Deadline',
  internal_due: 'Internal due',
  client_due: 'Client due',
  task: 'Task',
  appointment: 'Appointment',
};

function addDays(iso: string, days: number): string {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + days, 12, 0, 0)).toISOString().slice(0, 10);
}

function startOfMonth(iso: string): string {
  return `${iso.slice(0, 7)}-01`;
}

function endOfMonth(iso: string): string {
  const [y, m] = iso.slice(0, 7).split('-').map(Number);
  return new Date(Date.UTC(y, m, 0, 12, 0, 0)).toISOString().slice(0, 10);
}

function getKindIcon(kind: CalendarEventKind) {
  switch (kind) {
    case 'deadline': return <Lock size={13} strokeWidth={1.75} aria-hidden="true" />;
    case 'appointment': return <Clock size={13} strokeWidth={1.75} aria-hidden="true" />;
    case 'task': return <CheckSquare size={13} strokeWidth={1.75} aria-hidden="true" />;
    default: return <CalendarIcon size={13} strokeWidth={1.75} aria-hidden="true" />;
  }
}

interface SimpleClient { id: string; displayName: string; }
interface SimpleStaff { id: string; name: string; role: string; active: boolean; }

export function CalendarPage() {
  const { session } = useAuth();
  const navigate = useNavigate();
  const toast = useToast();
  const toastRef = useRef(toast);
  toastRef.current = toast;

  const isPhone = typeof window !== 'undefined' && window.innerWidth < 768;
  const [view, setView] = useState<'month' | 'week' | 'list'>(isPhone ? 'list' : 'month');
  const [anchorDate, setAnchorDate] = useState(todayInFirmTz());
  const [events, setEvents] = useState<CalendarEventDTO[] | null>(null);
  const [kindFilter, setKindFilter] = useState<string>('all');
  const [clientFilter, setClientFilter] = useState('');
  const [clients, setClients] = useState<SimpleClient[]>([]);
  const [staff, setStaff] = useState<SimpleStaff[]>([]);

  // New appointment modal
  const [apptOpen, setApptOpen] = useState(false);
  const [title, setTitle] = useState('');
  const [clientId, setClientId] = useState('');
  const [hostId, setHostId] = useState(session?.user.id ?? '');
  const [apptDate, setApptDate] = useState(todayInFirmTz());
  const [startTime, setStartTime] = useState('10:00');
  const [endTime, setEndTime] = useState('10:30');
  const [locationKind, setLocationKind] = useState<'office' | 'phone' | 'video'>('video');
  const [locationDetail, setLocationDetail] = useState('');
  const [apptNote, setApptNote] = useState('');
  const [savingAppt, setSavingAppt] = useState(false);

  // Selected event modal (for reschedule/cancel appointment or view statutory deadline)
  const [selected, setSelected] = useState<CalendarEventDTO | null>(null);
  const [moveReason, setMoveReason] = useState('');

  const range = useMemo(() => {
    if (view === 'month') {
      const mStart = startOfMonth(anchorDate);
      const mEnd = endOfMonth(anchorDate);
      return { from: addDays(mStart, -6), to: addDays(mEnd, 6) };
    }
    if (view === 'week') {
      return { from: anchorDate, to: addDays(anchorDate, 6) };
    }
    return { from: addDays(anchorDate, -7), to: addDays(anchorDate, 45) };
  }, [view, anchorDate]);

  const load = useCallback(async () => {
    try {
      const qs = new URLSearchParams({ from: range.from, to: range.to });
      if (clientFilter) qs.set('clientId', clientFilter);
      if (kindFilter !== 'all') qs.set('kinds', kindFilter);
      const res = await apiFetch<{ items: CalendarEventDTO[] }>(`/api/calendar/events?${qs.toString()}`);
      setEvents(res.items);
    } catch {
      setEvents([]);
      toastRef.current.showError("Calendar couldn't load. Try again.");
    }
  }, [range.from, range.to, clientFilter, kindFilter]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    void apiFetch<{ items: SimpleClient[] }>('/api/clients?pageSize=100')
      .then((r) => setClients(r.items))
      .catch(() => {});
    void apiFetch<{ items: SimpleStaff[] }>('/api/staff')
      .then((r) => setStaff(r.items.filter((s) => s.active)))
      .catch(() => {});
  }, []);

  const openNewAppointment = () => {
    setApptOpen(true);
    if (!clientId && clients[0]) setClientId(clients[0].id);
    if (!hostId && session?.user.id) setHostId(session.user.id);
  };

  const handleCreateAppointment = async () => {
    setSavingAppt(true);
    try {
      const startsAt = new Date(`${apptDate}T${startTime}:00-05:00`).toISOString();
      const endsAt = new Date(`${apptDate}T${endTime}:00-05:00`).toISOString();
      const res = await apiFetch<{ id: string; conflictWarning: string | null }>('/api/appointments', {
        method: 'POST',
        body: JSON.stringify({
          title: title.trim(),
          clientId,
          hostId,
          startsAt,
          endsAt,
          locationKind,
          locationDetail: locationDetail.trim() || null,
          note: apptNote.trim() || null,
        }),
      });
      setApptOpen(false);
      setTitle('');
      setLocationDetail('');
      setApptNote('');
      toastRef.current.showSuccess(
        res.conflictWarning
          ? `Appointment scheduled (simulated reminders). Warning: ${res.conflictWarning}`
          : 'Appointment scheduled. Reminders are simulated (1 day & 1 hour before).'
      );
      void load();
    } catch (err) {
      toastRef.current.showError(err instanceof ApiClientError ? err.message : 'Could not schedule appointment.');
    } finally {
      setSavingAppt(false);
    }
  };

  const handleCancelAppointment = async () => {
    if (!selected) return;
    try {
      await apiFetch(`/api/appointments/${selected.sourceId}`, {
        method: 'PATCH',
        body: JSON.stringify({ action: 'cancel', reason: moveReason.trim() }),
      });
      setSelected(null);
      setMoveReason('');
      toastRef.current.showSuccess('Appointment cancelled and logged to timeline.');
      void load();
    } catch (err) {
      toastRef.current.showError(err instanceof ApiClientError ? err.message : 'Could not cancel appointment.');
    }
  };

  const eventsByDate = useMemo(() => {
    const map = new Map<string, CalendarEventDTO[]>();
    for (const ev of events ?? []) {
      const list = map.get(ev.date) ?? [];
      list.push(ev);
      map.set(ev.date, list);
    }
    return map;
  }, [events]);

  const monthDays = useMemo(() => {
    const mStart = startOfMonth(anchorDate);
    const mEnd = endOfMonth(anchorDate);
    const [sy, sm, sd] = mStart.split('-').map(Number);
    const startDow = new Date(Date.UTC(sy, sm - 1, sd, 12, 0, 0)).getUTCDay();
    const days: string[] = [];
    let cur = addDays(mStart, -startDow);
    while (cur <= mEnd || days.length % 7 !== 0) {
      days.push(cur);
      cur = addDays(cur, 1);
    }
    return days;
  }, [anchorDate]);

  return (
    <div className="stack-24">
      <div className="row-between" style={{ flexWrap: 'wrap', gap: 12 }}>
        <div>
          <h2 className="t-page">Calendar</h2>
          <p className="t-body t-muted">Deadlines, project dates, tasks, and staff-scheduled appointments (US Eastern time).</p>
        </div>
        <Button variant="primary" onClick={openNewAppointment}>
          <Plus size={16} strokeWidth={1.75} aria-hidden="true" />
          New appointment
        </Button>
      </div>

      <AlertBanner tone="blue">
        Statutory deadlines show a lock icon and <strong>cannot be dragged</strong>. Client appointment reminders are simulated (1 day &amp; 1 hour before).
      </AlertBanner>

      <div className="row-between" style={{ flexWrap: 'wrap', gap: 12 }}>
        <div className="row-8" style={{ flexWrap: 'wrap' }}>
          <Button variant={view === 'month' ? 'primary' : 'outline'} onClick={() => setView('month')}>Month</Button>
          <Button variant={view === 'week' ? 'primary' : 'outline'} onClick={() => setView('week')}>Week</Button>
          <Button variant={view === 'list' ? 'primary' : 'outline'} onClick={() => setView('list')}>List</Button>
          <input type="date" className="input" style={{ width: 160 }} value={anchorDate} onChange={(e) => setAnchorDate(e.target.value || todayInFirmTz())} />
          <Button variant="outline" onClick={() => setAnchorDate(todayInFirmTz())}>Today</Button>
        </div>

        <div className="row-8" style={{ flexWrap: 'wrap' }}>
          <select className="select" style={{ width: 170 }} value={kindFilter} onChange={(e) => setKindFilter(e.target.value)}>
            <option value="all">All event types</option>
            <option value="deadline">Statutory deadlines</option>
            <option value="internal_due">Internal due dates</option>
            <option value="client_due">Client due dates</option>
            <option value="task">Tasks</option>
            <option value="appointment">Appointments</option>
          </select>
          <select className="select" style={{ width: 200 }} value={clientFilter} onChange={(e) => setClientFilter(e.target.value)}>
            <option value="">All clients</option>
            {clients.map((c) => <option key={c.id} value={c.id}>{c.displayName}</option>)}
          </select>
        </div>
      </div>

      {!events ? (
        <TableSkeleton rows={5} columns={4} />
      ) : view === 'list' ? (
        events.length === 0 ? (
          <EmptyState title="No events in this date range." description="Try another date or schedule an appointment." />
        ) : (
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Date</th>
                  <th>Type</th>
                  <th>Event</th>
                  <th>Client</th>
                  <th>Person</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {events.map((ev) => (
                  <tr key={ev.id} style={{ cursor: 'pointer' }} onClick={() => setSelected(ev)}>
                    <td className="tabular">{formatDate(ev.date)}</td>
                    <td>
                      <span className="row-4 t-label">
                        {getKindIcon(ev.kind)}
                        {KIND_LABELS[ev.kind]}
                      </span>
                    </td>
                    <td>
                      <div className="t-label">{ev.title}</div>
                      {ev.startsAt && <div className="t-help">{formatDateTime(ev.startsAt)}</div>}
                    </td>
                    <td>{ev.clientName ?? '—'}</td>
                    <td>{ev.personName ?? '—'}</td>
                    <td><StatusBadge tone={ev.tone} label={ev.statusLabel} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )
      ) : (
        <div className="card" style={{ padding: 8, overflowX: 'auto' }}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7, minmax(120px, 1fr))', gap: 4 }}>
            {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((d) => (
              <div key={d} className="t-label t-muted" style={{ padding: '4px 8px' }}>{d}</div>
            ))}
            {(view === 'week' ? Array.from({ length: 7 }, (_, i) => addDays(anchorDate, i)) : monthDays).map((day) => {
              const dayEvents = eventsByDate.get(day) ?? [];
              const isToday = day === todayInFirmTz();
              const outsideMonth = view === 'month' && day.slice(0, 7) !== anchorDate.slice(0, 7);
              return (
                <div
                  key={day}
                  style={{
                    minHeight: 96,
                    padding: 6,
                    border: isToday ? '1px solid var(--brand)' : '1px solid var(--divider)',
                    borderRadius: 6,
                    opacity: outsideMonth ? 0.5 : 1,
                    background: isToday ? 'var(--selected)' : 'transparent',
                  }}
                >
                  <div className="t-help tabular" style={{ fontWeight: isToday ? 600 : 400, marginBottom: 4 }}>
                    {Number(day.slice(8, 10))}
                  </div>
                  <div className="stack-4">
                    {dayEvents.slice(0, 4).map((ev) => (
                      <button
                        key={ev.id}
                        type="button"
                        onClick={() => setSelected(ev)}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: 4,
                          width: '100%',
                          textAlign: 'left',
                          padding: '2px 6px',
                          borderRadius: 4,
                          border: '1px solid var(--divider)',
                          background: 'var(--card)',
                          color: 'var(--text)',
                          fontSize: 12,
                          cursor: 'pointer',
                          overflow: 'hidden',
                        }}
                      >
                        {getKindIcon(ev.kind)}
                        <span className="truncate">{ev.title}</span>
                      </button>
                    ))}
                    {dayEvents.length > 4 && (
                      <span className="t-help">+{dayEvents.length - 4} more</span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* New Appointment Modal */}
      <Modal
        open={apptOpen}
        title="New appointment (staff scheduled)"
        width={560}
        onClose={() => setApptOpen(false)}
        footer={
          <div className="row-8" style={{ justifyContent: 'flex-end' }}>
            <Button variant="outline" onClick={() => setApptOpen(false)}>Cancel</Button>
            <Button variant="primary" disabled={savingAppt || !title.trim() || !clientId} onClick={() => void handleCreateAppointment()}>
              Schedule appointment
            </Button>
          </div>
        }
      >
        <div className="stack-12">
          <div className="field">
            <label className="field-label" htmlFor="ap-title">Title</label>
            <input id="ap-title" className="input" placeholder="e.g., Q4 tax planning call" value={title} onChange={(e) => setTitle(e.target.value)} />
          </div>
          <div className="row-12">
            <div className="field" style={{ flex: 1 }}>
              <label className="field-label" htmlFor="ap-client">Client</label>
              <select id="ap-client" className="select" value={clientId} onChange={(e) => setClientId(e.target.value)}>
                {clients.map((c) => <option key={c.id} value={c.id}>{c.displayName}</option>)}
              </select>
            </div>
            <div className="field" style={{ flex: 1 }}>
              <label className="field-label" htmlFor="ap-host">Host</label>
              <select id="ap-host" className="select" value={hostId} onChange={(e) => setHostId(e.target.value)}>
                {staff.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
            </div>
          </div>
          <div className="row-12">
            <div className="field" style={{ flex: 1 }}>
              <label className="field-label" htmlFor="ap-date">Date (ET)</label>
              <input id="ap-date" type="date" className="input" value={apptDate} onChange={(e) => setApptDate(e.target.value)} />
            </div>
            <div className="field" style={{ flex: 1 }}>
              <label className="field-label" htmlFor="ap-start">Start</label>
              <input id="ap-start" type="time" className="input" value={startTime} onChange={(e) => setStartTime(e.target.value)} />
            </div>
            <div className="field" style={{ flex: 1 }}>
              <label className="field-label" htmlFor="ap-end">End</label>
              <input id="ap-end" type="time" className="input" value={endTime} onChange={(e) => setEndTime(e.target.value)} />
            </div>
          </div>
          <div className="row-12">
            <div className="field" style={{ flex: 1 }}>
              <label className="field-label" htmlFor="ap-loc">Place</label>
              <select id="ap-loc" className="select" value={locationKind} onChange={(e) => setLocationKind(e.target.value as 'office' | 'phone' | 'video')}>
                <option value="video">Video link</option>
                <option value="phone">Phone call</option>
                <option value="office">Office</option>
              </select>
            </div>
            <div className="field" style={{ flex: 2 }}>
              <label className="field-label" htmlFor="ap-loc-detail">Details (optional)</label>
              <input id="ap-loc-detail" className="input" placeholder="Room, phone, or demo link" value={locationDetail} onChange={(e) => setLocationDetail(e.target.value)} />
            </div>
          </div>
          <div className="field">
            <label className="field-label" htmlFor="ap-note">Note (optional)</label>
            <textarea id="ap-note" className="textarea" value={apptNote} onChange={(e) => setApptNote(e.target.value)} />
          </div>
        </div>
      </Modal>

      {/* Event Details Modal */}
      <Modal
        open={Boolean(selected)}
        title={selected ? `${KIND_LABELS[selected.kind]}: ${selected.title}` : 'Event'}
        width={440}
        onClose={() => { setSelected(null); setMoveReason(''); }}
        footer={
          selected && selected.kind !== 'appointment' ? (
            <div className="row-8" style={{ justifyContent: 'flex-end' }}>
              <Button variant="outline" onClick={() => setSelected(null)}>Close</Button>
              <Button variant="primary" onClick={() => { navigate(selected.href); setSelected(null); }}>Open record</Button>
            </div>
          ) : selected && selected.statusLabel !== 'Cancelled' ? (
            <div className="row-8" style={{ justifyContent: 'flex-end' }}>
              <Button variant="outline" onClick={() => setSelected(null)}>Close</Button>
              <Button variant="danger" disabled={moveReason.trim().length < 3} onClick={() => void handleCancelAppointment()}>
                Cancel appointment
              </Button>
            </div>
          ) : undefined
        }
      >
        {selected && (
          <div className="stack-12">
            <div className="row-between"><span className="t-muted">Date</span><strong className="tabular">{formatDate(selected.date)}</strong></div>
            {selected.originalDate && selected.originalDate !== selected.date && (
              <div className="row-between"><span className="t-muted">Original date</span><span className="tabular">{formatDate(selected.originalDate)}</span></div>
            )}
            <div className="row-between"><span className="t-muted">Client</span><span>{selected.clientName ?? '—'}</span></div>
            <div className="row-between"><span className="t-muted">Person</span><span>{selected.personName ?? '—'}</span></div>
            <div className="row-between"><span className="t-muted">Status</span><StatusBadge tone={selected.tone} label={selected.statusLabel} /></div>
            {selected.kind === 'deadline' && (
              <AlertBanner tone="amber">
                <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <ShieldAlert size={14} aria-hidden="true" />
                  Statutory deadline — cannot be dragged or moved manually.
                </span>
              </AlertBanner>
            )}
            {selected.kind === 'appointment' && selected.statusLabel !== 'Cancelled' && (
              <div className="field">
                <label className="field-label" htmlFor="ap-cancel-reason">Reason (required to cancel)</label>
                <input id="ap-cancel-reason" className="input" placeholder="e.g., Client asked to reschedule" value={moveReason} onChange={(e) => setMoveReason(e.target.value)} />
              </div>
            )}
          </div>
        )}
      </Modal>
    </div>
  );
}

import {
  PROJECT_STATUS_LABELS,
  PROJECT_STATUS_TONES,
  formatDate,
  formatDateTime,
  type ProjectChatMessage,
  type ProjectDetail,
  type TaskItem,
} from '@muse/shared';
import { ArrowLeft, Lock, MessageSquare, Send, X } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Modal, useToast } from '@/components/ui/Overlays';
import {
  AlertBanner,
  Button,
  Field,
  ProgressBar,
  StatusBadge,
  TableSkeleton,
} from '@/components/ui/Primitives';
import { ApiClientError, apiFetch } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { NoAccessPage } from '../ErrorPages';

export function ProjectDetailPage() {
  const { id } = useParams<{ id: string }>();
  const { session } = useAuth();
  const toast = useToast();

  const [detail, setDetail] = useState<ProjectDetail | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [tab, setTab] = useState<'tasks' | 'notes' | 'activity'>('tasks');

  // Quick multi-line task add
  const [quickAdd, setQuickAdd] = useState('');

  // Review note form
  const [noteText, setNoteText] = useState('');
  const [noteKind, setNoteKind] = useState<'must_fix' | 'comment'>('must_fix');

  // Transfer modal
  const [transferOpen, setTransferOpen] = useState(false);
  const [transferReason, setTransferReason] = useState('');

  // Floating Chat Dock (Section 7.6: 360x480 bottom right, NO export!)
  const [chatOpen, setChatOpen] = useState(false);
  const [chatMsgs, setChatMsgs] = useState<ProjectChatMessage[]>([]);
  const [chatDraft, setChatDraft] = useState('');

  const load = useCallback(async () => {
    if (!id) return;
    try {
      const d = await apiFetch<ProjectDetail>(`/api/projects/${id}`);
      setDetail(d);
      setNotFound(false);
    } catch (err) {
      if (err instanceof ApiClientError && (err.status === 403 || err.status === 404)) setNotFound(true);
    }
  }, [id]);

  const loadChat = useCallback(async () => {
    if (!id) return;
    const res = await apiFetch<{ items: ProjectChatMessage[] }>(`/api/projects/${id}/chat`);
    setChatMsgs(res.items);
  }, [id]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (chatOpen) void loadChat();
  }, [chatOpen, loadChat]);

  if (notFound) return <NoAccessPage />;
  if (!detail) return <TableSkeleton rows={6} columns={3} />;

  const toggleTask = async (t: TaskItem) => {
    try {
      const updated = await apiFetch<ProjectDetail>(`/api/tasks/${t.id}/toggle`, { method: 'POST' });
      setDetail(updated);
      toast.showSuccess(t.status === 'done' ? `Reopened "${t.title}".` : `Completed "${t.title}".`);
    } catch (err) {
      toast.showError(err instanceof ApiClientError ? err.message : 'Could not update task.');
    }
  };

  const addQuickTasks = async (sectionId: string) => {
    if (!quickAdd.trim()) return;
    try {
      const updated = await apiFetch<ProjectDetail>(`/api/projects/${detail.id}/tasks`, {
        method: 'POST',
        body: JSON.stringify({ sectionId, titlesText: quickAdd }),
      });
      setDetail(updated);
      setQuickAdd('');
      toast.showSuccess('Tasks added.');
    } catch (err) {
      toast.showError(err instanceof ApiClientError ? err.message : 'Could not add tasks.');
    }
  };

  const sendReviewDecision = async (decision: 'approve' | 'return') => {
    try {
      const updated = await apiFetch<ProjectDetail>(`/api/projects/${detail.id}/review-decision`, {
        method: 'POST',
        body: JSON.stringify({ decision, note: noteText || undefined }),
      });
      setDetail(updated);
      setNoteText('');
      toast.showSuccess(decision === 'approve' ? 'Project approved and completed.' : 'Returned for changes.');
    } catch (err) {
      toast.showError(err instanceof ApiClientError ? err.message : 'Could not finish review.');
    }
  };

  const addReviewNote = async () => {
    if (!noteText.trim()) return;
    try {
      const updated = await apiFetch<ProjectDetail>(`/api/projects/${detail.id}/review-notes`, {
        method: 'POST',
        body: JSON.stringify({ text: noteText, kind: noteKind }),
      });
      setDetail(updated);
      setNoteText('');
      toast.showSuccess('Review note added.');
    } catch (err) {
      toast.showError(err instanceof ApiClientError ? err.message : 'Could not add note.');
    }
  };

  const updateNoteState = async (noteId: string, state: 'fixed' | 'resolved') => {
    const updated = await apiFetch<ProjectDetail>(`/api/review-notes/${noteId}`, {
      method: 'PATCH',
      body: JSON.stringify({ state }),
    });
    setDetail(updated);
  };

  const sendChat = async () => {
    if (!chatDraft.trim()) return;
    try {
      await apiFetch(`/api/projects/${detail.id}/chat`, {
        method: 'POST',
        body: JSON.stringify({ text: chatDraft }),
      });
      setChatDraft('');
      void loadChat();
    } catch (err) {
      toast.showError(err instanceof ApiClientError ? err.message : 'Could not send message.');
    }
  };

  const changeStatus = async (status: string) => {
    try {
      const updated = await apiFetch<ProjectDetail>(`/api/projects/${detail.id}/status`, {
        method: 'POST',
        body: JSON.stringify({ status }),
      });
      setDetail(updated);
      toast.showSuccess(`Moved to ${PROJECT_STATUS_LABELS[updated.status]}.`);
    } catch (err) {
      toast.showError(err instanceof ApiClientError ? err.message : 'Status move blocked.');
    }
  };

  const nextUnlocked = detail.sections.flatMap((s) => s.tasks).find((t) => t.status === 'open' && !t.isLocked);

  return (
    <div className="stack-24" style={{ paddingBottom: 80 }}>
      <div className="stack-12">
        <Link to="/projects" className="row-8 t-label" style={{ width: 'fit-content' }}>
          <ArrowLeft size={16} strokeWidth={1.75} aria-hidden="true" />
          Projects
        </Link>

        <div className="row-between">
          <div className="stack-4">
            <div className="row-12">
              <h2 className="t-page">{detail.name}</h2>
              <StatusBadge tone={PROJECT_STATUS_TONES[detail.status]} label={PROJECT_STATUS_LABELS[detail.status]} />
              {detail.isOverdue && <StatusBadge tone="red" label="Overdue" />}
            </div>
            <div className="row-12 t-help">
              {detail.clientId && (
                <Link to={`/clients/${detail.clientId}`}>{detail.clientName}</Link>
              )}
              <span>Assignee: {detail.assigneeName}</span>
              <span>Reviewer: {detail.reviewerName ?? 'None'}</span>
              <span>Internal due: {formatDate(detail.internalDueOn)}</span>
              <span>Client due: {formatDate(detail.clientDueOn)}</span>
            </div>
          </div>

          <div className="row-8">
            <Button variant="outline" onClick={() => setTransferOpen(true)}>Request transfer</Button>
            {detail.status === 'in_review' ? (
              <Button
                variant="primary"
                disabled={detail.reviewNotes.some((n) => n.kind === 'must_fix' && n.state !== 'resolved')}
                title={
                  detail.reviewNotes.some((n) => n.kind === 'must_fix' && n.state !== 'resolved')
                    ? 'Resolve all open Must fix notes before approving.'
                    : 'Approve and complete project'
                }
                onClick={() => void sendReviewDecision('approve')}
              >
                Approve
              </Button>
            ) : nextUnlocked ? (
              <Button variant="primary" onClick={() => void toggleTask(nextUnlocked)}>
                Mark next step done
              </Button>
            ) : detail.status === 'in_progress' && detail.reviewerId ? (
              <Button variant="primary" onClick={() => void changeStatus('in_review')}>
                Send for review
              </Button>
            ) : detail.status !== 'completed' ? (
              <Button variant="primary" onClick={() => void changeStatus('completed')}>
                Complete project
              </Button>
            ) : null}
          </div>
        </div>

        <div style={{ maxWidth: 320 }}>
          <ProgressBar value={detail.doneTasks} max={Math.max(1, detail.totalTasks)} label={`${detail.doneTasks} of ${detail.totalTasks} tasks done`} />
        </div>
      </div>

      {detail.completionBlockers.length > 0 && detail.status !== 'completed' && detail.status !== 'not_started' && (
        <AlertBanner tone="amber">
          <strong>Still blocking completion:</strong> {detail.completionBlockers.slice(0, 3).map((b) => b.label).join(' · ')}
          {detail.completionBlockers.length > 3 ? ` (+${detail.completionBlockers.length - 3} more)` : ''}
        </AlertBanner>
      )}

      <div className="tabs" role="tablist">
        <button type="button" role="tab" aria-selected={tab === 'tasks'} className={`tab-btn${tab === 'tasks' ? ' active' : ''}`} onClick={() => setTab('tasks')}>
          Tasks ({detail.totalTasks})
        </button>
        <button type="button" role="tab" aria-selected={tab === 'notes'} className={`tab-btn${tab === 'notes' ? ' active' : ''}`} onClick={() => setTab('notes')}>
          Review notes ({detail.reviewNotes.length})
        </button>
        <button type="button" role="tab" aria-selected={tab === 'activity'} className={`tab-btn${tab === 'activity' ? ' active' : ''}`} onClick={() => setTab('activity')}>
          Details
        </button>
      </div>

      {tab === 'tasks' && (
        <div className="stack-24">
          {detail.sections.map((sec) => (
            <section key={sec.id} className="card card-flush">
              <div style={{ padding: '12px 16px', background: 'var(--sidebar)', borderBottom: '1px solid var(--divider)' }} className="row-between">
                <h3 className="t-card">{sec.title}</h3>
                <span className="t-help tabular">{sec.tasks.filter((t) => t.status === 'done').length} of {sec.tasks.length}</span>
              </div>
              {sec.tasks.map((t) => (
                <div
                  key={t.id}
                  style={{ padding: '12px 16px', borderBottom: '1px solid var(--divider)' }}
                  className="row-between"
                >
                  <div className="row-12" style={{ flex: 1, minWidth: 0 }}>
                    {t.isLocked ? (
                      <Lock size={16} strokeWidth={1.75} style={{ color: 'var(--text-2)', flexShrink: 0 }} aria-label="Locked" />
                    ) : (
                      <input
                        type="checkbox"
                        checked={t.status === 'done'}
                        aria-label={`Toggle ${t.title}`}
                        onChange={() => void toggleTask(t)}
                        style={{ width: 18, height: 18, accentColor: 'var(--brand)', cursor: 'pointer' }}
                      />
                    )}
                    <div style={{ minWidth: 0 }}>
                      <div className="t-body" style={{ textDecoration: t.status === 'done' ? 'line-through' : 'none', color: t.status === 'done' ? 'var(--text-2)' : 'var(--text)' }}>
                        {t.title}
                      </div>
                      <div className="t-help">
                        {t.isLocked && t.blockedBy[0]
                          ? `Waiting on ${t.blockedBy[0].assigneeName}: ${t.blockedBy[0].title}`
                          : t.assigneeName}
                        {t.doneByName ? ` · Done by ${t.doneByName}` : ''}
                      </div>
                    </div>
                  </div>
                  <span className="t-help tabular">{formatDate(t.dueOn)}</span>
                </div>
              ))}
              <div style={{ padding: 12, display: 'flex', gap: 8 }}>
                <textarea
                  className="input"
                  style={{ height: 36, minHeight: 36, paddingTop: 6, flex: 1 }}
                  placeholder="Add task (or paste multiple lines)…"
                  value={quickAdd}
                  onChange={(e) => setQuickAdd(e.target.value)}
                />
                <Button variant="outline" onClick={() => void addQuickTasks(sec.id)}>Add tasks</Button>
              </div>
            </section>
          ))}
        </div>
      )}

      {tab === 'notes' && (
        <div className="stack-16 page-narrow">
          <div className="card stack-12">
            <h3 className="t-card">Add review note</h3>
            <div className="row-8">
              <Button variant={noteKind === 'must_fix' ? 'danger' : 'outline'} onClick={() => setNoteKind('must_fix')}>Must fix</Button>
              <Button variant={noteKind === 'comment' ? 'primary' : 'outline'} onClick={() => setNoteKind('comment')}>Comment</Button>
            </div>
            <textarea className="textarea" placeholder="Write pinned review feedback…" value={noteText} onChange={(e) => setNoteText(e.target.value)} />
            <div className="row-8">
              <Button variant="outline" onClick={() => void addReviewNote()}>Add note</Button>
              {detail.status === 'in_review' && (
                <>
                  <Button variant="danger-outline" onClick={() => void sendReviewDecision('return')}>Return work</Button>
                  <Button variant="primary" disabled={detail.openMustFixCount > 0} disabledReason="Resolve all Must fix notes first." onClick={() => void sendReviewDecision('approve')}>
                    Approve
                  </Button>
                </>
              )}
            </div>
          </div>

          {detail.reviewNotes.map((n) => (
            <div key={n.id} className="card stack-8">
              <div className="row-between">
                <div className="row-8">
                  <StatusBadge tone={n.kind === 'must_fix' ? 'red' : 'gray'} label={n.kind === 'must_fix' ? 'Must fix' : 'Comment'} />
                  <StatusBadge tone={n.state === 'resolved' ? 'green' : n.state === 'fixed' ? 'blue' : 'amber'} label={n.state} showIcon={false} />
                </div>
                <span className="t-help">{n.authorName} · {formatDateTime(n.createdAt)}</span>
              </div>
              <p className="t-body">{n.text}</p>
              <div className="row-8">
                {n.state === 'open' && <Button variant="outline" onClick={() => void updateNoteState(n.id, 'fixed')}>Mark fixed</Button>}
                {n.state !== 'resolved' && <Button variant="primary" onClick={() => void updateNoteState(n.id, 'resolved')}>Resolve</Button>}
              </div>
            </div>
          ))}
        </div>
      )}

      {tab === 'activity' && (
        <div className="card page-narrow stack-12">
          <h3 className="t-card">Project details</h3>
          <dl style={{ display: 'grid', gridTemplateColumns: '140px 1fr', gap: '8px 12px', margin: 0 }}>
            <dt className="t-help">Service</dt><dd className="t-body" style={{ margin: 0 }}>{detail.serviceName ?? 'Internal'}</dd>
            <dt className="t-help">Period</dt><dd className="t-body" style={{ margin: 0 }}>{detail.periodLabel ?? '—'}</dd>
            <dt className="t-help">Priority</dt><dd className="t-body" style={{ margin: 0, textTransform: 'capitalize' }}>{detail.priority}</dd>
            <dt className="t-help">Assigned by</dt><dd className="t-body" style={{ margin: 0 }}>{detail.assignedByName ?? '—'}</dd>
            <dt className="t-help">Repeats</dt><dd className="t-body" style={{ margin: 0 }}>{detail.repeats ? 'Yes (schedule active)' : 'No'}</dd>
          </dl>
        </div>
      )}

      {/* Floating Chat Dock Button (Section 4.13 & 7.6 — 360x480 bottom right, NO export!) */}
      {!chatOpen ? (
        <button
          type="button"
          className="btn btn-primary"
          onClick={() => setChatOpen(true)}
          style={{ position: 'fixed', bottom: 24, right: 24, zIndex: 45, boxShadow: 'var(--shadow-float)' }}
        >
          <MessageSquare size={16} strokeWidth={1.75} aria-hidden="true" />
          Team chat
        </button>
      ) : (
        <aside
          aria-label="Project team chat"
          style={{
            position: 'fixed',
            bottom: 16,
            right: 16,
            width: 360,
            maxWidth: 'calc(100vw - 32px)',
            height: 460,
            zIndex: 55,
            background: 'var(--card)',
            border: '1px solid var(--divider)',
            borderRadius: 12,
            boxShadow: 'var(--shadow-float)',
            display: 'flex',
            flexDirection: 'column',
            overflow: 'hidden',
          }}
        >
          <div className="drawer-header" style={{ height: 48 }}>
            <span className="t-card">Team chat</span>
            <button type="button" className="icon-btn" aria-label="Close chat" onClick={() => setChatOpen(false)}>
              <X size={18} strokeWidth={1.75} />
            </button>
          </div>
          <div style={{ flex: 1, overflowY: 'auto', padding: 12 }} className="stack-8">
            {chatMsgs.length === 0 ? (
              <p className="t-help">No messages yet. Use @name to mention a coworker.</p>
            ) : (
              chatMsgs.map((m) => (
                <div key={m.id} className="stack-4" style={{ padding: 8, borderRadius: 6, background: m.staffId === session?.user.id ? 'var(--selected)' : 'var(--sidebar)' }}>
                  <div className="row-between">
                    <span className="t-label">{m.staffName}</span>
                    <span className="t-help">{formatDateTime(m.createdAt)}</span>
                  </div>
                  <p className="t-body">{m.text}</p>
                </div>
              ))
            )}
          </div>
          <div style={{ padding: 10, borderTop: '1px solid var(--divider)', display: 'flex', gap: 8 }}>
            <input
              className="input"
              placeholder="Write a message…"
              value={chatDraft}
              onChange={(e) => setChatDraft(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') void sendChat(); }}
            />
            <button type="button" className="btn btn-primary" aria-label="Send chat message" onClick={() => void sendChat()}>
              <Send size={16} strokeWidth={1.75} />
            </button>
          </div>
        </aside>
      )}

      <Modal
        open={transferOpen}
        title="Request transfer"
        width={440}
        onClose={() => setTransferOpen(false)}
        footer={
          <>
            <Button variant="outline" onClick={() => setTransferOpen(false)}>Cancel</Button>
            <Button
              variant="primary"
              onClick={async () => {
                try {
                  await apiFetch(`/api/projects/${detail.id}/request-transfer`, {
                    method: 'POST',
                    body: JSON.stringify({ reason: transferReason }),
                  });
                  setTransferOpen(false);
                  setTransferReason('');
                  toast.showSuccess('Transfer request sent to Approvals.');
                } catch (err) {
                  toast.showError(err instanceof ApiClientError ? err.message : 'Failed to send request.');
                }
              }}
            >
              Send request
            </Button>
          </>
        }
      >
        <Field label="Reason" htmlFor="tr-reason">
          <textarea id="tr-reason" className="textarea" value={transferReason} onChange={(e) => setTransferReason(e.target.value)} />
        </Field>
      </Modal>
    </div>
  );
}

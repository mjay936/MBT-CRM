import {
  ONBOARDING_SERVICE_NAMES,
  detectSensitiveTextWarning,
  formatDateTime,
  todayInFirmTz,
  type ClientListItem,
  type MessageDTO,
  type MessageThreadSummary,
  type PaginatedResponse,
} from '@muse/shared';
import { FolderPlus, Mail, MessageSquare, Paperclip, Plus, Send } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Modal, useToast } from '@/components/ui/Overlays';
import {
  AlertBanner,
  Button,
  EmptyState,
  Field,
  StatusBadge,
  TableSkeleton,
} from '@/components/ui/Primitives';
import { ApiClientError, apiFetch } from '@/lib/api';
import { useAuth } from '@/lib/auth';

export function MessagesPage() {
  const { session } = useAuth();
  const navigate = useNavigate();
  const toast = useToast();
  const toastRef = useRef(toast);
  toastRef.current = toast;

  const [threads, setThreads] = useState<MessageThreadSummary[] | null>(null);
  const [selectedThreadId, setSelectedThreadId] = useState<string | null>(null);
  const [threadMsgs, setThreadMsgs] = useState<MessageDTO[]>([]);
  const [channel, setChannel] = useState<string>('');
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [hasAtt, setHasAtt] = useState(false);
  const [search, setSearch] = useState('');

  const [replyText, setReplyText] = useState('');
  const [clients, setClients] = useState<ClientListItem[]>([]);

  // New simulated outbound message modal
  const [newOpen, setNewOpen] = useState(false);
  const [nClientId, setNClientId] = useState('');
  const [nChannel, setNChannel] = useState<'email' | 'sms'>('email');
  const [nTo, setNTo] = useState('');
  const [nSubject, setNSubject] = useState('');
  const [nBody, setNBody] = useState('');

  // Create project from thread modal (Rule 7.10)
  const [projModal, setProjModal] = useState<MessageThreadSummary | null>(null);
  const [pName, setPName] = useState('');
  const [pService, setPService] = useState<string>(ONBOARDING_SERVICE_NAMES[0]);
  const [pDue, setPDue] = useState(() => todayInFirmTz());

  const loadThreads = useCallback(async () => {
    const params = new URLSearchParams();
    if (channel) params.set('channel', channel);
    if (unreadOnly) params.set('unreadOnly', 'true');
    if (hasAtt) params.set('hasAttachments', 'true');
    if (search.trim()) params.set('search', search.trim());
    try {
      const res = await apiFetch<{ threads: MessageThreadSummary[] }>(`/api/messages?${params}`);
      setThreads(res.threads);
    } catch {
      toastRef.current.showError("Messages couldn't load. Try again.");
      setThreads([]);
    }
  }, [channel, unreadOnly, hasAtt, search]);

  const openThread = useCallback(async (tid: string) => {
    setSelectedThreadId(tid);
    try {
      const res = await apiFetch<{ messages: MessageDTO[] }>(`/api/messages/thread/${tid}`);
      setThreadMsgs(res.messages);
      void loadThreads();
    } catch (err) {
      toastRef.current.showError(err instanceof ApiClientError ? err.message : 'Could not open thread.');
    }
  }, [loadThreads]);

  useEffect(() => {
    void loadThreads();
  }, [loadThreads]);

  useEffect(() => {
    void apiFetch<PaginatedResponse<ClientListItem>>('/api/clients?pageSize=100')
      .then((r) => {
        setClients(r.items);
        if (r.items[0] && !nClientId) setNClientId(r.items[0].id);
      })
      .catch(() => {});
  }, [nClientId]);

  const activeThread = threads?.find((t) => t.threadId === selectedThreadId) ?? null;
  const replyWarning = detectSensitiveTextWarning(replyText);
  const newWarning = detectSensitiveTextWarning(nBody);

  const sendReply = async () => {
    if (!activeThread?.clientId || !replyText.trim()) return;
    try {
      const latest = threadMsgs[threadMsgs.length - 1];
      const toAddr = latest?.direction === 'in' ? latest.senderAddress : (latest?.recipientAddress ?? activeThread.senderAddress);
      await apiFetch('/api/messages', {
        method: 'POST',
        body: JSON.stringify({
          clientId: activeThread.clientId,
          threadId: activeThread.threadId,
          channel: activeThread.channel,
          recipientAddress: toAddr,
          subject: activeThread.subject,
          body: replyText,
        }),
      });
      setReplyText('');
      toast.showSuccess('Reply recorded (Simulated, not sent).');
      void openThread(activeThread.threadId);
    } catch (err) {
      toast.showError(err instanceof ApiClientError ? err.message : 'Could not send reply.');
    }
  };

  const sendNew = async () => {
    if (!nClientId || !nTo.trim() || !nBody.trim()) {
      toast.showError('Fill in client, recipient address, and message text.');
      return;
    }
    try {
      const res = await apiFetch<{ threadId: string }>('/api/messages', {
        method: 'POST',
        body: JSON.stringify({
          clientId: nClientId,
          channel: nChannel,
          recipientAddress: nTo.trim(),
          subject: nChannel === 'email' ? nSubject.trim() || undefined : undefined,
          body: nBody.trim(),
        }),
      });
      setNewOpen(false);
      setNBody('');
      setNSubject('');
      toast.showSuccess('Message recorded (Simulated, not sent).');
      await loadThreads();
      void openThread(res.threadId);
    } catch (err) {
      toast.showError(err instanceof ApiClientError ? err.message : 'Could not send message.');
    }
  };

  const saveAttachment = async (attId: string) => {
    try {
      const res = await apiFetch<{ alreadySaved: boolean; documentId: string }>(`/api/attachments/${attId}/save-to-folder`, {
        method: 'POST',
        body: JSON.stringify({ folderYear: 2026, docType: 'bank_statement' }),
      });
      toast.showSuccess(res.alreadySaved ? 'This attachment was already saved to Files.' : 'Attachment saved to client Files (2026).');
      if (selectedThreadId) void openThread(selectedThreadId);
    } catch (err) {
      toast.showError(err instanceof ApiClientError ? err.message : 'Could not save attachment.');
    }
  };

  const handleCreateProject = async () => {
    if (!projModal || !pName.trim()) return;
    try {
      const res = await apiFetch<{ alreadyExists: boolean; projectId: string }>(`/api/threads/${projModal.threadId}/create-project`, {
        method: 'POST',
        body: JSON.stringify({ name: pName.trim(), serviceName: pService, clientDueOn: pDue }),
      });
      setProjModal(null);
      toast.showSuccess(res.alreadyExists ? 'Opening existing project for this thread.' : 'Project created from thread.');
      navigate(`/projects/${res.projectId}`);
    } catch (err) {
      toast.showError(err instanceof ApiClientError ? err.message : 'Could not create project.');
    }
  };

  const canCreateProject = ['administrator', 'partner', 'lead', 'finance'].includes(session?.user.role ?? '');

  return (
    <div className="stack-16">
      <div className="row-between">
        <div>
          <h2 className="t-page">Messages</h2>
          <p className="t-body t-muted">Email and SMS share one list. All outbound messages are simulated.</p>
        </div>
        <Button variant="primary" onClick={() => setNewOpen(true)}>
          <Plus size={16} strokeWidth={1.75} aria-hidden="true" />
          New message
        </Button>
      </div>

      <div className="row-8">
        <input className="input" style={{ flex: '1 1 200px', maxWidth: 320 }} placeholder="Search sender, subject, or text…" value={search} onChange={(e) => setSearch(e.target.value)} />
        <select className="select" style={{ width: 140 }} value={channel} onChange={(e) => setChannel(e.target.value)}>
          <option value="">All channels</option>
          <option value="email">Email</option>
          <option value="sms">SMS</option>
        </select>
        <Button variant={unreadOnly ? 'primary' : 'outline'} onClick={() => setUnreadOnly((v) => !v)}>Unread</Button>
        <Button variant={hasAtt ? 'primary' : 'outline'} onClick={() => setHasAtt((v) => !v)}>Has attachments</Button>
      </div>

      {!threads ? (
        <TableSkeleton rows={4} columns={2} />
      ) : threads.length === 0 ? (
        <EmptyState title="No messages here." description="Simulated emails and texts for your clients appear here." action={<Button variant="primary" onClick={() => setNewOpen(true)}>New message</Button>} />
      ) : (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: 16, alignItems: 'start' }}>
          {/* Thread list */}
          <div className="card card-flush">
            {threads.map((t) => (
              <button
                key={t.threadId}
                type="button"
                className="menu-item"
                style={{
                  width: '100%',
                  height: 'auto',
                  minHeight: 72,
                  padding: '12px 16px',
                  flexDirection: 'column',
                  alignItems: 'flex-start',
                  gap: 4,
                  borderBottom: '1px solid var(--divider)',
                  background: selectedThreadId === t.threadId ? 'var(--selected)' : 'transparent',
                }}
                onClick={() => void openThread(t.threadId)}
              >
                <div className="row-between" style={{ width: '100%' }}>
                  <span className="row-8">
                    {t.channel === 'sms' ? <MessageSquare size={14} strokeWidth={1.75} /> : <Mail size={14} strokeWidth={1.75} />}
                    <span className="t-label">{t.clientName}</span>
                    {t.unreadCount > 0 && <StatusBadge tone="blue" label={`${t.unreadCount} new`} showIcon={false} />}
                  </span>
                  {t.hasAttachments && <Paperclip size={14} strokeWidth={1.75} aria-label="Has attachments" />}
                </div>
                <span className="t-body" style={{ fontWeight: t.unreadCount > 0 ? 600 : 400 }}>{t.subject}</span>
                <span className="t-help truncate" style={{ width: '100%', textAlign: 'left' }}>{t.latestSnippet}</span>
              </button>
            ))}
          </div>

          {/* Reading pane */}
          <div className="card stack-16" style={{ minHeight: 360 }}>
            {!activeThread ? (
              <p className="t-help">Select a conversation to read, save attachments, reply, or create a project.</p>
            ) : (
              <>
                <div className="row-between" style={{ borderBottom: '1px solid var(--divider)', paddingBottom: 12 }}>
                  <div>
                    <h3 className="t-card">{activeThread.subject}</h3>
                    <div className="t-help">
                      {activeThread.clientId && <Link to={`/clients/${activeThread.clientId}`}>{activeThread.clientName}</Link>}
                      {' · '}{activeThread.channel.toUpperCase()}
                    </div>
                  </div>
                  <div className="row-8">
                    {activeThread.linkedProjectId ? (
                      <Link to={`/projects/${activeThread.linkedProjectId}`} className="btn btn-outline">
                        Open project
                      </Link>
                    ) : canCreateProject ? (
                      <Button
                        variant="outline"
                        onClick={() => {
                          setProjModal(activeThread);
                          setPName(activeThread.subject.slice(0, 80));
                        }}
                      >
                        <FolderPlus size={16} strokeWidth={1.75} aria-hidden="true" />
                        Create project
                      </Button>
                    ) : null}
                  </div>
                </div>

                <div className="stack-12">
                  {threadMsgs.map((m) => (
                    <div key={m.id} className="card stack-8" style={{ background: m.direction === 'out' ? 'var(--selected)' : 'var(--page)' }}>
                      <div className="row-between">
                        <span className="t-label">{m.senderAddress} → {m.recipientAddress}</span>
                        <span className="t-help tabular">{formatDateTime(m.sentAt)}</span>
                      </div>
                      {m.simulatedLabel && <StatusBadge tone="amber" label={m.simulatedLabel} showIcon={false} />}
                      <p className="t-body" style={{ whiteSpace: 'pre-wrap' }}>{m.body}</p>
                      {m.attachments.length > 0 && (
                        <div className="stack-4">
                          {m.attachments.map((a) => (
                            <div key={a.id} className="row-between" style={{ padding: '6px 10px', border: '1px solid var(--divider)', borderRadius: 6 }}>
                              <span className="row-8 t-help"><Paperclip size={14} />{a.name}</span>
                              {a.savedDocumentId ? (
                                <span className="t-help">Saved to Files</span>
                              ) : (
                                <Button variant="quiet" style={{ height: 28, padding: '0 8px', fontSize: 12 }} onClick={() => void saveAttachment(a.id)}>
                                  Save to folder
                                </Button>
                              )}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  ))}
                </div>

                <div className="stack-8" style={{ borderTop: '1px solid var(--divider)', paddingTop: 12 }}>
                  {replyWarning && <AlertBanner tone="amber">{replyWarning}</AlertBanner>}
                  <textarea className="textarea" placeholder="Write a reply (Simulated, not sent)…" value={replyText} onChange={(e) => setReplyText(e.target.value)} />
                  <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                    <Button variant="primary" disabled={!replyText.trim()} onClick={() => void sendReply()}>
                      <Send size={14} strokeWidth={1.75} aria-hidden="true" />
                      Send reply (simulated)
                    </Button>
                  </div>
                </div>
              </>
            )}
          </div>
        </div>
      )}

      <Modal
        open={newOpen}
        title="New message (Simulated, not sent)"
        width={560}
        onClose={() => setNewOpen(false)}
        footer={
          <>
            <Button variant="outline" onClick={() => setNewOpen(false)}>Cancel</Button>
            <Button variant="primary" onClick={() => void sendNew()}>Record simulated send</Button>
          </>
        }
      >
        <div className="stack-16">
          <div className="grid-2">
            <Field label="Client" htmlFor="nm-client">
              <select id="nm-client" className="select" value={nClientId} onChange={(e) => setNClientId(e.target.value)}>
                {clients.map((c) => <option key={c.id} value={c.id}>{c.displayName}</option>)}
              </select>
            </Field>
            <Field label="Channel" htmlFor="nm-ch">
              <select id="nm-ch" className="select" value={nChannel} onChange={(e) => setNChannel(e.target.value as 'email' | 'sms')}>
                <option value="email">Email</option>
                <option value="sms">SMS (requires consent)</option>
              </select>
            </Field>
          </div>
          <Field label="Recipient full address / mobile" htmlFor="nm-to">
            <input id="nm-to" className="input" placeholder={nChannel === 'sms' ? '555-0141' : 'client@example.com'} value={nTo} onChange={(e) => setNTo(e.target.value)} />
          </Field>
          {nChannel === 'email' && (
            <Field label="Subject" htmlFor="nm-sub">
              <input id="nm-sub" className="input" value={nSubject} onChange={(e) => setNSubject(e.target.value)} />
            </Field>
          )}
          {newWarning && <AlertBanner tone="amber">{newWarning}</AlertBanner>}
          <Field label="Message" htmlFor="nm-body">
            <textarea id="nm-body" className="textarea" value={nBody} onChange={(e) => setNBody(e.target.value)} />
          </Field>
        </div>
      </Modal>

      <Modal
        open={Boolean(projModal)}
        title="Create project from email thread"
        width={560}
        onClose={() => setProjModal(null)}
        footer={
          <>
            <Button variant="outline" onClick={() => setProjModal(null)}>Cancel</Button>
            <Button variant="primary" onClick={() => void handleCreateProject()}>Create project</Button>
          </>
        }
      >
        <div className="stack-16">
          <Field label="Project name" htmlFor="ep-name">
            <input id="ep-name" className="input" value={pName} onChange={(e) => setPName(e.target.value)} />
          </Field>
          <Field label="Service (required)" htmlFor="ep-svc">
            <select id="ep-svc" className="select" value={pService} onChange={(e) => setPService(e.target.value)}>
              {ONBOARDING_SERVICE_NAMES.map((s) => <option key={s} value={s}>{s}</option>)}
            </select>
          </Field>
          <Field label="Client due date" htmlFor="ep-due">
            <input id="ep-due" type="date" className="input" value={pDue} onChange={(e) => setPDue(e.target.value)} />
          </Field>
        </div>
      </Modal>
    </div>
  );
}

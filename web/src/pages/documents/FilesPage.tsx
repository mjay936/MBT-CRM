import {
  DOC_TYPES,
  DOC_TYPE_LABELS,
  formatDateTime,
  type ClientListItem,
  type DocType,
  type DocumentRecord,
  type FileSuggestion,
  type PaginatedResponse,
} from '@muse/shared';
import { Download, Folder, Lock, Upload } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Drawer, Modal, useToast } from '@/components/ui/Overlays';
import {
  AlertBanner,
  Button,
  EmptyState,
  Field,
  StatusBadge,
  TableSkeleton,
} from '@/components/ui/Primitives';
import { ApiClientError, apiFetch } from '@/lib/api';

function fmtBytes(b: number): string {
  if (b < 1024) return `${b} B`;
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(1)} KB`;
  return `${(b / (1024 * 1024)).toFixed(1)} MB`;
}

export function FilesPage({ clientIdFilter }: { clientIdFilter?: string } = {}) {
  const toast = useToast();
  const toastRef = useRef(toast);
  toastRef.current = toast;
  const [docs, setDocs] = useState<DocumentRecord[] | null>(null);
  const [clients, setClients] = useState<ClientListItem[]>([]);
  const [folderFilter, setFolderFilter] = useState<string>('all'); // 'all' | 'registration' | '2026' ...
  const [typeFilter, setTypeFilter] = useState<string>('');
  const [search, setSearch] = useState('');

  // File detail drawer
  const [activeDoc, setActiveDoc] = useState<DocumentRecord | null>(null);

  // Upload modal + filename suggestion (Rule 9.5)
  const [uploadOpen, setUploadOpen] = useState(false);
  const [upClientId, setUpClientId] = useState(clientIdFilter ?? '');
  const [upDocType, setUpDocType] = useState<DocType>('general');
  const [upYear, setUpYear] = useState<string>('2026');
  const [upDisplayName, setUpDisplayName] = useState('');
  const [upOriginalName, setUpOriginalName] = useState('');
  const [upBase64, setUpBase64] = useState('');
  const [upDupMode, setUpDupMode] = useState<'new_version' | 'keep_both'>('new_version');
  const [suggestion, setSuggestion] = useState<FileSuggestion | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const params = new URLSearchParams();
    if (clientIdFilter) params.set('clientId', clientIdFilter);
    if (folderFilter !== 'all') params.set('year', folderFilter);
    if (typeFilter) params.set('docType', typeFilter);
    if (search.trim()) params.set('search', search.trim());
    try {
      const res = await apiFetch<{ items: DocumentRecord[] }>(`/api/documents?${params}`);
      setDocs(res.items);
    } catch {
      toastRef.current.showError("Files couldn't load. Try again.");
      setDocs([]);
    }
  }, [clientIdFilter, folderFilter, typeFilter, search]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (clientIdFilter) {
      setUpClientId(clientIdFilter);
      return;
    }
    void apiFetch<PaginatedResponse<ClientListItem>>('/api/clients?pageSize=100')
      .then((r) => {
        setClients(r.items);
        if (r.items[0] && !upClientId) setUpClientId(r.items[0].id);
      })
      .catch(() => {});
  }, [clientIdFilter, upClientId]);

  const openDetails = async (d: DocumentRecord) => {
    try {
      const full = await apiFetch<DocumentRecord>(`/api/documents/${d.id}`);
      setActiveDoc(full);
    } catch (err) {
      toast.showError(err instanceof ApiClientError ? err.message : 'Could not open file details.');
    }
  };

  const handleFilePick = async (file: File | null) => {
    if (!file) return;
    setUpOriginalName(file.name);
    setUpDisplayName(file.name);
    const reader = new FileReader();
    reader.onload = () => {
      const str = String(reader.result ?? '');
      const idx = str.indexOf(',');
      setUpBase64(idx >= 0 ? str.slice(idx + 1) : str);
    };
    reader.readAsDataURL(file);

    const cid = clientIdFilter ?? upClientId;
    if (cid) {
      try {
        const s = await apiFetch<FileSuggestion>('/api/documents/suggest', {
          method: 'POST',
          body: JSON.stringify({
            clientId: cid,
            originalName: file.name,
            targetYear: upYear === 'registration' ? null : Number(upYear),
          }),
        });
        setSuggestion(s);
      } catch {
        setSuggestion(null);
      }
    }
  };

  const handleUpload = async () => {
    if (!upClientId || !upOriginalName || !upBase64) {
      toast.showError('Choose a client and a file to upload.');
      return;
    }
    setBusy(true);
    try {
      await apiFetch('/api/documents', {
        method: 'POST',
        body: JSON.stringify({
          clientId: upClientId,
          folderYear: upYear === 'registration' ? null : Number(upYear),
          docType: upDocType,
          displayName: upDisplayName.trim() || upOriginalName,
          originalName: upOriginalName,
          contentBase64: upBase64,
          duplicateMode: upDupMode,
        }),
      });
      toast.showSuccess('File uploaded to demo storage (no virus scan yet).');
      setUploadOpen(false);
      setUpOriginalName('');
      setUpDisplayName('');
      setUpBase64('');
      setSuggestion(null);
      void load();
    } catch (err) {
      toast.showError(err instanceof ApiClientError ? err.message : 'Upload failed.');
    } finally {
      setBusy(false);
    }
  };

  const years = ['2027', '2026', '2025'];

  return (
    <div className="stack-24">
      {!clientIdFilter && (
        <div className="row-between">
          <div>
            <h2 className="t-page">Files</h2>
            <p className="t-body t-muted">
              Organized as Client &gt; Year &gt; Category. Access follows document type, never filename.
            </p>
          </div>
          <Button variant="primary" onClick={() => setUploadOpen(true)}>
            <Upload size={16} strokeWidth={1.75} aria-hidden="true" />
            Upload
          </Button>
        </div>
      )}

      {clientIdFilter && (
        <div className="row-between">
          <h3 className="t-card">Client files</h3>
          <Button variant="primary" onClick={() => setUploadOpen(true)}>
            <Upload size={16} strokeWidth={1.75} aria-hidden="true" />
            Upload
          </Button>
        </div>
      )}

      <AlertBanner tone="amber">
        Demo local storage only — virus scanning is not connected yet. Tax and identity documents show file names only to Finance.
      </AlertBanner>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 16, alignItems: 'start' }}>
        {/* Left folder filter card */}
        <section className="card stack-4" style={{ flex: '1 1 224px', maxWidth: 240, minWidth: 0 }}>
          <h3 className="t-label t-muted" style={{ padding: '0 8px 4px' }}>Folders</h3>
          {[
            { key: 'all', label: 'All years' },
            { key: 'registration', label: 'Registration Papers' },
            ...years.map((y) => ({ key: y, label: y })),
          ].map((folder) => {
            const active = folderFilter === folder.key;
            return (
              <button
                key={folder.key}
                type="button"
                onClick={() => setFolderFilter(folder.key)}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'flex-start',
                  gap: 8,
                  width: '100%',
                  height: 36,
                  padding: '0 10px',
                  borderRadius: 6,
                  border: active ? '1px solid var(--brand)' : '1px solid transparent',
                  background: active ? 'var(--selected)' : 'transparent',
                  color: active ? 'var(--brand)' : 'var(--text)',
                  fontSize: 14,
                  fontWeight: active ? 500 : 400,
                  textAlign: 'left',
                  whiteSpace: 'nowrap',
                  cursor: 'pointer',
                }}
              >
                <Folder size={16} strokeWidth={1.75} aria-hidden="true" style={{ flexShrink: 0 }} />
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{folder.label}</span>
              </button>
            );
          })}
        </section>

        {/* Right files table */}
        <div className="stack-16" style={{ flex: '999 1 320px', minWidth: 0 }}>
          <div className="row-8">
            <input
              className="input"
              style={{ flex: '1 1 220px', maxWidth: 360 }}
              placeholder="Search file name or client…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            <select className="select" style={{ width: 200 }} value={typeFilter} onChange={(e) => setTypeFilter(e.target.value)}>
              <option value="">All document types</option>
              {DOC_TYPES.map((t) => (
                <option key={t} value={t}>{DOC_TYPE_LABELS[t]}</option>
              ))}
            </select>
          </div>

          {!docs ? (
            <TableSkeleton rows={5} columns={5} />
          ) : docs.length === 0 ? (
            <EmptyState
              title="No files here yet."
              description="Upload a file or save an email attachment to get started."
              action={<Button variant="primary" onClick={() => setUploadOpen(true)}>Upload</Button>}
            />
          ) : (
            <div className="card card-flush">
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th>File name</th>
                      {!clientIdFilter && <th>Client</th>}
                      <th>Folder</th>
                      <th>Type</th>
                      <th>Updated</th>
                      <th>Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {docs.map((d) => (
                      <tr key={d.id} onClick={() => void openDetails(d)} style={{ cursor: 'pointer' }}>
                        <td>
                          <div className="row-8">
                            {d.namesOnly && <Lock size={14} strokeWidth={1.75} style={{ color: 'var(--status-amber-text)', flexShrink: 0 }} aria-label="Restricted" />}
                            <span className="t-label">{d.displayName}</span>
                          </div>
                          <div className="t-help">v{d.currentVersionNumber} · {d.namesOnly ? 'Name only' : fmtBytes(d.sizeBytes)}</div>
                        </td>
                        {!clientIdFilter && (
                          <td onClick={(e) => e.stopPropagation()}>
                            <Link to={`/clients/${d.clientId}`}>{d.clientName}</Link>
                          </td>
                        )}
                        <td>{d.folderLabel}</td>
                        <td>
                          <StatusBadge
                            tone={d.namesOnly ? 'amber' : 'gray'}
                            label={d.namesOnly ? `${d.docTypeLabel} (restricted)` : d.docTypeLabel}
                            showIcon={false}
                          />
                        </td>
                        <td className="tabular t-help">{formatDateTime(d.updatedAt)}</td>
                        <td onClick={(e) => e.stopPropagation()}>
                          {d.namesOnly ? (
                            <span className="t-help" title={d.restrictedReason ?? undefined}>Names only</span>
                          ) : (
                            <a
                              href={`/api/documents/${d.id}/download`}
                              className="btn btn-outline"
                              style={{ height: 30, padding: '0 10px', fontSize: 13 }}
                            >
                              <Download size={14} strokeWidth={1.75} aria-hidden="true" />
                              Download
                            </a>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* File details & version history drawer */}
      <Drawer
        open={Boolean(activeDoc)}
        title={activeDoc?.displayName ?? 'File details'}
        width={480}
        onClose={() => setActiveDoc(null)}
      >
        {activeDoc && (
          <div className="stack-16">
            {activeDoc.namesOnly && (
              <AlertBanner tone="amber">
                {activeDoc.restrictedReason ?? 'Restricted: you can see the file name only.'}
              </AlertBanner>
            )}
            <dl style={{ display: 'grid', gridTemplateColumns: '120px 1fr', gap: '8px 12px', margin: 0 }}>
              <dt className="t-help">Client</dt><dd className="t-body" style={{ margin: 0 }}>{activeDoc.clientName}</dd>
              <dt className="t-help">Folder</dt><dd className="t-body" style={{ margin: 0 }}>{activeDoc.folderLabel}</dd>
              <dt className="t-help">Document type</dt><dd className="t-body" style={{ margin: 0 }}>{activeDoc.docTypeLabel}</dd>
              <dt className="t-help">Linked work</dt><dd className="t-body" style={{ margin: 0 }}>{activeDoc.projectName ?? 'None'}</dd>
              <dt className="t-help">Virus scan</dt><dd className="t-body" style={{ margin: 0 }}>Not connected yet (demo storage)</dd>
            </dl>
            {!activeDoc.namesOnly && (
              <>
                <a href={`/api/documents/${activeDoc.id}/download`} className="btn btn-primary" style={{ width: 'fit-content' }}>
                  <Download size={16} strokeWidth={1.75} aria-hidden="true" />
                  Download v{activeDoc.currentVersionNumber}
                </a>
                <div className="stack-8">
                  <h4 className="t-label">Version history (no document lock)</h4>
                  {(activeDoc.versions ?? []).map((v) => (
                    <div key={v.id} className="card" style={{ padding: 12 }}>
                      <div className="row-between">
                        <span className="t-label">Version {v.number}</span>
                        <span className="t-help tabular">{fmtBytes(v.sizeBytes)}</span>
                      </div>
                      <div className="t-help">{v.originalName} · {v.uploadedByName ?? 'Staff'} · {formatDateTime(v.createdAt)}</div>
                    </div>
                  ))}
                </div>
              </>
            )}
          </div>
        )}
      </Drawer>

      {/* Upload modal with filename-based suggestions (Rule 9.5) */}
      <Modal
        open={uploadOpen}
        title="Upload file"
        width={560}
        onClose={() => setUploadOpen(false)}
        footer={
          <>
            <Button variant="outline" onClick={() => setUploadOpen(false)}>Cancel</Button>
            <Button variant="primary" disabled={busy} onClick={() => void handleUpload()}>
              {busy ? 'Uploading…' : 'Upload file'}
            </Button>
          </>
        }
      >
        <div className="stack-16">
          {!clientIdFilter && (
            <Field label="Client" htmlFor="up-client">
              <select id="up-client" className="select" value={upClientId} onChange={(e) => setUpClientId(e.target.value)}>
                {clients.map((c) => <option key={c.id} value={c.id}>{c.displayName} ({c.publicId})</option>)}
              </select>
            </Field>
          )}
          <Field label="Choose file (PDF, JPG, PNG, HEIC, CSV, XLSX, DOCX — max 25 MB)" htmlFor="up-file">
            <input id="up-file" type="file" onChange={(e) => void handleFilePick(e.target.files?.[0] ?? null)} />
          </Field>

          {suggestion && (
            <div className="card stack-8" style={{ background: 'var(--selected)' }}>
              <div className="row-between">
                <span className="t-label">Suggested name ({suggestion.basis})</span>
                <div className="row-8">
                  <Button
                    variant="outline"
                    onClick={() => {
                      setUpDisplayName(suggestion.suggestedName);
                      setUpDocType(suggestion.suggestedDocType);
                      setUpYear(suggestion.suggestedYear === null ? 'registration' : String(suggestion.suggestedYear));
                    }}
                  >
                    Accept
                  </Button>
                  <Button variant="quiet" onClick={() => setSuggestion(null)}>Keep original</Button>
                </div>
              </div>
              <div className="t-body">{suggestion.suggestedName}</div>
              <div className="t-help">Folder: {suggestion.suggestedYear ?? 'Registration Papers'} · Type: {DOC_TYPE_LABELS[suggestion.suggestedDocType]}</div>
              {suggestion.warnings.map((w) => (
                <AlertBanner key={w} tone="amber">{w}</AlertBanner>
              ))}
            </div>
          )}

          <Field label="File name" htmlFor="up-name">
            <input id="up-name" className="input" value={upDisplayName} onChange={(e) => setUpDisplayName(e.target.value)} placeholder="Bank statement - Client - 2026-12.pdf" />
          </Field>
          <div className="grid-2">
            <Field label="Folder" htmlFor="up-year">
              <select id="up-year" className="select" value={upYear} onChange={(e) => setUpYear(e.target.value)}>
                <option value="registration">Registration Papers</option>
                {years.map((y) => <option key={y} value={y}>{y}</option>)}
              </select>
            </Field>
            <Field label="Document type" htmlFor="up-type">
              <select id="up-type" className="select" value={upDocType} onChange={(e) => setUpDocType(e.target.value as DocType)}>
                {DOC_TYPES.map((t) => <option key={t} value={t}>{DOC_TYPE_LABELS[t]}</option>)}
              </select>
            </Field>
          </div>
          <Field label="If a file with the same name exists" htmlFor="up-dup">
            <select id="up-dup" className="select" value={upDupMode} onChange={(e) => setUpDupMode(e.target.value as 'new_version' | 'keep_both')}>
              <option value="new_version">Save as new version</option>
              <option value="keep_both">Keep both</option>
            </select>
          </Field>
        </div>
      </Modal>
    </div>
  );
}

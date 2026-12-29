import { TEMPLATE_CATEGORIES, type ClientListItem, type PaginatedResponse, type TemplateSummary } from '@muse/shared';
import { Sparkles } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Modal, useToast } from '@/components/ui/Overlays';
import { Button, Field, StatusBadge, TableSkeleton } from '@/components/ui/Primitives';
import { ApiClientError, apiFetch } from '@/lib/api';
import { useAuth } from '@/lib/auth';

export function TemplatesPage() {
  const { session } = useAuth();
  const navigate = useNavigate();
  const toast = useToast();
  const canEdit = ['administrator', 'partner'].includes(session?.user.role ?? '');
  const isLead = session?.user.role === 'lead';

  const [items, setItems] = useState<TemplateSummary[] | null>(null);
  const [q, setQ] = useState('');
  const [category, setCategory] = useState('');
  const [repeat, setRepeat] = useState('');

  const [draftOpen, setDraftOpen] = useState(false);
  const [draftPrompt, setDraftPrompt] = useState('');

  const [useTarget, setUseTarget] = useState<TemplateSummary | null>(null);
  const [clients, setClients] = useState<ClientListItem[]>([]);
  const [chosenClients, setChosenClients] = useState<string[]>([]);
  const [bulkPeriod, setBulkPeriod] = useState('Jan 2027');
  const [bulkDue, setBulkDue] = useState('2027-01-31');

  const [suggestTarget, setSuggestTarget] = useState<TemplateSummary | null>(null);
  const [suggestText, setSuggestText] = useState('');

  const load = useCallback(async () => {
    const sp = new URLSearchParams();
    if (q.trim()) sp.set('q', q.trim());
    if (category) sp.set('category', category);
    if (repeat) sp.set('repeat', repeat);
    const res = await apiFetch<{ items: TemplateSummary[] }>(`/api/templates?${sp}`);
    setItems(res.items);
  }, [q, category, repeat]);

  useEffect(() => {
    void load();
    void apiFetch<PaginatedResponse<ClientListItem>>('/api/clients?pageSize=100')
      .then((r) => setClients(r.items))
      .catch(() => {});
  }, [load]);

  const handleDraft = async () => {
    try {
      const res = await apiFetch<{ id: string; label: string }>('/api/templates/draft-from-description', {
        method: 'POST',
        body: JSON.stringify({ description: draftPrompt }),
      });
      setDraftOpen(false);
      toast.showSuccess(res.label);
      navigate(`/templates/${res.id}`);
    } catch (err) {
      toast.showError(err instanceof ApiClientError ? err.message : 'Could not create draft.');
    }
  };

  const handleBulkUse = async () => {
    if (!useTarget || chosenClients.length === 0) return;
    try {
      const res = await apiFetch<{ createdCount: number; skipped: unknown[] }>(`/api/templates/${useTarget.id}/use-bulk`, {
        method: 'POST',
        body: JSON.stringify({
          clientIds: chosenClients,
          serviceName: useTarget.serviceName ?? 'Bookkeeping & General Ledger',
          periodLabel: bulkPeriod,
          clientDueOn: bulkDue,
        }),
      });
      setUseTarget(null);
      setChosenClients([]);
      toast.showSuccess(`Created ${res.createdCount} project(s)${res.skipped.length ? `, skipped ${res.skipped.length}` : ''}.`);
    } catch (err) {
      toast.showError(err instanceof ApiClientError ? err.message : 'Bulk create failed.');
    }
  };

  const handleSuggest = async () => {
    if (!suggestTarget) return;
    try {
      await apiFetch(`/api/templates/${suggestTarget.id}/suggest`, {
        method: 'POST',
        body: JSON.stringify({ summary: suggestText }),
      });
      setSuggestTarget(null);
      setSuggestText('');
      toast.showSuccess('Suggestion sent to Approvals.');
    } catch (err) {
      toast.showError(err instanceof ApiClientError ? err.message : 'Could not submit suggestion.');
    }
  };

  return (
    <div className="stack-24">
      <div className="row-between">
        <div>
          <h2 className="t-page">Templates</h2>
          <p className="t-body t-muted">
            One shared library starting with all 30 Appendix B templates across 7 categories. Uses team places instead of names.
          </p>
        </div>
        {canEdit && (
          <Button variant="primary" onClick={() => setDraftOpen(true)}>
            <Sparkles size={16} strokeWidth={1.75} aria-hidden="true" />
            Draft from description
          </Button>
        )}
      </div>

      <div className="row-8">
        <input className="input" style={{ maxWidth: 280 }} placeholder="Search templates…" value={q} onChange={(e) => setQ(e.target.value)} />
        <select className="select" style={{ width: 220 }} value={category} onChange={(e) => setCategory(e.target.value)}>
          <option value="">All categories</option>
          {TEMPLATE_CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
        </select>
        <select className="select" style={{ width: 160 }} value={repeat} onChange={(e) => setRepeat(e.target.value)}>
          <option value="">Any repeat</option>
          <option value="none">One time</option>
          <option value="weekly">Weekly</option>
          <option value="monthly">Monthly</option>
          <option value="quarterly">Quarterly</option>
          <option value="yearly">Yearly</option>
        </select>
      </div>

      {!items ? (
        <TableSkeleton rows={8} columns={6} />
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th className="sticky-col" style={{ minWidth: 240 }}>Template</th>
                <th>Category</th>
                <th>Service</th>
                <th>Repeats</th>
                <th className="num">Tasks</th>
                <th className="num">Used</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {items.map((t) => (
                <tr key={t.id}>
                  <td className="sticky-col">
                    <Link to={`/templates/${t.id}`} className="t-label">{t.name}</Link>
                    <div className="t-help">v{t.versionNumber} · {t.versionStatus}</div>
                  </td>
                  <td className="t-muted">{t.category}</td>
                  <td className="t-help">{t.serviceName ?? 'Choose when used'}</td>
                  <td><StatusBadge tone={t.repeatUnit === 'none' ? 'gray' : 'blue'} label={t.repeatUnit === 'none' ? 'One time' : t.repeatUnit} showIcon={false} /></td>
                  <td className="num">{t.taskCount}</td>
                  <td className="num">{t.timesUsed}</td>
                  <td>
                    <div className="row-8" style={{ flexWrap: 'nowrap' }}>
                      {['administrator', 'partner', 'lead', 'finance'].includes(session?.user.role ?? '') && (
                        <Button variant="outline" onClick={() => { setUseTarget(t); setChosenClients([]); }}>Use</Button>
                      )}
                      {isLead && (
                        <Button variant="quiet" onClick={() => { setSuggestTarget(t); setSuggestText(''); }}>Suggest</Button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <Modal
        open={draftOpen}
        title="Draft from description"
        width={440}
        onClose={() => setDraftOpen(false)}
        footer={
          <>
            <Button variant="outline" onClick={() => setDraftOpen(false)}>Cancel</Button>
            <Button variant="primary" onClick={() => void handleDraft()}>Create draft</Button>
          </>
        }
      >
        <div className="stack-12">
          <p className="t-help">
            Drafted from your template library (no external AI connected). Hours, rates, and prices are stripped automatically.
          </p>
          <Field label="Describe the workflow" htmlFor="td-desc">
            <textarea id="td-desc" className="textarea" value={draftPrompt} onChange={(e) => setDraftPrompt(e.target.value)} placeholder="Monthly restaurant bookkeeping close" />
          </Field>
        </div>
      </Modal>

      <Modal
        open={Boolean(useTarget)}
        title={`Use "${useTarget?.name ?? ''}"`}
        width={560}
        onClose={() => setUseTarget(null)}
        footer={
          <>
            <Button variant="outline" onClick={() => setUseTarget(null)}>Cancel</Button>
            <Button variant="primary" disabled={chosenClients.length === 0} onClick={() => void handleBulkUse()}>
              Create {chosenClients.length} project(s)
            </Button>
          </>
        }
      >
        <div className="stack-16">
          <div className="grid-2">
            <Field label="Period label" htmlFor="bu-period"><input id="bu-period" className="input" value={bulkPeriod} onChange={(e) => setBulkPeriod(e.target.value)} /></Field>
            <Field label="Client due date" htmlFor="bu-due"><input id="bu-due" type="date" className="input" value={bulkDue} onChange={(e) => setBulkDue(e.target.value)} /></Field>
          </div>
          <div className="stack-4" style={{ maxHeight: 240, overflowY: 'auto', border: '1px solid var(--divider)', borderRadius: 6, padding: 8 }}>
            {clients.map((c) => {
              const checked = chosenClients.includes(c.id);
              return (
                <label key={c.id} className="choice-label" style={{ minHeight: 32 }}>
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => setChosenClients((p) => checked ? p.filter((x) => x !== c.id) : [...p, c.id])}
                  />
                  <span>{c.displayName}</span>
                </label>
              );
            })}
          </div>
        </div>
      </Modal>

      <Modal
        open={Boolean(suggestTarget)}
        title="Suggest template change"
        width={440}
        onClose={() => setSuggestTarget(null)}
        footer={
          <>
            <Button variant="outline" onClick={() => setSuggestTarget(null)}>Cancel</Button>
            <Button variant="primary" onClick={() => void handleSuggest()}>Submit suggestion</Button>
          </>
        }
      >
        <Field label="What should change?" htmlFor="sg-txt">
          <textarea id="sg-txt" className="textarea" value={suggestText} onChange={(e) => setSuggestText(e.target.value)} placeholder="Add a reminder step to confirm payroll deposits…" />
        </Field>
      </Modal>
    </div>
  );
}

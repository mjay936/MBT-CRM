import {
  CUSTOM_FIELD_KIND_LABELS,
  type CustomFieldDef,
  type CustomFieldKind,
  type TagDef,
} from '@muse/shared';
import { Plus } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Modal, useToast } from '@/components/ui/Overlays';
import { AlertBanner, Button, Field, StatusBadge, TableSkeleton, Tag } from '@/components/ui/Primitives';
import { ApiClientError, apiFetch } from '@/lib/api';
import { SettingsLayout } from './SettingsLayout';

export function FieldsTagsPage() {
  const toast = useToast();
  const [fields, setFields] = useState<CustomFieldDef[] | null>(null);
  const [tags, setTags] = useState<TagDef[] | null>(null);

  const [cfOpen, setCfOpen] = useState(false);
  const [cfName, setCfName] = useState('');
  const [cfKind, setCfKind] = useState<CustomFieldKind>('text');
  const [cfChoices, setCfChoices] = useState('');
  const [cfApplies, setCfApplies] = useState<'individual' | 'business' | 'both'>('both');
  const [cfReq, setCfReq] = useState(false);
  const [cfErr, setCfErr] = useState<string | null>(null);

  const [tagName, setTagName] = useState('');
  const [tagColor, setTagColor] = useState('#0B6E63');

  const load = useCallback(async () => {
    const [fRes, tRes] = await Promise.all([
      apiFetch<{ items: CustomFieldDef[] }>('/api/custom-fields'),
      apiFetch<{ items: TagDef[] }>('/api/tags'),
    ]);
    setFields(fRes.items);
    setTags(tRes.items);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleCreateField = async () => {
    setCfErr(null);
    try {
      await apiFetch('/api/custom-fields', {
        method: 'POST',
        body: JSON.stringify({
          name: cfName,
          kind: cfKind,
          choices: cfKind === 'single_select' || cfKind === 'multi_select'
            ? cfChoices.split(',').map((s) => s.trim()).filter(Boolean)
            : undefined,
          appliesTo: cfApplies,
          requiredForActivation: cfReq,
        }),
      });
      setCfOpen(false);
      setCfName('');
      setCfChoices('');
      setCfReq(false);
      toast.showSuccess('Custom field created.');
      void load();
    } catch (err) {
      setCfErr(err instanceof ApiClientError ? err.message : 'Could not create field.');
    }
  };

  const handleArchiveField = async (f: CustomFieldDef) => {
    const res = await apiFetch<{ affectedClients: number }>(`/api/custom-fields/${f.id}/archive`, { method: 'POST' });
    toast.showSuccess(`Archived "${f.name}" (${res.affectedClients} client values kept for 30 days).`);
    void load();
  };

  const handleCreateTag = async () => {
    if (!tagName.trim()) return;
    try {
      await apiFetch('/api/tags', {
        method: 'POST',
        body: JSON.stringify({ name: tagName, color: tagColor }),
      });
      setTagName('');
      toast.showSuccess('Tag created.');
      void load();
    } catch (err) {
      toast.showError(err instanceof ApiClientError ? err.message : 'Could not create tag.');
    }
  };

  return (
    <SettingsLayout>
      <div className="stack-24">
        <div className="row-between">
          <div>
            <h2 className="t-page">Client fields & tags</h2>
            <p className="t-body t-muted">
              Names suggesting tax IDs, bank numbers, or passwords are blocked automatically (Section 8.3).
            </p>
          </div>
          <Button variant="primary" onClick={() => { setCfErr(null); setCfOpen(true); }}>
            <Plus size={16} strokeWidth={1.75} aria-hidden="true" />
            New custom field
          </Button>
        </div>

        <section className="stack-12">
          <h3 className="t-card">Custom client fields</h3>
          {!fields ? (
            <TableSkeleton rows={3} columns={5} />
          ) : (
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th className="sticky-col">Name</th>
                    <th>Kind</th>
                    <th>Applies to</th>
                    <th>Required to activate</th>
                    <th className="num">Clients using</th>
                    <th>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {fields.map((f) => (
                    <tr key={f.id}>
                      <td className="sticky-col t-label">{f.name}</td>
                      <td>{CUSTOM_FIELD_KIND_LABELS[f.kind]}</td>
                      <td style={{ textTransform: 'capitalize' }}>{f.appliesTo}</td>
                      <td>{f.requiredForActivation ? <StatusBadge tone="amber" label="Required" /> : <span className="t-help">Optional</span>}</td>
                      <td className="num">{f.usageCount ?? 0}</td>
                      <td>
                        <Button variant="quiet" onClick={() => void handleArchiveField(f)}>Archive</Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section className="card stack-16 page-narrow">
          <h3 className="t-card">Tags</h3>
          <div className="row-8">
            {tags?.map((t) => <Tag key={t.id} label={t.name} color={t.color} />)}
          </div>
          <div className="row-8" style={{ flexWrap: 'nowrap' }}>
            <input type="color" aria-label="Tag color" value={tagColor} onChange={(e) => setTagColor(e.target.value)} style={{ width: 40, height: 36, padding: 2, borderRadius: 6, border: '1px solid var(--input-border)', background: 'var(--card)' }} />
            <input className="input" placeholder="New tag name…" value={tagName} onChange={(e) => setTagName(e.target.value)} />
            <Button variant="outline" onClick={() => void handleCreateTag()}>Add tag</Button>
          </div>
        </section>
      </div>

      <Modal
        open={cfOpen}
        title="New custom field"
        width={440}
        onClose={() => setCfOpen(false)}
        footer={
          <>
            <Button variant="outline" onClick={() => setCfOpen(false)}>Cancel</Button>
            <Button variant="primary" onClick={() => void handleCreateField()}>Create field</Button>
          </>
        }
      >
        <div className="stack-16">
          {cfErr && <AlertBanner tone="red">{cfErr}</AlertBanner>}
          <Field label="Field name" htmlFor="cf-name">
            <input id="cf-name" className="input" value={cfName} onChange={(e) => setCfName(e.target.value)} placeholder="Referral source" />
          </Field>
          <div className="grid-2">
            <Field label="Type" htmlFor="cf-kind">
              <select id="cf-kind" className="select" value={cfKind} onChange={(e) => setCfKind(e.target.value as CustomFieldKind)}>
                {Object.entries(CUSTOM_FIELD_KIND_LABELS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
              </select>
            </Field>
            <Field label="Applies to" htmlFor="cf-applies">
              <select id="cf-applies" className="select" value={cfApplies} onChange={(e) => setCfApplies(e.target.value as typeof cfApplies)}>
                <option value="both">Both</option>
                <option value="business">Business</option>
                <option value="individual">Individual</option>
              </select>
            </Field>
          </div>
          {(cfKind === 'single_select' || cfKind === 'multi_select') && (
            <Field label="Choices (comma separated)" htmlFor="cf-choices">
              <input id="cf-choices" className="input" value={cfChoices} onChange={(e) => setCfChoices(e.target.value)} placeholder="Small, Medium, Large" />
            </Field>
          )}
          <label className="choice-label">
            <input type="checkbox" checked={cfReq} onChange={(e) => setCfReq(e.target.checked)} />
            Required before activation
          </label>
        </div>
      </Modal>
    </SettingsLayout>
  );
}

import { CLIENT_TEAM_PLACES, type TemplateDetail, type TemplateSectionDef } from '@muse/shared';
import { ArrowDown, ArrowLeft, ArrowUp, Plus } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useToast } from '@/components/ui/Overlays';
import { Button, Field, StatusBadge, TableSkeleton } from '@/components/ui/Primitives';
import { ApiClientError, apiFetch } from '@/lib/api';
import { useAuth } from '@/lib/auth';

export function TemplateBuilderPage() {
  const { id } = useParams<{ id: string }>();
  const { session } = useAuth();
  const toast = useToast();
  const canEdit = ['administrator', 'partner'].includes(session?.user.role ?? '');

  const [detail, setDetail] = useState<TemplateDetail | null>(null);
  const [description, setDescription] = useState('');
  const [internalDays, setInternalDays] = useState(3);
  const [sections, setSections] = useState<TemplateSectionDef[]>([]);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    if (!id) return;
    const d = await apiFetch<TemplateDetail>(`/api/templates/${id}`);
    setDetail(d);
    setDescription(d.description ?? '');
    setInternalDays(d.internalDueDaysBefore);
    setSections(d.sections);
  }, [id]);

  useEffect(() => {
    void load();
  }, [load]);

  if (!detail) return <TableSkeleton rows={6} columns={3} />;

  const moveTask = (si: number, ti: number, dir: -1 | 1) => {
    setSections((prev) =>
      prev.map((sec, idx) => {
        if (idx !== si) return sec;
        const nextTasks = [...sec.tasks];
        const target = ti + dir;
        if (target < 0 || target >= nextTasks.length) return sec;
        [nextTasks[ti], nextTasks[target]] = [nextTasks[target], nextTasks[ti]];
        return { ...sec, tasks: nextTasks };
      })
    );
  };

  const addTask = (si: number) => {
    setSections((prev) =>
      prev.map((sec, idx) =>
        idx !== si
          ? sec
          : {
              ...sec,
              tasks: [
                ...sec.tasks,
                { title: 'New step', instructions: null, place: 'preparer', required: true, dueAnchor: 'before_project_due', dueDays: 0, sortOrder: sec.tasks.length },
              ],
            }
      )
    );
  };

  const publish = async () => {
    setSaving(true);
    try {
      const res = await apiFetch<{ versionNumber: number }>(`/api/templates/${detail.id}/publish`, {
        method: 'POST',
        body: JSON.stringify({
          description,
          internalDueDaysBefore: internalDays,
          sections: sections.map((s) => ({
            title: s.title,
            firstTimeOnly: s.firstTimeOnly,
            tasks: s.tasks.map((t) => ({
              title: t.title,
              place: t.place,
              required: t.required,
              dueDays: t.dueDays ?? 0,
            })),
          })),
        }),
      });
      toast.showSuccess(`Published version v${res.versionNumber}. Started projects stay unchanged.`);
      void load();
    } catch (err) {
      toast.showError(err instanceof ApiClientError ? err.message : 'Could not publish template.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="stack-24">
      <div className="stack-8">
        <Link to="/templates" className="row-8 t-label" style={{ width: 'fit-content' }}>
          <ArrowLeft size={16} strokeWidth={1.75} aria-hidden="true" />
          Templates
        </Link>
        <div className="row-between">
          <div className="row-12">
            <h2 className="t-page">{detail.name}</h2>
            <StatusBadge tone={detail.versionStatus === 'published' ? 'green' : 'amber'} label={`v${detail.versionNumber} ${detail.versionStatus}`} />
          </div>
          {canEdit && (
            <Button variant="primary" loading={saving} onClick={() => void publish()}>
              Publish new version
            </Button>
          )}
        </div>
      </div>

      <div className="grid-2" style={{ alignItems: 'start', gridTemplateColumns: 'minmax(0, 320px) minmax(0, 1fr)' }}>
        <section className="card stack-16">
          <h3 className="t-card">Settings</h3>
          <Field label="Category" htmlFor="tb-cat"><input id="tb-cat" className="input" value={detail.category} disabled /></Field>
          <Field label="Service" htmlFor="tb-svc"><input id="tb-svc" className="input" value={detail.serviceName ?? 'Choose when used'} disabled /></Field>
          <Field label="Internal due days before client due" htmlFor="tb-int">
            <input id="tb-int" type="number" min={0} max={90} className="input" disabled={!canEdit} value={internalDays} onChange={(e) => setInternalDays(Number(e.target.value))} />
          </Field>
          <Field label="Description" htmlFor="tb-desc">
            <textarea id="tb-desc" className="textarea" disabled={!canEdit} value={description} onChange={(e) => setDescription(e.target.value)} />
          </Field>
        </section>

        <div className="stack-16">
          {sections.map((sec, si) => (
            <section key={si} className="card stack-12">
              <div className="row-between">
                <input
                  className="input"
                  style={{ maxWidth: 260, fontWeight: 600 }}
                  disabled={!canEdit}
                  value={sec.title}
                  onChange={(e) => setSections((p) => p.map((x, idx) => idx === si ? { ...x, title: e.target.value } : x))}
                />
                <label className="choice-label">
                  <input
                    type="checkbox"
                    disabled={!canEdit}
                    checked={sec.firstTimeOnly}
                    onChange={(e) => setSections((p) => p.map((x, idx) => idx === si ? { ...x, firstTimeOnly: e.target.checked } : x))}
                  />
                  First time only
                </label>
              </div>
              {sec.tasks.map((t, ti) => (
                <div key={ti} className="row-8" style={{ flexWrap: 'nowrap', borderTop: '1px solid var(--divider)', paddingTop: 8 }}>
                  <input
                    className="input"
                    disabled={!canEdit}
                    value={t.title}
                    onChange={(e) =>
                      setSections((p) =>
                        p.map((x, idx) =>
                          idx !== si ? x : { ...x, tasks: x.tasks.map((tk, tkIdx) => tkIdx === ti ? { ...tk, title: e.target.value } : tk) }
                        )
                      )
                    }
                  />
                  <select
                    className="select"
                    style={{ width: 170 }}
                    disabled={!canEdit}
                    value={t.place}
                    onChange={(e) =>
                      setSections((p) =>
                        p.map((x, idx) =>
                          idx !== si ? x : { ...x, tasks: x.tasks.map((tk, tkIdx) => tkIdx === ti ? { ...tk, place: e.target.value } : tk) }
                        )
                      )
                    }
                  >
                    {CLIENT_TEAM_PLACES.map((pl) => <option key={pl.place} value={pl.place}>{pl.label}</option>)}
                  </select>
                  {canEdit && (
                    <>
                      <button type="button" className="icon-btn" aria-label="Move up" onClick={() => moveTask(si, ti, -1)}><ArrowUp size={16} strokeWidth={1.75} /></button>
                      <button type="button" className="icon-btn" aria-label="Move down" onClick={() => moveTask(si, ti, 1)}><ArrowDown size={16} strokeWidth={1.75} /></button>
                    </>
                  )}
                </div>
              ))}
              {canEdit && (
                <div>
                  <Button variant="outline" onClick={() => addTask(si)}>
                    <Plus size={14} strokeWidth={1.75} aria-hidden="true" />
                    Add step
                  </Button>
                </div>
              )}
            </section>
          ))}
        </div>
      </div>
    </div>
  );
}

import {
  GRANTABLE_FEATURE_LABELS,
  ROLE_SHORT_LABELS,
  formatDate,
  type AccessGrant,
  type GrantScopeType,
  type GrantableFeature,
  type Role,
} from '@muse/shared';
import { Plus } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Drawer, Modal, useToast } from '@/components/ui/Overlays';
import { DateField } from '@/components/ui/Pickers';
import {
  AlertBanner,
  Button,
  EmptyState,
  Field,
  StatusBadge,
  TableSkeleton,
} from '@/components/ui/Primitives';
import { ApiClientError, apiFetch, createRequestKey } from '@/lib/api';
import { SettingsLayout } from './SettingsLayout';

interface StaffOption {
  id: string;
  name: string;
  role: Role;
  active: boolean;
}

const FEATURE_OPTIONS = Object.entries(GRANTABLE_FEATURE_LABELS).map(([value, label]) => ({
  value: value as GrantableFeature,
  label,
}));

export function ExtraAccessPage() {
  const toast = useToast();
  const [grants, setGrants] = useState<AccessGrant[] | null>(null);
  const [staff, setStaff] = useState<StaffOption[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [drawerOpen, setDrawerOpen] = useState(false);
  const [staffId, setStaffId] = useState('');
  const [feature, setFeature] = useState<GrantableFeature>('manage_unassigned_inbox');
  const [level, setLevel] = useState<'view' | 'edit'>('view');
  const [scopeType, setScopeType] = useState<GrantScopeType>('firm');
  const [startsOn, setStartsOn] = useState('');
  const [endsOn, setEndsOn] = useState('');
  const [reason, setReason] = useState('');
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

  const [revokeTarget, setRevokeTarget] = useState<AccessGrant | null>(null);
  const [revokeReason, setRevokeReason] = useState('');
  const [revoking, setRevoking] = useState(false);

  const load = useCallback(async () => {
    setLoadError(null);
    try {
      const [gRes, sRes] = await Promise.all([
        apiFetch<{ items: AccessGrant[] }>('/api/access-grants'),
        apiFetch<{ items: StaffOption[] }>('/api/staff'),
      ]);
      setGrants(gRes.items);
      setStaff(sRes.items.filter((s) => s.active && s.role !== 'administrator'));
    } catch (err) {
      setLoadError(err instanceof ApiClientError ? err.message : "Extra access grants couldn't load. Try again.");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const openCreate = () => {
    setStaffId(staff[0]?.id ?? '');
    setFeature('manage_unassigned_inbox');
    setLevel('view');
    setScopeType('firm');
    setStartsOn('');
    setEndsOn('');
    setReason('');
    setDirty(false);
    setFormError(null);
    setFieldErrors({});
    setDrawerOpen(true);
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setFormError(null);
    setFieldErrors({});
    try {
      const created = await apiFetch<AccessGrant>('/api/access-grants', {
        method: 'POST',
        requestKey: createRequestKey(),
        body: JSON.stringify({
          staffId,
          feature,
          level,
          scopeType,
          startsOn: startsOn || null,
          endsOn: endsOn || null,
          reason,
        }),
      });
      setGrants((prev) => [created, ...(prev ?? [])]);
      setDirty(false);
      setDrawerOpen(false);
      toast.showSuccess(`Extra access granted to ${created.staffName}.`);
    } catch (err) {
      if (err instanceof ApiClientError) {
        setFormError(err.message);
        setFieldErrors(err.body.fieldErrors ?? {});
      } else {
        setFormError('Could not create grant. Try again.');
      }
    } finally {
      setSaving(false);
    }
  };

  const handleRevoke = async () => {
    if (!revokeTarget) return;
    setRevoking(true);
    try {
      const updated = await apiFetch<AccessGrant>(`/api/access-grants/${revokeTarget.id}/revoke`, {
        method: 'POST',
        body: JSON.stringify({ reason: revokeReason }),
      });
      setGrants((prev) => (prev ?? []).map((g) => (g.id === updated.id ? updated : g)));
      setRevokeTarget(null);
      setRevokeReason('');
      toast.showSuccess(`Access revoked for ${updated.staffName}. Effective immediately.`);
    } catch (err) {
      toast.showError(err instanceof ApiClientError ? err.message : 'Could not revoke grant.');
    } finally {
      setRevoking(false);
    }
  };

  return (
    <SettingsLayout>
      <div className="stack-24">
        <div className="row-between">
          <div>
            <h2 className="t-page">Extra access</h2>
            <p className="t-body t-muted">
              Time-bound grants require a reason and take effect immediately. Grants can never give Leads or Associates billing amounts (Rule 3.8) or unlock Finance tax/ID docs (Rule 2.23).
            </p>
          </div>
          <Button variant="primary" onClick={openCreate}>
            <Plus size={16} strokeWidth={1.75} aria-hidden="true" />
            Grant access
          </Button>
        </div>

        {loadError ? (
          <AlertBanner
            tone="red"
            action={<Button variant="outline" onClick={() => void load()}>Try again</Button>}
          >
            {loadError}
          </AlertBanner>
        ) : !grants ? (
          <TableSkeleton rows={4} columns={6} />
        ) : grants.length === 0 ? (
          <EmptyState
            title="No extra access grants yet."
            description="Grant temporary access to a specific feature, team, or scope with a required reason."
            action={<Button variant="primary" onClick={openCreate}>Grant access</Button>}
          />
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th className="sticky-col" style={{ minWidth: 130 }}>Person</th>
                  <th style={{ minWidth: 140 }}>Feature</th>
                  <th>Level</th>
                  <th>Scope</th>
                  <th>Dates</th>
                  <th>Status</th>
                  <th style={{ maxWidth: 180 }}>Reason</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {grants.map((g) => (
                  <tr key={g.id}>
                    <td className="sticky-col">
                      <div className="t-label">{g.staffName}</div>
                      <div className="t-help">{ROLE_SHORT_LABELS[g.staffRole]}</div>
                    </td>
                    <td>{GRANTABLE_FEATURE_LABELS[g.feature]}</td>
                    <td style={{ textTransform: 'capitalize' }}>{g.level}</td>
                    <td>{g.scopeLabel ?? g.scopeType}</td>
                    <td className="t-help" style={{ whiteSpace: 'nowrap' }}>
                      {g.startsOn ? formatDate(g.startsOn) : 'Now'} → {g.endsOn ? formatDate(g.endsOn) : 'No end'}
                    </td>
                    <td>
                      {g.revokedAt ? (
                        <StatusBadge tone="gray" label="Revoked" />
                      ) : g.isCurrentlyActive ? (
                        <StatusBadge tone="green" label="Active" />
                      ) : (
                        <StatusBadge tone="amber" label="Scheduled / Ended" />
                      )}
                    </td>
                    <td>
                      <span className="truncate" style={{ display: 'block', maxWidth: 160 }} title={g.reason}>
                        {g.reason}
                      </span>
                    </td>
                    <td>
                      {!g.revokedAt && (
                        <Button
                          variant="danger-outline"
                          onClick={() => {
                            setRevokeTarget(g);
                            setRevokeReason('');
                          }}
                        >
                          Revoke
                        </Button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <Drawer
        open={drawerOpen}
        title="Grant extra access"
        width={480}
        dirty={dirty}
        onClose={() => setDrawerOpen(false)}
        footer={
          <>
            <Button variant="outline" onClick={() => setDrawerOpen(false)}>Cancel</Button>
            <Button type="submit" form="grant-form" variant="primary" loading={saving}>
              Save grant
            </Button>
          </>
        }
      >
        <form id="grant-form" className="stack-16" onSubmit={(e) => void handleCreate(e)}>
          {formError && <AlertBanner tone="red">{formError}</AlertBanner>}

          <Field label="Person" htmlFor="g-staff" error={fieldErrors.staffId}>
            <select
              id="g-staff"
              className="select"
              value={staffId}
              onChange={(e) => { setStaffId(e.target.value); setDirty(true); }}
              required
            >
              {staff.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name} ({ROLE_SHORT_LABELS[s.role]})
                </option>
              ))}
            </select>
          </Field>

          <Field label="Feature" htmlFor="g-feature" error={fieldErrors.feature}>
            <select
              id="g-feature"
              className={`select${fieldErrors.feature ? ' has-error' : ''}`}
              value={feature}
              onChange={(e) => { setFeature(e.target.value as GrantableFeature); setDirty(true); }}
            >
              {FEATURE_OPTIONS.map((f) => (
                <option key={f.value} value={f.value}>{f.label}</option>
              ))}
            </select>
          </Field>

          <div className="grid-2">
            <Field label="Level" htmlFor="g-level">
              <select
                id="g-level"
                className="select"
                value={level}
                onChange={(e) => { setLevel(e.target.value as 'view' | 'edit'); setDirty(true); }}
              >
                <option value="view">View only</option>
                <option value="edit">Edit</option>
              </select>
            </Field>
            <Field label="Scope" htmlFor="g-scope">
              <select
                id="g-scope"
                className="select"
                value={scopeType}
                onChange={(e) => { setScopeType(e.target.value as GrantScopeType); setDirty(true); }}
              >
                <option value="firm">Firm</option>
                <option value="tree">Partner tree</option>
                <option value="team">Team</option>
                <option value="clients">Chosen clients</option>
              </select>
            </Field>
          </div>

          <div className="grid-2">
            <Field label="Start date" htmlFor="g-start" optional>
              <DateField id="g-start" value={startsOn} onChange={(v) => { setStartsOn(v); setDirty(true); }} />
            </Field>
            <Field label="End date" htmlFor="g-end" optional error={fieldErrors.endsOn}>
              <DateField id="g-end" value={endsOn} onChange={(v) => { setEndsOn(v); setDirty(true); }} error={Boolean(fieldErrors.endsOn)} />
            </Field>
          </div>

          <Field label="Reason" htmlFor="g-reason" help="Required and stored in the audit log." error={fieldErrors.reason}>
            <textarea
              id="g-reason"
              className={`textarea${fieldErrors.reason ? ' has-error' : ''}`}
              value={reason}
              onChange={(e) => { setReason(e.target.value); setDirty(true); }}
              placeholder="Covering payroll reviews while Avery is out…"
              required
            />
          </Field>
        </form>
      </Drawer>

      <Modal
        open={Boolean(revokeTarget)}
        title={`Revoke access for ${revokeTarget?.staffName ?? ''}?`}
        width={440}
        onClose={() => setRevokeTarget(null)}
        footer={
          <>
            <Button variant="outline" onClick={() => setRevokeTarget(null)}>Cancel</Button>
            <Button variant="danger" loading={revoking} onClick={() => void handleRevoke()}>
              Revoke access
            </Button>
          </>
        }
      >
        <div className="stack-12">
          <p className="t-body t-muted">
            Revoking takes effect on their next action, without signing in again (Rule 3.4).
          </p>
          <Field label="Reason" htmlFor="rev-reason" optional>
            <input
              id="rev-reason"
              className="input"
              value={revokeReason}
              onChange={(e) => setRevokeReason(e.target.value)}
              placeholder="Coverage finished"
            />
          </Field>
        </div>
      </Modal>
    </SettingsLayout>
  );
}

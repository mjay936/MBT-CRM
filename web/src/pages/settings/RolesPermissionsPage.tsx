import {
  HARD_SYSTEM_RULES,
  ROLE_SHORT_LABELS,
  type PermissionDefinition,
  type PermissionLevel,
  type Role,
  type RolePermissionCell,
} from '@muse/shared';
import { Lock } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { useToast } from '@/components/ui/Overlays';
import { AlertBanner, Button, Switch, TableSkeleton, Tooltip } from '@/components/ui/Primitives';
import { ApiClientError, apiFetch } from '@/lib/api';
import { SettingsLayout } from './SettingsLayout';

interface MatrixResponse {
  roles: Role[];
  definitions: PermissionDefinition[];
  cells: RolePermissionCell[];
}

export function RolesPermissionsPage() {
  const toast = useToast();
  const [data, setData] = useState<MatrixResponse | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoadError(null);
    try {
      const res = await apiFetch<MatrixResponse>('/api/permissions');
      setData(res);
    } catch (err) {
      setLoadError(err instanceof ApiClientError ? err.message : "Permissions couldn't load. Try again.");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const cellMap = new Map<string, RolePermissionCell>();
  for (const c of data?.cells ?? []) {
    cellMap.set(`${c.role}:${c.feature}`, c);
  }

  const toggle = async (cell: RolePermissionCell, nextChecked: boolean) => {
    const key = `${cell.role}:${cell.feature}`;
    setBusyKey(key);
    const nextLevel: PermissionLevel = nextChecked ? 'edit' : 'off';
    try {
      const updated = await apiFetch<RolePermissionCell>('/api/permissions', {
        method: 'PATCH',
        body: JSON.stringify({
          role: cell.role,
          feature: cell.feature,
          level: nextLevel,
          version: cell.version,
        }),
      });
      setData((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          cells: prev.cells.map((c) =>
            c.role === updated.role && c.feature === updated.feature ? updated : c
          ),
        };
      });
      toast.showSuccess('Permission saved.');
    } catch (err) {
      toast.showError(err instanceof ApiClientError ? err.message : 'Could not update permission.');
    } finally {
      setBusyKey(null);
    }
  };

  return (
    <SettingsLayout>
      <div className="stack-24">
        <div>
          <h2 className="t-page">Roles and permissions</h2>
          <p className="t-body t-muted">
            All 17 switches from Section 3.6. The Administrator column is locked on, and Section 2 hard rules cannot be turned off.
          </p>
        </div>

        <section className="card stack-12">
          <h3 className="t-card">Hard rules locked in code (Section 2)</h3>
          <div className="grid-3">
            {HARD_SYSTEM_RULES.map((rule) => (
              <div key={rule.id} className="stack-4">
                <span className="row-8 t-label" style={{ gap: 6, flexWrap: 'nowrap' }}>
                  <Lock size={14} strokeWidth={1.75} style={{ color: 'var(--text-2)', flexShrink: 0 }} aria-hidden="true" />
                  <span>Rule {rule.id}: {rule.title}</span>
                </span>
                <span className="t-help">{rule.note}</span>
              </div>
            ))}
          </div>
        </section>

        {loadError ? (
          <AlertBanner
            tone="red"
            action={<Button variant="outline" onClick={() => void load()}>Try again</Button>}
          >
            {loadError}
          </AlertBanner>
        ) : !data ? (
          <TableSkeleton rows={8} columns={6} />
        ) : (
          <div className="table-wrap" style={{ maxHeight: 680 }}>
            <table className="table">
              <thead>
                <tr>
                  <th className="sticky-col" style={{ minWidth: 260 }}>Permission</th>
                  {data.roles.map((role) => (
                    <th key={role} style={{ minWidth: 112, textAlign: 'center' }}>
                      {ROLE_SHORT_LABELS[role]}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {data.definitions.map((def) => (
                  <tr key={def.feature}>
                    <td className="sticky-col" style={{ paddingTop: 10, paddingBottom: 10 }}>
                      <div className="t-label">{def.label}</div>
                      <div className="t-help">{def.description}</div>
                    </td>
                    {data.roles.map((role) => {
                      const cell = cellMap.get(`${role}:${def.feature}`);
                      if (!cell) return <td key={role} />;
                      const key = `${role}:${def.feature}`;
                      const checked = cell.level !== 'off';
                      const scopeNote = def.scopeNote?.[role];
                      return (
                        <td key={role} style={{ textAlign: 'center' }}>
                          <div className="stack-4" style={{ alignItems: 'center' }}>
                            <div className="row-8" style={{ gap: 6, justifyContent: 'center', flexWrap: 'nowrap' }}>
                              <Switch
                                checked={checked}
                                disabled={cell.locked || busyKey === key}
                                disabledReason={cell.lockReason ?? undefined}
                                label={`${def.label} for ${ROLE_SHORT_LABELS[role]}`}
                                onChange={(next) => void toggle(cell, next)}
                              />
                              {cell.locked && (
                                <Tooltip text={cell.lockReason ?? 'Locked by firm rule'}>
                                  <Lock
                                    size={14}
                                    strokeWidth={1.75}
                                    style={{ color: 'var(--text-2)' }}
                                    aria-label={cell.lockReason ?? 'Locked'}
                                  />
                                </Tooltip>
                              )}
                            </div>
                            {scopeNote && <span className="t-help">{scopeNote}</span>}
                          </div>
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </SettingsLayout>
  );
}

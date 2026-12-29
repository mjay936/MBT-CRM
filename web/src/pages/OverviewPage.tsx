import {
  GRANTABLE_FEATURE_LABELS,
  ROLE_LABELS,
  formatDate,
  formatGrantLabel,
  type Appearance,
  type TableDensity,
} from '@muse/shared';
import { Check, Lock, ShieldCheck } from 'lucide-react';
import { Link } from 'react-router-dom';
import {
  AlertBanner,
  Avatar,
  Button,
  StatusBadge,
  SummaryMetric,
} from '@/components/ui/Primitives';
import { useToast } from '@/components/ui/Overlays';
import { useAuth } from '@/lib/auth';

export function OverviewPage() {
  const { session, updatePreferences } = useAuth();
  const toast = useToast();

  if (!session) return null;
  const { user, preferences, activeGrants, targetMenu, firm } = session;
  const isAdmin = user.role === 'administrator';

  const handleAppearance = async (appearance: Appearance) => {
    await updatePreferences({ appearance });
    toast.showSuccess(`Appearance saved: ${appearance}.`);
  };

  const handleDensity = async (tableDensity: TableDensity) => {
    await updatePreferences({ tableDensity });
    toast.showSuccess(`Table density saved: ${tableDensity}.`);
  };

  const totalTargetPages = targetMenu.reduce((sum, g) => sum + g.items.length, 0);

  return (
    <div className="stack-24">
      <div className="page-header" style={{ marginBottom: 0 }}>
        <div>
          <h2 className="t-page">Welcome, {user.name.split(' ')[0]}</h2>
          <p className="t-body t-muted">
            Phase 1 Foundation preview — signed in as <strong>{ROLE_LABELS[user.role]}</strong> at {firm.name}.
          </p>
        </div>
        <Link to="/components" className="btn btn-primary">
          Open Component Showcase
        </Link>
      </div>

      <div className="summary-grid">
        <SummaryMetric label="Your role" value={ROLE_LABELS[user.role]} note={user.managerName ? `Reports to ${user.managerName}` : 'Top of firm tree'} />
        <SummaryMetric label="Target menu pages" value={totalTargetPages} note="Filtered by your role & grants" />
        <SummaryMetric label="Extra access grants" value={activeGrants.length} note={activeGrants.length > 0 ? 'Widens access temporarily' : 'Standard role scope only'} />
        <SummaryMetric label="Sidebar & density" value={preferences.tableDensity} note={preferences.sidebarCollapsed ? 'Collapsed rail' : 'Expanded 224 px'} />
      </div>

      {activeGrants.length > 0 && (
        <section className="card stack-12">
          <div className="row-between">
            <h3 className="t-card">Active extra access</h3>
            <StatusBadge tone="amber" label={formatGrantLabel(activeGrants[0].endsOn)} />
          </div>
          <div className="stack-8">
            {activeGrants.map((g) => (
              <div key={g.id} className="row-between" style={{ paddingBottom: 8, borderBottom: '1px solid var(--divider)' }}>
                <div className="stack-4">
                  <span className="t-label">
                    {GRANTABLE_FEATURE_LABELS[g.feature]} ({g.level})
                  </span>
                  <span className="t-help">
                    {g.scopeLabel ?? g.scopeType} · {g.reason}
                  </span>
                </div>
                <span className="t-help">
                  {g.endsOn ? `Until ${formatDate(g.endsOn)}` : 'No end date'}
                </span>
              </div>
            ))}
          </div>
        </section>
      )}

      <div className="grid-2">
        <section className="card stack-16">
          <div className="row-12">
            <Avatar name={user.name} size={40} />
            <div>
              <h3 className="t-card">{user.name}</h3>
              <p className="t-help">{user.email}</p>
            </div>
          </div>

          <div className="stack-8">
            <span className="t-label">Appearance (saved for you)</span>
            <div className="row-8">
              {(['system', 'light', 'dark'] as const).map((mode) => (
                <Button
                  key={mode}
                  variant={preferences.appearance === mode ? 'primary' : 'outline'}
                  onClick={() => void handleAppearance(mode)}
                >
                  {mode === 'system' ? 'Match device' : mode === 'light' ? 'Light' : 'Dark'}
                </Button>
              ))}
            </div>
          </div>

          <div className="stack-8">
            <span className="t-label">Table row height (saved for you)</span>
            <div className="row-8">
              {(['comfortable', 'compact'] as const).map((d) => (
                <Button
                  key={d}
                  variant={preferences.tableDensity === d ? 'primary' : 'outline'}
                  onClick={() => void handleDensity(d)}
                >
                  {d === 'comfortable' ? 'Comfortable (44 px)' : 'Compact (36 px)'}
                </Button>
              ))}
            </div>
          </div>
        </section>

        <section className="card stack-12">
          <div className="row-8">
            <ShieldCheck size={20} strokeWidth={1.75} style={{ color: 'var(--brand)' }} aria-hidden="true" />
            <h3 className="t-card">Phase 1 Foundation controls</h3>
          </div>
          {isAdmin ? (
            <div className="stack-8">
              <p className="t-body t-muted">
                As Administrator, you can configure every Phase 1 setting and verify hard-rule locks.
              </p>
              <div className="row-8">
                <Link to="/firm/settings/firm" className="btn btn-outline">Firm profile</Link>
                <Link to="/firm/settings/roles" className="btn btn-outline">Roles and permissions</Link>
                <Link to="/firm/settings/access" className="btn btn-outline">Extra access</Link>
                <Link to="/firm/settings/audit" className="btn btn-outline">Audit log & jobs</Link>
              </div>
            </div>
          ) : (
            <div className="stack-12">
              <AlertBanner tone="blue">
                Settings, permissions, extra access grants, and the audit log are Administrator-only.
                Try opening <Link to="/firm/settings/roles">/firm/settings/roles</Link> directly to verify the server refusal screen.
              </AlertBanner>
              <p className="t-help">
                Notice the sidebar hides all Firm settings links for your role. Billing amounts are also stripped on the server for Team Leads and Associates.
              </p>
            </div>
          )}
        </section>
      </div>

      {/* Role-scoped menu preview matching Section 6.1–6.5 */}
      <section className="card stack-16">
        <div className="row-between">
          <div>
            <h3 className="t-card">Full menu preview for {ROLE_LABELS[user.role]}</h3>
            <p className="t-help">
              Generated by the server’s menu policy (Section 6.1–6.5). Later phases stay out of the live sidebar until they work (Section 18.2).
            </p>
          </div>
          <StatusBadge tone="gray" label="Preview only" showIcon={false} />
        </div>

        <div className="grid-3">
          {targetMenu.map((group) => (
            <div key={group.id} style={{ borderTop: '1px solid var(--divider)', paddingTop: 12 }} className="stack-8">
              <div className="t-label">{group.label}</div>
              <ul className="stack-4">
                {group.items.map((item) => (
                  <li key={item.id} className="row-between" style={{ gap: 8 }}>
                    <span className="row-8 t-body" style={{ flexWrap: 'nowrap' }}>
                      {item.availableInPhase1 ? (
                        <Check size={14} strokeWidth={2} style={{ color: 'var(--status-green-text)' }} aria-hidden="true" />
                      ) : (
                        <Lock size={13} strokeWidth={1.75} style={{ color: 'var(--text-2)' }} aria-hidden="true" />
                      )}
                      <span>{item.label}</span>
                    </span>
                    <span className="t-help">
                      {item.roleNote?.[user.role]
                        ? item.roleNote[user.role]
                        : item.availableInPhase1
                          ? 'Live'
                          : `Phase ${item.phase}`}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}

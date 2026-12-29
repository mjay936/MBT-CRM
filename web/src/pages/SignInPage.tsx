import { ROLE_LABELS, type Role } from '@muse/shared';
import { Search } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { AlertBanner, Avatar } from '@/components/ui/Primitives';
import { ApiClientError, apiFetch } from '@/lib/api';
import { useAuth } from '@/lib/auth';

interface DemoPerson {
  id: string;
  name: string;
  email: string;
  role: Role;
  managerId: string | null;
  managerName: string | null;
}

const ROLE_ORDER: readonly Role[] = ['administrator', 'finance', 'partner', 'lead', 'associate'];

export function SignInPage() {
  const { signInDemo } = useAuth();
  const navigate = useNavigate();

  const [people, setPeople] = useState<DemoPerson[] | null>(null);
  const [filter, setFilter] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    apiFetch<{ people: DemoPerson[] }>('/api/auth/demo-people')
      .then((res) => {
        if (!cancelled) setPeople(res.people);
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof ApiClientError ? err.message : 'Demo people could not load. Try again.');
          setPeople([]);
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const grouped = useMemo(() => {
    if (!people) return [];
    const q = filter.trim().toLowerCase();
    const filtered = q
      ? people.filter(
          (p) =>
            p.name.toLowerCase().includes(q) ||
            ROLE_LABELS[p.role].toLowerCase().includes(q) ||
            (p.managerName?.toLowerCase().includes(q) ?? false)
        )
      : people;
    return ROLE_ORDER.map((role) => ({
      role,
      members: filtered.filter((p) => p.role === role),
    })).filter((g) => g.members.length > 0);
  }, [people, filter]);

  const handlePick = async (staffId: string) => {
    setBusyId(staffId);
    setError(null);
    try {
      await signInDemo(staffId);
      navigate('/my-work', { replace: true });
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Could not sign in. Please try again.');
      setBusyId(null);
    }
  };

  return (
    <div className="signin-wrap">
      <div className="signin-card stack-16">
        <div className="row-12">
          <span className="brand-mark" style={{ width: 40, height: 40, fontSize: 15 }}>MM</span>
          <div>
            <h1 className="t-page">MUSE MBT CRM</h1>
            <p className="t-help">Demo with fictional data. Choose a person to sign in.</p>
          </div>
        </div>

        <AlertBanner tone="amber">
          Demo sign-in only (zero real client data). Real sign-in with MFA arrives in Phase 9 after your approval.
        </AlertBanner>

        {error && <AlertBanner tone="red">{error}</AlertBanner>}

        <div style={{ position: 'relative' }}>
          <Search
            size={16}
            strokeWidth={1.75}
            style={{ position: 'absolute', left: 12, top: '50%', transform: 'translateY(-50%)', color: 'var(--text-2)' }}
            aria-hidden="true"
          />
          <input
            type="text"
            className="input"
            style={{ paddingLeft: 36 }}
            placeholder="Filter by name, role, or manager…"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            aria-label="Filter demo people"
          />
        </div>

        {people === null ? (
          <p className="t-body t-muted">Loading team…</p>
        ) : grouped.length === 0 ? (
          <p className="t-body t-muted">No one matches “{filter}”.</p>
        ) : (
          <div className="stack-16" style={{ maxHeight: 420, overflowY: 'auto', paddingRight: 4 }}>
            {grouped.map(({ role, members }) => (
              <section key={role} className="stack-8">
                <h2 className="t-label t-muted">
                  {ROLE_LABELS[role]} ({members.length})
                </h2>
                <div className="signin-grid">
                  {members.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      className="person-btn"
                      disabled={busyId !== null}
                      onClick={() => void handlePick(p.id)}
                    >
                      <Avatar name={p.name} size={32} />
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div className="t-label truncate">{p.name}</div>
                        <div className="t-help truncate">
                          {busyId === p.id
                            ? 'Signing in…'
                            : p.managerName
                              ? `Reports to ${p.managerName}`
                              : 'Firm owner'}
                        </div>
                      </div>
                    </button>
                  ))}
                </div>
              </section>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

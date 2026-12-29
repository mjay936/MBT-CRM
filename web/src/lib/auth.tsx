import type { Appearance, SessionInfo, TableDensity } from '@muse/shared';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from 'react';
import { apiFetch } from './api';

interface AuthContextValue {
  session: SessionInfo | null;
  loading: boolean;
  error: string | null;
  signInDemo: (staffId: string) => Promise<SessionInfo>;
  signOut: () => Promise<void>;
  refresh: () => Promise<void>;
  updatePreferences: (patch: {
    sidebarCollapsed?: boolean;
    tableDensity?: TableDensity;
    appearance?: Appearance;
  }) => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

function applyAppearance(appearance: Appearance, brandColor?: string) {
  const prefersDark =
    typeof window !== 'undefined' &&
    window.matchMedia &&
    window.matchMedia('(prefers-color-scheme: dark)').matches;
  const useDark = appearance === 'dark' || (appearance === 'system' && prefersDark);
  document.documentElement.classList.toggle('dark', useDark);

  // Only override light brand token when Administrator sets a custom color
  if (brandColor && !useDark && /^#[0-9A-Fa-f]{6}$/.test(brandColor)) {
    document.documentElement.style.setProperty('--brand', brandColor);
  } else {
    document.documentElement.style.removeProperty('--brand');
  }
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<SessionInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadSession = useCallback(async () => {
    try {
      const data = await apiFetch<{ authenticated: boolean; session?: SessionInfo }>('/api/auth/session');
      if (data.authenticated && data.session) {
        setSession(data.session);
        setError(null);
        applyAppearance(data.session.preferences.appearance, data.session.firm.brandColor);
      } else {
        setSession(null);
        setError(null);
        applyAppearance('system');
      }
    } catch {
      setSession(null);
      setError('Could not reach the server. Please try again.');
      applyAppearance('system');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadSession();
  }, [loadSession]);

  // Listen to OS dark mode changes when preference is "system"
  useEffect(() => {
    if (!window.matchMedia) return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const handler = () => {
      if (!session || session.preferences.appearance === 'system') {
        applyAppearance('system', session?.firm.brandColor);
      }
    };
    mq.addEventListener('change', handler);
    return () => mq.removeEventListener('change', handler);
  }, [session]);

  const signInDemo = useCallback(async (staffId: string) => {
    const data = await apiFetch<SessionInfo>('/api/auth/demo-sign-in', {
      method: 'POST',
      body: JSON.stringify({ staffId }),
    });
    setSession(data);
    setError(null);
    applyAppearance(data.preferences.appearance, data.firm.brandColor);
    return data;
  }, []);

  const signOut = useCallback(async () => {
    try {
      await apiFetch('/api/auth/sign-out', { method: 'POST' });
    } finally {
      setSession(null);
      applyAppearance('system');
    }
  }, []);

  const updatePreferences = useCallback(
    async (patch: { sidebarCollapsed?: boolean; tableDensity?: TableDensity; appearance?: Appearance }) => {
      const updated = await apiFetch<{
        sidebarCollapsed: boolean;
        tableDensity: TableDensity;
        appearance: Appearance;
        version: number;
      }>('/api/preferences', {
        method: 'PATCH',
        body: JSON.stringify(patch),
      });

      setSession((prev) => {
        if (!prev) return prev;
        const next: SessionInfo = {
          ...prev,
          user: { ...prev.user, appearance: updated.appearance },
          preferences: {
            ...prev.preferences,
            sidebarCollapsed: updated.sidebarCollapsed,
            tableDensity: updated.tableDensity,
            appearance: updated.appearance,
            version: updated.version,
          },
        };
        applyAppearance(updated.appearance, next.firm.brandColor);
        return next;
      });
    },
    []
  );

  return (
    <AuthContext.Provider
      value={{
        session,
        loading,
        error,
        signInDemo,
        signOut,
        refresh: loadSession,
        updatePreferences,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}

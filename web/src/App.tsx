import { Loader2 } from 'lucide-react';
import type { ReactNode } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import { AppShell } from './components/AppShell';
import { useAuth } from './lib/auth';
import { ComponentShowcasePage } from './pages/ComponentShowcasePage';
import { ErrorBoundary, NoAccessPage, NotFoundPage } from './pages/ErrorPages';
import { OverviewPage } from './pages/OverviewPage';
import { SignInPage } from './pages/SignInPage';
import { AuditLogPage } from './pages/settings/AuditLogPage';
import { ExtraAccessPage } from './pages/settings/ExtraAccessPage';
import { FirmProfilePage } from './pages/settings/FirmProfilePage';
import { RolesPermissionsPage } from './pages/settings/RolesPermissionsPage';

function RequireAuth({ pageTitle, adminOnly = false, children }: { pageTitle: string; adminOnly?: boolean; children: ReactNode }) {
  const { session, loading } = useAuth();
  if (loading) {
    return (
      <div style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8, color: 'var(--text-2)' }}>
        <Loader2 size={18} strokeWidth={1.75} className="spin" aria-hidden="true" />
        Loading…
      </div>
    );
  }
  if (!session) return <Navigate to="/sign-in" replace />;
  if (adminOnly && session.user.role !== 'administrator') {
    return (
      <AppShell pageTitle="Access denied">
        <NoAccessPage />
      </AppShell>
    );
  }
  return <AppShell pageTitle={pageTitle}>{children}</AppShell>;
}

function HomeGate() {
  const { session, loading } = useAuth();
  if (loading) {
    return (
      <div style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8, color: 'var(--text-2)' }}>
        <Loader2 size={18} strokeWidth={1.75} className="spin" aria-hidden="true" />
        Loading…
      </div>
    );
  }
  if (!session) return <SignInPage />;
  return <Navigate to="/my-work" replace />;
}

export default function App() {
  return (
    <ErrorBoundary>
      <Routes>
        <Route path="/sign-in" element={<SignInPage />} />
        <Route path="/" element={<HomeGate />} />
        <Route
          path="/my-work"
          element={
            <RequireAuth pageTitle="Overview">
              <OverviewPage />
            </RequireAuth>
          }
        />
        <Route
          path="/components"
          element={
            <RequireAuth pageTitle="Component Showcase">
              <ComponentShowcasePage />
            </RequireAuth>
          }
        />
        <Route
          path="/firm/settings"
          element={<Navigate to="/firm/settings/firm" replace />}
        />
        <Route
          path="/firm/settings/firm"
          element={
            <RequireAuth pageTitle="Settings" adminOnly>
              <FirmProfilePage />
            </RequireAuth>
          }
        />
        <Route
          path="/firm/settings/roles"
          element={
            <RequireAuth pageTitle="Settings" adminOnly>
              <RolesPermissionsPage />
            </RequireAuth>
          }
        />
        <Route
          path="/firm/settings/access"
          element={
            <RequireAuth pageTitle="Settings" adminOnly>
              <ExtraAccessPage />
            </RequireAuth>
          }
        />
        <Route
          path="/firm/settings/audit"
          element={
            <RequireAuth pageTitle="Settings" adminOnly>
              <AuditLogPage />
            </RequireAuth>
          }
        />
        <Route
          path="/no-access"
          element={
            <RequireAuth pageTitle="Access denied">
              <NoAccessPage />
            </RequireAuth>
          }
        />
        <Route
          path="*"
          element={
            <RequireAuth pageTitle="Not found">
              <NotFoundPage />
            </RequireAuth>
          }
        />
      </Routes>
    </ErrorBoundary>
  );
}

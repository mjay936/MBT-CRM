import { Loader2 } from 'lucide-react';
import type { ReactNode } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import { AppShell } from './components/AppShell';
import { useAuth } from './lib/auth';
import { ComponentShowcasePage } from './pages/ComponentShowcasePage';
import { ErrorBoundary, NoAccessPage, NotFoundPage } from './pages/ErrorPages';
import { OverviewPage } from './pages/OverviewPage';
import { SignInPage } from './pages/SignInPage';
import { ClientPage } from './pages/clients/ClientPage';
import { ClientsPage } from './pages/clients/ClientsPage';
import { ContactLogPage } from './pages/clients/ContactLogPage';
import { GroupsPage } from './pages/clients/GroupsPage';
import { OnboardingPage } from './pages/clients/OnboardingPage';
import { FieldsTagsPage } from './pages/settings/FieldsTagsPage';
import { AuditLogPage } from './pages/settings/AuditLogPage';
import { ExtraAccessPage } from './pages/settings/ExtraAccessPage';
import { FirmProfilePage } from './pages/settings/FirmProfilePage';
import { RolesPermissionsPage } from './pages/settings/RolesPermissionsPage';
import { ApprovalsPage } from './pages/work/ApprovalsPage';
import { ProjectDetailPage } from './pages/work/ProjectDetailPage';
import { ProjectsPage } from './pages/work/ProjectsPage';
import { ReviewPage } from './pages/work/ReviewPage';
import { TemplateBuilderPage } from './pages/work/TemplateBuilderPage';
import { TemplatesPage } from './pages/work/TemplatesPage';
import { TodayPage } from './pages/work/TodayPage';
import { FilesPage } from './pages/documents/FilesPage';
import { RequestsPage } from './pages/documents/RequestsPage';
import { MessagesPage } from './pages/inbox/MessagesPage';
import { UnassignedPage } from './pages/inbox/UnassignedPage';
import { DeadlinesPage } from './pages/deadlines/DeadlinesPage';
import { PayrollPage } from './pages/payroll/PayrollPage';
import { PayrollDetailPage } from './pages/payroll/PayrollDetailPage';
import { CalendarPage } from './pages/calendar/CalendarPage';
import { ServicesPage } from './pages/billing/ServicesPage';
import { ProposalsPage } from './pages/billing/ProposalsPage';
import { ProposalDetailPage } from './pages/billing/ProposalDetailPage';
import { SignAgreementPage } from './pages/billing/SignAgreementPage';
import { ReadyToBillPage } from './pages/billing/ReadyToBillPage';
import { InvoicesPage } from './pages/billing/InvoicesPage';
import { InvoiceDetailPage } from './pages/billing/InvoiceDetailPage';
import { RecurringBillingPage } from './pages/billing/RecurringBillingPage';
import { PaymentsPage } from './pages/billing/PaymentsPage';
import { CreditsPage } from './pages/billing/CreditsPage';
import { WorkPerformancePage } from './pages/reports/WorkPerformancePage';
import { TeamWorkloadPage } from './pages/reports/TeamWorkloadPage';
import { WaitingOnClientsPage } from './pages/reports/WaitingOnClientsPage';
import { RevenuePage } from './pages/reports/RevenuePage';
import { ReceivablesPage } from './pages/reports/ReceivablesPage';
import { ProfitabilityPage } from './pages/reports/ProfitabilityPage';
import { TeamPage } from './pages/firm/TeamPage';
import { DeletedItemsPage } from './pages/firm/DeletedItemsPage';
import { ConnectionsSettingsPage, NotificationsSettingsPage } from './pages/settings/MoreSettingsPage';
import { TaxRulesPage } from './pages/settings/TaxRulesPage';
import { SalesTaxPage } from './pages/sales-tax/SalesTaxPage';
import { TaxPlanningPage } from './pages/tax-planning/TaxPlanningPage';

function RequireAuth({
  pageTitle,
  adminOnly = false,
  allowedRoles,
  children,
}: {
  pageTitle: string;
  adminOnly?: boolean;
  allowedRoles?: readonly string[];
  children: ReactNode;
}) {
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
  if (allowedRoles && !allowedRoles.includes(session.user.role)) {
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
  return <Navigate to="/today" replace />;
}

export default function App() {
  return (
    <ErrorBoundary>
      <Routes>
        <Route path="/sign-in" element={<SignInPage />} />
        <Route path="/sign/:token" element={<SignAgreementPage />} />
        <Route path="/" element={<HomeGate />} />
        <Route
          path="/today"
          element={
            <RequireAuth pageTitle="Today">
              <TodayPage />
            </RequireAuth>
          }
        />
        <Route
          path="/approvals"
          element={
            <RequireAuth pageTitle="Approvals" allowedRoles={['administrator', 'partner', 'lead', 'finance']}>
              <ApprovalsPage />
            </RequireAuth>
          }
        />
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
          path="/clients"
          element={
            <RequireAuth pageTitle="All Clients">
              <ClientsPage />
            </RequireAuth>
          }
        />
        <Route
          path="/clients/new"
          element={
            <RequireAuth pageTitle="New client" allowedRoles={['administrator', 'partner', 'lead']}>
              <OnboardingPage />
            </RequireAuth>
          }
        />
        <Route
          path="/clients/:id"
          element={
            <RequireAuth pageTitle="Client">
              <ClientPage />
            </RequireAuth>
          }
        />
        <Route
          path="/groups"
          element={
            <RequireAuth pageTitle="Groups" allowedRoles={['administrator', 'partner', 'lead', 'associate']}>
              <GroupsPage />
            </RequireAuth>
          }
        />
        <Route
          path="/files"
          element={
            <RequireAuth pageTitle="Files">
              <FilesPage />
            </RequireAuth>
          }
        />
        <Route
          path="/projects"
          element={
            <RequireAuth pageTitle="Projects">
              <ProjectsPage />
            </RequireAuth>
          }
        />
        <Route
          path="/requests"
          element={
            <RequireAuth pageTitle="Document Requests" allowedRoles={['administrator', 'partner', 'lead', 'associate']}>
              <RequestsPage />
            </RequireAuth>
          }
        />
        <Route
          path="/projects/:id"
          element={
            <RequireAuth pageTitle="Project">
              <ProjectDetailPage />
            </RequireAuth>
          }
        />
        <Route
          path="/deadlines"
          element={
            <RequireAuth pageTitle="Deadlines">
              <DeadlinesPage />
            </RequireAuth>
          }
        />
        <Route
          path="/payroll"
          element={
            <RequireAuth pageTitle="Payroll">
              <PayrollPage />
            </RequireAuth>
          }
        />
        <Route
          path="/payroll/:id"
          element={
            <RequireAuth pageTitle="Payroll run">
              <PayrollDetailPage />
            </RequireAuth>
          }
        />
        <Route
          path="/calendar"
          element={
            <RequireAuth pageTitle="Calendar">
              <CalendarPage />
            </RequireAuth>
          }
        />
        <Route
          path="/billing/invoices"
          element={
            <RequireAuth pageTitle="Invoices" allowedRoles={['administrator', 'partner', 'finance']}>
              <InvoicesPage />
            </RequireAuth>
          }
        />
        <Route
          path="/billing/invoices/:id"
          element={
            <RequireAuth pageTitle="Invoice" allowedRoles={['administrator', 'partner', 'finance']}>
              <InvoiceDetailPage />
            </RequireAuth>
          }
        />
        <Route
          path="/billing/ready"
          element={
            <RequireAuth pageTitle="Ready to Bill" allowedRoles={['administrator', 'partner', 'finance']}>
              <ReadyToBillPage />
            </RequireAuth>
          }
        />
        <Route
          path="/billing/recurring"
          element={
            <RequireAuth pageTitle="Recurring Billing" allowedRoles={['administrator', 'partner', 'finance']}>
              <RecurringBillingPage />
            </RequireAuth>
          }
        />
        <Route
          path="/billing/proposals"
          element={
            <RequireAuth pageTitle="Proposals" allowedRoles={['administrator', 'partner', 'finance', 'lead']}>
              <ProposalsPage />
            </RequireAuth>
          }
        />
        <Route
          path="/billing/proposals/:id"
          element={
            <RequireAuth pageTitle="Proposal" allowedRoles={['administrator', 'partner', 'finance', 'lead']}>
              <ProposalDetailPage />
            </RequireAuth>
          }
        />
        <Route
          path="/billing/payments"
          element={
            <RequireAuth pageTitle="Payments" allowedRoles={['administrator', 'partner', 'finance']}>
              <PaymentsPage />
            </RequireAuth>
          }
        />
        <Route
          path="/billing/credits"
          element={
            <RequireAuth pageTitle="Credits" allowedRoles={['administrator', 'partner', 'finance']}>
              <CreditsPage />
            </RequireAuth>
          }
        />
        <Route
          path="/billing/services"
          element={
            <RequireAuth pageTitle="Services and Prices" allowedRoles={['administrator', 'partner', 'finance']}>
              <ServicesPage />
            </RequireAuth>
          }
        />
        <Route
          path="/review"
          element={
            <RequireAuth pageTitle="Review" allowedRoles={['administrator', 'partner', 'lead', 'associate']}>
              <ReviewPage />
            </RequireAuth>
          }
        />
        <Route
          path="/templates"
          element={
            <RequireAuth pageTitle="Templates">
              <TemplatesPage />
            </RequireAuth>
          }
        />
        <Route
          path="/templates/:id"
          element={
            <RequireAuth pageTitle="Template">
              <TemplateBuilderPage />
            </RequireAuth>
          }
        />
        <Route
          path="/inbox"
          element={
            <RequireAuth pageTitle="Messages">
              <MessagesPage />
            </RequireAuth>
          }
        />
        <Route
          path="/inbox/unassigned"
          element={
            <RequireAuth pageTitle="Unassigned">
              <UnassignedPage />
            </RequireAuth>
          }
        />
        <Route
          path="/inbox/contact-log"
          element={
            <RequireAuth pageTitle="Contact Log">
              <ContactLogPage />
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
          path="/firm/settings/fields"
          element={
            <RequireAuth pageTitle="Settings" adminOnly>
              <FieldsTagsPage />
            </RequireAuth>
          }
        />
        <Route
          path="/reports/work"
          element={
            <RequireAuth pageTitle="Work Performance">
              <WorkPerformancePage />
            </RequireAuth>
          }
        />
        <Route
          path="/reports/workload"
          element={
            <RequireAuth pageTitle="Team Workload" allowedRoles={['administrator', 'partner', 'lead', 'finance']}>
              <TeamWorkloadPage />
            </RequireAuth>
          }
        />
        <Route
          path="/reports/waiting"
          element={
            <RequireAuth pageTitle="Waiting on Clients" allowedRoles={['administrator', 'partner', 'lead', 'associate']}>
              <WaitingOnClientsPage />
            </RequireAuth>
          }
        />
        <Route
          path="/reports/revenue"
          element={
            <RequireAuth pageTitle="Revenue" allowedRoles={['administrator', 'partner', 'finance']}>
              <RevenuePage />
            </RequireAuth>
          }
        />
        <Route
          path="/reports/receivables"
          element={
            <RequireAuth pageTitle="Accounts Receivable" allowedRoles={['administrator', 'partner', 'finance']}>
              <ReceivablesPage />
            </RequireAuth>
          }
        />
        <Route
          path="/reports/profitability"
          element={
            <RequireAuth pageTitle="Profitability" allowedRoles={['administrator', 'partner', 'finance']}>
              <ProfitabilityPage />
            </RequireAuth>
          }
        />
        <Route
          path="/firm/team"
          element={
            <RequireAuth pageTitle="Team">
              <TeamPage />
            </RequireAuth>
          }
        />
        <Route
          path="/firm/deleted"
          element={
            <RequireAuth pageTitle="Deleted Items" adminOnly>
              <DeletedItemsPage />
            </RequireAuth>
          }
        />
        <Route
          path="/firm/settings/notifications"
          element={
            <RequireAuth pageTitle="My notifications">
              <NotificationsSettingsPage />
            </RequireAuth>
          }
        />
        <Route
          path="/firm/settings/connections"
          element={
            <RequireAuth pageTitle="Settings" adminOnly>
              <ConnectionsSettingsPage />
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
          path="/firm/settings/tax-rules"
          element={
            <RequireAuth pageTitle="Tax Rules & Brackets" allowedRoles={['administrator', 'partner']}>
              <TaxRulesPage />
            </RequireAuth>
          }
        />
        <Route
          path="/sales-tax"
          element={
            <RequireAuth pageTitle="Sales Tax">
              <SalesTaxPage />
            </RequireAuth>
          }
        />
        <Route
          path="/tax-planning"
          element={
            <RequireAuth pageTitle="Tax Planning">
              <TaxPlanningPage />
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

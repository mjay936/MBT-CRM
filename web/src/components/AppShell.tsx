import { ROLE_LABELS, formatBadgeCount, formatDateTime, formatGrantLabel, type MenuGroupDef, type NotificationItem } from '@muse/shared';
import {
  BarChart3,
  Bell,
  Briefcase,
  Building2,
  Calendar,
  ChevronDown,
  ChevronRight,
  HelpCircle,
  Home,
  Inbox,
  LogOut,
  Menu,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Receipt,
  Rows3,
  Search,
  Sun,
  UserRound,
  Users,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Link, NavLink, useLocation, useNavigate } from 'react-router-dom';
import { apiFetch } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { Modal } from './ui/Overlays';
import { Avatar, Button, StatusBadge, Tooltip } from './ui/Primitives';

const GROUP_ICONS: Record<string, ReactNode> = {
  home: <Home size={20} strokeWidth={1.75} aria-hidden="true" />,
  briefcase: <Briefcase size={20} strokeWidth={1.75} aria-hidden="true" />,
  building: <Building2 size={20} strokeWidth={1.75} aria-hidden="true" />,
  users: <Users size={20} strokeWidth={1.75} aria-hidden="true" />,
  inbox: <Inbox size={20} strokeWidth={1.75} aria-hidden="true" />,
  calendar: <Calendar size={20} strokeWidth={1.75} aria-hidden="true" />,
  receipt: <Receipt size={20} strokeWidth={1.75} aria-hidden="true" />,
  'bar-chart': <BarChart3 size={20} strokeWidth={1.75} aria-hidden="true" />,
};

interface SearchClientHit {
  id: string;
  publicId: string;
  displayName: string;
  type: string;
  status: string;
}

interface BadgeCounts {
  today: number;
  approvals: number;
  messages: number;
  unassigned: number;
  notifications: number;
}

interface SearchDocHit {
  id: string;
  displayName: string;
  folderLabel: string;
  clientName: string;
}

interface SearchProjHit {
  id: string;
  name: string;
  clientName: string;
}

interface SearchInvHit {
  id: string;
  invoiceNumber: string;
  clientName: string;
  status: string;
}

export function AppShell({ pageTitle, children }: { pageTitle: string; children: ReactNode }) {
  const { session, signOut, updatePreferences } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();

  const [mobileOpen, setMobileOpen] = useState(false);
  const [newMenuOpen, setNewMenuOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [clientHits, setClientHits] = useState<SearchClientHit[]>([]);
  const [docHits, setDocHits] = useState<SearchDocHit[]>([]);
  const [projHits, setProjHits] = useState<SearchProjHit[]>([]);
  const [invHits, setInvHits] = useState<SearchInvHit[]>([]);
  const [bellOpen, setBellOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [badges, setBadges] = useState<BadgeCounts>({ today: 0, approvals: 0, messages: 0, unassigned: 0, notifications: 0 });
  const [notifications, setNotifications] = useState<NotificationItem[] | null>(null);
  const [notifFilter, setNotifFilter] = useState<'all' | 'unread'>('all');

  const menu: MenuGroupDef[] = session?.phase1Menu ?? [];
  const collapsed = session?.preferences.sidebarCollapsed ?? false;

  // Rule 6.2: Only one heading open at a time
  const activeGroupId =
    menu.find((g) => g.items.some((i) => location.pathname === i.path || location.pathname.startsWith(i.path + '/')))?.id ??
    menu[0]?.id ??
    'foundation';
  const [openGroupId, setOpenGroupId] = useState<string>(activeGroupId);

  const loadBadges = useCallback(() => {
    if (!session) return;
    void apiFetch<BadgeCounts>('/api/badges')
      .then((res) => setBadges(res))
      .catch(() => {});
  }, [session]);

  const loadNotifications = useCallback(() => {
    if (!session) return;
    void apiFetch<{ items: NotificationItem[] }>('/api/notifications')
      .then((res) => setNotifications(res.items))
      .catch(() => setNotifications([]));
  }, [session]);

  useEffect(() => {
    setOpenGroupId(activeGroupId);
    setMobileOpen(false);
    loadBadges();
  }, [location.pathname, activeGroupId, loadBadges]);

  // Global search shortcut Ctrl/Cmd + K (Section 5.2) & Escape to close popovers (Rule 4.7)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setBellOpen(false);
        setHelpOpen(false);
        setNewMenuOpen(false);
        setSearchOpen((prev) => !prev);
      } else if (e.key === 'Escape') {
        setBellOpen(false);
        setHelpOpen(false);
        setNewMenuOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Live scoped global search (Ctrl/Cmd + K, never SSN/EIN)
  useEffect(() => {
    if (!searchOpen || searchQuery.trim().length < 2) {
      setClientHits([]);
      setDocHits([]);
      setProjHits([]);
      setInvHits([]);
      return;
    }
    const timer = window.setTimeout(() => {
      void apiFetch<{
        clients: SearchClientHit[];
        documents?: SearchDocHit[];
        projects?: SearchProjHit[];
        invoices?: SearchInvHit[];
      }>(`/api/search?q=${encodeURIComponent(searchQuery.trim())}`)
        .then((res) => {
          setClientHits(res.clients ?? []);
          setDocHits(res.documents ?? []);
          setProjHits(res.projects ?? []);
          setInvHits(res.invoices ?? []);
        })
        .catch(() => {
          setClientHits([]);
          setDocHits([]);
          setProjHits([]);
          setInvHits([]);
        });
    }, 180);
    return () => window.clearTimeout(timer);
  }, [searchOpen, searchQuery]);

  if (!session) return null;

  const { user, firm, activeGrants, preferences } = session;
  const isAdmin = user.role === 'administrator';
  const isBilling = ['administrator', 'partner', 'finance'].includes(user.role);
  const canCreateClient = ['administrator', 'partner', 'lead'].includes(user.role);
  const canCreateProject = ['administrator', 'partner', 'lead', 'finance'].includes(user.role);
  const isDark = document.documentElement.classList.contains('dark');

  const toggleSidebar = () => {
    void updatePreferences({ sidebarCollapsed: !collapsed });
  };

  const toggleTheme = () => {
    void updatePreferences({ appearance: isDark ? 'light' : 'dark' });
  };

  const toggleDensity = () => {
    void updatePreferences({
      tableDensity: preferences.tableDensity === 'compact' ? 'comfortable' : 'compact',
    });
  };

  const handleSwitchPerson = async () => {
    await signOut();
    navigate('/sign-in');
  };

  const handleNotificationClick = async (n: NotificationItem) => {
    if (!n.readAt) {
      void apiFetch(`/api/notifications/${n.id}/read`, { method: 'POST' })
        .then(() => {
          loadBadges();
          loadNotifications();
        })
        .catch(() => {});
    }
    setBellOpen(false);
    if (n.recordType === 'project') {
      navigate(`/projects/${n.recordId}`);
    } else if (n.recordType === 'approval') {
      navigate('/approvals');
    } else if (n.recordType === 'client') {
      navigate(`/clients/${n.recordId}`);
    } else {
      navigate('/today');
    }
  };

  const handleMarkAllRead = async () => {
    try {
      await apiFetch('/api/notifications/read-all', { method: 'POST' });
      loadBadges();
      loadNotifications();
    } catch {
      // ignore
    }
  };

  const newItems = [
    ...(canCreateProject
      ? [{ label: 'Project', onSelect: () => navigate('/projects'), enabled: true }]
      : []),
    ...(canCreateClient
      ? [{ label: 'Client', onSelect: () => navigate('/clients/new'), enabled: true }]
      : []),
    ...(user.role !== 'finance'
      ? [{ label: 'Document request', onSelect: () => navigate('/requests'), enabled: true }]
      : []),
    { label: 'Appointment', onSelect: () => navigate('/calendar'), enabled: true },
    { label: 'Contact log', onSelect: () => navigate('/inbox/contact-log'), enabled: true },
    ...(isBilling
      ? [
          { label: 'Proposal', onSelect: () => navigate('/billing/proposals'), enabled: true },
          { label: 'Invoice', onSelect: () => navigate('/billing/invoices'), enabled: true },
          { label: 'Payment', onSelect: () => navigate('/billing/payments'), enabled: true },
        ]
      : []),
    ...(isAdmin
      ? [{ label: 'Extra access grant', onSelect: () => navigate('/firm/settings/access'), enabled: true }]
      : []),
  ];

  // Global search results scoped to active working pages
  const searchablePages = menu.flatMap((g) =>
    g.items.map((i) => ({ ...i, group: g.label }))
  );
  const matchingPages = searchQuery.trim().length >= 2
    ? searchablePages.filter(
        (p) =>
          p.label.toLowerCase().includes(searchQuery.trim().toLowerCase()) ||
          p.group.toLowerCase().includes(searchQuery.trim().toLowerCase())
      ).slice(0, 5)
    : searchablePages.slice(0, 5);

  const getBadgeValue = (badgeKey?: string): number => {
    if (badgeKey === 'today') return badges.today;
    if (badgeKey === 'approvals') return badges.approvals;
    if (badgeKey === 'messages') return badges.messages;
    if (badgeKey === 'unassigned') return badges.unassigned;
    return 0;
  };

  return (
    <div>
      {/* Demo Banner (Section 13.6) */}
      <div className="demo-bar" role="region" aria-label="Demo environment notice">
        <div className="demo-bar-left">
          <span className="truncate">
            <strong>Demo with fictional data</strong> — Phase 12 Tax Planning &amp; Client Tax Payments (nothing is sent externally)
          </span>
        </div>
        <button
          type="button"
          className="demo-bar-switch"
          onClick={() => void handleSwitchPerson()}
        >
          <UserRound size={14} strokeWidth={1.75} aria-hidden="true" />
          Switch person
        </button>
      </div>

      <div className="app-layout">
        {/* Mobile backdrop */}
        <div
          className={`sidebar-backdrop${mobileOpen ? ' mobile-open' : ''}`}
          onClick={() => setMobileOpen(false)}
          aria-hidden="true"
        />

        {/* Left Sidebar: 224px / 64px collapsed (Section 4.1) */}
        <aside
          className={`sidebar${collapsed ? ' collapsed' : ''}${mobileOpen ? ' mobile-open' : ''}`}
          aria-label="Primary navigation"
        >
          <div className="sidebar-top">
            <div className="brand-row">
              <Link to="/today" className="brand-link" title={firm.name}>
                <span className="brand-mark">{firm.logoText}</span>
                {!collapsed && <span className="truncate">MUSE MBT CRM</span>}
              </Link>
              {!collapsed && (
                <button
                  type="button"
                  className="icon-btn"
                  aria-label="Close navigation"
                  style={{ display: mobileOpen ? 'inline-flex' : 'none' }}
                  onClick={() => setMobileOpen(false)}
                >
                  <X size={18} strokeWidth={1.75} />
                </button>
              )}
            </div>

            {/* Single + New button at top of sidebar (Section 4.1 & 5.1) */}
            <div className="menu-wrap" style={{ width: '100%' }}>
              {collapsed ? (
                <Tooltip text="+ New">
                  <Button
                    variant="primary"
                    fullWidth
                    aria-label="Create new"
                    onClick={() => setNewMenuOpen((o) => !o)}
                    style={{ padding: 0 }}
                  >
                    <Plus size={18} strokeWidth={1.75} />
                  </Button>
                </Tooltip>
              ) : (
                <Button
                  variant="primary"
                  fullWidth
                  onClick={() => setNewMenuOpen((o) => !o)}
                  aria-expanded={newMenuOpen}
                  aria-haspopup="menu"
                >
                  <Plus size={16} strokeWidth={1.75} aria-hidden="true" />
                  New
                </Button>
              )}
              {newMenuOpen && (
                <div className="popover-menu left" role="menu">
                  {newItems.map((item) => (
                    <button
                      key={item.label}
                      type="button"
                      role="menuitem"
                      className="menu-item"
                      disabled={!item.enabled}
                      onClick={() => {
                        setNewMenuOpen(false);
                        item.onSelect();
                      }}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>

          <nav className="sidebar-nav">
            {menu.map((group) => {
              const isOpen = openGroupId === group.id;
              if (collapsed) {
                const firstPath = group.items[0]?.path ?? '/today';
                return (
                  <Tooltip key={group.id} text={group.label} placement="right">
                    <NavLink
                      to={firstPath}
                      className={({ isActive }) =>
                        `nav-collapsed-icon${isActive || activeGroupId === group.id ? ' active' : ''}`
                      }
                      aria-label={group.label}
                    >
                      {GROUP_ICONS[group.icon] ?? <Home size={20} strokeWidth={1.75} />}
                    </NavLink>
                  </Tooltip>
                );
              }
              return (
                <div key={group.id} className="nav-group">
                  <button
                    type="button"
                    className="nav-heading"
                    aria-expanded={isOpen}
                    onClick={() => {
                      setOpenGroupId(isOpen ? '' : group.id);
                      if (!isOpen && group.items[0]) {
                        navigate(group.items[0].path);
                      }
                    }}
                  >
                    <span className="nav-heading-inner">
                      {GROUP_ICONS[group.icon] ?? <Home size={20} strokeWidth={1.75} />}
                      <span className="truncate">{group.label}</span>
                    </span>
                    {isOpen ? (
                      <ChevronDown size={16} strokeWidth={1.75} aria-hidden="true" />
                    ) : (
                      <ChevronRight size={16} strokeWidth={1.75} aria-hidden="true" />
                    )}
                  </button>
                  {isOpen && (
                    <div className="nav-items">
                      {group.items.map((item) => {
                        const cnt = getBadgeValue(item.badgeKey);
                        return (
                          <NavLink
                            key={item.id}
                            to={item.path}
                            className={({ isActive }) => `nav-link${isActive ? ' active' : ''}`}
                            style={{ justifyContent: 'space-between' }}
                          >
                            <span className="truncate">{item.label}</span>
                            {cnt > 0 && (
                              <span
                                className="tabular"
                                style={{
                                  minWidth: 20,
                                  height: 18,
                                  padding: '0 6px',
                                  borderRadius: 999,
                                  fontSize: 12,
                                  fontWeight: 500,
                                  lineHeight: '18px',
                                  textAlign: 'center',
                                  background: 'var(--status-gray-bg)',
                                  color: 'var(--status-gray-text)',
                                  flexShrink: 0,
                                }}
                                aria-label={`${cnt} items`}
                              >
                                {formatBadgeCount(cnt)}
                              </span>
                            )}
                          </NavLink>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}
          </nav>

          {/* Bottom of sidebar: Firm, then user name & role, plus collapse button */}
          <div className="sidebar-footer">
            {!collapsed && (
              <div className="t-help truncate" title={firm.name}>
                {firm.name}
              </div>
            )}
            <div className="sidebar-user">
              <Avatar name={user.name} size={32} />
              {!collapsed && (
                <div className="sidebar-user-meta">
                  <div className="t-label truncate" title={user.name}>{user.name}</div>
                  <div className="t-help truncate">{ROLE_LABELS[user.role]}</div>
                </div>
              )}
            </div>
            <div className="row-between" style={{ flexWrap: 'nowrap' }}>
              <Tooltip text={collapsed ? 'Expand sidebar' : 'Collapse sidebar'} placement="right">
                <button
                  type="button"
                  className="icon-btn"
                  aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
                  onClick={toggleSidebar}
                >
                  {collapsed ? (
                    <PanelLeftOpen size={18} strokeWidth={1.75} />
                  ) : (
                    <PanelLeftClose size={18} strokeWidth={1.75} />
                  )}
                </button>
              </Tooltip>
              {!collapsed && (
                <Button variant="quiet" onClick={() => void handleSwitchPerson()}>
                  <LogOut size={16} strokeWidth={1.75} aria-hidden="true" />
                  Sign out
                </Button>
              )}
            </div>
          </div>
        </aside>

        {/* Main Column */}
        <div className="main-col">
          {/* Top Bar 56px (Section 4.1) */}
          <header className="topbar">
            <div className="topbar-left">
              <button
                type="button"
                className="icon-btn mobile-menu-btn"
                aria-label="Open menu"
                onClick={() => setMobileOpen(true)}
              >
                <Menu size={20} strokeWidth={1.75} />
              </button>
              <h1 className="t-section truncate">{pageTitle}</h1>
              {activeGrants.length > 0 && (
                <span className="topbar-grant-badge">
                  <StatusBadge
                    tone="amber"
                    label={formatGrantLabel(activeGrants[0].endsOn)}
                  />
                </span>
              )}
            </div>

            <div className="topbar-right">
              <button
                type="button"
                className="search-trigger"
                aria-label="Open global search"
                onClick={() => {
                  setSearchQuery('');
                  setSearchOpen(true);
                }}
              >
                <span className="row-8" style={{ flexWrap: 'nowrap' }}>
                  <Search size={16} strokeWidth={1.75} aria-hidden="true" />
                  <span className="search-trigger-text">Search…</span>
                </span>
                <span className="kbd">⌘K</span>
              </button>

              <Tooltip text={`Table density: ${preferences.tableDensity === 'compact' ? 'Compact (36px)' : 'Comfortable (44px)'}`}>
                <button
                  type="button"
                  className="icon-btn"
                  aria-label={`Switch table density to ${preferences.tableDensity === 'compact' ? 'comfortable' : 'compact'}`}
                  onClick={toggleDensity}
                >
                  <Rows3 size={18} strokeWidth={1.75} />
                </button>
              </Tooltip>

              <Tooltip text={`Switch to ${isDark ? 'light' : 'dark'} mode`}>
                <button
                  type="button"
                  className="icon-btn"
                  aria-label={`Switch to ${isDark ? 'light' : 'dark'} mode`}
                  onClick={toggleTheme}
                >
                  {isDark ? <Sun size={18} strokeWidth={1.75} /> : <Moon size={18} strokeWidth={1.75} />}
                </button>
              </Tooltip>

              <div className="menu-wrap">
                <button
                  type="button"
                  className="icon-btn"
                  aria-label="Notifications"
                  style={{ position: 'relative' }}
                  onClick={() => {
                    const next = !bellOpen;
                    setBellOpen(next);
                    setHelpOpen(false);
                    if (next) loadNotifications();
                  }}
                >
                  <Bell size={18} strokeWidth={1.75} />
                  {badges.notifications > 0 && (
                    <span
                      className="tabular"
                      style={{
                        position: 'absolute',
                        top: 2,
                        right: 2,
                        minWidth: 16,
                        height: 16,
                        padding: '0 4px',
                        borderRadius: 999,
                        background: 'var(--brand)',
                        color: 'var(--brand-text)',
                        fontSize: 12,
                        fontWeight: 600,
                        lineHeight: '16px',
                        textAlign: 'center',
                        transform: 'scale(0.85)',
                        transformOrigin: 'top right',
                      }}
                      aria-label={`${badges.notifications} unread`}
                    >
                      {formatBadgeCount(badges.notifications)}
                    </span>
                  )}
                </button>
                {bellOpen && (
                  <div className="popover-menu" style={{ width: 380, maxWidth: 'calc(100vw - 24px)', padding: 12 }}>
                    <div className="row-between" style={{ marginBottom: 8 }}>
                      <div className="row-8">
                        <p className="t-label">Notifications</p>
                        <button
                          type="button"
                          className="sort-btn t-help"
                          style={{ fontWeight: notifFilter === 'all' ? 600 : 400, color: notifFilter === 'all' ? 'var(--brand)' : 'var(--text-2)' }}
                          onClick={() => setNotifFilter('all')}
                        >
                          All
                        </button>
                        <button
                          type="button"
                          className="sort-btn t-help"
                          style={{ fontWeight: notifFilter === 'unread' ? 600 : 400, color: notifFilter === 'unread' ? 'var(--brand)' : 'var(--text-2)' }}
                          onClick={() => setNotifFilter('unread')}
                        >
                          Unread
                        </button>
                      </div>
                      {badges.notifications > 0 && (
                        <button
                          type="button"
                          className="sort-btn t-help"
                          style={{ color: 'var(--brand)' }}
                          onClick={() => void handleMarkAllRead()}
                        >
                          Mark all read
                        </button>
                      )}
                    </div>
                    {notifications === null ? (
                      <p className="t-help">Loading…</p>
                    ) : (notifFilter === 'unread' ? notifications.filter((n) => !n.readAt) : notifications).length === 0 ? (
                      <p className="t-help">{notifFilter === 'unread' ? 'No unread notifications.' : 'No notifications right now.'}</p>
                    ) : (
                      <div className="stack-4" style={{ maxHeight: 340, overflowY: 'auto' }}>
                        {(notifFilter === 'unread' ? notifications.filter((n) => !n.readAt) : notifications).map((n) => (
                          <button
                            key={n.id}
                            type="button"
                            className="menu-item"
                            style={{
                              height: 'auto',
                              minHeight: 44,
                              padding: '8px 10px',
                              alignItems: 'flex-start',
                              flexDirection: 'column',
                              gap: 2,
                              background: n.readAt ? 'transparent' : 'var(--brand-soft)',
                            }}
                            onClick={() => void handleNotificationClick(n)}
                          >
                            <span className="t-body" style={{ textAlign: 'left', whiteSpace: 'normal', fontWeight: n.readAt ? 400 : 500 }}>
                              {n.text}
                            </span>
                            <span className="t-help tabular">{formatDateTime(n.createdAt)}</span>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>

              <div className="menu-wrap">
                <button
                  type="button"
                  className="icon-btn"
                  aria-label="Help"
                  onClick={() => {
                    setHelpOpen((v) => !v);
                    setBellOpen(false);
                  }}
                >
                  <HelpCircle size={18} strokeWidth={1.75} />
                </button>
                {helpOpen && (
                  <div className="popover-menu" style={{ width: 300, padding: 12 }}>
                    <p className="t-label" style={{ marginBottom: 8 }}>Keyboard shortcuts</p>
                    <div className="stack-4 t-help">
                      <div className="row-between"><span>Global search</span><span className="kbd">Ctrl/Cmd + K</span></div>
                      <div className="row-between"><span>Close drawer / dialog</span><span className="kbd">Esc</span></div>
                      <div className="row-between"><span>Table density</span><span>{preferences.tableDensity}</span></div>
                    </div>
                  </div>
                )}
              </div>
            </div>
          </header>

          <main className="page-body" id="main-content">
            {children}
          </main>
        </div>
      </div>

      {/* Global Search Dialog (Ctrl/Cmd + K, Section 5.2) */}
      <Modal
        open={searchOpen}
        title="Search"
        width={560}
        onClose={() => setSearchOpen(false)}
      >
        <div className="stack-16">
          <input
            autoFocus
            type="text"
            className="input"
            placeholder="Search clients, projects, pages, or quick actions…"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                if (clientHits[0]) {
                  setSearchOpen(false);
                  navigate(`/clients/${clientHits[0].id}`);
                } else if (projHits[0]) {
                  setSearchOpen(false);
                  navigate(`/projects/${projHits[0].id}`);
                } else if (matchingPages[0]) {
                  setSearchOpen(false);
                  navigate(matchingPages[0].path);
                }
              }
            }}
            aria-label="Global search query"
          />
          {clientHits.length > 0 && (
            <div className="stack-4">
              <span className="t-help">Clients</span>
              {clientHits.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  className="menu-item"
                  onClick={() => {
                    setSearchOpen(false);
                    navigate(`/clients/${c.id}`);
                  }}
                >
                  <span style={{ flex: 1 }}>{c.displayName}</span>
                  <span className="t-help tabular">{c.publicId}</span>
                </button>
              ))}
            </div>
          )}
          {projHits.length > 0 && (
            <div className="stack-4">
              <span className="t-help">Projects</span>
              {projHits.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  className="menu-item"
                  onClick={() => {
                    setSearchOpen(false);
                    navigate(`/projects/${p.id}`);
                  }}
                >
                  <span style={{ flex: 1 }}>{p.name}</span>
                  <span className="t-help">{p.clientName}</span>
                </button>
              ))}
            </div>
          )}
          {docHits.length > 0 && (
            <div className="stack-4">
              <span className="t-help">Documents</span>
              {docHits.map((d) => (
                <button
                  key={d.id}
                  type="button"
                  className="menu-item"
                  onClick={() => {
                    setSearchOpen(false);
                    navigate('/files');
                  }}
                >
                  <span style={{ flex: 1 }}>{d.displayName}</span>
                  <span className="t-help">{d.folderLabel}</span>
                </button>
              ))}
            </div>
          )}
          {invHits.length > 0 && (
            <div className="stack-4">
              <span className="t-help">Invoices</span>
              {invHits.map((inv) => (
                <button
                  key={inv.id}
                  type="button"
                  className="menu-item"
                  onClick={() => {
                    setSearchOpen(false);
                    navigate(`/billing/invoices/${inv.id}`);
                  }}
                >
                  <span style={{ flex: 1 }}>{inv.invoiceNumber} — {inv.clientName}</span>
                  <span className="t-help">{inv.status}</span>
                </button>
              ))}
            </div>
          )}
          {newItems.filter(
            (item) =>
              item.enabled &&
              (!searchQuery.trim() || item.label.toLowerCase().includes(searchQuery.trim().toLowerCase()))
          ).length > 0 && (
            <div className="stack-4">
              <span className="t-help">Quick actions</span>
              {newItems
                .filter(
                  (item) =>
                    item.enabled &&
                    (!searchQuery.trim() || item.label.toLowerCase().includes(searchQuery.trim().toLowerCase()))
                )
                .slice(0, 4)
                .map((item) => (
                  <button
                    key={item.label}
                    type="button"
                    className="menu-item"
                    onClick={() => {
                      setSearchOpen(false);
                      item.onSelect();
                    }}
                  >
                    <span style={{ flex: 1 }}>+ New {item.label}</span>
                    <span className="t-help">Action</span>
                  </button>
                ))}
            </div>
          )}
          <div className="stack-4">
            <span className="t-help">Pages</span>
            {matchingPages.length === 0 ? (
              <p className="t-body t-muted">No matching pages for “{searchQuery}”.</p>
            ) : (
              matchingPages.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  className="menu-item"
                  onClick={() => {
                    setSearchOpen(false);
                    navigate(p.path);
                  }}
                >
                  <span style={{ flex: 1 }}>{p.label}</span>
                  <span className="t-help">{p.group}</span>
                </button>
              ))
            )}
          </div>
          <p className="t-help">
            Global search never queries full SSN, EIN, or client password values.
          </p>
        </div>
      </Modal>
    </div>
  );
}

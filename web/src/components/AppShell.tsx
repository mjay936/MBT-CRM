import { ROLE_LABELS, formatGrantLabel, type MenuGroupDef } from '@muse/shared';
import {
  Bell,
  Building2,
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
  Search,
  Sun,
  UserRound,
  Users,
  X,
} from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { Link, NavLink, useLocation, useNavigate } from 'react-router-dom';
import { apiFetch } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { Modal } from './ui/Overlays';
import { Avatar, Button, StatusBadge, Tooltip } from './ui/Primitives';

const GROUP_ICONS: Record<string, ReactNode> = {
  home: <Home size={20} strokeWidth={1.75} aria-hidden="true" />,
  building: <Building2 size={20} strokeWidth={1.75} aria-hidden="true" />,
  users: <Users size={20} strokeWidth={1.75} aria-hidden="true" />,
  inbox: <Inbox size={20} strokeWidth={1.75} aria-hidden="true" />,
};

interface SearchClientHit {
  id: string;
  publicId: string;
  displayName: string;
  type: string;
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
  const [bellOpen, setBellOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);

  const menu: MenuGroupDef[] = session?.phase1Menu ?? [];
  const collapsed = session?.preferences.sidebarCollapsed ?? false;

  // Rule 6.2: Only one heading open at a time
  const activeGroupId =
    menu.find((g) => g.items.some((i) => location.pathname === i.path || location.pathname.startsWith(i.path + '/')))?.id ??
    menu[0]?.id ??
    'foundation';
  const [openGroupId, setOpenGroupId] = useState<string>(activeGroupId);

  useEffect(() => {
    setOpenGroupId(activeGroupId);
    setMobileOpen(false);
  }, [location.pathname, activeGroupId]);

  // Global search shortcut Ctrl/Cmd + K (Section 5.2)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setSearchOpen((prev) => !prev);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Live scoped client search (Ctrl/Cmd + K, never SSN/EIN)
  useEffect(() => {
    if (!searchOpen || searchQuery.trim().length < 2) {
      setClientHits([]);
      return;
    }
    const timer = window.setTimeout(() => {
      void apiFetch<{ clients: SearchClientHit[] }>(`/api/search?q=${encodeURIComponent(searchQuery.trim())}`)
        .then((res) => setClientHits(res.clients))
        .catch(() => setClientHits([]));
    }, 180);
    return () => window.clearTimeout(timer);
  }, [searchOpen, searchQuery]);

  if (!session) return null;

  const { user, firm, activeGrants, preferences } = session;
  const isAdmin = user.role === 'administrator';
  const canCreateClient = ['administrator', 'partner', 'lead'].includes(user.role);
  const isDark = document.documentElement.classList.contains('dark');

  const toggleSidebar = () => {
    void updatePreferences({ sidebarCollapsed: !collapsed });
  };

  const toggleTheme = () => {
    void updatePreferences({ appearance: isDark ? 'light' : 'dark' });
  };

  const handleSwitchPerson = async () => {
    await signOut();
    navigate('/sign-in');
  };

  const newItems = [
    ...(canCreateClient
      ? [{ label: 'Client', onSelect: () => navigate('/clients/new'), enabled: true }]
      : []),
    { label: 'Contact log', onSelect: () => navigate('/inbox/contact-log'), enabled: true },
    ...(isAdmin
      ? [{ label: 'Extra access grant', onSelect: () => navigate('/firm/settings/access'), enabled: true }]
      : []),
    { label: 'Project (Phase 3)', onSelect: () => {}, enabled: false },
    { label: 'Document request (Phase 4)', onSelect: () => {}, enabled: false },
  ];

  // Global search results scoped to Phase 1 working pages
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

  return (
    <div>
      {/* Demo Banner (Section 13.6) */}
      <div className="demo-bar" role="region" aria-label="Demo environment notice">
        <div className="demo-bar-left">
          <span className="truncate">
            <strong>Demo with fictional data</strong> — Phase 1 Foundation (nothing is sent externally)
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
              <Link to="/my-work" className="brand-link" title={firm.name}>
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
                const firstPath = group.items[0]?.path ?? '/my-work';
                return (
                  <Tooltip key={group.id} text={group.label}>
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
                      {group.items.map((item) => (
                        <NavLink
                          key={item.id}
                          to={item.path}
                          className={({ isActive }) => `nav-link${isActive ? ' active' : ''}`}
                        >
                          <span className="truncate">{item.label}</span>
                        </NavLink>
                      ))}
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
                  onClick={() => {
                    setBellOpen((v) => !v);
                    setHelpOpen(false);
                  }}
                >
                  <Bell size={18} strokeWidth={1.75} />
                </button>
                {bellOpen && (
                  <div className="popover-menu" style={{ width: 320, padding: 12 }}>
                    <p className="t-label" style={{ marginBottom: 8 }}>Notifications</p>
                    <p className="t-help">
                      No notifications yet. Work handoffs, review alerts, and approvals arrive in Phase 3.
                    </p>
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
                    <p className="t-label" style={{ marginBottom: 8 }}>Phase 1 keyboard shortcuts</p>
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
            placeholder="Search clients, Client IDs, or pages…"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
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
            Global search never queries full SSN or EIN values. Client, project, document, and invoice search join in Phases 2–6 as each module is built.
          </p>
        </div>
      </Modal>
    </div>
  );
}

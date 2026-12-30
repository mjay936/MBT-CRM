import type { ReactNode } from 'react';
import { NavLink } from 'react-router-dom';

const SECTIONS = [
  { path: '/firm/settings/firm', label: 'Firm profile' },
  { path: '/firm/settings/roles', label: 'Roles and permissions' },
  { path: '/firm/settings/access', label: 'Extra access' },
  { path: '/firm/settings/fields', label: 'Client fields & tags' },
  { path: '/firm/settings/tax-rules', label: 'Tax rules & brackets' },
  { path: '/firm/settings/audit', label: 'Audit log & jobs' },
] as const;

export function SettingsLayout({ children }: { children: ReactNode }) {
  return (
    <div className="settings-layout">
      <nav className="settings-nav" aria-label="Settings sections">
        {SECTIONS.map((s) => (
          <NavLink
            key={s.path}
            to={s.path}
            className={({ isActive }) => `nav-link${isActive ? ' active' : ''}`}
          >
            {s.label}
          </NavLink>
        ))}
      </nav>
      <div style={{ minWidth: 0 }}>{children}</div>
    </div>
  );
}

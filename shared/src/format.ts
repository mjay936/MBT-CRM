export const FIRM_TIME_ZONE = 'America/New_York';

/** Formats a UTC timestamp or ISO string into US Eastern date like "Jan 15, 2027" */
export function formatDate(value: string | Date | null | undefined): string {
  if (!value) return '—';
  // Calendar-only YYYY-MM-DD must never shift across time zones (Rule 5.9)
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const [y, m, d] = value.split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d, 12, 0, 0));
    return new Intl.DateTimeFormat('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      timeZone: 'UTC',
    }).format(dt);
  }
  const dt = typeof value === 'string' ? new Date(value) : value;
  if (Number.isNaN(dt.getTime())) return '—';
  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: FIRM_TIME_ZONE,
  }).format(dt);
}

/** Formats a UTC timestamp into US Eastern date + time like "Dec 28, 2026, 7:58 PM ET" */
export function formatDateTime(value: string | Date | null | undefined): string {
  if (!value) return '—';
  const dt = typeof value === 'string' ? new Date(value) : value;
  if (Number.isNaN(dt.getTime())) return '—';
  const formatted = new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZone: FIRM_TIME_ZONE,
  }).format(dt);
  return `${formatted} ET`;
}

/** Formats a relative timestamp like "2 minutes ago" */
export function formatRelativeTime(value: string | Date | null | undefined, now = new Date()): string {
  if (!value) return '—';
  const dt = typeof value === 'string' ? new Date(value) : value;
  if (Number.isNaN(dt.getTime())) return '—';
  const diffSec = Math.round((now.getTime() - dt.getTime()) / 1000);
  if (diffSec < 10) return 'just now';
  if (diffSec < 60) return `${diffSec} seconds ago`;
  const diffMin = Math.round(diffSec / 60);
  if (diffMin === 1) return '1 minute ago';
  if (diffMin < 60) return `${diffMin} minutes ago`;
  const diffHr = Math.round(diffMin / 60);
  if (diffHr === 1) return '1 hour ago';
  if (diffHr < 24) return `${diffHr} hours ago`;
  const diffDays = Math.round(diffHr / 24);
  if (diffDays === 1) return '1 day ago';
  if (diffDays < 30) return `${diffDays} days ago`;
  return formatDate(dt);
}

/** Badge cap from Section 6.4: "99+" above 99 */
export function formatBadgeCount(count: number): string {
  if (count <= 0) return '';
  if (count > 99) return '99+';
  return String(count);
}

/** Returns up to 2 uppercase initials for avatars */
export function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

/** Short grant label from Section 3.5: "Extra access until Jan 31" */
export function formatGrantLabel(endsOn: string | null): string {
  if (!endsOn) return 'Extra access';
  if (/^\d{4}-\d{2}-\d{2}$/.test(endsOn)) {
    const [y, m, d] = endsOn.split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d, 12, 0, 0));
    const dayMonth = new Intl.DateTimeFormat('en-US', {
      month: 'short',
      day: 'numeric',
      timeZone: 'UTC',
    }).format(dt);
    return `Extra access until ${dayMonth}`;
  }
  return `Extra access until ${formatDate(endsOn)}`;
}

/** Today's YYYY-MM-DD in US Eastern time */
export function todayInFirmTz(now = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    timeZone: FIRM_TIME_ZONE,
  }).formatToParts(now);
  const y = parts.find((p) => p.type === 'year')?.value ?? '2026';
  const m = parts.find((p) => p.type === 'month')?.value ?? '01';
  const d = parts.find((p) => p.type === 'day')?.value ?? '01';
  return `${y}-${m}-${d}`;
}

/**
 * CSV formula-injection neutralization (Section 16.1).
 * Escapes cells starting with =, +, -, or @ unless the value is a real negative/positive number.
 */
export function escapeCsvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') {
    return Number.isFinite(value) ? String(value) : '';
  }
  const str = String(value);
  const isRealNumber = /^[+-]?\d+(\.\d+)?$/.test(str.trim());
  const needsFormulaGuard =
    !isRealNumber && (str.startsWith('=') || str.startsWith('+') || str.startsWith('-') || str.startsWith('@') || str.startsWith('\t') || str.startsWith('\r'));
  const safe = needsFormulaGuard ? `'${str}` : str;
  if (/[",\n\r]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

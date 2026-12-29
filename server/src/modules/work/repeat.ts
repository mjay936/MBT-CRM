import type { RepeatRule } from '@muse/shared';

function daysInMonth(year: number, month1To12: number): number {
  return new Date(Date.UTC(year, month1To12, 0)).getUTCDate();
}

export function addDaysIso(isoDate: string, days: number): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

/**
 * Advances a calendar due date according to Section 7.9.
 * Preserves original day-of-month (e.g., Jan 31 -> Feb 28 -> Mar 31; leap year Feb 29).
 */
export function computeNextDueDate(currentDueIso: string, rule: RepeatRule): string {
  const [y, m, d] = currentDueIso.split('-').map(Number);
  const every = Math.max(1, rule.every ?? 1);
  const origDay = rule.originalDay ?? rule.dayOfMonth ?? d;

  if (rule.unit === 'weekly') {
    return addDaysIso(currentDueIso, 7 * every);
  }
  if (rule.unit === 'monthly' || rule.unit === 'quarterly') {
    const months = rule.unit === 'quarterly' ? 3 * every : every;
    const totalMonths = (m - 1) + months;
    const nextY = y + Math.floor(totalMonths / 12);
    const nextM = (totalMonths % 12) + 1;
    const maxDay = daysInMonth(nextY, nextM);
    const nextD = rule.lastDayOfMonth ? maxDay : Math.min(origDay, maxDay);
    return `${nextY}-${String(nextM).padStart(2, '0')}-${String(nextD).padStart(2, '0')}`;
  }
  if (rule.unit === 'yearly') {
    const nextY = y + every;
    const maxDay = daysInMonth(nextY, m);
    const nextD = rule.lastDayOfMonth ? maxDay : Math.min(origDay, maxDay);
    return `${nextY}-${String(m).padStart(2, '0')}-${String(nextD).padStart(2, '0')}`;
  }
  return currentDueIso;
}

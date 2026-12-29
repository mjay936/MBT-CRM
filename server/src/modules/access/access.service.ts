import {
  DEFAULT_ROLE_PERMISSIONS,
  PHASE1_MENU,
  PERMISSION_DEFINITIONS,
  TARGET_MENU,
  getHardRuleLock,
  getMenuForRole,
  isBillingRole,
  isGrantBlockedByHardRule,
  todayInFirmTz,
  type AccessGrant,
  type Appearance,
  type FirmProfile,
  type GrantableFeature,
  type PermissionFeature,
  type PermissionLevel,
  type Role,
  type StaffMember,
  type StaffPreferences,
  type TableDensity,
} from '@muse/shared';
import { config } from '../../config.js';
import { pool, type Queryable } from '../../db/pool.js';
import { generateOpaqueToken, hashToken } from '../../lib/crypto.js';
import { forbiddenError, unauthenticatedError } from '../../lib/errors.js';

export interface AuthContext {
  sessionId: string;
  sessionStartedAt: string;
  lastSeenAt: string;
  user: StaffMember;
  preferences: StaffPreferences;
  activeGrants: AccessGrant[];
  effectivePermissions: Record<PermissionFeature, PermissionLevel>;
}

function toIsoDate(value: unknown): string | null {
  if (!value) return null;
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return String(value).slice(0, 10);
}

export function mapStaffRow(row: Record<string, unknown>): StaffMember {
  return {
    id: String(row.id),
    name: String(row.name),
    email: String(row.email),
    phone: row.phone ? String(row.phone) : null,
    role: row.role as Role,
    managerId: row.manager_id ? String(row.manager_id) : null,
    managerName: row.manager_name ? String(row.manager_name) : null,
    openTaskLimit: Number(row.open_task_limit ?? 25),
    timeZone: String(row.time_zone ?? 'America/New_York'),
    appearance: (row.appearance as Appearance) ?? 'system',
    active: Boolean(row.active),
    deactivatedAt: row.deactivated_at ? new Date(String(row.deactivated_at)).toISOString() : null,
    version: Number(row.version ?? 1),
  };
}

export function mapGrantRow(row: Record<string, unknown>, today = todayInFirmTz()): AccessGrant {
  const startsOn = toIsoDate(row.starts_on);
  const endsOn = toIsoDate(row.ends_on);
  const revokedAt = row.revoked_at ? new Date(String(row.revoked_at)).toISOString() : null;
  const isCurrentlyActive =
    !revokedAt &&
    (!startsOn || startsOn <= today) &&
    (!endsOn || endsOn >= today);

  return {
    id: String(row.id),
    staffId: String(row.staff_id),
    staffName: String(row.staff_name ?? ''),
    staffRole: row.staff_role as Role,
    feature: row.feature as GrantableFeature,
    level: row.level as 'view' | 'edit',
    scopeType: row.scope_type as AccessGrant['scopeType'],
    scopeId: row.scope_id ? String(row.scope_id) : null,
    scopeLabel: row.scope_label ? String(row.scope_label) : null,
    startsOn,
    endsOn,
    reason: String(row.reason),
    revokedAt,
    revokedBy: row.revoked_by ? String(row.revoked_by) : null,
    revokedByName: row.revoked_by_name ? String(row.revoked_by_name) : null,
    createdAt: new Date(String(row.created_at)).toISOString(),
    createdBy: row.created_by ? String(row.created_by) : null,
    createdByName: row.created_by_name ? String(row.created_by_name) : null,
    isCurrentlyActive,
    version: Number(row.version ?? 1),
  };
}

export async function createSession(
  staffId: string,
  device?: string
): Promise<{ rawToken: string; sessionId: string }> {
  const rawToken = generateOpaqueToken(32);
  const tokenHash = hashToken(rawToken);
  const res = await pool.query<{ id: string }>(
    `INSERT INTO sessions (staff_id, token_hash, device, created_by, updated_by)
     VALUES ($1, $2, $3, $1, $1)
     RETURNING id`,
    [staffId, tokenHash, device ?? null]
  );
  return { rawToken, sessionId: res.rows[0].id };
}

export async function endSessionByToken(rawToken: string): Promise<void> {
  const tokenHash = hashToken(rawToken);
  await pool.query(
    `UPDATE sessions SET ended_at = now(), updated_at = now(), version = version + 1
     WHERE token_hash = $1 AND ended_at IS NULL`,
    [tokenHash]
  );
}

/** Ends ALL active sessions for a person immediately (e.g., deactivation, Rule 13.6) */
export async function endAllSessionsForStaff(db: Queryable, staffId: string): Promise<void> {
  await db.query(
    `UPDATE sessions SET ended_at = now(), updated_at = now(), version = version + 1
     WHERE staff_id = $1 AND ended_at IS NULL`,
    [staffId]
  );
}

export async function getActiveGrantsForStaff(staffId: string): Promise<AccessGrant[]> {
  const today = todayInFirmTz();
  const res = await pool.query<Record<string, unknown>>(
    `SELECT g.*,
            s.name AS staff_name, s.role AS staff_role,
            cb.name AS created_by_name,
            rb.name AS revoked_by_name
     FROM access_grants g
     JOIN staff s ON s.id = g.staff_id
     LEFT JOIN staff cb ON cb.id = g.created_by
     LEFT JOIN staff rb ON rb.id = g.revoked_by
     WHERE g.staff_id = $1
       AND g.revoked_at IS NULL
       AND (g.starts_on IS NULL OR g.starts_on <= $2::date)
       AND (g.ends_on IS NULL OR g.ends_on >= $2::date)
     ORDER BY g.created_at DESC`,
    [staffId, today]
  );
  // Defense-in-depth: never let a stored grant bypass Section 2 hard rules
  return res.rows
    .map((r) => mapGrantRow(r, today))
    .filter((g) => isGrantBlockedByHardRule(g.staffRole, g.feature) === null);
}

export async function getEffectivePermissions(
  role: Role,
  activeGrants: readonly AccessGrant[]
): Promise<Record<PermissionFeature, PermissionLevel>> {
  const perms: Record<PermissionFeature, PermissionLevel> = {
    ...DEFAULT_ROLE_PERMISSIONS[role],
  };

  if (role !== 'administrator') {
    const res = await pool.query<{ feature: PermissionFeature; level: PermissionLevel }>(
      `SELECT feature, level FROM role_permissions WHERE role = $1`,
      [role]
    );
    for (const row of res.rows) {
      if (row.feature in perms) {
        perms[row.feature] = row.level;
      }
    }
  }

  // Enforce hard rules from code first (Rule 2.22, 2.23)
  for (const def of PERMISSION_DEFINITIONS) {
    const lock = getHardRuleLock(role, def.feature);
    if (lock) {
      perms[def.feature] = lock.lockedValue;
    }
  }

  // Apply active grants only if NOT blocked by hard rules (Rule 3.8 + #1)
  const rank: Record<PermissionLevel, number> = { off: 0, view: 1, edit: 2 };
  for (const g of activeGrants) {
    if (g.feature in perms) {
      const f = g.feature as PermissionFeature;
      if (isGrantBlockedByHardRule(role, f) !== null) continue;
      if (rank[g.level] > rank[perms[f]]) {
        perms[f] = g.level;
      }
    }
  }

  // Final hard-rule guarantee: non-billing roles NEVER get prices/amounts
  if (!isBillingRole(role)) {
    perms.view_prices_and_amounts = 'off';
    perms.create_invoices_and_payments = 'off';
    perms.approve_billing_requests = 'off';
  }
  if (role === 'finance') {
    perms.open_tax_identity_docs = 'off';
  }

  return perms;
}

export async function resolveAuthContext(rawToken: string | undefined): Promise<AuthContext | null> {
  if (!rawToken) return null;
  const tokenHash = hashToken(rawToken);
  const res = await pool.query<Record<string, unknown>>(
    `SELECT sess.id AS session_id,
            sess.started_at AS session_started_at,
            sess.last_seen_at AS session_last_seen_at,
            sess.ended_at AS session_ended_at,
            s.*,
            m.name AS manager_name,
            p.id AS pref_id,
            p.table_settings,
            p.table_density,
            p.default_view_id,
            p.sidebar_collapsed,
            p.notification_choices,
            p.version AS pref_version
     FROM sessions sess
     JOIN staff s ON s.id = sess.staff_id
     LEFT JOIN staff m ON m.id = s.manager_id
     LEFT JOIN staff_preferences p ON p.staff_id = s.id
     WHERE sess.token_hash = $1`,
    [tokenHash]
  );

  if (res.rows.length === 0) return null;
  const row = res.rows[0];
  if (row.session_ended_at) return null;
  if (!row.active) return null;

  // Rule 13.6: 30-minute idle timeout
  const lastSeen = new Date(String(row.session_last_seen_at));
  const idleMs = Date.now() - lastSeen.getTime();
  if (idleMs > config.sessionIdleMinutes * 60 * 1000) {
    await pool.query(
      `UPDATE sessions SET ended_at = now(), updated_at = now(), version = version + 1 WHERE id = $1`,
      [row.session_id]
    );
    return null;
  }

  // Slide last_seen_at without hammering writes every second
  if (idleMs > 30_000) {
    await pool.query(
      `UPDATE sessions SET last_seen_at = now(), updated_at = now() WHERE id = $1`,
      [row.session_id]
    );
  }

  const user = mapStaffRow(row);
  const activeGrants = await getActiveGrantsForStaff(user.id);
  const effectivePermissions = await getEffectivePermissions(user.role, activeGrants);

  const preferences: StaffPreferences = {
    staffId: user.id,
    sidebarCollapsed: Boolean(row.sidebar_collapsed),
    tableDensity: (row.table_density as TableDensity) ?? 'comfortable',
    tableSettings: (row.table_settings as Record<string, unknown>) ?? {},
    defaultViewId: row.default_view_id ? String(row.default_view_id) : null,
    notificationChoices: (row.notification_choices as Record<string, boolean>) ?? {},
    appearance: user.appearance,
    version: Number(row.pref_version ?? 1),
  };

  return {
    sessionId: String(row.session_id),
    sessionStartedAt: new Date(String(row.session_started_at)).toISOString(),
    lastSeenAt: lastSeen.toISOString(),
    user,
    preferences,
    activeGrants,
    effectivePermissions,
  };
}

export function requireAuth(ctx: AuthContext | null): AuthContext {
  if (!ctx) throw unauthenticatedError();
  return ctx;
}

export function requireAdmin(ctx: AuthContext | null): AuthContext {
  const authed = requireAuth(ctx);
  if (authed.user.role !== 'administrator') {
    throw forbiddenError();
  }
  return authed;
}

export function buildMenusForContext(ctx: AuthContext) {
  const activeGrantFeatures = ctx.activeGrants.map((g) => g.feature);
  return {
    phase1Menu: getMenuForRole(PHASE1_MENU, ctx.user.role, activeGrantFeatures),
    targetMenu: getMenuForRole(TARGET_MENU, ctx.user.role, activeGrantFeatures),
  };
}

export async function getFirmProfile(): Promise<FirmProfile> {
  const res = await pool.query<Record<string, unknown>>(
    `SELECT s.value, s.version, s.updated_at, u.name AS updated_by_name
     FROM settings s
     LEFT JOIN staff u ON u.id = s.updated_by
     WHERE s.key = 'firm_profile'`
  );
  if (res.rows.length === 0) {
    return {
      name: 'MUSE MBT Accounting LLP',
      logoText: 'MM',
      brandColor: '#0B6E63',
      address: '',
      timeZone: 'America/New_York',
      version: 1,
      updatedAt: new Date().toISOString(),
      updatedByName: null,
    };
  }
  const row = res.rows[0];
  const val = row.value as Record<string, unknown>;
  return {
    name: String(val.name ?? 'MUSE MBT Accounting LLP'),
    logoText: String(val.logoText ?? 'MM'),
    brandColor: String(val.brandColor ?? '#0B6E63'),
    address: String(val.address ?? ''),
    timeZone: String(val.timeZone ?? 'America/New_York'),
    version: Number(row.version ?? 1),
    updatedAt: new Date(String(row.updated_at)).toISOString(),
    updatedByName: row.updated_by_name ? String(row.updated_by_name) : null,
  };
}

const AMOUNT_KEY_PATTERN = /(_cents$|price|amount|balance|total|subtotal|discount|revenue|fee|paid|credited)/i;

/**
 * Rule 2.15 defense-in-depth: recursively removes any billing/amount fields from server responses
 * whenever the viewer is a Lead or Associate.
 */
export function redactBillingFields<T>(role: Role, value: T): T {
  if (isBillingRole(role)) return value;
  if (value === null || value === undefined || typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    return value.map((item) => redactBillingFields(role, item)) as unknown as T;
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (AMOUNT_KEY_PATTERN.test(k)) continue;
    out[k] = redactBillingFields(role, v);
  }
  return out as T;
}

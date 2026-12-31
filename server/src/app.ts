import cookie from '@fastify/cookie';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import {
  DEFAULT_ROLE_PERMISSIONS,
  NON_ADMIN_ROLES,
  PERMISSION_DEFINITIONS,
  ROLES,
  escapeCsvCell,
  getHardRuleLock,
  isGrantBlockedByHardRule,
  todayInFirmTz,
  type AuditLogEntry,
  type GrantableFeature,
  type PermissionFeature,
  type PermissionLevel,
  type Role,
  type RolePermissionCell,
} from '@muse/shared';
import Fastify, { type FastifyInstance } from 'fastify';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { config } from './config.js';
import { pool, withTransaction } from './db/pool.js';
import {
  AppError,
  conflictError,
  forbiddenError,
  internalError,
  notFoundError,
  validationError,
} from './lib/errors.js';
import {
  buildMenusForContext,
  createSession,
  endSessionByToken,
  getFirmProfile,
  mapGrantRow,
  mapStaffRow,
  redactBillingFields,
  requireAdmin,
  requireAuth,
  resolveAuthContext,
  type AuthContext,
} from './modules/access/access.service.js';
import { registerClientRoutes } from './modules/clients/clients.routes.js';
import { registerDocumentRoutes } from './modules/documents/documents.routes.js';
import { registerDeadlineRoutes } from './modules/deadlines/deadlines.routes.js';
import { registerPayrollRoutes } from './modules/payroll/payroll.routes.js';
import { registerCalendarRoutes } from './modules/calendar/calendar.routes.js';
import { registerBillingRoutes } from './modules/billing/billing.routes.js';
import { registerReportRoutes } from './modules/reports/reports.routes.js';
import { registerFirmRoutes } from './modules/firm/firm.routes.js';
import { registerWorkRoutes } from './modules/work/work.routes.js';
import { registerTaxRuleRoutes } from './modules/tax-rules/tax-rules.routes.js';
import { registerPayrollTaxRoutes } from './modules/payroll/payroll-tax.routes.js';
import { registerSalesTaxRoutes } from './modules/sales-tax/sales-tax.routes.js';
import { registerTaxPlanningRoutes } from './modules/tax-planning/tax-planning.routes.js';
import {
  PHASE1_JOBS,
  formatConflictMessage,
  mapJobRun,
  runJobOnceForDay,
  withIdempotency,
  writeAuditLog,
  type Phase1JobName,
} from './modules/settings/audit.service.js';

declare module 'fastify' {
  interface FastifyRequest {
    auth: AuthContext | null;
  }
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const ROLE_ENUM = z.enum(['administrator', 'partner', 'lead', 'associate', 'finance']);
const LEVEL_ENUM = z.enum(['off', 'view', 'edit']);
const GRANTABLE_FEATURE_ENUM = z.enum([
  'view_clients_in_scope',
  'create_or_draft_clients',
  'edit_client_details',
  'manage_groups_and_tags',
  'create_and_assign_projects',
  'work_on_assigned_tasks',
  'request_transfer',
  'edit_templates',
  'request_documents',
  'open_tax_identity_docs',
  'view_client_logins',
  'create_proposals',
  'view_prices_and_amounts',
  'create_invoices_and_payments',
  'approve_billing_requests',
  'export_lists',
  'manage_settings_people_access',
  'manage_unassigned_inbox',
]);

const MUTATION_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

function parseZodErrors(error: z.ZodError): { message: string; fieldErrors: Record<string, string> } {
  const fieldErrors: Record<string, string> = {};
  for (const issue of error.issues) {
    const key = issue.path.join('.') || 'form';
    if (!fieldErrors[key]) fieldErrors[key] = issue.message;
  }
  const firstMsg = error.issues[0]?.message ?? 'Please check the highlighted fields.';
  return { message: firstMsg, fieldErrors };
}

function getIdempotencyKey(headers: Record<string, unknown>): string | undefined {
  const raw = headers['x-request-key'] ?? headers['idempotency-key'];
  return typeof raw === 'string' && raw.trim().length > 0 ? raw.trim().slice(0, 128) : undefined;
}

export async function buildApp(opts?: { enableStatic?: boolean; logger?: boolean }): Promise<FastifyInstance> {
  const app = Fastify({
    logger: opts?.logger ?? false,
    bodyLimit: 1024 * 1024,
  });

  app.decorateRequest('auth', null);

  // Strict CSP & security headers (Section 16.1).
  // In production, frame-ancestors 'none', HSTS, COOP, CORP, and X-Frame-Options are all strictly enforced.
  // In local demo/dev preview mode, allow embedded preview panes and plain HTTP assets while keeping script-src 'self'.
  await app.register(helmet, {
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        fontSrc: ["'self'"],
        imgSrc: ["'self'", 'data:'],
        connectSrc: ["'self'"],
        frameAncestors: config.isProd ? ["'none'"] : ["'self'", 'http:', 'https:'],
        objectSrc: ["'none'"],
        baseUri: ["'self'"],
        formAction: ["'self'"],
        upgradeInsecureRequests: config.isProd ? [] : null,
      },
    },
    crossOriginEmbedderPolicy: false,
    crossOriginOpenerPolicy: config.isProd ? { policy: 'same-origin' } : false,
    crossOriginResourcePolicy: config.isProd ? { policy: 'same-origin' } : false,
    xFrameOptions: config.isProd ? { action: 'deny' } : false,
    hsts: config.isProd,
  });

  await app.register(cookie);

  await app.register(rateLimit, {
    global: true,
    max: 300,
    timeWindow: '1 minute',
    errorResponseBuilder: () => ({
      code: 'rate_limited',
      message: 'Too many tries. Please wait a minute.',
    }),
  });

  // CSRF Origin validation on state-changing requests (Rule 16.1)
  app.addHook('onRequest', async (request) => {
    if (request.url.startsWith('/api/') && MUTATION_METHODS.has(request.method)) {
      const origin = request.headers.origin;
      if (origin && !config.allowedOrigins.includes(origin)) {
        const reqHost = request.headers.host;
        let sameHost = false;
        if (reqHost) {
          try {
            const parsed = new URL(origin);
            sameHost = parsed.host === reqHost;
          } catch {
            sameHost = false;
          }
        }
        if (!sameHost) {
          throw forbiddenError('Cross-site requests are not allowed.');
        }
      }
    }

    if (request.url.startsWith('/api/')) {
      const token = request.cookies[config.sessionCookieName];
      request.auth = await resolveAuthContext(token);
    }
  });

  // Centralized error handler (Rule 15.3 — never leak SQL/stack traces/table names)
  app.setErrorHandler((err, _request, reply) => {
    if (err instanceof AppError) {
      return reply.status(err.statusCode).send(err.body);
    }
    if (err instanceof z.ZodError) {
      const { message, fieldErrors } = parseZodErrors(err);
      return reply.status(400).send({ code: 'validation_error', message, fieldErrors });
    }
    if ((err as { statusCode?: number }).statusCode === 429) {
      return reply.status(429).send({
        code: 'rate_limited',
        message: 'Too many tries. Please wait a minute.',
      });
    }
    if ((err as { code?: string }).code === '22P02') {
      return reply.status(400).send({
        code: 'validation_error',
        message: 'The submitted identifier is not valid.',
      });
    }
    if (!config.isProd) {
      console.error('[UNHANDLED API ERROR]', err);
    }
    const fallback = internalError();
    return reply.status(fallback.statusCode).send(fallback.body);
  });

  // Health check
  app.get('/api/health', async () => {
    await pool.query('SELECT 1');
    return { ok: true, demoMode: config.demoMode };
  });

  // ---- Auth (Section 13.6) ----
  app.get('/api/auth/demo-people', async () => {
    if (!config.demoMode) {
      throw forbiddenError('Demo sign-in is disabled.');
    }
    const res = await pool.query<Record<string, unknown>>(
      `SELECT s.id, s.name, s.email, s.role, s.manager_id, m.name AS manager_name, s.active
       FROM staff s
       LEFT JOIN staff m ON m.id = s.manager_id
       WHERE s.active = true
       ORDER BY
         CASE s.role
           WHEN 'administrator' THEN 0
           WHEN 'finance' THEN 1
           WHEN 'partner' THEN 2
           WHEN 'lead' THEN 3
           ELSE 4
         END,
         s.name ASC`
    );
    return {
      demoMode: true,
      people: res.rows.map((r) => ({
        id: String(r.id),
        name: String(r.name),
        email: String(r.email),
        role: r.role as Role,
        managerId: r.manager_id ? String(r.manager_id) : null,
        managerName: r.manager_name ? String(r.manager_name) : null,
      })),
    };
  });

  app.post(
    '/api/auth/demo-sign-in',
    {
      config: {
        rateLimit: { max: 30, timeWindow: '1 minute' },
      },
    },
    async (request, reply) => {
      if (!config.demoMode) {
        throw forbiddenError('Demo sign-in is disabled.');
      }
      const schema = z.object({ staffId: z.string().uuid('Please choose a valid person.') });
      const { staffId } = schema.parse(request.body);

      const staffRes = await pool.query<Record<string, unknown>>(
        `SELECT s.*, m.name AS manager_name
         FROM staff s
         LEFT JOIN staff m ON m.id = s.manager_id
         WHERE s.id = $1 AND s.active = true`,
        [staffId]
      );
      if (staffRes.rows.length === 0) {
        throw validationError('That person is not available to sign in.');
      }

      // End previous session cleanly if switching person
      const prevToken = request.cookies[config.sessionCookieName];
      if (prevToken) {
        await endSessionByToken(prevToken);
      }

      const { rawToken } = await createSession(staffId, request.headers['user-agent']?.slice(0, 120));
      await writeAuditLog(pool, {
        actorId: staffId,
        action: 'auth.demo_sign_in',
        recordType: 'staff',
        recordId: staffId,
        newValues: { name: String(staffRes.rows[0].name), role: String(staffRes.rows[0].role) },
        ip: request.ip,
      });

      reply.setCookie(config.sessionCookieName, rawToken, {
        path: '/',
        httpOnly: true,
        sameSite: 'lax',
        secure: config.isProd,
        maxAge: 60 * 60 * 24,
      });

      const ctx = await resolveAuthContext(rawToken);
      const firm = await getFirmProfile();
      const menus = buildMenusForContext(ctx!);
      return {
        user: ctx!.user,
        preferences: ctx!.preferences,
        activeGrants: ctx!.activeGrants,
        effectivePermissions: ctx!.effectivePermissions,
        phase1Menu: menus.phase1Menu,
        targetMenu: menus.targetMenu,
        firm,
        demoMode: true,
        sessionStartedAt: ctx!.sessionStartedAt,
        lastSeenAt: ctx!.lastSeenAt,
      };
    }
  );

  app.post('/api/auth/sign-out', async (request, reply) => {
    const token = request.cookies[config.sessionCookieName];
    if (token) {
      if (request.auth) {
        await writeAuditLog(pool, {
          actorId: request.auth.user.id,
          action: 'auth.sign_out',
          recordType: 'staff',
          recordId: request.auth.user.id,
          ip: request.ip,
        });
      }
      await endSessionByToken(token);
    }
    reply.clearCookie(config.sessionCookieName, { path: '/' });
    return { ok: true };
  });

  app.get('/api/auth/me', async (request) => {
    const ctx = requireAuth(request.auth);
    const firm = await getFirmProfile();
    const menus = buildMenusForContext(ctx);
    return {
      user: ctx.user,
      preferences: ctx.preferences,
      activeGrants: ctx.activeGrants,
      effectivePermissions: ctx.effectivePermissions,
      phase1Menu: menus.phase1Menu,
      targetMenu: menus.targetMenu,
      firm,
      demoMode: true,
      sessionStartedAt: ctx.sessionStartedAt,
      lastSeenAt: ctx.lastSeenAt,
    };
  });

  // Returns 200 OK when signed out so initial browser/preview loads never hit a 401
  app.get('/api/auth/session', async (request) => {
    if (!request.auth) {
      return { authenticated: false, demoMode: config.demoMode };
    }
    const ctx = request.auth;
    const firm = await getFirmProfile();
    const menus = buildMenusForContext(ctx);
    return {
      authenticated: true,
      session: {
        user: ctx.user,
        preferences: ctx.preferences,
        activeGrants: ctx.activeGrants,
        effectivePermissions: ctx.effectivePermissions,
        phase1Menu: menus.phase1Menu,
        targetMenu: menus.targetMenu,
        firm,
        demoMode: true,
        sessionStartedAt: ctx.sessionStartedAt,
        lastSeenAt: ctx.lastSeenAt,
      },
    };
  });

  if (!config.isProd) {
    app.post('/api/client-diag', async (request) => {
      console.log('[CLIENT-DIAG]', JSON.stringify(request.body ?? {}));
      return { ok: true };
    });
  }

  // ---- Per-person Preferences (Section 1.4, 4.1, 4.6) ----
  app.patch('/api/preferences', async (request) => {
    const ctx = requireAuth(request.auth);
    const schema = z.object({
      sidebarCollapsed: z.boolean().optional(),
      tableDensity: z.enum(['comfortable', 'compact']).optional(),
      appearance: z.enum(['system', 'light', 'dark']).optional(),
    });
    const input = schema.parse(request.body);

    const updated = await withTransaction(async (client) => {
      if (input.appearance !== undefined) {
        await client.query(
          `UPDATE staff SET appearance = $2, updated_at = now(), updated_by = $1, version = version + 1
           WHERE id = $1`,
          [ctx.user.id, input.appearance]
        );
      }
      const prefRes = await client.query<Record<string, unknown>>(
        `INSERT INTO staff_preferences (staff_id, sidebar_collapsed, table_density, created_by, updated_by)
         VALUES ($1, COALESCE($2, false), COALESCE($3, 'comfortable'), $1, $1)
         ON CONFLICT (staff_id) DO UPDATE
           SET sidebar_collapsed = COALESCE($2, staff_preferences.sidebar_collapsed),
               table_density = COALESCE($3, staff_preferences.table_density),
               updated_at = now(),
               updated_by = $1,
               version = staff_preferences.version + 1
         RETURNING *`,
        [ctx.user.id, input.sidebarCollapsed ?? null, input.tableDensity ?? null]
      );
      return prefRes.rows[0];
    });

    return {
      staffId: ctx.user.id,
      sidebarCollapsed: Boolean(updated.sidebar_collapsed),
      tableDensity: String(updated.table_density),
      appearance: input.appearance ?? ctx.user.appearance,
      version: Number(updated.version),
    };
  });

  // ---- Staff directory (for pickers & role tree previews) ----
  app.get('/api/staff', async (request) => {
    const ctx = requireAuth(request.auth);
    const res = await pool.query<Record<string, unknown>>(
      `SELECT s.*, m.name AS manager_name
       FROM staff s
       LEFT JOIN staff m ON m.id = s.manager_id
       ORDER BY s.name ASC`
    );
    const items = res.rows.map((r) => {
      const m = mapStaffRow(r);
      // Only Admin sees phone/task limits for everyone; others get clean names/roles
      if (ctx.user.role !== 'administrator' && m.id !== ctx.user.id) {
        return {
          id: m.id,
          name: m.name,
          email: m.email,
          role: m.role,
          managerId: m.managerId,
          managerName: m.managerName,
          active: m.active,
        };
      }
      return m;
    });
    return { items: redactBillingFields(ctx.user.role, items) };
  });

  // ---- Firm Profile Settings (Admin only, optimistic locking Rule 5.5) ----
  app.get('/api/settings/firm', async (request) => {
    requireAdmin(request.auth);
    return getFirmProfile();
  });

  app.patch('/api/settings/firm', async (request, reply) => {
    const ctx = requireAdmin(request.auth);
    const schema = z.object({
      name: z.string().trim().min(2, 'Enter a firm name of at least 2 characters.').max(120),
      logoText: z.string().trim().min(1, 'Enter 1 to 4 initials for the logo badge.').max(4),
      brandColor: z.string().regex(/^#[0-9A-Fa-f]{6}$/, 'Enter a valid 6-digit hex color such as #0B6E63.'),
      address: z.string().trim().max(300),
      timeZone: z.enum(['America/New_York', 'America/Chicago', 'America/Denver', 'America/Los_Angeles']),
      version: z.number().int().min(1),
    });
    const input = schema.parse(request.body);
    const requestKey = getIdempotencyKey(request.headers);

    const outcome = await withTransaction(async (client) => {
      return withIdempotency(
        client,
        { key: requestKey, staffId: ctx.user.id, action: 'settings.firm.update' },
        async () => {
          const curRes = await client.query<Record<string, unknown>>(
            `SELECT s.value, s.version, s.updated_at, u.name AS updated_by_name
             FROM settings s
             LEFT JOIN staff u ON u.id = s.updated_by
             WHERE s.key = 'firm_profile'
             FOR UPDATE OF s`
          );
          if (curRes.rows.length === 0) {
            throw notFoundError();
          }
          const cur = curRes.rows[0];
          const curVersion = Number(cur.version);
          if (curVersion !== input.version) {
            const changedBy = cur.updated_by_name ? String(cur.updated_by_name) : 'Someone else';
            const updatedAtIso = new Date(String(cur.updated_at)).toISOString();
            const curVal = cur.value as Record<string, unknown>;
            throw conflictError(
              changedBy,
              updatedAtIso,
              {
                name: curVal.name,
                logoText: curVal.logoText,
                brandColor: curVal.brandColor,
                address: curVal.address,
                timeZone: curVal.timeZone,
                version: curVersion,
                updatedAt: updatedAtIso,
                updatedByName: changedBy,
              },
              formatConflictMessage(changedBy, updatedAtIso)
            );
          }

          const newValue = {
            name: input.name,
            logoText: input.logoText.toUpperCase(),
            brandColor: input.brandColor.toUpperCase(),
            address: input.address,
            timeZone: input.timeZone,
          };

          const updRes = await client.query<Record<string, unknown>>(
            `UPDATE settings
             SET value = $1::jsonb, updated_at = now(), updated_by = $2, version = version + 1
             WHERE key = 'firm_profile'
             RETURNING value, version, updated_at`,
            [JSON.stringify(newValue), ctx.user.id]
          );

          await writeAuditLog(client, {
            actorId: ctx.user.id,
            action: 'settings.firm_profile.updated',
            recordType: 'settings',
            recordId: 'firm_profile',
            oldValues: cur.value as Record<string, unknown>,
            newValues: newValue,
            ip: request.ip,
          });

          return {
            ...newValue,
            version: Number(updRes.rows[0].version),
            updatedAt: new Date(String(updRes.rows[0].updated_at)).toISOString(),
            updatedByName: ctx.user.name,
          };
        }
      );
    });

    if (outcome.replayed) reply.header('x-idempotent-replay', 'true');
    return reply.status(outcome.statusCode).send(outcome.result);
  });

  // ---- Roles and Permissions Matrix (Section 3.6, Rules 2.22 & 2.23) ----
  app.get('/api/permissions', async (request) => {
    requireAdmin(request.auth);
    const dbRes = await pool.query<Record<string, unknown>>(
      `SELECT role, feature, level, version FROM role_permissions`
    );
    const byKey = new Map<string, { level: PermissionLevel; version: number }>();
    for (const r of dbRes.rows) {
      byKey.set(`${r.role}:${r.feature}`, {
        level: r.level as PermissionLevel,
        version: Number(r.version),
      });
    }

    const cells: RolePermissionCell[] = [];
    for (const def of PERMISSION_DEFINITIONS) {
      for (const role of ROLES) {
        const lock = getHardRuleLock(role, def.feature);
        const dbCell = byKey.get(`${role}:${def.feature}`);
        cells.push({
          role,
          feature: def.feature,
          level: lock ? lock.lockedValue : (dbCell?.level ?? DEFAULT_ROLE_PERMISSIONS[role][def.feature]),
          locked: Boolean(lock),
          lockReason: lock?.reason ?? null,
          version: dbCell?.version ?? 1,
        });
      }
    }

    return {
      roles: ROLES,
      definitions: PERMISSION_DEFINITIONS,
      cells,
    };
  });

  app.patch('/api/permissions', async (request) => {
    const ctx = requireAdmin(request.auth);
    const schema = z.object({
      role: ROLE_ENUM,
      feature: z.enum(PERMISSION_DEFINITIONS.map((d) => d.feature) as [PermissionFeature, ...PermissionFeature[]]),
      level: LEVEL_ENUM,
      version: z.number().int().min(1).optional(),
    });
    const input = schema.parse(request.body);

    // Hard rules enforced strictly on the server (Rules 2.22 & 2.23)
    if (input.role === 'administrator') {
      throw validationError('Rule 2.22: The Administrator column is locked all-on and cannot be changed.');
    }
    const lock = getHardRuleLock(input.role, input.feature);
    if (lock) {
      throw validationError(lock.reason);
    }

    const cell = await withTransaction(async (client) => {
      const curRes = await client.query<Record<string, unknown>>(
        `SELECT rp.level, rp.version, rp.updated_at, u.name AS updated_by_name
         FROM role_permissions rp
         LEFT JOIN staff u ON u.id = rp.updated_by
         WHERE rp.role = $1 AND rp.feature = $2
         FOR UPDATE OF rp`,
        [input.role, input.feature]
      );

      const oldLevel = curRes.rows[0]?.level ? String(curRes.rows[0].level) : 'off';
      const curVersion = curRes.rows[0] ? Number(curRes.rows[0].version) : 1;

      if (input.version !== undefined && curRes.rows[0] && curVersion !== input.version) {
        const changedBy = curRes.rows[0].updated_by_name ? String(curRes.rows[0].updated_by_name) : 'Someone else';
        const updatedAtIso = new Date(String(curRes.rows[0].updated_at)).toISOString();
        throw conflictError(
          changedBy,
          updatedAtIso,
          { role: input.role, feature: input.feature, level: oldLevel, version: curVersion },
          formatConflictMessage(changedBy, updatedAtIso)
        );
      }

      const updRes = await client.query<Record<string, unknown>>(
        `INSERT INTO role_permissions (role, feature, level, created_by, updated_by)
         VALUES ($1, $2, $3, $4, $4)
         ON CONFLICT (role, feature) DO UPDATE
           SET level = EXCLUDED.level,
               updated_at = now(),
               updated_by = $4,
               version = role_permissions.version + 1
         RETURNING role, feature, level, version`,
        [input.role, input.feature, input.level, ctx.user.id]
      );

      await writeAuditLog(client, {
        actorId: ctx.user.id,
        action: 'permission.updated',
        recordType: 'role_permission',
        recordId: `${input.role}:${input.feature}`,
        oldValues: { role: input.role, feature: input.feature, level: oldLevel },
        newValues: { role: input.role, feature: input.feature, level: input.level },
        ip: request.ip,
      });

      return {
        role: input.role,
        feature: input.feature,
        level: String(updRes.rows[0].level) as PermissionLevel,
        locked: false,
        lockReason: null,
        version: Number(updRes.rows[0].version),
      };
    });

    return cell;
  });

  // Ensure non-admin roles also exist cleanly in tests via import sanity check
  void NON_ADMIN_ROLES;

  // ---- Extra Access Grants (Section 3.4, 3.5, 3.8, accepted #1) ----
  app.get('/api/access-grants', async (request) => {
    requireAdmin(request.auth);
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
       ORDER BY g.revoked_at IS NOT NULL ASC, g.created_at DESC`
    );
    return { items: res.rows.map((r) => mapGrantRow(r, today)) };
  });

  app.post('/api/access-grants', async (request, reply) => {
    const ctx = requireAdmin(request.auth);
    const schema = z.object({
      staffId: z.string().uuid('Choose a team member.'),
      feature: GRANTABLE_FEATURE_ENUM,
      level: z.enum(['view', 'edit']),
      scopeType: z.enum(['firm', 'tree', 'team', 'clients']),
      scopeId: z.string().uuid().nullable().optional(),
      scopeLabel: z.string().trim().max(120).nullable().optional(),
      startsOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD format.').nullable().optional(),
      endsOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD format.').nullable().optional(),
      reason: z.string().trim().min(3, 'Enter a reason (at least 3 characters).').max(500),
    });
    const input = schema.parse(request.body);
    if (input.startsOn && input.endsOn && input.endsOn < input.startsOn) {
      throw validationError('The end date must be on or after the start date.', {
        endsOn: 'The end date must be on or after the start date.',
      });
    }

    const requestKey = getIdempotencyKey(request.headers);

    const outcome = await withTransaction(async (client) => {
      return withIdempotency(
        client,
        { key: requestKey, staffId: ctx.user.id, action: 'access_grant.create', statusCode: 201 },
        async () => {
          const staffRes = await client.query<{ id: string; name: string; role: Role; active: boolean }>(
            `SELECT id, name, role, active FROM staff WHERE id = $1`,
            [input.staffId]
          );
          if (staffRes.rows.length === 0 || !staffRes.rows[0].active) {
            throw validationError('Choose an active staff member.', { staffId: 'Choose an active staff member.' });
          }
          const target = staffRes.rows[0];

          // Enforce hard rules (Rule 3.8: no billing grant for Lead/Associate; #1: no tax/ID grant for Finance)
          const blockReason = isGrantBlockedByHardRule(target.role, input.feature as GrantableFeature);
          if (blockReason) {
            throw validationError(blockReason, { feature: blockReason });
          }

          const scopeLabel =
            input.scopeLabel?.trim() ||
            (input.scopeType === 'firm'
              ? 'Firm-wide'
              : input.scopeType === 'tree'
                ? 'Partner tree'
                : input.scopeType === 'team'
                  ? 'Team scope'
                  : 'Chosen clients');

          const insRes = await client.query<Record<string, unknown>>(
            `INSERT INTO access_grants (
               staff_id, feature, level, scope_type, scope_id, scope_label,
               starts_on, ends_on, reason, created_by, updated_by
             ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $10)
             RETURNING *`,
            [
              input.staffId,
              input.feature,
              input.level,
              input.scopeType,
              input.scopeId ?? null,
              scopeLabel,
              input.startsOn ?? null,
              input.endsOn ?? null,
              input.reason,
              ctx.user.id,
            ]
          );

          await writeAuditLog(client, {
            actorId: ctx.user.id,
            action: 'access_grant.created',
            recordType: 'access_grant',
            recordId: String(insRes.rows[0].id),
            newValues: {
              staffId: target.id,
              staffName: target.name,
              feature: input.feature,
              level: input.level,
              scopeType: input.scopeType,
              scopeLabel,
              startsOn: input.startsOn ?? null,
              endsOn: input.endsOn ?? null,
            },
            reason: input.reason,
            ip: request.ip,
          });

          return mapGrantRow({
            ...insRes.rows[0],
            staff_name: target.name,
            staff_role: target.role,
            created_by_name: ctx.user.name,
            revoked_by_name: null,
          });
        }
      );
    });

    if (outcome.replayed) reply.header('x-idempotent-replay', 'true');
    return reply.status(outcome.statusCode).send(outcome.result);
  });

  app.post('/api/access-grants/:id/revoke', async (request) => {
    const ctx = requireAdmin(request.auth);
    const params = z.object({ id: z.string().uuid() }).parse(request.params);
    const body = z
      .object({ reason: z.string().trim().max(500).optional() })
      .parse(request.body ?? {});

    const revoked = await withTransaction(async (client) => {
      const curRes = await client.query<Record<string, unknown>>(
        `SELECT g.*, s.name AS staff_name, s.role AS staff_role, cb.name AS created_by_name
         FROM access_grants g
         JOIN staff s ON s.id = g.staff_id
         LEFT JOIN staff cb ON cb.id = g.created_by
         WHERE g.id = $1
         FOR UPDATE OF g`,
        [params.id]
      );
      if (curRes.rows.length === 0) {
        throw notFoundError();
      }
      const cur = curRes.rows[0];
      if (cur.revoked_at) {
        return mapGrantRow({ ...cur, revoked_by_name: null });
      }

      const updRes = await client.query<Record<string, unknown>>(
        `UPDATE access_grants
         SET revoked_at = now(), revoked_by = $2, updated_at = now(), updated_by = $2, version = version + 1
         WHERE id = $1
         RETURNING *`,
        [params.id, ctx.user.id]
      );

      await writeAuditLog(client, {
        actorId: ctx.user.id,
        action: 'access_grant.revoked',
        recordType: 'access_grant',
        recordId: params.id,
        oldValues: {
          staffName: String(cur.staff_name),
          feature: String(cur.feature),
          revokedAt: null,
        },
        newValues: {
          staffName: String(cur.staff_name),
          feature: String(cur.feature),
          revokedAt: new Date(String(updRes.rows[0].revoked_at)).toISOString(),
        },
        reason: body.reason || 'Revoked by Administrator.',
        ip: request.ip,
      });

      return mapGrantRow({
        ...updRes.rows[0],
        staff_name: cur.staff_name,
        staff_role: cur.staff_role,
        created_by_name: cur.created_by_name,
        revoked_by_name: ctx.user.name,
      });
    });

    return revoked;
  });

  // ---- Audit Log (Admin only, add-only, paginated, global sort, safe CSV export) ----
  app.get('/api/audit', async (request) => {
    requireAdmin(request.auth);
    const query = z
      .object({
        q: z.string().trim().max(120).optional(),
        actorId: z.string().uuid().optional(),
        recordType: z.string().trim().max(80).optional(),
        from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
        to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
        page: z.coerce.number().int().min(1).default(1),
        pageSize: z.coerce.number().int().refine((n) => [25, 50, 100].includes(n)).default(50),
        sortDir: z.enum(['asc', 'desc']).default('desc'),
      })
      .parse(request.query);

    const where: string[] = [];
    const values: unknown[] = [];

    if (query.q) {
      values.push(`%${query.q}%`);
      where.push(
        `(a.action ILIKE $${values.length} OR a.record_type ILIKE $${values.length} OR COALESCE(a.reason, '') ILIKE $${values.length} OR COALESCE(u.name, '') ILIKE $${values.length})`
      );
    }
    if (query.actorId) {
      values.push(query.actorId);
      where.push(`a.actor_id = $${values.length}`);
    }
    if (query.recordType) {
      values.push(query.recordType);
      where.push(`a.record_type = $${values.length}`);
    }
    if (query.from) {
      values.push(query.from);
      where.push(`(a.at AT TIME ZONE 'America/New_York')::date >= $${values.length}::date`);
    }
    if (query.to) {
      values.push(query.to);
      where.push(`(a.at AT TIME ZONE 'America/New_York')::date <= $${values.length}::date`);
    }

    const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
    const countRes = await pool.query<{ total: string }>(
      `SELECT COUNT(*)::text AS total FROM audit_log a LEFT JOIN staff u ON u.id = a.actor_id ${whereSql}`,
      values
    );
    const total = Number(countRes.rows[0].total);

    const dir = query.sortDir === 'asc' ? 'ASC' : 'DESC';
    const offset = (query.page - 1) * query.pageSize;
    const listRes = await pool.query<Record<string, unknown>>(
      `SELECT a.*, u.name AS actor_name, u.role AS actor_role
       FROM audit_log a
       LEFT JOIN staff u ON u.id = a.actor_id
       ${whereSql}
       ORDER BY a.at ${dir}, a.id ${dir}
       LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
      [...values, query.pageSize, offset]
    );

    const items: AuditLogEntry[] = listRes.rows.map((r) => ({
      id: String(r.id),
      actorId: r.actor_id ? String(r.actor_id) : null,
      actorName: r.actor_name ? String(r.actor_name) : null,
      actorRole: (r.actor_role as Role | null) ?? null,
      action: String(r.action),
      recordType: String(r.record_type),
      recordId: String(r.record_id),
      oldValues: (r.old_values as Record<string, unknown> | null) ?? null,
      newValues: (r.new_values as Record<string, unknown> | null) ?? null,
      reason: r.reason ? String(r.reason) : null,
      at: new Date(String(r.at)).toISOString(),
    }));

    return { items, total, page: query.page, pageSize: query.pageSize };
  });

  app.get(
    '/api/audit/export',
    { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } },
    async (request, reply) => {
      const ctx = requireAdmin(request.auth);
      const res = await pool.query<Record<string, unknown>>(
        `SELECT a.at, u.name AS actor_name, u.role AS actor_role, a.action, a.record_type, a.record_id, a.reason
         FROM audit_log a
         LEFT JOIN staff u ON u.id = a.actor_id
         ORDER BY a.at DESC
         LIMIT 5000`
      );

      await writeAuditLog(pool, {
        actorId: ctx.user.id,
        action: 'export.audit_log',
        recordType: 'audit_log',
        recordId: 'csv_export',
        newValues: { rowCount: res.rows.length },
        ip: request.ip,
      });

      const header = ['Time (UTC)', 'Person', 'Role', 'Action', 'Record type', 'Record ID', 'Reason'];
      const lines = [
        header.map(escapeCsvCell).join(','),
        ...res.rows.map((r) =>
          [
            new Date(String(r.at)).toISOString(),
            r.actor_name ?? 'System',
            r.actor_role ?? '',
            r.action,
            r.record_type,
            r.record_id,
            r.reason ?? '',
          ]
            .map(escapeCsvCell)
            .join(',')
        ),
      ];

      reply
        .header('Content-Type', 'text/csv; charset=utf-8')
        .header('Content-Disposition', `attachment; filename="muse-mbt-audit-log-${todayInFirmTz()}.csv"`)
        .send(lines.join('\r\n'));
    }
  );

  // ---- Scheduled jobs (Admin only, Section 15.4) ----
  app.get('/api/jobs', async (request) => {
    requireAdmin(request.auth);
    const runsRes = await pool.query<Record<string, unknown>>(
      `SELECT * FROM job_runs ORDER BY started_at DESC LIMIT 50`
    );
    return {
      jobs: PHASE1_JOBS,
      runs: runsRes.rows.map(mapJobRun),
    };
  });

  app.post('/api/jobs/:job/run', async (request) => {
    const ctx = requireAdmin(request.auth);
    const params = z.object({ job: z.enum(['repeating_work', 'document_reminders', 'appointment_reminders', 'recurring_billing', 'access_expiry', 'cleanup']) }).parse(request.params);
    const body = z.object({ forceRerun: z.boolean().optional() }).parse(request.body ?? {});
    const res = await runJobOnceForDay(params.job as Phase1JobName, {
      forceRerun: body.forceRerun ?? true,
      actorId: ctx.user.id,
    });
    return res;
  });

  // ---- Honest connection status (Section 11.8) ----
  app.get('/api/adapters/status', async (request) => {
    requireAdmin(request.auth);
    return {
      items: [
        { key: 'email', name: 'Email', state: 'Simulated', detail: 'Records outbound emails without sending.' },
        { key: 'sms', name: 'SMS', state: 'Simulated', detail: 'Records outbound texts without sending.' },
        { key: 'signing', name: 'Agreement signing', state: 'Simulated', detail: 'Single-use demo links, not legally binding.' },
        { key: 'payments', name: 'Payments', state: 'Simulated', detail: 'Offline payment recording (check, cash, wire); online payments stay off.' },
        { key: 'quickbooks', name: 'QuickBooks', state: 'Not connected', detail: 'File export only after provider approval.' },
        { key: 'storage', name: 'Cloud file storage', state: 'Simulated', detail: 'Demo local storage; no virus scanning yet.' },
      ],
    };
  });

  await registerClientRoutes(app);
  await registerWorkRoutes(app);
  await registerDocumentRoutes(app);
  await registerDeadlineRoutes(app);
  await registerPayrollRoutes(app);
  await registerCalendarRoutes(app);
  await registerBillingRoutes(app);
  await registerReportRoutes(app);
  await registerFirmRoutes(app);
  await registerTaxRuleRoutes(app);
  await registerPayrollTaxRoutes(app);
  await registerSalesTaxRoutes(app);
  await registerTaxPlanningRoutes(app);

  // Optional static serving for built frontend
  const webDist = path.resolve(__dirname, '../../web/dist');
  if (opts?.enableStatic && fs.existsSync(webDist)) {
    await app.register(fastifyStatic, {
      root: webDist,
      prefix: '/',
    });
    app.setNotFoundHandler((request, reply) => {
      if (request.url.startsWith('/api/')) {
        return reply.status(404).send({
          code: 'not_found',
          message: "You don't have access to this page.",
        });
      }
      return reply.sendFile('index.html');
    });
  } else {
    app.setNotFoundHandler((_request, reply) => {
      return reply.status(404).send({
        code: 'not_found',
        message: "You don't have access to this page.",
      });
    });
  }

  return app;
}

import {
  FORBIDDEN_CUSTOM_FIELD_NAME_REGEX,
  canTransitionClientStatus,
  escapeCsvCell,
  todayInFirmTz,
  type ActivityEntry,
  type ClientStatus,
  type ClientType,
  type ContactLogEntry,
  type CustomFieldDef,
  type TagDef,
} from '@muse/shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { pool, withTransaction } from '../../db/pool.js';
import { encryptField } from '../../lib/crypto.js';
import {
  conflictError,
  forbiddenError,
  notFoundError,
  validationError,
} from '../../lib/errors.js';
import { redactBillingFields, requireAdmin, requireAuth, type AuthContext } from '../access/access.service.js';
import { formatConflictMessage, withIdempotency, writeAuditLog } from '../settings/audit.service.js';
import { generateUniqueClientPublicId, normalizeTaxId } from './client-id.js';
import {
  attachListRelations,
  buildClientScopeSql,
  checkDuplicateTaxId,
  computeMissingForActivation,
  computeTaxIdMatch,
  getClientDetail,
  wouldCreateOwnershipCycle,
  writeActivity,
} from './clients.service.js';

function getRequestKey(headers: Record<string, unknown>): string | undefined {
  const raw = headers['x-request-key'] ?? headers['idempotency-key'];
  return typeof raw === 'string' && raw.trim().length > 0 ? raw.trim().slice(0, 128) : undefined;
}

async function assertClientInScope(ctx: AuthContext, clientId: string, clientDb = pool) {
  const scope = buildClientScopeSql(ctx, 2, 'c');
  const res = await clientDb.query<Record<string, unknown>>(
    `SELECT c.* FROM clients c WHERE c.id = $1::uuid AND c.deleted_at IS NULL AND ${scope.sql}`,
    [clientId, ...scope.params]
  );
  if (res.rows.length === 0) throw notFoundError();
  return res.rows[0];
}

function canEditClients(ctx: AuthContext): boolean {
  return ['administrator', 'partner', 'lead'].includes(ctx.user.role) || ctx.effectivePermissions.edit_client_details === 'edit';
}

function canCreateClients(ctx: AuthContext): boolean {
  return ['administrator', 'partner', 'lead'].includes(ctx.user.role);
}

function canActivateClient(ctx: AuthContext, clientPartnerId: string): boolean {
  if (ctx.user.role === 'administrator') return true;
  if (ctx.user.role === 'partner' && clientPartnerId === ctx.user.id) return true;
  return false;
}

export async function registerClientRoutes(app: FastifyInstance): Promise<void> {
  // ---- Global Search (Ctrl/Cmd + K, Rule 5.2: never full SSN/EIN) ----
  app.get('/api/search', async (request) => {
    const ctx = requireAuth(request.auth);
    const { q } = z.object({ q: z.string().trim().max(120).default('') }).parse(request.query);
    if (q.length < 2) return { clients: [], documents: [], projects: [] };

    const scope = buildClientScopeSql(ctx, 2, 'c');
    const res = await pool.query<Record<string, unknown>>(
      `SELECT c.id, c.public_id, c.display_name, c.type, c.status
       FROM clients c
       WHERE c.deleted_at IS NULL
         AND ${scope.sql}
         AND (c.display_name ILIKE $1 OR c.legal_name ILIKE $1 OR c.public_id ILIKE $1)
       ORDER BY c.display_name ASC
       LIMIT 5`,
      [`%${q}%`, ...scope.params]
    );
    const docRes = await pool.query<Record<string, unknown>>(
      `SELECT d.id, d.display_name, d.doc_type, d.folder_year, c.display_name AS client_name
       FROM documents d JOIN clients c ON c.id = d.client_id
       WHERE d.deleted_at IS NULL AND c.deleted_at IS NULL AND ${scope.sql}
         AND (d.display_name ILIKE $1 OR c.display_name ILIKE $1)
       ORDER BY d.updated_at DESC
       LIMIT 5`,
      [`%${q}%`, ...scope.params]
    );
    const projRes = await pool.query<Record<string, unknown>>(
      `SELECT p.id, p.name, c.display_name AS client_name
       FROM projects p LEFT JOIN clients c ON c.id = p.client_id
       WHERE p.deleted_at IS NULL AND (p.client_id IS NULL OR ${scope.sql})
         AND (p.name ILIKE $1 OR COALESCE(c.display_name,'') ILIKE $1)
       ORDER BY p.updated_at DESC
       LIMIT 5`,
      [`%${q}%`, ...scope.params]
    );
    let invoices: Array<{ id: string; invoiceNumber: string; clientName: string; status: string }> = [];
    if (['administrator', 'partner', 'finance'].includes(ctx.user.role)) {
      const invScope = ctx.user.role === 'finance' ? { sql: 'c.activated_at IS NOT NULL', params: [] as unknown[] } : scope;
      const invRes = await pool.query<Record<string, unknown>>(
        `SELECT i.id, i.invoice_number, i.status, c.display_name AS client_name
         FROM invoices i JOIN clients c ON c.id = i.client_id
         WHERE c.deleted_at IS NULL AND ${invScope.sql}
           AND (i.invoice_number ILIKE $1 OR c.display_name ILIKE $1)
         ORDER BY i.issue_date DESC
         LIMIT 5`,
        [`%${q}%`, ...invScope.params]
      );
      invoices = invRes.rows.map((r) => ({
        id: String(r.id),
        invoiceNumber: String(r.invoice_number),
        clientName: String(r.client_name),
        status: String(r.status),
      }));
    }

    return {
      clients: res.rows.map((r) => ({
        id: String(r.id),
        publicId: String(r.public_id),
        displayName: String(r.display_name),
        type: String(r.type),
        status: String(r.status),
      })),
      documents: docRes.rows.map((d) => ({
        id: String(d.id),
        displayName: String(d.display_name),
        docType: String(d.doc_type),
        folderLabel: d.folder_year === null ? 'Registration Papers' : String(d.folder_year),
        clientName: String(d.client_name),
      })),
      projects: projRes.rows.map((p) => ({
        id: String(p.id),
        name: String(p.name),
        clientName: p.client_name ? String(p.client_name) : 'Internal',
      })),
      invoices,
    };
  });

  // ---- Clients Directory & Search-First (Section 8.1) ----
  app.get('/api/clients', async (request) => {
    const ctx = requireAuth(request.auth);
    const query = z
      .object({
        q: z.string().trim().max(120).optional(),
        favoritesOnly: z.enum(['true', 'false']).optional(),
        recentsOnly: z.enum(['true', 'false']).optional(),
        status: z.string().optional(),
        type: z.enum(['individual', 'business']).optional(),
        partnerId: z.string().uuid().optional(),
        leadId: z.string().uuid().optional(),
        groupId: z.string().uuid().optional(),
        tagId: z.string().uuid().optional(),
        filingState: z.string().length(2).optional(),
        missingOnly: z.enum(['true', 'false']).optional(),
        sortBy: z.enum(['name', 'public_id', 'status', 'partner', 'lead', 'type']).default('name'),
        sortDir: z.enum(['asc', 'desc']).default('asc'),
        page: z.coerce.number().int().min(1).default(1),
        pageSize: z.coerce.number().int().refine((n) => [25, 50, 100].includes(n)).default(50),
      })
      .parse(request.query);

    const params: unknown[] = [ctx.user.id];
    const scope = buildClientScopeSql(ctx, params.length + 1, 'c');
    params.push(...scope.params);

    const where: string[] = ['c.deleted_at IS NULL', scope.sql];

    if (query.q) {
      params.push(`%${query.q}%`);
      const p = `$${params.length}`;
      where.push(`(c.display_name ILIKE ${p} OR c.legal_name ILIKE ${p} OR c.public_id ILIKE ${p})`);
    }
    if (query.favoritesOnly === 'true') {
      where.push(`EXISTS (SELECT 1 FROM favorites f WHERE f.staff_id = $1 AND f.client_id = c.id)`);
    }
    if (query.recentsOnly === 'true') {
      where.push(`EXISTS (SELECT 1 FROM recent_clients rc WHERE rc.staff_id = $1 AND rc.client_id = c.id)`);
    }
    if (query.status) {
      const statuses = query.status.split(',').filter((s) => ['onboarding', 'active', 'on_hold', 'inactive', 'terminated', 'archived'].includes(s));
      if (statuses.length > 0) {
        params.push(statuses);
        where.push(`c.status = ANY($${params.length}::text[])`);
      }
    }
    if (query.type) {
      params.push(query.type);
      where.push(`c.type = $${params.length}`);
    }
    if (query.partnerId) {
      params.push(query.partnerId);
      where.push(`c.partner_id = $${params.length}`);
    }
    if (query.leadId) {
      params.push(query.leadId);
      where.push(`c.lead_id = $${params.length}`);
    }
    if (query.groupId) {
      params.push(query.groupId);
      where.push(`EXISTS (SELECT 1 FROM client_group_members gm WHERE gm.group_id = $${params.length} AND gm.client_id = c.id)`);
    }
    if (query.tagId) {
      params.push(query.tagId);
      where.push(`EXISTS (SELECT 1 FROM taggings tg WHERE tg.record_type = 'client' AND tg.record_id = c.id AND tg.tag_id = $${params.length})`);
    }
    if (query.filingState) {
      params.push(query.filingState.toUpperCase());
      where.push(`EXISTS (SELECT 1 FROM client_filing_states fs WHERE fs.client_id = c.id AND fs.state = $${params.length})`);
    }
    if (query.missingOnly === 'true') {
      where.push(`(c.tax_id_encrypted IS NULL OR NOT EXISTS (SELECT 1 FROM client_filing_states fs WHERE fs.client_id = c.id) OR NOT EXISTS (SELECT 1 FROM client_contacts cc WHERE cc.client_id = c.id AND cc.is_primary = true))`);
    }

    const whereSql = `WHERE ${where.join(' AND ')}`;
    // Ensure $1 is typed for PostgreSQL even when countRes doesn't use favorites subquery
    const countRes = await pool.query<{ total: string }>(
      `SELECT COUNT(*)::text AS total FROM clients c ${whereSql} AND ($1::uuid IS NOT NULL OR TRUE)`,
      params
    );
    const total = Number(countRes.rows[0].total);

    const sortMap: Record<string, string> = {
      name: 'lower(c.display_name)',
      public_id: 'c.public_id',
      status: 'c.status',
      partner: 'lower(p.name)',
      lead: 'lower(l.name)',
      type: 'c.type',
    };
    const dir = query.sortDir === 'desc' ? 'DESC' : 'ASC';
    const orderBy =
      query.recentsOnly === 'true'
        ? `(SELECT rc.viewed_at FROM recent_clients rc WHERE rc.staff_id = $1 AND rc.client_id = c.id) DESC NULLS LAST`
        : `${sortMap[query.sortBy]} ${dir}, c.id ASC`;

    const offset = (query.page - 1) * query.pageSize;
    const listRes = await pool.query<Record<string, unknown>>(
      `SELECT c.id, c.public_id, c.type, c.legal_name, c.display_name, c.status,
              c.partner_id, p.name AS partner_name,
              c.lead_id, l.name AS lead_name,
              EXISTS (SELECT 1 FROM favorites f WHERE f.staff_id = $1 AND f.client_id = c.id) AS is_favorite,
              ((CASE WHEN c.tax_id_encrypted IS NULL THEN 1 ELSE 0 END)
               + (CASE WHEN NOT EXISTS (SELECT 1 FROM client_filing_states fs WHERE fs.client_id = c.id) THEN 1 ELSE 0 END)
               + (CASE WHEN NOT EXISTS (SELECT 1 FROM client_contacts cc WHERE cc.client_id = c.id AND cc.is_primary = true) THEN 1 ELSE 0 END)) AS missing_count
       FROM clients c
       JOIN staff p ON p.id = c.partner_id
       JOIN staff l ON l.id = c.lead_id
       ${whereSql}
       ORDER BY ${orderBy}
       LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, query.pageSize, offset]
    );

    const items = await attachListRelations(pool, listRes.rows);
    return { items, total, page: query.page, pageSize: query.pageSize };
  });

  // ---- Export Clients CSV (Rule 5.10 & 16.1: NO full tax IDs, formula-safe, logged) ----
  app.get(
    '/api/clients/export',
    { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } },
    async (request, reply) => {
      const ctx = requireAuth(request.auth);
      if (ctx.user.role === 'associate') throw forbiddenError();

      const scope = buildClientScopeSql(ctx, 1, 'c');
      const res = await pool.query<Record<string, unknown>>(
        `SELECT c.public_id, c.display_name, c.legal_name, c.type, c.status,
                p.name AS partner_name, l.name AS lead_name, c.year_end_month, c.year_end_day,
                c.accounting_software
         FROM clients c
         JOIN staff p ON p.id = c.partner_id
         JOIN staff l ON l.id = c.lead_id
         WHERE c.deleted_at IS NULL AND ${scope.sql}
         ORDER BY lower(c.display_name) ASC`,
        scope.params
      );

      await writeAuditLog(pool, {
        actorId: ctx.user.id,
        action: 'export.clients',
        recordType: 'client',
        recordId: 'csv_export',
        newValues: { rowCount: res.rows.length },
        ip: request.ip,
      });

      const header = ['Client ID', 'Display name', 'Legal name', 'Type', 'Status', 'Partner', 'Team Lead', 'Year-end', 'Accounting software'];
      const lines = [
        header.map(escapeCsvCell).join(','),
        ...res.rows.map((r) =>
          [
            r.public_id,
            r.display_name,
            r.legal_name,
            r.type,
            r.status,
            r.partner_name,
            r.lead_name,
            `${r.year_end_month}/${r.year_end_day}`,
            r.accounting_software ?? '',
          ]
            .map(escapeCsvCell)
            .join(',')
        ),
      ];

      reply
        .header('Content-Type', 'text/csv; charset=utf-8')
        .header('Content-Disposition', `attachment; filename="muse-mbt-clients-${todayInFirmTz()}.csv"`)
        .send(lines.join('\r\n'));
    }
  );

  // ---- Bulk Client Actions (Section 8.4) ----
  app.post('/api/clients/bulk', async (request) => {
    const ctx = requireAuth(request.auth);
    if (!['administrator', 'partner', 'lead'].includes(ctx.user.role)) throw forbiddenError();

    const schema = z.object({
      clientIds: z.array(z.string().uuid()).min(1).max(200),
      action: z.enum(['add_tag', 'add_to_group', 'change_lead']),
      tagId: z.string().uuid().optional(),
      groupId: z.string().uuid().optional(),
      leadId: z.string().uuid().optional(),
    });
    const input = schema.parse(request.body);

    return withTransaction(async (client) => {
      const scope = buildClientScopeSql(ctx, 2, 'c');
      const allowedRes = await client.query<{ id: string }>(
        `SELECT c.id FROM clients c WHERE c.id = ANY($1::uuid[]) AND c.deleted_at IS NULL AND ${scope.sql}`,
        [input.clientIds, ...scope.params]
      );
      const allowedIds = allowedRes.rows.map((r) => r.id);
      const skipped = input.clientIds.length - allowedIds.length;

      if (allowedIds.length === 0) {
        return { changed: 0, skipped };
      }

      if (input.action === 'add_tag') {
        if (!input.tagId) throw validationError('Choose a tag to apply.');
        for (const cid of allowedIds) {
          await client.query(
            `INSERT INTO taggings (tag_id, record_type, record_id, created_by, updated_by)
             VALUES ($1, 'client', $2, $3, $3)
             ON CONFLICT (tag_id, record_type, record_id) DO NOTHING`,
            [input.tagId, cid, ctx.user.id]
          );
        }
      } else if (input.action === 'add_to_group') {
        if (!input.groupId) throw validationError('Choose a group.');
        for (const cid of allowedIds) {
          await client.query(
            `INSERT INTO client_group_members (group_id, client_id, created_by, updated_by)
             VALUES ($1, $2, $3, $3)
             ON CONFLICT (group_id, client_id) DO NOTHING`,
            [input.groupId, cid, ctx.user.id]
          );
        }
      } else if (input.action === 'change_lead') {
        if (!input.leadId) throw validationError('Choose a Team Lead.');
        await client.query(
          `UPDATE clients SET lead_id = $2, updated_at = now(), updated_by = $3, version = version + 1
           WHERE id = ANY($1::uuid[])`,
          [allowedIds, input.leadId, ctx.user.id]
        );
      }

      await writeAuditLog(client, {
        actorId: ctx.user.id,
        action: `clients.bulk.${input.action}`,
        recordType: 'client',
        recordId: `${allowedIds.length}_clients`,
        newValues: { action: input.action, changed: allowedIds.length, skipped },
        ip: request.ip,
      });

      return { changed: allowedIds.length, skipped };
    });
  });

  // ---- Create Client Draft (Onboarding Step 1, Rule 2.2, 2.5, 8.8) ----
  app.post('/api/clients', async (request, reply) => {
    const ctx = requireAuth(request.auth);
    if (!canCreateClients(ctx)) throw forbiddenError();

    const schema = z.object({
      type: z.enum(['individual', 'business']),
      legalName: z.string().trim().min(2, 'Enter a legal name.').max(200),
      displayName: z.string().trim().max(200).optional(),
      entityType: z.string().trim().max(60).nullable().optional(),
      partnerId: z.string().uuid().optional(),
      leadId: z.string().uuid().optional(),
    });
    const input = schema.parse(request.body);
    const requestKey = getRequestKey(request.headers);

    const outcome = await withTransaction(async (client) => {
      return withIdempotency(
        client,
        { key: requestKey, staffId: ctx.user.id, action: 'client.create', statusCode: 201 },
        async () => {
          let partnerId = input.partnerId;
          let leadId = input.leadId;

          if (ctx.user.role === 'lead') {
            leadId = ctx.user.id;
            partnerId = ctx.user.managerId ?? partnerId;
          } else if (ctx.user.role === 'partner') {
            partnerId = ctx.user.id;
            if (!leadId) {
              const lRes = await client.query<{ id: string }>(
                `SELECT id FROM staff WHERE role = 'lead' AND manager_id = $1 AND active = true ORDER BY name LIMIT 1`,
                [ctx.user.id]
              );
              leadId = lRes.rows[0]?.id;
            }
          }

          if (!partnerId || !leadId) {
            const pRes = await client.query<{ id: string }>(
              `SELECT id FROM staff WHERE role = 'partner' AND active = true ORDER BY name LIMIT 1`
            );
            partnerId = partnerId ?? pRes.rows[0]?.id;
            const lRes = await client.query<{ id: string }>(
              `SELECT id FROM staff WHERE role = 'lead' AND manager_id = $1 AND active = true ORDER BY name LIMIT 1`,
              [partnerId]
            );
            leadId = leadId ?? lRes.rows[0]?.id;
          }
          if (!partnerId || !leadId) {
            throw validationError('Assign both a Partner and a Team Lead before creating a client.');
          }

          const displayName = input.displayName?.trim() || input.legalName;
          const publicId = await generateUniqueClientPublicId(client, input.legalName);

          const ins = await client.query<Record<string, unknown>>(
            `INSERT INTO clients (
               public_id, type, legal_name, display_name, status, entity_type,
               partner_id, lead_id, onboarding_step, created_by, updated_by
             ) VALUES ($1, $2, $3, $4, 'onboarding', $5, $6, $7, 1, $8, $8)
             RETURNING *`,
            [publicId, input.type, input.legalName, displayName, input.entityType ?? null, partnerId, leadId, ctx.user.id]
          );
          const cid = String(ins.rows[0].id);

          // Populate Partner & Lead client_team places
          await client.query(
            `INSERT INTO client_team (client_id, place, staff_id, created_by, updated_by)
             VALUES ($1, 'partner', $2, $4, $4), ($1, 'lead', $3, $4, $4)`,
            [cid, partnerId, leadId, ctx.user.id]
          );

          await writeActivity(client, {
            clientId: cid,
            actorId: ctx.user.id,
            kind: 'client_created',
            summary: `${ctx.user.name} started onboarding draft (${publicId}).`,
            recordType: 'client',
            recordId: cid,
          });
          await writeAuditLog(client, {
            actorId: ctx.user.id,
            action: 'client.created',
            recordType: 'client',
            recordId: cid,
            newValues: { publicId, legalName: input.legalName, type: input.type, status: 'onboarding' },
            ip: request.ip,
          });

          return getClientDetail(client, ctx, cid);
        }
      );
    });

    if (outcome.replayed) reply.header('x-idempotent-replay', 'true');
    return reply.status(outcome.statusCode).send(outcome.result);
  });

  // ---- Get Single Client (records recent view) ----
  app.get('/api/clients/:id', async (request) => {
    const ctx = requireAuth(request.auth);
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    const detail = await getClientDetail(pool, ctx, id);
    if (!detail) throw notFoundError();

    // Update recent_clients asynchronously (best-effort)
    await pool.query(
      `INSERT INTO recent_clients (staff_id, client_id, viewed_at, created_by, updated_by)
       VALUES ($1, $2, now(), $1, $1)
       ON CONFLICT (staff_id, client_id) DO UPDATE SET viewed_at = now(), updated_at = now()`,
      [ctx.user.id, id]
    );

    return redactBillingFields(ctx.user.role, detail);
  });

  // ---- Edit Client Details / Onboarding Steps 1, 3, 4, 5 (optimistic locking) ----
  app.patch('/api/clients/:id', async (request) => {
    const ctx = requireAuth(request.auth);
    if (!canEditClients(ctx)) throw forbiddenError();
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);

    const schema = z.object({
      legalName: z.string().trim().min(2).max(200).optional(),
      displayName: z.string().trim().min(1).max(200).optional(),
      entityType: z.string().trim().max(60).nullable().optional(),
      taxReturnType: z.string().trim().max(60).nullable().optional(),
      taxId: z.string().trim().max(32).nullable().optional(),
      yearEndMonth: z.number().int().min(1).max(12).optional(),
      yearEndDay: z.number().int().min(1).max(31).optional(),
      accountingSoftware: z.string().trim().max(80).nullable().optional(),
      contactMethod: z.enum(['email', 'phone', 'sms']).optional(),
      requestedServices: z.array(z.string().max(120)).max(25).optional(),
      personalTaxEnrolled: z.boolean().optional(),
      onboardingStep: z.number().int().min(1).max(7).optional(),
      partnerId: z.string().uuid().optional(),
      leadId: z.string().uuid().optional(),
      version: z.number().int().min(1),
    });
    const input = schema.parse(request.body);

    const updated = await withTransaction(async (client) => {
      const cur = await assertClientInScope(ctx, id, client as unknown as typeof pool);
      const curVersion = Number(cur.version);
      if (curVersion !== input.version) {
        const uRes = await client.query<{ name: string }>(`SELECT name FROM staff WHERE id = $1`, [cur.updated_by]);
        const changedBy = uRes.rows[0]?.name ?? 'Someone else';
        const latest = await getClientDetail(client, ctx, id);
        throw conflictError(
          changedBy,
          new Date(String(cur.updated_at)).toISOString(),
          latest,
          formatConflictMessage(changedBy, new Date(String(cur.updated_at)).toISOString())
        );
      }

      const type = cur.type as ClientType;
      let taxIdEncrypted = cur.tax_id_encrypted ? String(cur.tax_id_encrypted) : null;
      let taxIdMatch = cur.tax_id_match ? String(cur.tax_id_match) : null;
      let taxIdLast4 = cur.tax_id_last4 ? String(cur.tax_id_last4) : null;

      if (input.taxId !== undefined && input.taxId !== null && input.taxId.trim() !== '') {
        const digits = normalizeTaxId(input.taxId);
        if (digits.length !== 9) {
          throw validationError(
            type === 'individual' ? 'Enter a 9-digit SSN.' : 'Enter a 9-digit EIN.',
            { taxId: type === 'individual' ? 'Enter a 9-digit SSN.' : 'Enter a 9-digit EIN.' }
          );
        }
        // Rule 2.6: Reject duplicates with generic message revealing NO client outside scope
        const isDup = await checkDuplicateTaxId(client, type, digits, id);
        if (isDup) {
          throw validationError(
            'A client with this SSN or EIN already exists. Ask the Administrator to check.',
            { taxId: 'A client with this SSN or EIN already exists. Ask the Administrator to check.' }
          );
        }
        taxIdEncrypted = encryptField(digits);
        taxIdMatch = computeTaxIdMatch(type, digits);
        taxIdLast4 = digits.slice(-4);
      }

      await client.query(
        `UPDATE clients SET
           legal_name = COALESCE($2, legal_name),
           display_name = COALESCE($3, display_name),
           entity_type = CASE WHEN $4::boolean THEN $5 ELSE entity_type END,
           tax_return_type = CASE WHEN $6::boolean THEN $7 ELSE tax_return_type END,
           tax_id_encrypted = $8,
           tax_id_match = $9,
           tax_id_last4 = $10,
           year_end_month = COALESCE($11, year_end_month),
           year_end_day = COALESCE($12, year_end_day),
           accounting_software = CASE WHEN $13::boolean THEN $14 ELSE accounting_software END,
           contact_method = COALESCE($15, contact_method),
           requested_services = COALESCE($16::text[], requested_services),
           personal_tax_enrolled = COALESCE($17, personal_tax_enrolled),
           onboarding_step = GREATEST(onboarding_step, COALESCE($18, onboarding_step)),
           partner_id = COALESCE($19, partner_id),
           lead_id = COALESCE($20, lead_id),
           updated_at = now(),
           updated_by = $21,
           version = version + 1
         WHERE id = $1`,
        [
          id,
          input.legalName ?? null,
          input.displayName ?? null,
          input.entityType !== undefined,
          input.entityType ?? null,
          input.taxReturnType !== undefined,
          input.taxReturnType ?? null,
          taxIdEncrypted,
          taxIdMatch,
          taxIdLast4,
          input.yearEndMonth ?? null,
          input.yearEndDay ?? null,
          input.accountingSoftware !== undefined,
          input.accountingSoftware ?? null,
          input.contactMethod ?? null,
          input.requestedServices ?? null,
          input.personalTaxEnrolled ?? null,
          input.onboardingStep ?? null,
          input.partnerId ?? null,
          input.leadId ?? null,
          ctx.user.id,
        ]
      );

      // Keep client_team partner/lead synced
      if (input.partnerId) {
        await client.query(
          `INSERT INTO client_team (client_id, place, staff_id, created_by, updated_by)
           VALUES ($1, 'partner', $2, $3, $3)
           ON CONFLICT (client_id, place) DO UPDATE SET staff_id = EXCLUDED.staff_id, updated_at = now(), updated_by = $3`,
          [id, input.partnerId, ctx.user.id]
        );
      }
      if (input.leadId) {
        await client.query(
          `INSERT INTO client_team (client_id, place, staff_id, created_by, updated_by)
           VALUES ($1, 'lead', $2, $3, $3)
           ON CONFLICT (client_id, place) DO UPDATE SET staff_id = EXCLUDED.staff_id, updated_at = now(), updated_by = $3`,
          [id, input.leadId, ctx.user.id]
        );
      }

      await writeAuditLog(client, {
        actorId: ctx.user.id,
        action: 'client.updated',
        recordType: 'client',
        recordId: id,
        newValues: {
          legalName: input.legalName,
          displayName: input.displayName,
          taxIdChanged: Boolean(input.taxId),
          onboardingStep: input.onboardingStep,
        },
        ip: request.ip,
      });

      return getClientDetail(client, ctx, id);
    });

    return updated;
  });

  // ---- Submit Lead Draft for Partner Activation (Section 8.8) ----
  app.post('/api/clients/:id/submit', async (request) => {
    const ctx = requireAuth(request.auth);
    if (!['administrator', 'partner', 'lead'].includes(ctx.user.role)) throw forbiddenError();
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);

    return withTransaction(async (client) => {
      const cur = await assertClientInScope(ctx, id, client as unknown as typeof pool);
      if (cur.status !== 'onboarding') {
        throw validationError('Only clients in Onboarding can be submitted for activation.');
      }
      await client.query(
        `UPDATE clients SET submitted_for_approval_at = now(), onboarding_step = 7, updated_at = now(), updated_by = $2, version = version + 1 WHERE id = $1`,
        [id, ctx.user.id]
      );
      await writeActivity(client, {
        clientId: id,
        actorId: ctx.user.id,
        kind: 'onboarding_submitted',
        summary: `${ctx.user.name} submitted this client for activation.`,
        recordType: 'client',
        recordId: id,
      });
      await writeAuditLog(client, {
        actorId: ctx.user.id,
        action: 'client.submitted_for_activation',
        recordType: 'client',
        recordId: id,
        ip: request.ip,
      });
      return getClientDetail(client, ctx, id);
    });
  });

  // ---- Activate Client (Rule 2.6, 8.3, 8.8) ----
  app.post('/api/clients/:id/activate', async (request) => {
    const ctx = requireAuth(request.auth);
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);

    return withTransaction(async (client) => {
      const cur = await assertClientInScope(ctx, id, client as unknown as typeof pool);
      if (!canActivateClient(ctx, String(cur.partner_id))) {
        throw forbiddenError('Only the Administrator or this client’s Partner can activate a client.');
      }
      if (cur.status !== 'onboarding') {
        throw validationError('Only clients in Onboarding can be activated.');
      }

      const missing = await computeMissingForActivation(client, cur);
      if (missing.length > 0) {
        const list = missing.map((m) => m.label).join(', ');
        throw validationError(`Add these before activating: ${list}`);
      }

      await client.query(
        `UPDATE clients
         SET status = 'active', activated_at = now(), activated_by = $2, onboarding_step = 7,
             updated_at = now(), updated_by = $2, version = version + 1
         WHERE id = $1`,
        [id, ctx.user.id]
      );
      await writeActivity(client, {
        clientId: id,
        actorId: ctx.user.id,
        kind: 'status_changed',
        summary: `${ctx.user.name} activated this client.`,
        recordType: 'client',
        recordId: id,
      });
      await writeAuditLog(client, {
        actorId: ctx.user.id,
        action: 'client.activated',
        recordType: 'client',
        recordId: id,
        oldValues: { status: 'onboarding' },
        newValues: { status: 'active' },
        ip: request.ip,
      });

      return getClientDetail(client, ctx, id);
    });
  });

  // ---- Status Transition (exact Section 14.3 matrix) ----
  app.post('/api/clients/:id/status', async (request) => {
    const ctx = requireAuth(request.auth);
    if (!canEditClients(ctx)) throw forbiddenError();
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    const schema = z.object({
      status: z.enum(['onboarding', 'active', 'on_hold', 'inactive', 'terminated', 'archived']),
      reason: z.string().trim().max(500).optional(),
    });
    const input = schema.parse(request.body);

    return withTransaction(async (client) => {
      const cur = await assertClientInScope(ctx, id, client as unknown as typeof pool);
      const from = cur.status as ClientStatus;
      const check = canTransitionClientStatus(from, input.status, ctx.user.role);
      if (!check.allowed) throw validationError(check.error ?? 'Status move is not allowed.');
      if (check.needsReason && (!input.reason || input.reason.trim().length < 3)) {
        throw validationError('Enter a reason for this status change.', { reason: 'Enter a reason.' });
      }
      if (from === 'onboarding' && input.status === 'active') {
        if (!canActivateClient(ctx, String(cur.partner_id))) {
          throw forbiddenError('Only the Administrator or this client’s Partner can activate a client.');
        }
        const missing = await computeMissingForActivation(client, cur);
        if (missing.length > 0) {
          throw validationError(`Add these before activating: ${missing.map((m) => m.label).join(', ')}`);
        }
      }

      await client.query(
        `UPDATE clients
         SET status = $2,
             activated_at = CASE WHEN $2 = 'active' AND activated_at IS NULL THEN now() ELSE activated_at END,
             activated_by = CASE WHEN $2 = 'active' AND activated_by IS NULL THEN $3 ELSE activated_by END,
             ended_reason = COALESCE($4, ended_reason),
             updated_at = now(), updated_by = $3, version = version + 1
         WHERE id = $1`,
        [id, input.status, ctx.user.id, input.reason ?? null]
      );
      await writeActivity(client, {
        clientId: id,
        actorId: ctx.user.id,
        kind: 'status_changed',
        summary: `${ctx.user.name} changed status from ${from} to ${input.status}${input.reason ? `: ${input.reason}` : '.'}`,
        recordType: 'client',
        recordId: id,
      });
      await writeAuditLog(client, {
        actorId: ctx.user.id,
        action: 'client.status_changed',
        recordType: 'client',
        recordId: id,
        oldValues: { status: from },
        newValues: { status: input.status },
        reason: input.reason ?? null,
        ip: request.ip,
      });

      return getClientDetail(client, ctx, id);
    });
  });

  // ---- Toggle Favorite ----
  app.post('/api/clients/:id/favorite', async (request) => {
    const ctx = requireAuth(request.auth);
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    await assertClientInScope(ctx, id);

    const existing = await pool.query(
      `SELECT 1 FROM favorites WHERE staff_id = $1 AND client_id = $2`,
      [ctx.user.id, id]
    );
    if (existing.rows.length > 0) {
      await pool.query(`DELETE FROM favorites WHERE staff_id = $1 AND client_id = $2`, [ctx.user.id, id]);
      return { isFavorite: false };
    }
    await pool.query(
      `INSERT INTO favorites (staff_id, client_id, created_by, updated_by) VALUES ($1, $2, $1, $1)`,
      [ctx.user.id, id]
    );
    return { isFavorite: true };
  });

  // ---- Contacts, Addresses, Filing States, Team, Payment Auth, Custom Values ----
  app.put('/api/clients/:id/contacts', async (request) => {
    const ctx = requireAuth(request.auth);
    if (!canEditClients(ctx)) throw forbiddenError();
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    const schema = z.object({
      contacts: z.array(
        z.object({
          name: z.string().trim().min(1).max(120),
          relationship: z.string().trim().max(80).default('Primary'),
          email: z.string().trim().email('Enter a valid email address.').or(z.literal('')).nullable().optional(),
          mobile: z.string().trim().max(40).nullable().optional(),
          isPrimary: z.boolean().default(false),
          isRegisteredSigner: z.boolean().default(false),
          smsConsent: z.boolean().optional(),
        })
      ).min(1).max(20),
    });
    const { contacts } = schema.parse(request.body);

    // Guarantee exactly one primary contact
    const primaryIdx = contacts.findIndex((c) => c.isPrimary);
    const normalized = contacts.map((c, idx) => ({
      ...c,
      isPrimary: primaryIdx >= 0 ? idx === primaryIdx : idx === 0,
    }));

    return withTransaction(async (client) => {
      await assertClientInScope(ctx, id, client as unknown as typeof pool);
      await client.query(`DELETE FROM client_contacts WHERE client_id = $1`, [id]);
      for (const c of normalized) {
        await client.query(
          `INSERT INTO client_contacts (client_id, name, relationship, email, mobile, is_primary, is_registered_signer, sms_consent_at, created_by, updated_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $9)`,
          [
            id,
            c.name,
            c.relationship,
            c.email ? c.email : null,
            c.mobile ? c.mobile : null,
            c.isPrimary,
            c.isRegisteredSigner,
            c.smsConsent ? new Date() : null,
            ctx.user.id,
          ]
        );
      }
      await writeAuditLog(client, {
        actorId: ctx.user.id,
        action: 'client.contacts_updated',
        recordType: 'client',
        recordId: id,
        newValues: { count: normalized.length },
        ip: request.ip,
      });
      return getClientDetail(client, ctx, id);
    });
  });

  app.put('/api/clients/:id/addresses', async (request) => {
    const ctx = requireAuth(request.auth);
    if (!canEditClients(ctx)) throw forbiddenError();
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    const schema = z.object({
      addresses: z.array(
        z.object({
          kind: z.enum(['mailing', 'business', 'home']),
          line1: z.string().trim().min(1).max(200),
          line2: z.string().trim().max(200).nullable().optional(),
          city: z.string().trim().min(1).max(100),
          state: z.string().trim().length(2),
          zip: z.string().trim().min(3).max(20),
        })
      ).max(10),
    });
    const { addresses } = schema.parse(request.body);

    return withTransaction(async (client) => {
      await assertClientInScope(ctx, id, client as unknown as typeof pool);
      await client.query(`DELETE FROM client_addresses WHERE client_id = $1`, [id]);
      for (const a of addresses) {
        await client.query(
          `INSERT INTO client_addresses (client_id, kind, line1, line2, city, state, zip, created_by, updated_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $8)`,
          [id, a.kind, a.line1, a.line2 ?? null, a.city, a.state.toUpperCase(), a.zip, ctx.user.id]
        );
      }
      return getClientDetail(client, ctx, id);
    });
  });

  app.put('/api/clients/:id/filing-states', async (request) => {
    const ctx = requireAuth(request.auth);
    if (!canEditClients(ctx)) throw forbiddenError();
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    const schema = z.object({
      states: z.array(
        z.object({
          state: z.string().trim().length(2),
          taxes: z.array(z.string().max(60)).default(['Income tax']),
          startsOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
        })
      ).max(51),
    });
    const { states } = schema.parse(request.body);

    return withTransaction(async (client) => {
      await assertClientInScope(ctx, id, client as unknown as typeof pool);
      await client.query(`DELETE FROM client_filing_states WHERE client_id = $1`, [id]);
      const today = todayInFirmTz();
      for (const s of states) {
        await client.query(
          `INSERT INTO client_filing_states (client_id, state, taxes, starts_on, created_by, updated_by)
           VALUES ($1, $2, $3::text[], $4, $5, $5)
           ON CONFLICT (client_id, state, starts_on) DO NOTHING`,
          [id, s.state.toUpperCase(), s.taxes, s.startsOn ?? today, ctx.user.id]
        );
      }
      return getClientDetail(client, ctx, id);
    });
  });

  app.put('/api/clients/:id/team', async (request) => {
    const ctx = requireAuth(request.auth);
    if (!canEditClients(ctx)) throw forbiddenError();
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    const schema = z.object({
      assignments: z.array(
        z.object({
          place: z.enum(['partner', 'lead', 'preparer', 'reviewer', 'bookkeeper', 'payroll_specialist']),
          staffId: z.string().uuid(),
        })
      ),
    });
    const { assignments } = schema.parse(request.body);

    return withTransaction(async (client) => {
      await assertClientInScope(ctx, id, client as unknown as typeof pool);
      await client.query(`DELETE FROM client_team WHERE client_id = $1`, [id]);
      let partnerId: string | null = null;
      let leadId: string | null = null;
      for (const a of assignments) {
        await client.query(
          `INSERT INTO client_team (client_id, place, staff_id, created_by, updated_by)
           VALUES ($1, $2, $3, $4, $4)
           ON CONFLICT (client_id, place) DO UPDATE SET staff_id = EXCLUDED.staff_id, updated_at = now(), updated_by = $4`,
          [id, a.place, a.staffId, ctx.user.id]
        );
        if (a.place === 'partner') partnerId = a.staffId;
        if (a.place === 'lead') leadId = a.staffId;
      }
      if (partnerId || leadId) {
        await client.query(
          `UPDATE clients SET partner_id = COALESCE($2, partner_id), lead_id = COALESCE($3, lead_id), updated_at = now(), updated_by = $4, version = version + 1 WHERE id = $1`,
          [id, partnerId, leadId, ctx.user.id]
        );
      }
      await writeActivity(client, {
        clientId: id,
        actorId: ctx.user.id,
        kind: 'team_updated',
        summary: `${ctx.user.name} updated the client team assignments.`,
        recordType: 'client',
        recordId: id,
      });
      return getClientDetail(client, ctx, id);
    });
  });

  app.put('/api/clients/:id/payment-auth', async (request) => {
    const ctx = requireAuth(request.auth);
    if (!canEditClients(ctx)) throw forbiddenError();
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    const schema = z.object({
      allowedMethods: z.array(z.enum(['check', 'cash', 'wire'])).min(1),
      authorizedByName: z.string().trim().max(120).nullable().optional(),
      authorizedOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
      status: z.enum(['none', 'pending', 'signed']).default('none'),
    });
    const input = schema.parse(request.body);

    return withTransaction(async (client) => {
      await assertClientInScope(ctx, id, client as unknown as typeof pool);
      await client.query(
        `INSERT INTO payment_authorizations (client_id, allowed_methods, authorized_by_name, authorized_on, status, created_by, updated_by)
         VALUES ($1, $2::text[], $3, $4, $5, $6, $6)
         ON CONFLICT (client_id) DO UPDATE
           SET allowed_methods = EXCLUDED.allowed_methods,
               authorized_by_name = EXCLUDED.authorized_by_name,
               authorized_on = EXCLUDED.authorized_on,
               status = EXCLUDED.status,
               updated_at = now(), updated_by = $6, version = payment_authorizations.version + 1`,
        [id, input.allowedMethods, input.authorizedByName ?? null, input.authorizedOn ?? null, input.status, ctx.user.id]
      );
      return getClientDetail(client, ctx, id);
    });
  });

  app.put('/api/clients/:id/custom-values', async (request) => {
    const ctx = requireAuth(request.auth);
    if (!canEditClients(ctx)) throw forbiddenError();
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    const schema = z.object({ values: z.record(z.string().uuid(), z.unknown()) });
    const { values } = schema.parse(request.body);

    return withTransaction(async (client) => {
      await assertClientInScope(ctx, id, client as unknown as typeof pool);
      for (const [fieldId, value] of Object.entries(values)) {
        await client.query(
          `INSERT INTO custom_field_values (field_id, client_id, value, created_by, updated_by)
           VALUES ($1, $2, $3::jsonb, $4, $4)
           ON CONFLICT (field_id, client_id) DO UPDATE
             SET value = EXCLUDED.value, updated_at = now(), updated_by = $4, version = custom_field_values.version + 1`,
          [fieldId, id, JSON.stringify(value ?? null), ctx.user.id]
        );
      }
      return getClientDetail(client, ctx, id);
    });
  });

  // ---- Relationships & Owner P/L Roll-up (Rule 2.7 & Section 8.2) ----
  app.post('/api/clients/:id/relationships', async (request) => {
    const ctx = requireAuth(request.auth);
    if (!canEditClients(ctx)) throw forbiddenError();
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    const schema = z.object({
      otherClientId: z.string().uuid(),
      kind: z.enum(['owner', 'spouse', 'dependent']),
      direction: z.enum(['other_owns_this', 'this_owns_other', 'peer']).default('other_owns_this'),
      ownershipPercent: z.number().min(0).max(100).nullable().optional(),
    });
    const input = schema.parse(request.body);
    if (input.otherClientId === id) {
      throw validationError('A client cannot be linked to itself.');
    }

    return withTransaction(async (client) => {
      await assertClientInScope(ctx, id, client as unknown as typeof pool);
      await assertClientInScope(ctx, input.otherClientId, client as unknown as typeof pool);

      const fromId = input.direction === 'this_owns_other' ? id : input.otherClientId;
      const toId = input.direction === 'this_owns_other' ? input.otherClientId : id;
      const ownershipBp =
        input.kind === 'owner' && input.ownershipPercent !== undefined && input.ownershipPercent !== null
          ? Math.round(input.ownershipPercent * 100)
          : null;

      if (input.kind === 'owner') {
        const isCycle = await wouldCreateOwnershipCycle(client, fromId, toId);
        if (isCycle) {
          throw validationError('This would create circular ownership.');
        }
        if (ownershipBp !== null) {
          const sumRes = await client.query<{ total_bp: string }>(
            `SELECT COALESCE(SUM(ownership_bp), 0)::text AS total_bp
             FROM client_relationships
             WHERE kind = 'owner' AND to_client_id = $1 AND from_client_id <> $2`,
            [toId, fromId]
          );
          if (Number(sumRes.rows[0].total_bp) + ownershipBp > 10000) {
            throw validationError('Total ownership for one business cannot exceed 100%.');
          }
        }
      }

      await client.query(
        `INSERT INTO client_relationships (from_client_id, to_client_id, kind, ownership_bp, starts_on, created_by, updated_by)
         VALUES ($1, $2, $3, $4, $5, $6, $6)
         ON CONFLICT (from_client_id, to_client_id, kind) DO UPDATE
           SET ownership_bp = EXCLUDED.ownership_bp, updated_at = now(), updated_by = $6`,
        [fromId, toId, input.kind, ownershipBp, todayInFirmTz(), ctx.user.id]
      );
      await writeActivity(client, {
        clientId: id,
        actorId: ctx.user.id,
        kind: 'relationship_linked',
        summary: `${ctx.user.name} linked a related ${input.kind}.`,
        recordType: 'client',
        recordId: id,
      });

      return getClientDetail(client, ctx, id);
    });
  });

  app.delete('/api/clients/:id/relationships/:relId', async (request) => {
    const ctx = requireAuth(request.auth);
    if (!canEditClients(ctx)) throw forbiddenError();
    const { id, relId } = z.object({ id: z.string().uuid(), relId: z.string().uuid() }).parse(request.params);

    return withTransaction(async (client) => {
      await assertClientInScope(ctx, id, client as unknown as typeof pool);
      await client.query(
        `DELETE FROM client_relationships WHERE id = $1 AND (from_client_id = $2 OR to_client_id = $2)`,
        [relId, id]
      );
      return getClientDetail(client, ctx, id);
    });
  });

  app.post('/api/clients/:id/owner-results', async (request) => {
    const ctx = requireAuth(request.auth);
    if (!canEditClients(ctx)) throw forbiddenError();
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    const schema = z.object({
      ownerClientId: z.string().uuid(),
      businessClientId: z.string().uuid(),
      taxYear: z.number().int().min(1990).max(2100),
      estimateCents: z.number().int().nullable().optional(),
      finalCents: z.number().int().nullable().optional(),
      source: z.enum(['K-1', 'Schedule C', 'Schedule D', 'Schedule E', 'books']),
    });
    const input = schema.parse(request.body);

    return withTransaction(async (client) => {
      await assertClientInScope(ctx, id, client as unknown as typeof pool);
      await client.query(
        `INSERT INTO owner_year_results (owner_client_id, business_client_id, tax_year, estimate_cents, final_cents, source, created_by, updated_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $7)
         ON CONFLICT (owner_client_id, business_client_id, tax_year) DO UPDATE
           SET estimate_cents = EXCLUDED.estimate_cents,
               final_cents = EXCLUDED.final_cents,
               source = EXCLUDED.source,
               updated_at = now(), updated_by = $7, version = owner_year_results.version + 1`,
        [
          input.ownerClientId,
          input.businessClientId,
          input.taxYear,
          input.estimateCents ?? null,
          input.finalCents ?? null,
          input.source,
          ctx.user.id,
        ]
      );
      return getClientDetail(client, ctx, id);
    });
  });

  // ---- Pinned Notes ----
  app.post('/api/clients/:id/notes', async (request) => {
    const ctx = requireAuth(request.auth);
    if (!canEditClients(ctx)) throw forbiddenError();
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    const { text } = z.object({ text: z.string().trim().min(1).max(2000) }).parse(request.body);

    return withTransaction(async (client) => {
      await assertClientInScope(ctx, id, client as unknown as typeof pool);
      await client.query(
        `INSERT INTO pinned_notes (client_id, text, created_by, updated_by) VALUES ($1, $2, $3, $3)`,
        [id, text, ctx.user.id]
      );
      await writeActivity(client, {
        clientId: id,
        actorId: ctx.user.id,
        kind: 'note_pinned',
        summary: `${ctx.user.name} pinned a note.`,
        recordType: 'client',
        recordId: id,
      });
      return getClientDetail(client, ctx, id);
    });
  });

  app.delete('/api/clients/:id/notes/:noteId', async (request) => {
    const ctx = requireAuth(request.auth);
    if (!canEditClients(ctx)) throw forbiddenError();
    const { id, noteId } = z.object({ id: z.string().uuid(), noteId: z.string().uuid() }).parse(request.params);
    await assertClientInScope(ctx, id);
    await pool.query(`DELETE FROM pinned_notes WHERE id = $1 AND client_id = $2`, [noteId, id]);
    return getClientDetail(pool, ctx, id);
  });

  // ---- Client Timeline (Section 8.6: newest first, 50 at a time, hides amounts for non-billing) ----
  app.get('/api/clients/:id/timeline', async (request) => {
    const ctx = requireAuth(request.auth);
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    await assertClientInScope(ctx, id);

    const query = z
      .object({
        q: z.string().trim().max(120).optional(),
        kind: z.string().max(60).optional(),
        page: z.coerce.number().int().min(1).default(1),
      })
      .parse(request.query);

    const isBilling = ['administrator', 'partner', 'finance'].includes(ctx.user.role);
    const where: string[] = ['a.client_id = $1'];
    const params: unknown[] = [id];
    if (!isBilling) where.push('a.has_amount = false');
    if (query.kind) {
      params.push(query.kind);
      where.push(`a.kind = $${params.length}`);
    }
    if (query.q) {
      params.push(`%${query.q}%`);
      where.push(`a.summary ILIKE $${params.length}`);
    }

    const offset = (query.page - 1) * 50;
    const whereSql = `WHERE ${where.join(' AND ')}`;
    const [countRes, listRes] = await Promise.all([
      pool.query<{ total: string }>(`SELECT COUNT(*)::text AS total FROM activity a ${whereSql}`, params),
      pool.query<Record<string, unknown>>(
        `SELECT a.*, u.name AS actor_name
         FROM activity a LEFT JOIN staff u ON u.id = a.actor_id
         ${whereSql}
         ORDER BY a.created_at DESC
         LIMIT 50 OFFSET $${params.length + 1}`,
        [...params, offset]
      ),
    ]);

    const items: ActivityEntry[] = listRes.rows.map((r) => ({
      id: String(r.id),
      clientId: r.client_id ? String(r.client_id) : null,
      actorName: r.actor_name ? String(r.actor_name) : null,
      kind: String(r.kind),
      summary: String(r.summary),
      recordType: String(r.record_type),
      recordId: String(r.record_id),
      createdAt: new Date(String(r.created_at)).toISOString(),
    }));

    return { items, total: Number(countRes.rows[0].total), page: query.page, pageSize: 50 };
  });

  // ---- Groups (Section 8.4: Finance refused; never reveal hidden member count!) ----
  app.get('/api/groups', async (request) => {
    const ctx = requireAuth(request.auth);
    if (ctx.user.role === 'finance') throw forbiddenError();

    const scope = buildClientScopeSql(ctx, 1, 'c');
    const res = await pool.query<Record<string, unknown>>(
      `SELECT g.id, g.name, g.description, g.version,
              COUNT(c.id)::int AS member_count
       FROM client_groups g
       LEFT JOIN client_group_members gm ON gm.group_id = g.id
       LEFT JOIN clients c ON c.id = gm.client_id AND c.deleted_at IS NULL AND ${scope.sql}
       GROUP BY g.id
       ORDER BY lower(g.name) ASC`,
      scope.params
    );
    return {
      items: res.rows.map((r) => ({
        id: String(r.id),
        name: String(r.name),
        description: r.description ? String(r.description) : null,
        memberCount: Number(r.member_count),
        version: Number(r.version),
      })),
    };
  });

  app.get('/api/groups/:id', async (request) => {
    const ctx = requireAuth(request.auth);
    if (ctx.user.role === 'finance') throw forbiddenError();
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);

    const gRes = await pool.query<Record<string, unknown>>(`SELECT * FROM client_groups WHERE id = $1`, [id]);
    if (gRes.rows.length === 0) throw notFoundError();

    const scope = buildClientScopeSql(ctx, 2, 'c');
    const membersRes = await pool.query<Record<string, unknown>>(
      `SELECT c.id, c.public_id, c.display_name, c.status, c.type, l.name AS lead_name
       FROM client_group_members gm
       JOIN clients c ON c.id = gm.client_id
       JOIN staff l ON l.id = c.lead_id
       WHERE gm.group_id = $1 AND c.deleted_at IS NULL AND ${scope.sql}
       ORDER BY lower(c.display_name) ASC`,
      [id, ...scope.params]
    );
    return {
      id: String(gRes.rows[0].id),
      name: String(gRes.rows[0].name),
      description: gRes.rows[0].description ? String(gRes.rows[0].description) : null,
      memberCount: membersRes.rows.length,
      version: Number(gRes.rows[0].version),
      members: membersRes.rows.map((r) => ({
        id: String(r.id),
        publicId: String(r.public_id),
        displayName: String(r.display_name),
        status: r.status as ClientStatus,
        type: r.type as ClientType,
        leadName: String(r.lead_name),
      })),
    };
  });

  app.post('/api/groups', async (request, reply) => {
    const ctx = requireAuth(request.auth);
    if (!['administrator', 'partner', 'lead'].includes(ctx.user.role)) throw forbiddenError();
    const input = z.object({ name: z.string().trim().min(1).max(120), description: z.string().trim().max(400).optional() }).parse(request.body);
    try {
      const res = await pool.query<Record<string, unknown>>(
        `INSERT INTO client_groups (name, description, created_by, updated_by) VALUES ($1, $2, $3, $3) RETURNING *`,
        [input.name, input.description ?? null, ctx.user.id]
      );
      await writeAuditLog(pool, {
        actorId: ctx.user.id,
        action: 'group.created',
        recordType: 'client_group',
        recordId: String(res.rows[0].id),
        newValues: { name: input.name },
        ip: request.ip,
      });
      return reply.status(201).send({
        id: String(res.rows[0].id),
        name: String(res.rows[0].name),
        description: res.rows[0].description ? String(res.rows[0].description) : null,
        memberCount: 0,
        version: Number(res.rows[0].version),
      });
    } catch (err) {
      if ((err as { code?: string }).code === '23505') {
        throw validationError('A group with this name already exists.', { name: 'A group with this name already exists.' });
      }
      throw err;
    }
  });

  app.post('/api/groups/:id/members', async (request) => {
    const ctx = requireAuth(request.auth);
    if (!['administrator', 'partner', 'lead'].includes(ctx.user.role)) throw forbiddenError();
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    const { clientId } = z.object({ clientId: z.string().uuid() }).parse(request.body);
    await assertClientInScope(ctx, clientId);
    await pool.query(
      `INSERT INTO client_group_members (group_id, client_id, created_by, updated_by) VALUES ($1, $2, $3, $3) ON CONFLICT DO NOTHING`,
      [id, clientId, ctx.user.id]
    );
    return { ok: true };
  });

  app.delete('/api/groups/:id/members/:clientId', async (request) => {
    const ctx = requireAuth(request.auth);
    if (!['administrator', 'partner', 'lead'].includes(ctx.user.role)) throw forbiddenError();
    const { id, clientId } = z.object({ id: z.string().uuid(), clientId: z.string().uuid() }).parse(request.params);
    await assertClientInScope(ctx, clientId);
    await pool.query(`DELETE FROM client_group_members WHERE group_id = $1 AND client_id = $2`, [id, clientId]);
    return { ok: true };
  });

  // ---- Contact Log (Section 8.6: date cannot be in future, keeps edit history) ----
  app.get('/api/contact-log', async (request) => {
    const ctx = requireAuth(request.auth);
    const query = z
      .object({
        clientId: z.string().uuid().optional(),
        kind: z.enum(['call', 'meeting', 'text', 'note']).optional(),
        q: z.string().trim().max(120).optional(),
        page: z.coerce.number().int().min(1).default(1),
        pageSize: z.coerce.number().int().refine((n) => [25, 50, 100].includes(n)).default(50),
      })
      .parse(request.query);

    const scope = buildClientScopeSql(ctx, 1, 'c');
    const params: unknown[] = [...scope.params];
    const where: string[] = ['cl.deleted_at IS NULL', 'c.deleted_at IS NULL', scope.sql];

    if (query.clientId) {
      params.push(query.clientId);
      where.push(`cl.client_id = $${params.length}`);
    }
    if (query.kind) {
      params.push(query.kind);
      where.push(`cl.kind = $${params.length}`);
    }
    if (query.q) {
      params.push(`%${query.q}%`);
      where.push(`(cl.summary ILIKE $${params.length} OR c.display_name ILIKE $${params.length})`);
    }

    const whereSql = `WHERE ${where.join(' AND ')}`;
    const countRes = await pool.query<{ total: string }>(
      `SELECT COUNT(*)::text AS total FROM contact_log cl JOIN clients c ON c.id = cl.client_id ${whereSql}`,
      params
    );
    const offset = (query.page - 1) * query.pageSize;
    const listRes = await pool.query<Record<string, unknown>>(
      `SELECT cl.*, c.display_name AS client_name, c.public_id AS client_public_id,
              cc.name AS contact_name, u.name AS created_by_name
       FROM contact_log cl
       JOIN clients c ON c.id = cl.client_id
       LEFT JOIN client_contacts cc ON cc.id = cl.contact_id
       LEFT JOIN staff u ON u.id = cl.created_by
       ${whereSql}
       ORDER BY cl.happened_at DESC
       LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, query.pageSize, offset]
    );

    const items: ContactLogEntry[] = listRes.rows.map((r) => ({
      id: String(r.id),
      clientId: String(r.client_id),
      clientName: String(r.client_name),
      clientPublicId: String(r.client_public_id),
      kind: r.kind as ContactLogEntry['kind'],
      happenedAt: new Date(String(r.happened_at)).toISOString(),
      contactId: r.contact_id ? String(r.contact_id) : null,
      contactName: r.contact_name ? String(r.contact_name) : null,
      summary: String(r.summary),
      history: (r.history as ContactLogEntry['history']) ?? [],
      createdByName: r.created_by_name ? String(r.created_by_name) : null,
      version: Number(r.version),
    }));

    return { items, total: Number(countRes.rows[0].total), page: query.page, pageSize: query.pageSize };
  });

  app.post('/api/contact-log', async (request, reply) => {
    const ctx = requireAuth(request.auth);
    const schema = z.object({
      clientId: z.string().uuid('Choose a client.'),
      kind: z.enum(['call', 'meeting', 'text', 'note']),
      happenedAt: z.string().refine((v) => !Number.isNaN(new Date(v).getTime()), 'Enter a valid date and time.'),
      contactId: z.string().uuid().nullable().optional(),
      summary: z.string().trim().min(2, 'Enter a short summary.').max(5000),
    });
    const input = schema.parse(request.body);
    const happened = new Date(input.happenedAt);
    if (happened.getTime() > Date.now() + 60_000) {
      throw validationError('The contact date cannot be in the future.', {
        happenedAt: 'The contact date cannot be in the future.',
      });
    }

    const created = await withTransaction(async (client) => {
      await assertClientInScope(ctx, input.clientId, client as unknown as typeof pool);
      const res = await client.query<Record<string, unknown>>(
        `INSERT INTO contact_log (client_id, kind, happened_at, contact_id, summary, created_by, updated_by)
         VALUES ($1, $2, $3, $4, $5, $6, $6)
         RETURNING *`,
        [input.clientId, input.kind, happened.toISOString(), input.contactId ?? null, input.summary, ctx.user.id]
      );
      await writeActivity(client, {
        clientId: input.clientId,
        actorId: ctx.user.id,
        kind: `contact_${input.kind}`,
        summary: `${ctx.user.name} logged a ${input.kind}: ${input.summary.slice(0, 140)}`,
        recordType: 'contact_log',
        recordId: String(res.rows[0].id),
      });
      await writeAuditLog(client, {
        actorId: ctx.user.id,
        action: 'contact_log.created',
        recordType: 'contact_log',
        recordId: String(res.rows[0].id),
        newValues: { clientId: input.clientId, kind: input.kind },
        ip: request.ip,
      });
      return res.rows[0];
    });
    return reply.status(201).send(created);
  });

  app.patch('/api/contact-log/:id', async (request) => {
    const ctx = requireAuth(request.auth);
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    const { summary } = z.object({ summary: z.string().trim().min(2).max(5000) }).parse(request.body);

    return withTransaction(async (client) => {
      const res = await client.query<Record<string, unknown>>(`SELECT * FROM contact_log WHERE id = $1 AND deleted_at IS NULL FOR UPDATE`, [id]);
      if (res.rows.length === 0) throw notFoundError();
      const row = res.rows[0];
      await assertClientInScope(ctx, String(row.client_id), client as unknown as typeof pool);

      const history = [
        ...((row.history as { text: string; editedByName: string; editedAt: string }[]) ?? []),
        { text: String(row.summary), editedByName: ctx.user.name, editedAt: new Date().toISOString() },
      ];
      const upd = await client.query<Record<string, unknown>>(
        `UPDATE contact_log SET summary = $2, history = $3::jsonb, updated_at = now(), updated_by = $4, version = version + 1 WHERE id = $1 RETURNING *`,
        [id, summary, JSON.stringify(history), ctx.user.id]
      );
      return upd.rows[0];
    });
  });

  // ---- Tags & Custom Fields (Section 8.3 & 11.8) ----
  app.get('/api/tags', async (request) => {
    requireAuth(request.auth);
    const res = await pool.query<Record<string, unknown>>(`SELECT * FROM tags WHERE archived_at IS NULL ORDER BY lower(name) ASC`);
    const items: TagDef[] = res.rows.map((r) => ({
      id: String(r.id),
      name: String(r.name),
      color: String(r.color),
      archivedAt: null,
      version: Number(r.version),
    }));
    return { items };
  });

  app.post('/api/tags', async (request, reply) => {
    const ctx = requireAdmin(request.auth);
    const input = z.object({ name: z.string().trim().min(1).max(60), color: z.string().regex(/^#[0-9A-Fa-f]{6}$/) }).parse(request.body);
    try {
      const res = await pool.query<Record<string, unknown>>(
        `INSERT INTO tags (name, color, created_by, updated_by) VALUES ($1, $2, $3, $3) RETURNING *`,
        [input.name, input.color.toUpperCase(), ctx.user.id]
      );
      return reply.status(201).send({
        id: String(res.rows[0].id),
        name: String(res.rows[0].name),
        color: String(res.rows[0].color),
        archivedAt: null,
        version: Number(res.rows[0].version),
      });
    } catch (err) {
      if ((err as { code?: string }).code === '23505') throw validationError('A tag with this name already exists.');
      throw err;
    }
  });

  app.get('/api/custom-fields', async (request) => {
    requireAuth(request.auth);
    const res = await pool.query<Record<string, unknown>>(
      `SELECT cf.*,
              COUNT(cfv.id)::int AS usage_count
       FROM custom_fields cf
       LEFT JOIN custom_field_values cfv ON cfv.field_id = cf.id AND cfv.value IS NOT NULL
       WHERE cf.archived_at IS NULL
       GROUP BY cf.id
       ORDER BY cf.sort_order, lower(cf.name)`
    );
    const items: CustomFieldDef[] = res.rows.map((r) => ({
      id: String(r.id),
      name: String(r.name),
      helpText: r.help_text ? String(r.help_text) : null,
      kind: r.kind as CustomFieldDef['kind'],
      choices: (r.choices as string[] | null) ?? null,
      appliesTo: r.applies_to as CustomFieldDef['appliesTo'],
      requiredForActivation: Boolean(r.required_for_activation),
      sortOrder: Number(r.sort_order),
      archivedAt: null,
      usageCount: Number(r.usage_count ?? 0),
      version: Number(r.version),
    }));
    return { items };
  });

  app.post('/api/custom-fields', async (request, reply) => {
    const ctx = requireAdmin(request.auth);
    const schema = z.object({
      name: z.string().trim().min(2).max(80),
      helpText: z.string().trim().max(300).optional(),
      kind: z.enum(['text', 'number', 'date', 'boolean', 'single_select', 'multi_select', 'url']),
      choices: z.array(z.string().trim().min(1).max(80)).optional(),
      appliesTo: z.enum(['individual', 'business', 'both']).default('both'),
      requiredForActivation: z.boolean().default(false),
    });
    const input = schema.parse(request.body);

    // Rule 8.3: Refuse sensitive field names pointing to secure storage
    if (FORBIDDEN_CUSTOM_FIELD_NAME_REGEX.test(input.name)) {
      throw validationError(
        'Do not create custom fields for tax IDs, bank numbers, or passwords. Use Tax details or Client Logins instead.',
        { name: 'Do not create custom fields for tax IDs, bank numbers, or passwords.' }
      );
    }

    try {
      const res = await pool.query<Record<string, unknown>>(
        `INSERT INTO custom_fields (name, help_text, kind, choices, applies_to, required_for_activation, created_by, updated_by)
         VALUES ($1, $2, $3, $4::text[], $5, $6, $7, $7)
         RETURNING *`,
        [input.name, input.helpText ?? null, input.kind, input.choices ?? null, input.appliesTo, input.requiredForActivation, ctx.user.id]
      );
      await writeAuditLog(pool, {
        actorId: ctx.user.id,
        action: 'custom_field.created',
        recordType: 'custom_field',
        recordId: String(res.rows[0].id),
        newValues: { name: input.name, kind: input.kind, requiredForActivation: input.requiredForActivation },
        ip: request.ip,
      });
      return reply.status(201).send({
        id: String(res.rows[0].id),
        name: String(res.rows[0].name),
        helpText: res.rows[0].help_text ? String(res.rows[0].help_text) : null,
        kind: res.rows[0].kind,
        choices: res.rows[0].choices ?? null,
        appliesTo: res.rows[0].applies_to,
        requiredForActivation: Boolean(res.rows[0].required_for_activation),
        sortOrder: Number(res.rows[0].sort_order),
        archivedAt: null,
        usageCount: 0,
        version: Number(res.rows[0].version),
      });
    } catch (err) {
      if ((err as { code?: string }).code === '23505') throw validationError('A field with this name already exists.');
      throw err;
    }
  });

  app.post('/api/custom-fields/:id/archive', async (request) => {
    const ctx = requireAdmin(request.auth);
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    const usage = await pool.query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt FROM custom_field_values WHERE field_id = $1 AND value IS NOT NULL`,
      [id]
    );
    await pool.query(
      `UPDATE custom_fields SET archived_at = now(), updated_at = now(), updated_by = $2, version = version + 1 WHERE id = $1`,
      [id, ctx.user.id]
    );
    await writeAuditLog(pool, {
      actorId: ctx.user.id,
      action: 'custom_field.archived',
      recordType: 'custom_field',
      recordId: id,
      newValues: { affectedClients: Number(usage.rows[0].cnt) },
      ip: request.ip,
    });
    return { ok: true, affectedClients: Number(usage.rows[0].cnt) };
  });
}

import {
  DOC_TYPES,
  DOC_TYPE_LABELS,
  REASON_REQUIRED_REQUEST_STATUSES,
  REQUEST_ITEM_STATUSES,
  buildSuggestedFilename,
  detectSensitiveTextWarning,
  todayInFirmTz,
  type ClientLoginSummary,
  type DocType,
  type DocumentRecord,
  type DocumentRequestItemDTO,
  type FileSuggestion,
  type MessageDTO,
  type MessageThreadSummary,
  type RequestItemStatus,
} from '@muse/shared';
import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { pool, withTransaction } from '../../db/pool.js';
import { decryptField, encryptField } from '../../lib/crypto.js';
import { forbiddenError, notFoundError, validationError } from '../../lib/errors.js';
import { requireAuth, type AuthContext } from '../access/access.service.js';
import { buildClientScopeSql, writeActivity } from '../clients/clients.service.js';
import { writeAuditLog } from '../settings/audit.service.js';
import { addDaysIso } from '../work/repeat.js';
import { createNotification } from '../work/work.service.js';
import {
  canManageUnassignedInbox,
  getDocRestrictionForRole,
  processDocumentReminders,
} from './documents.service.js';
import { readDemoObject, saveDemoObject, validateAndDetectFile } from './storage.js';

const DOC_TYPE_ENUM = z.enum(DOC_TYPES as unknown as [DocType, ...DocType[]]);
const REQ_STATUS_ENUM = z.enum(REQUEST_ITEM_STATUSES as unknown as [RequestItemStatus, ...RequestItemStatus[]]);

function mapDocRow(ctx: AuthContext, r: Record<string, unknown>): DocumentRecord {
  const docType = r.doc_type as DocType;
  const restr = getDocRestrictionForRole(ctx.user.role, docType);
  const year = r.folder_year !== null && r.folder_year !== undefined ? Number(r.folder_year) : null;
  return {
    id: String(r.id),
    clientId: String(r.client_id),
    clientName: String(r.client_name),
    clientPublicId: String(r.client_public_id),
    folderYear: year,
    folderLabel: year === null ? 'Registration Papers' : String(year),
    docType,
    docTypeLabel: DOC_TYPE_LABELS[docType],
    displayName: String(r.display_name),
    currentVersionNumber: Number(r.ver_num ?? 1),
    sizeBytes: Number(r.size_bytes ?? 0),
    mimeType: String(r.mime_type ?? 'application/octet-stream'),
    projectId: r.project_id ? String(r.project_id) : null,
    projectName: r.project_name ? String(r.project_name) : null,
    addedByName: r.added_by_name ? String(r.added_by_name) : null,
    createdAt: new Date(String(r.created_at)).toISOString(),
    updatedAt: new Date(String(r.updated_at)).toISOString(),
    namesOnly: restr.namesOnly,
    restrictedReason: restr.reason,
    scanStatus: 'not_scanned_demo',
  };
}

async function assertClientInScope(ctx: AuthContext, clientId: string, db = pool): Promise<Record<string, unknown>> {
  const scope = buildClientScopeSql(ctx, 2, 'c');
  const res = await db.query<Record<string, unknown>>(
    `SELECT c.* FROM clients c WHERE c.id = $1::uuid AND c.deleted_at IS NULL AND ${scope.sql}`,
    [clientId, ...scope.params]
  );
  if (res.rows.length === 0) throw notFoundError();
  return res.rows[0];
}

export async function registerDocumentRoutes(app: FastifyInstance): Promise<void> {
  // ---- Files / Documents (Section 9.1, 9.5, 9.6, Rule 2.12, Rule 2.23) ----
  app.get('/api/documents', async (request) => {
    const ctx = requireAuth(request.auth);
    const q = z.object({
      clientId: z.string().uuid().optional(),
      projectId: z.string().uuid().optional(),
      year: z.string().optional(), // 'registration' or '2026'
      docType: DOC_TYPE_ENUM.optional(),
      search: z.string().trim().max(120).optional(),
    }).parse(request.query);

    const scope = buildClientScopeSql(ctx, 1, 'c');
    const params: unknown[] = [...scope.params];
    const where: string[] = ['d.deleted_at IS NULL', 'c.deleted_at IS NULL', scope.sql];

    if (q.clientId) {
      params.push(q.clientId);
      where.push(`d.client_id = $${params.length}::uuid`);
    }
    if (q.projectId) {
      params.push(q.projectId);
      where.push(`d.project_id = $${params.length}::uuid`);
    }
    if (q.year === 'registration') {
      where.push(`d.folder_year IS NULL`);
    } else if (q.year && /^\d{4}$/.test(q.year)) {
      params.push(Number(q.year));
      where.push(`d.folder_year = $${params.length}::integer`);
    }
    if (q.docType) {
      params.push(q.docType);
      where.push(`d.doc_type = $${params.length}::text`);
    }
    if (q.search) {
      params.push(`%${q.search}%`);
      const p = `$${params.length}`;
      where.push(`(d.display_name ILIKE ${p} OR c.display_name ILIKE ${p} OR c.public_id ILIKE ${p})`);
    }

    const res = await pool.query<Record<string, unknown>>(
      `SELECT d.*,
              c.display_name AS client_name, c.public_id AS client_public_id,
              v.number AS ver_num, v.size_bytes, v.mime_type,
              p.name AS project_name,
              u.name AS added_by_name
       FROM documents d
       JOIN clients c ON c.id = d.client_id
       LEFT JOIN document_versions v ON v.id = d.current_version_id
       LEFT JOIN projects p ON p.id = d.project_id
       LEFT JOIN staff u ON u.id = d.created_by
       WHERE ${where.join(' AND ')}
       ORDER BY d.folder_year IS NULL DESC, d.folder_year DESC, d.updated_at DESC`,
      params
    );

    return { items: res.rows.map((r) => mapDocRow(ctx, r)) };
  });

  app.get('/api/documents/:id', async (request) => {
    const ctx = requireAuth(request.auth);
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    const scope = buildClientScopeSql(ctx, 2, 'c');
    const res = await pool.query<Record<string, unknown>>(
      `SELECT d.*, c.display_name AS client_name, c.public_id AS client_public_id,
              v.number AS ver_num, v.size_bytes, v.mime_type,
              p.name AS project_name, u.name AS added_by_name
       FROM documents d
       JOIN clients c ON c.id = d.client_id
       LEFT JOIN document_versions v ON v.id = d.current_version_id
       LEFT JOIN projects p ON p.id = d.project_id
       LEFT JOIN staff u ON u.id = d.created_by
       WHERE d.id = $1::uuid AND d.deleted_at IS NULL AND ${scope.sql}`,
      [id, ...scope.params]
    );
    if (res.rows.length === 0) throw notFoundError();
    const doc = mapDocRow(ctx, res.rows[0]);

    const verRes = doc.namesOnly
      ? { rows: [] }
      : await pool.query<Record<string, unknown>>(
          `SELECT dv.*, u.name AS uploaded_by_name
           FROM document_versions dv LEFT JOIN staff u ON u.id = dv.created_by
           WHERE dv.document_id = $1::uuid ORDER BY dv.number DESC`,
          [id]
        );
    doc.versions = verRes.rows.map((v) => ({
      id: String(v.id),
      number: Number(v.number),
      originalName: String(v.original_name),
      sizeBytes: Number(v.size_bytes),
      mimeType: String(v.mime_type),
      sha256: String(v.sha256),
      uploadedByName: v.uploaded_by_name ? String(v.uploaded_by_name) : null,
      createdAt: new Date(String(v.created_at)).toISOString(),
    }));
    return doc;
  });

  // Strict server-side refusal for Finance on tax/ID & Associates on engagement letters (Rules 2.23 & 9.7)
  app.get('/api/documents/:id/download', async (request, reply) => {
    const ctx = requireAuth(request.auth);
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    const { versionId } = z.object({ versionId: z.string().uuid().optional() }).parse(request.query);

    const scope = buildClientScopeSql(ctx, 2, 'c');
    const versionParam = `$${2 + scope.params.length}::uuid`;
    const res = await pool.query<Record<string, unknown>>(
      `SELECT d.doc_type, d.display_name, d.current_version_id,
              dv.storage_key, dv.mime_type, dv.original_name
       FROM documents d
       JOIN clients c ON c.id = d.client_id
       JOIN document_versions dv ON dv.document_id = d.id AND dv.id = COALESCE(${versionParam}, d.current_version_id)
       WHERE d.id = $1::uuid AND d.deleted_at IS NULL AND ${scope.sql}`,
      [id, ...scope.params, versionId ?? null]
    );
    if (res.rows.length === 0) throw notFoundError();
    const row = res.rows[0];
    const restr = getDocRestrictionForRole(ctx.user.role, row.doc_type as DocType);
    if (restr.namesOnly) {
      throw forbiddenError(restr.reason ?? "You don't have access to open this file.");
    }

    const bytes = await readDemoObject(String(row.storage_key));
    const safeFileName = String(row.display_name).replace(/[\r\n"]/g, '_');
    await writeAuditLog(pool, {
      actorId: ctx.user.id,
      action: 'document.downloaded',
      recordType: 'document',
      recordId: id,
      newValues: { docType: String(row.doc_type), name: safeFileName },
      ip: request.ip,
    });
    return reply
      .header('Content-Type', String(row.mime_type))
      .header('Content-Disposition', `attachment; filename="${safeFileName}"`)
      .header('X-Content-Type-Options', 'nosniff')
      .send(bytes);
  });

  // Rule 9.5: Filename-based suggestion (NEVER automatic, NEVER checks content)
  app.post('/api/documents/suggest', async (request) => {
    const ctx = requireAuth(request.auth);
    const input = z.object({
      clientId: z.string().uuid(),
      originalName: z.string().trim().min(1).max(240),
      targetYear: z.number().int().min(1990).max(2100).nullable().optional(),
      targetDocType: DOC_TYPE_ENUM.optional(),
    }).parse(request.body);
    const cl = await assertClientInScope(ctx, input.clientId);
    const lower = input.originalName.toLowerCase();

    let guessedType: DocType = input.targetDocType ?? 'general';
    if (!input.targetDocType) {
      if (/w-?2|1099|1098|k-?1/.test(lower)) guessedType = 'tax_source';
      else if (/1040|1120|1065|990|return/.test(lower)) guessedType = 'tax_return';
      else if (/license|passport|photo.?id|\bid\b/.test(lower)) guessedType = 'identity';
      else if (/article|formation|ein\s*letter|operating\s*agreement/.test(lower)) guessedType = 'registration';
      else if (/engagement|agreement/.test(lower)) guessedType = 'engagement_letter';
      else if (/bank|statement|checking/.test(lower)) guessedType = 'bank_statement';
      else if (/payroll|941|w-?3/.test(lower)) guessedType = 'payroll';
      else if (/notice|irs/.test(lower)) guessedType = 'correspondence';
      else if (/receipt|invoice/.test(lower)) guessedType = 'receipt';
    }

    const yearMatch = /\b(20\d{2})\b/.exec(input.originalName);
    const fileYear = yearMatch ? Number(yearMatch[1]) : null;
    const suggestedYear = input.targetYear ?? fileYear ?? Number(todayInFirmTz().slice(0, 4));
    const warnings: string[] = [];

    const sens = detectSensitiveTextWarning(input.originalName);
    if (sens) warnings.push(sens);
    if (input.targetYear && fileYear && fileYear !== input.targetYear) {
      warnings.push(`The name says ${fileYear}, but this folder is for ${input.targetYear}.`);
    }

    const dupRes = await pool.query(
      `SELECT 1 FROM documents WHERE client_id = $1::uuid AND lower(display_name) = lower($2) AND deleted_at IS NULL`,
      [input.clientId, input.originalName]
    );
    if (dupRes.rows.length > 0) {
      warnings.push('A file with this exact name already exists. Choose Save as new version or Keep both.');
    }

    const reqRes = await pool.query<{ id: string; name: string }>(
      `SELECT id, name FROM document_request_items
       WHERE client_id = $1::uuid AND deleted_at IS NULL AND status IN ('requested','rejected')
       ORDER BY due_on ASC LIMIT 10`,
      [input.clientId]
    );
    const matchedReq = reqRes.rows.find((ri) =>
      lower.includes(ri.name.toLowerCase().replace(/form\s+/i, '').split(' ')[0])
    );

    const suggestion: FileSuggestion = {
      originalName: input.originalName,
      suggestedName: buildSuggestedFilename({
        docType: guessedType,
        clientName: String(cl.display_name),
        period: guessedType === 'registration' ? '' : String(suggestedYear),
        originalName: input.originalName,
      }),
      suggestedYear: guessedType === 'registration' ? null : suggestedYear,
      suggestedDocType: guessedType,
      matchingRequestItemId: matchedReq?.id ?? null,
      matchingRequestItemName: matchedReq?.name ?? null,
      basis: 'Based on the file name',
      warnings,
    };
    return suggestion;
  });

  // Upload document (base64 JSON payload, up to 25 MB decoded; magic-byte checked)
  app.post('/api/documents', { bodyLimit: 36 * 1024 * 1024 }, async (request, reply) => {
    const ctx = requireAuth(request.auth);
    const input = z.object({
      clientId: z.string().uuid(),
      projectId: z.string().uuid().nullable().optional(),
      requestItemId: z.string().uuid().nullable().optional(),
      folderYear: z.number().int().min(1990).max(2100).nullable().optional(),
      docType: DOC_TYPE_ENUM.default('general'),
      displayName: z.string().trim().min(1).max(240),
      originalName: z.string().trim().min(1).max(240),
      contentBase64: z.string().min(1),
      duplicateMode: z.enum(['new_version', 'keep_both']).default('new_version'),
    }).parse(request.body);

    const restr = getDocRestrictionForRole(ctx.user.role, input.docType);
    if (restr.namesOnly) {
      throw forbiddenError(restr.reason ?? 'You cannot upload this document type.');
    }
    await assertClientInScope(ctx, input.clientId);

    const buffer = Buffer.from(input.contentBase64, 'base64');
    const detected = validateAndDetectFile(input.originalName, buffer);
    const stored = await saveDemoObject(buffer);

    const createdId = await withTransaction(async (client) => {
      const existing = await client.query<{ id: string; max_ver: number }>(
        `SELECT d.id, COALESCE((SELECT MAX(number) FROM document_versions WHERE document_id = d.id), 0)::int AS max_ver
         FROM documents d
         WHERE d.client_id = $1::uuid AND COALESCE(d.folder_year, -1) = COALESCE($2::int, -1)
           AND lower(d.display_name) = lower($3) AND d.deleted_at IS NULL
         LIMIT 1`,
        [input.clientId, input.folderYear ?? null, input.displayName]
      );

      let docId: string;
      let nextVer = 1;

      if (existing.rows.length > 0 && input.duplicateMode === 'new_version') {
        docId = existing.rows[0].id;
        nextVer = Number(existing.rows[0].max_ver) + 1;
      } else {
        const finalName =
          existing.rows.length > 0 && input.duplicateMode === 'keep_both'
            ? input.displayName.replace(/(\.[^.]+)$/, ` (${Date.now().toString().slice(-4)})$1`)
            : input.displayName;
        const dIns = await client.query<{ id: string }>(
          `INSERT INTO documents (client_id, folder_year, doc_type, display_name, project_id, created_by, updated_by)
           VALUES ($1, $2, $3, $4, $5, $6, $6) RETURNING id`,
          [input.clientId, input.folderYear ?? null, input.docType, finalName, input.projectId ?? null, ctx.user.id]
        );
        docId = dIns.rows[0].id;
      }

      const vIns = await client.query<{ id: string }>(
        `INSERT INTO document_versions (document_id, number, original_name, storage_key, size_bytes, mime_type, sha256, created_by, updated_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $8) RETURNING id`,
        [docId, nextVer, input.originalName, stored.storageKey, stored.sizeBytes, detected.mimeType, stored.sha256, ctx.user.id]
      );
      await client.query(
        `UPDATE documents SET current_version_id = $2, updated_at = now(), updated_by = $3, version = version + 1 WHERE id = $1`,
        [docId, vIns.rows[0].id, ctx.user.id]
      );

      // Link to matching request item -> stops reminders immediately (Rule 9.4)!
      if (input.requestItemId) {
        const riRes = await client.query<{ project_id: string | null; name: string }>(
          `UPDATE document_request_items
           SET document_id = $2, status = 'received', next_reminder_on = NULL, updated_at = now(), updated_by = $3, version = version + 1
           WHERE id = $1::uuid AND client_id = $4::uuid
           RETURNING project_id, name`,
          [input.requestItemId, docId, ctx.user.id, input.clientId]
        );
        if (riRes.rows[0]?.project_id) {
          const pRes = await client.query<{ assignee_id: string }>(`SELECT assignee_id FROM projects WHERE id = $1`, [riRes.rows[0].project_id]);
          if (pRes.rows[0]) {
            await createNotification(client, {
              staffId: pRes.rows[0].assignee_id,
              actorId: ctx.user.id,
              kind: 'client_item_received',
              text: `Client item received: ${riRes.rows[0].name} (check file).`,
              recordType: 'project',
              recordId: riRes.rows[0].project_id,
            });
          }
        }
      }

      await writeActivity(client, {
        clientId: input.clientId,
        actorId: ctx.user.id,
        kind: 'file_uploaded',
        summary: `Uploaded file "${input.displayName}" (v${nextVer}, demo storage — no virus scan yet).`,
        recordType: 'document',
        recordId: docId,
      });
      await writeAuditLog(client, {
        actorId: ctx.user.id,
        action: nextVer > 1 ? 'document.new_version' : 'document.uploaded',
        recordType: 'document',
        recordId: docId,
        newValues: { displayName: input.displayName, docType: input.docType, version: nextVer },
        ip: request.ip,
      });
      return docId;
    });

    const out = await pool.query<Record<string, unknown>>(
      `SELECT d.*, c.display_name AS client_name, c.public_id AS client_public_id,
              v.number AS ver_num, v.size_bytes, v.mime_type, p.name AS project_name, u.name AS added_by_name
       FROM documents d
       JOIN clients c ON c.id = d.client_id
       LEFT JOIN document_versions v ON v.id = d.current_version_id
       LEFT JOIN projects p ON p.id = d.project_id
       LEFT JOIN staff u ON u.id = d.created_by
       WHERE d.id = $1::uuid`,
      [createdId]
    );
    return reply.status(201).send(mapDocRow(ctx, out.rows[0]));
  });

  // Rename / move / change doc_type (Rule 9.1: changing type requires open right on old & new types!)
  app.patch('/api/documents/:id', async (request) => {
    const ctx = requireAuth(request.auth);
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    const input = z.object({
      displayName: z.string().trim().min(1).max(240).optional(),
      docType: DOC_TYPE_ENUM.optional(),
      folderYear: z.number().int().min(1990).max(2100).nullable().optional(),
    }).parse(request.body);

    return withTransaction(async (client) => {
      const scope = buildClientScopeSql(ctx, 2, 'c');
      const curRes = await client.query<Record<string, unknown>>(
        `SELECT d.* FROM documents d JOIN clients c ON c.id = d.client_id
         WHERE d.id = $1::uuid AND d.deleted_at IS NULL AND ${scope.sql} FOR UPDATE OF d`,
        [id, ...scope.params]
      );
      if (curRes.rows.length === 0) throw notFoundError();
      const cur = curRes.rows[0];
      const oldRestr = getDocRestrictionForRole(ctx.user.role, cur.doc_type as DocType);
      if (oldRestr.namesOnly) throw forbiddenError(oldRestr.reason ?? 'You cannot edit this file.');
      if (input.docType) {
        const newRestr = getDocRestrictionForRole(ctx.user.role, input.docType);
        if (newRestr.namesOnly) throw forbiddenError(newRestr.reason ?? 'You cannot move a file to this type.');
      }

      const nextName = input.displayName ?? String(cur.display_name);
      const nextType = input.docType ?? String(cur.doc_type);
      const nextYear = input.folderYear !== undefined ? input.folderYear : (cur.folder_year !== null ? Number(cur.folder_year) : null);

      await client.query(
        `UPDATE documents SET display_name = $2, doc_type = $3, folder_year = $4, updated_at = now(), updated_by = $5, version = version + 1 WHERE id = $1`,
        [id, nextName, nextType, nextYear, ctx.user.id]
      );
      await writeAuditLog(client, {
        actorId: ctx.user.id,
        action: 'document.updated',
        recordType: 'document',
        recordId: id,
        oldValues: { displayName: String(cur.display_name), docType: String(cur.doc_type) },
        newValues: { displayName: nextName, docType: nextType },
        ip: request.ip,
      });

      const refreshed = await client.query<Record<string, unknown>>(
        `SELECT d.*, c.display_name AS client_name, c.public_id AS client_public_id,
                v.number AS ver_num, v.size_bytes, v.mime_type, p.name AS project_name, u.name AS added_by_name
         FROM documents d JOIN clients c ON c.id = d.client_id
         LEFT JOIN document_versions v ON v.id = d.current_version_id
         LEFT JOIN projects p ON p.id = d.project_id
         LEFT JOIN staff u ON u.id = d.created_by
         WHERE d.id = $1::uuid`,
        [id]
      );
      return mapDocRow(ctx, refreshed.rows[0]);
    });
  });

  // ---- Document Requests & Reminders (Section 9.2–9.4) ----
  app.get('/api/requests', async (request) => {
    const ctx = requireAuth(request.auth);
    if (ctx.user.role === 'finance') throw forbiddenError();
    const q = z.object({
      clientId: z.string().uuid().optional(),
      projectId: z.string().uuid().optional(),
      outstandingOnly: z.enum(['true', 'false']).optional(),
    }).parse(request.query);

    const scope = buildClientScopeSql(ctx, 1, 'c');
    const params: unknown[] = [...scope.params];
    const where: string[] = ['ri.deleted_at IS NULL', 'c.deleted_at IS NULL', scope.sql];

    if (q.clientId) {
      params.push(q.clientId);
      where.push(`ri.client_id = $${params.length}::uuid`);
    }
    if (q.projectId) {
      params.push(q.projectId);
      where.push(`ri.project_id = $${params.length}::uuid`);
    }
    if (q.outstandingOnly === 'true') {
      where.push(`ri.status IN ('not_sent','requested','received','rejected')`);
    }

    const res = await pool.query<Record<string, unknown>>(
      `SELECT ri.*, c.display_name AS client_name, c.status AS client_status,
              p.name AS project_name, d.display_name AS document_name,
              a.name AS assignee_name
       FROM document_request_items ri
       JOIN clients c ON c.id = ri.client_id
       LEFT JOIN projects p ON p.id = ri.project_id
       LEFT JOIN staff a ON a.id = p.assignee_id
       LEFT JOIN documents d ON d.id = ri.document_id
       WHERE ${where.join(' AND ')}
       ORDER BY ri.due_on ASC, ri.created_at DESC`,
      params
    );

    const items: DocumentRequestItemDTO[] = res.rows.map((r) => ({
      id: String(r.id),
      requestId: String(r.request_id),
      clientId: String(r.client_id),
      clientName: String(r.client_name),
      projectId: r.project_id ? String(r.project_id) : null,
      projectName: r.project_name ? String(r.project_name) : null,
      taskId: r.task_id ? String(r.task_id) : null,
      name: String(r.name),
      instructions: r.instructions ? String(r.instructions) : null,
      periodYear: r.period_year !== null ? Number(r.period_year) : null,
      dueOn: String(r.due_on).slice(0, 10),
      required: Boolean(r.required),
      status: r.status as RequestItemStatus,
      statusReason: r.status_reason ? String(r.status_reason) : null,
      documentId: r.document_id ? String(r.document_id) : null,
      documentName: r.document_name ? String(r.document_name) : null,
      reminderCount: Number(r.reminder_count),
      lastRemindedAt: r.last_reminded_at ? new Date(String(r.last_reminded_at)).toISOString() : null,
      nextReminderOn: r.next_reminder_on ? String(r.next_reminder_on).slice(0, 10) : null,
      remindersPaused: String(r.client_status) !== 'active',
      assigneeName: r.assignee_name ? String(r.assignee_name) : null,
      updatedAt: new Date(String(r.updated_at)).toISOString(),
    }));
    return { items };
  });

  app.post('/api/requests', async (request, reply) => {
    const ctx = requireAuth(request.auth);
    if (ctx.user.role === 'finance') throw forbiddenError();
    const input = z.object({
      clientId: z.string().uuid(),
      projectId: z.string().uuid().nullable().optional(),
      taskId: z.string().uuid().nullable().optional(),
      itemsText: z.string().trim().min(1).max(4000),
      instructions: z.string().trim().max(1000).optional(),
      periodYear: z.number().int().min(1990).max(2100).nullable().optional(),
      dueOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      required: z.boolean().default(true),
      sendMode: z.enum(['now', 'scheduled', 'after_section']).default('now'),
      remindDaysBefore: z.number().int().min(0).max(60).default(3),
      remindEveryDays: z.number().int().min(1).max(60).default(7),
    }).parse(request.body);

    await assertClientInScope(ctx, input.clientId);
    const lines = input.itemsText.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    if (lines.length === 0) throw validationError('Add at least one document item.');

    const requestId = await withTransaction(async (client) => {
      const rIns = await client.query<{ id: string }>(
        `INSERT INTO document_requests (client_id, project_id, task_id, send_mode, sent_at, remind_days_before, remind_every_days, created_by, updated_by)
         VALUES ($1, $2, $3, $4::text, CASE WHEN $4::text = 'now' THEN now() ELSE NULL END, $5, $6, $7, $7) RETURNING id`,
        [input.clientId, input.projectId ?? null, input.taskId ?? null, input.sendMode, input.remindDaysBefore, input.remindEveryDays, ctx.user.id]
      );
      const rid = rIns.rows[0].id;
      const nextRem = input.sendMode === 'now' ? addDaysIso(input.dueOn, -input.remindDaysBefore) : null;
      const st: RequestItemStatus = input.sendMode === 'now' ? 'requested' : 'not_sent';

      for (const name of lines) {
        await client.query(
          `INSERT INTO document_request_items (request_id, client_id, project_id, task_id, name, instructions, period_year, due_on, required, status, next_reminder_on, created_by, updated_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8::date, $9, $10, $11::date, $12, $12)`,
          [rid, input.clientId, input.projectId ?? null, input.taskId ?? null, name.slice(0, 240), input.instructions ?? null, input.periodYear ?? null, input.dueOn, input.required, st, nextRem, ctx.user.id]
        );
      }

      if (input.sendMode === 'now') {
        await writeActivity(client, {
          clientId: input.clientId,
          actorId: ctx.user.id,
          kind: 'request_sent_simulated',
          summary: `Simulated, not sent: Requested ${lines.length} document item(s) due ${input.dueOn}.`,
          recordType: 'document_request',
          recordId: rid,
        });
      }
      return rid;
    });
    return reply.status(201).send({ id: requestId, count: lines.length, simulatedLabel: 'Simulated, not sent' });
  });

  app.patch('/api/request-items/:id/status', async (request) => {
    const ctx = requireAuth(request.auth);
    if (ctx.user.role === 'finance') throw forbiddenError();
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    const input = z.object({
      status: REQ_STATUS_ENUM,
      reason: z.string().trim().max(500).optional(),
    }).parse(request.body);

    if ((REASON_REQUIRED_REQUEST_STATUSES as readonly string[]).includes(input.status) && (!input.reason || input.reason.length < 2)) {
      throw validationError('Enter a reason for this status change.', { reason: 'Enter a reason.' });
    }

    const stopReminders = ['received', 'accepted', 'waived', 'not_applicable'].includes(input.status);
    return withTransaction(async (client) => {
      const scope = buildClientScopeSql(ctx, 2, 'c');
      const cur = await client.query<Record<string, unknown>>(
        `SELECT ri.* FROM document_request_items ri JOIN clients c ON c.id = ri.client_id
         WHERE ri.id = $1::uuid AND ri.deleted_at IS NULL AND ${scope.sql}`,
        [id, ...scope.params]
      );
      if (cur.rows.length === 0) throw notFoundError();

      await client.query(
        `UPDATE document_request_items
         SET status = $2::text,
             status_reason = $3::text,
             next_reminder_on = CASE WHEN $4::boolean THEN NULL ELSE COALESCE(next_reminder_on, $5::date) END,
             updated_at = now(), updated_by = $6::uuid, version = version + 1
         WHERE id = $1::uuid`,
        [id, input.status, input.reason ?? null, stopReminders, todayInFirmTz(), ctx.user.id]
      );
      await writeActivity(client, {
        clientId: String(cur.rows[0].client_id),
        actorId: ctx.user.id,
        kind: 'request_status_changed',
        summary: `Request item "${String(cur.rows[0].name)}" marked ${input.status}${input.reason ? ` (${input.reason})` : ''}.`,
        recordType: 'document_request_item',
        recordId: id,
      });
      return { ok: true, status: input.status, remindersStopped: stopReminders };
    });
  });

  // Trigger simulated reminder manually (combines client items)
  app.post('/api/requests/run-reminders', async (request) => {
    const ctx = requireAuth(request.auth);
    if (!['administrator', 'partner', 'lead'].includes(ctx.user.role)) throw forbiddenError();
    const { runForDay } = z.object({ runForDay: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() }).parse(request.body ?? {});
    return processDocumentReminders(pool, runForDay ?? todayInFirmTz());
  });

  // ---- Unified Inbox (Email + SMS), Unassigned, Email-to-Project (Section 13.3 & 7.10) ----
  app.get('/api/messages', async (request) => {
    const ctx = requireAuth(request.auth);
    const q = z.object({
      clientId: z.string().uuid().optional(),
      channel: z.enum(['email', 'sms']).optional(),
      unreadOnly: z.enum(['true', 'false']).optional(),
      hasAttachments: z.enum(['true', 'false']).optional(),
      search: z.string().trim().max(120).optional(),
    }).parse(request.query);

    const scope = buildClientScopeSql(ctx, 1, 'c');
    const params: unknown[] = [...scope.params];
    const where: string[] = ['m.deleted_at IS NULL', 'm.client_id IS NOT NULL', 'c.deleted_at IS NULL', scope.sql];

    if (q.clientId) {
      params.push(q.clientId);
      where.push(`m.client_id = $${params.length}::uuid`);
    }
    if (q.channel) {
      params.push(q.channel);
      where.push(`m.channel = $${params.length}::text`);
    }
    if (q.unreadOnly === 'true') where.push(`m.direction = 'in' AND m.read_at IS NULL`);
    if (q.hasAttachments === 'true') {
      where.push(`EXISTS (SELECT 1 FROM message_attachments ma WHERE ma.message_id = m.id)`);
    }
    if (q.search) {
      params.push(`%${q.search}%`);
      const p = `$${params.length}`;
      where.push(`(m.sender_address ILIKE ${p} OR COALESCE(m.subject,'') ILIKE ${p} OR m.body ILIKE ${p})`);
    }

    const res = await pool.query<Record<string, unknown>>(
      `SELECT m.*, c.display_name AS client_name,
              tp.project_id AS linked_project_id, p.name AS linked_project_name,
              (SELECT COUNT(*)::int FROM message_attachments ma WHERE ma.message_id = m.id) AS att_cnt
       FROM messages m
       JOIN clients c ON c.id = m.client_id
       LEFT JOIN thread_projects tp ON tp.thread_id = m.thread_id
       LEFT JOIN projects p ON p.id = tp.project_id
       WHERE ${where.join(' AND ')}
       ORDER BY m.sent_at DESC`,
      params
    );

    const map = new Map<string, MessageThreadSummary>();
    for (const r of res.rows) {
      const tid = String(r.thread_id);
      const isUnread = r.direction === 'in' && !r.read_at;
      const cur = map.get(tid);
      if (!cur) {
        map.set(tid, {
          threadId: tid,
          subject: r.subject ? String(r.subject) : (r.channel === 'sms' ? 'SMS conversation' : '(No subject)'),
          clientId: String(r.client_id),
          clientName: String(r.client_name),
          channel: r.channel as 'email' | 'sms',
          senderAddress: String(r.sender_address),
          unreadCount: isUnread ? 1 : 0,
          messageCount: 1,
          hasAttachments: Number(r.att_cnt) > 0,
          latestSnippet: String(r.body).slice(0, 120),
          latestAt: new Date(String(r.sent_at)).toISOString(),
          linkedProjectId: r.linked_project_id ? String(r.linked_project_id) : null,
          linkedProjectName: r.linked_project_name ? String(r.linked_project_name) : null,
        });
      } else {
        cur.messageCount++;
        if (isUnread) cur.unreadCount++;
        if (Number(r.att_cnt) > 0) cur.hasAttachments = true;
      }
    }
    return { threads: Array.from(map.values()) };
  });

  app.get('/api/messages/thread/:threadId', async (request) => {
    const ctx = requireAuth(request.auth);
    const { threadId } = z.object({ threadId: z.string().uuid() }).parse(request.params);

    const msgRes = await pool.query<Record<string, unknown>>(
      `SELECT m.*, c.display_name AS client_name,
              tp.project_id AS linked_project_id, p.name AS linked_project_name
       FROM messages m
       LEFT JOIN clients c ON c.id = m.client_id
       LEFT JOIN thread_projects tp ON tp.thread_id = m.thread_id
       LEFT JOIN projects p ON p.id = tp.project_id
       WHERE m.thread_id = $1::uuid AND m.deleted_at IS NULL
       ORDER BY m.sent_at ASC`,
      [threadId]
    );
    if (msgRes.rows.length === 0) throw notFoundError();
    const firstClientId = msgRes.rows.find((r) => r.client_id)?.client_id;
    if (firstClientId) {
      await assertClientInScope(ctx, String(firstClientId));
    } else if (!canManageUnassignedInbox(ctx)) {
      throw forbiddenError();
    }

    const msgIds = msgRes.rows.map((r) => String(r.id));
    const attRes = await pool.query<Record<string, unknown>>(
      `SELECT * FROM message_attachments WHERE message_id = ANY($1::uuid[])`,
      [msgIds]
    );

    // Mark incoming messages read
    await pool.query(
      `UPDATE messages SET read_at = now() WHERE thread_id = $1::uuid AND direction = 'in' AND read_at IS NULL`,
      [threadId]
    );

    const items: MessageDTO[] = msgRes.rows.map((r) => ({
      id: String(r.id),
      threadId: String(r.thread_id),
      clientId: r.client_id ? String(r.client_id) : null,
      clientName: r.client_name ? String(r.client_name) : null,
      channel: r.channel as 'email' | 'sms',
      direction: r.direction as 'in' | 'out',
      senderAddress: String(r.sender_address),
      recipientAddress: String(r.recipient_address),
      subject: r.subject ? String(r.subject) : null,
      body: String(r.body),
      sentAt: new Date(String(r.sent_at)).toISOString(),
      simulatedLabel: r.simulated_label ? String(r.simulated_label) : null,
      read: true,
      notClientRelated: Boolean(r.not_client_related),
      attachments: attRes.rows
        .filter((a) => String(a.message_id) === String(r.id))
        .map((a) => ({
          id: String(a.id),
          name: String(a.name),
          mimeType: String(a.mime_type),
          sizeBytes: Number(a.size_bytes),
          savedDocumentId: a.saved_document_id ? String(a.saved_document_id) : null,
        })),
      linkedProjectId: r.linked_project_id ? String(r.linked_project_id) : null,
      linkedProjectName: r.linked_project_name ? String(r.linked_project_name) : null,
      sensitiveWarning: detectSensitiveTextWarning(String(r.body)),
    }));
    return { threadId, messages: items };
  });

  // Outbound simulated message / reply (Rule 13.3: SMS consent & opt-out enforced, sensitive warning surfaced)
  app.post('/api/messages', async (request, reply) => {
    const ctx = requireAuth(request.auth);
    const input = z.object({
      clientId: z.string().uuid(),
      threadId: z.string().uuid().optional(),
      channel: z.enum(['email', 'sms']),
      recipientAddress: z.string().trim().min(3).max(200),
      subject: z.string().trim().max(240).optional(),
      body: z.string().trim().min(1).max(10000),
    }).parse(request.body);

    await assertClientInScope(ctx, input.clientId);

    if (input.channel === 'sms') {
      const cRes = await pool.query<{ mobile: string | null; sms_consent_at: string | null; sms_opt_out_at: string | null }>(
        `SELECT mobile, sms_consent_at, sms_opt_out_at FROM client_contacts WHERE client_id = $1::uuid AND is_primary = true LIMIT 1`,
        [input.clientId]
      );
      const cc = cRes.rows[0];
      if (!cc?.mobile) throw validationError('This client has no mobile number on file for SMS.');
      if (cc.sms_opt_out_at) throw validationError('This client opted out of SMS messages.');
      if (!cc.sms_consent_at) throw validationError('Record SMS consent on the client before sending a text message.');
    }

    const threadId = input.threadId ?? crypto.randomUUID();
    const warning = detectSensitiveTextWarning(input.body);
    const ins = await pool.query<{ id: string; sent_at: string }>(
      `INSERT INTO messages (thread_id, client_id, channel, direction, sender_address, recipient_address, subject, body, simulated_label, read_at, created_by, updated_by)
       VALUES ($1, $2, $3, 'out', $4, $5, $6, $7, 'Simulated, not sent', now(), $8, $8)
       RETURNING id, sent_at`,
      [threadId, input.clientId, input.channel, ctx.user.email, input.recipientAddress, input.subject ?? null, input.body, ctx.user.id]
    );

    await writeActivity(pool, {
      clientId: input.clientId,
      actorId: ctx.user.id,
      kind: input.channel === 'sms' ? 'sms_simulated' : 'email_simulated',
      summary: `Simulated, not sent: ${input.channel.toUpperCase()} to ${input.recipientAddress}${input.subject ? ` — "${input.subject}"` : ''}.`,
      recordType: 'message',
      recordId: ins.rows[0].id,
    });

    return reply.status(201).send({
      id: ins.rows[0].id,
      threadId,
      simulatedLabel: 'Simulated, not sent',
      sensitiveWarning: warning,
    });
  });

  // Demo helper: simulate an incoming message (tests exact-match routing vs Unassigned!)
  app.post('/api/messages/simulate-incoming', async (request, reply) => {
    const ctx = requireAuth(request.auth);
    const input = z.object({
      channel: z.enum(['email', 'sms']).default('email'),
      senderAddress: z.string().trim().min(3).max(200),
      subject: z.string().trim().max(240).optional(),
      body: z.string().trim().min(1).max(10000),
    }).parse(request.body);

    const addr = input.senderAddress.toLowerCase();
    // 1. Check explicit sender rules
    const ruleRes = await pool.query<{ client_id: string }>(`SELECT client_id FROM sender_rules WHERE lower(address) = $1`, [addr]);
    let matchedClientId: string | null = null;
    if (ruleRes.rows.length === 1) {
      matchedClientId = ruleRes.rows[0].client_id;
    } else {
      // 2. Exact match across primary/secondary contacts (ONLY auto-files if EXACTLY 1 client matches!)
      const matchRes = await pool.query<{ client_id: string }>(
        `SELECT DISTINCT cc.client_id
         FROM client_contacts cc JOIN clients c ON c.id = cc.client_id
         WHERE c.deleted_at IS NULL
           AND (lower(COALESCE(cc.email, '')) = $1 OR COALESCE(cc.mobile, '') = $2)`,
        [addr, input.senderAddress.trim()]
      );
      if (matchRes.rows.length === 1) {
        matchedClientId = matchRes.rows[0].client_id;
      }
    }

    const threadId = crypto.randomUUID();
    const ins = await pool.query<{ id: string }>(
      `INSERT INTO messages (thread_id, client_id, channel, direction, sender_address, recipient_address, subject, body, created_by, updated_by)
       VALUES ($1, $2, $3, 'in', $4, 'team@musembt.example.com', $5, $6, $7, $7) RETURNING id`,
      [threadId, matchedClientId, input.channel, input.senderAddress, input.subject ?? null, input.body, ctx.user.id]
    );
    return reply.status(201).send({
      id: ins.rows[0].id,
      threadId,
      clientId: matchedClientId,
      routedTo: matchedClientId ? 'client' : 'unassigned',
    });
  });

  // Unassigned queue (Admin OR active `manage_unassigned_inbox` grant!)
  app.get('/api/unassigned', async (request) => {
    const ctx = requireAuth(request.auth);
    if (!canManageUnassignedInbox(ctx)) throw forbiddenError();

    const res = await pool.query<Record<string, unknown>>(
      `SELECT m.* FROM messages m
       WHERE m.client_id IS NULL AND m.not_client_related = false AND m.deleted_at IS NULL
       ORDER BY m.sent_at DESC`
    );
    return {
      items: res.rows.map((r) => ({
        id: String(r.id),
        threadId: String(r.thread_id),
        channel: r.channel as 'email' | 'sms',
        senderAddress: String(r.sender_address),
        subject: r.subject ? String(r.subject) : '(No subject)',
        body: String(r.body),
        sentAt: new Date(String(r.sent_at)).toISOString(),
      })),
    };
  });

  app.post('/api/unassigned/:id/assign', async (request) => {
    const ctx = requireAuth(request.auth);
    if (!canManageUnassignedInbox(ctx)) throw forbiddenError();
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    const input = z.object({
      clientId: z.string().uuid(),
      alwaysFileFromAddress: z.boolean().default(false),
    }).parse(request.body);

    await assertClientInScope(ctx, input.clientId);
    return withTransaction(async (client) => {
      const mRes = await client.query<{ thread_id: string; sender_address: string }>(
        `SELECT thread_id, sender_address FROM messages WHERE id = $1::uuid AND deleted_at IS NULL`,
        [id]
      );
      if (mRes.rows.length === 0) throw notFoundError();
      const { thread_id, sender_address } = mRes.rows[0];
      await client.query(
        `UPDATE messages SET client_id = $2, updated_at = now(), updated_by = $3, version = version + 1 WHERE thread_id = $1`,
        [thread_id, input.clientId, ctx.user.id]
      );
      if (input.alwaysFileFromAddress) {
        await client.query(
          `INSERT INTO sender_rules (address, client_id, created_by, updated_by)
           VALUES ($1, $2, $3, $3)
           ON CONFLICT (address) DO UPDATE SET client_id = EXCLUDED.client_id, updated_at = now(), updated_by = $3`,
          [sender_address.toLowerCase(), input.clientId, ctx.user.id]
        );
      }
      return { ok: true, threadId: thread_id, clientId: input.clientId };
    });
  });

  app.post('/api/unassigned/:id/dismiss', async (request) => {
    const ctx = requireAuth(request.auth);
    if (!canManageUnassignedInbox(ctx)) throw forbiddenError();
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    const { mode } = z.object({ mode: z.enum(['not_client_related', 'delete']).default('not_client_related') }).parse(request.body ?? {});
    if (mode === 'delete') {
      await pool.query(`UPDATE messages SET deleted_at = now(), deleted_by = $2 WHERE id = $1::uuid`, [id, ctx.user.id]);
    } else {
      await pool.query(`UPDATE messages SET not_client_related = true, updated_at = now(), updated_by = $2 WHERE id = $1::uuid`, [id, ctx.user.id]);
    }
    return { ok: true };
  });

  // Rule 7.10: Email thread -> AT MOST ONE project
  app.post('/api/threads/:threadId/create-project', async (request, reply) => {
    const ctx = requireAuth(request.auth);
    if (!['administrator', 'partner', 'lead', 'finance'].includes(ctx.user.role)) throw forbiddenError();
    const { threadId } = z.object({ threadId: z.string().uuid() }).parse(request.params);
    const input = z.object({
      name: z.string().trim().min(1).max(120),
      serviceName: z.string().trim().min(1).max(120),
      clientDueOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    }).parse(request.body);

    return withTransaction(async (client) => {
      const existing = await client.query<{ project_id: string }>(
        `SELECT project_id FROM thread_projects WHERE thread_id = $1::uuid`,
        [threadId]
      );
      if (existing.rows.length > 0) {
        return reply.status(200).send({ alreadyExists: true, projectId: existing.rows[0].project_id });
      }
      const mRes = await client.query<{ client_id: string | null; body: string }>(
        `SELECT client_id, body FROM messages WHERE thread_id = $1::uuid AND deleted_at IS NULL ORDER BY sent_at ASC LIMIT 1`,
        [threadId]
      );
      if (mRes.rows.length === 0) throw notFoundError();
      const clientId = mRes.rows[0].client_id;
      if (!clientId) throw validationError('Match this message to a client before creating a project.');

      await assertClientInScope(ctx, clientId, client as unknown as typeof pool);
      const pIns = await client.query<{ id: string }>(
        `INSERT INTO projects (name, client_id, service_name, start_on, internal_due_on, client_due_on, original_due_on, status, assignee_id, assigned_by, description, created_by, updated_by)
         VALUES ($1, $2, $3, $4::date, $5::date, $6::date, $6::date, 'not_started', $7, $7, $8, $7, $7) RETURNING id`,
        [input.name, clientId, input.serviceName, todayInFirmTz(), addDaysIso(input.clientDueOn, -3), input.clientDueOn, ctx.user.id, mRes.rows[0].body.slice(0, 500)]
      );
      const pid = pIns.rows[0].id;
      await client.query(`INSERT INTO project_sections (project_id, title, sort_order, created_by, updated_by) VALUES ($1, 'Steps', 0, $2, $2)`, [pid, ctx.user.id]);
      await client.query(`INSERT INTO thread_projects (thread_id, project_id, created_by, updated_by) VALUES ($1, $2, $3, $3)`, [threadId, pid, ctx.user.id]);
      return reply.status(201).send({ alreadyExists: false, projectId: pid });
    });
  });

  // Save email attachment to client Files folder
  app.post('/api/attachments/:id/save-to-folder', async (request, reply) => {
    const ctx = requireAuth(request.auth);
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    const input = z.object({
      folderYear: z.number().int().min(1990).max(2100).nullable().default(2026),
      docType: DOC_TYPE_ENUM.default('bank_statement'),
    }).parse(request.body ?? {});

    return withTransaction(async (client) => {
      const aRes = await client.query<Record<string, unknown>>(
        `SELECT ma.*, m.client_id FROM message_attachments ma JOIN messages m ON m.id = ma.message_id WHERE ma.id = $1::uuid`,
        [id]
      );
      if (aRes.rows.length === 0) throw notFoundError();
      const att = aRes.rows[0];
      if (!att.client_id) throw validationError('Assign this message to a client before saving attachments.');
      await assertClientInScope(ctx, String(att.client_id), client as unknown as typeof pool);
      if (att.saved_document_id) {
        return reply.status(200).send({ alreadySaved: true, documentId: String(att.saved_document_id) });
      }
      const dIns = await client.query<{ id: string }>(
        `INSERT INTO documents (client_id, folder_year, doc_type, display_name, created_by, updated_by)
         VALUES ($1, $2, $3, $4, $5, $5) RETURNING id`,
        [String(att.client_id), input.folderYear, input.docType, String(att.name), ctx.user.id]
      );
      const docId = dIns.rows[0].id;
      const vIns = await client.query<{ id: string }>(
        `INSERT INTO document_versions (document_id, number, original_name, storage_key, size_bytes, mime_type, sha256, created_by, updated_by)
         VALUES ($1, 1, $2, $3, $4, $5, $6, $7, $7) RETURNING id`,
        [docId, String(att.name), String(att.storage_key), Number(att.size_bytes), String(att.mime_type), String(att.sha256), ctx.user.id]
      );
      await client.query(`UPDATE documents SET current_version_id = $2 WHERE id = $1`, [docId, vIns.rows[0].id]);
      await client.query(`UPDATE message_attachments SET saved_document_id = $2 WHERE id = $1`, [id, docId]);
      return reply.status(201).send({ alreadySaved: false, documentId: docId });
    });
  });

  // ---- Client Logins Vault (Section 8.5 — encrypted, password NEVER in list!) ----
  app.get('/api/clients/:clientId/logins', async (request) => {
    const ctx = requireAuth(request.auth);
    if (ctx.user.role === 'finance') throw forbiddenError();
    const { clientId } = z.object({ clientId: z.string().uuid() }).parse(request.params);
    await assertClientInScope(ctx, clientId);

    const isAssoc = ctx.user.role === 'associate';
    const res = await pool.query<Record<string, unknown>>(
      `SELECT l.id, l.client_id, l.name, l.category, l.url, l.username, l.account_hint, l.note, l.updated_at,
              COALESCE(ARRAY(SELECT staff_id::text FROM client_login_shares WHERE login_id = l.id), ARRAY[]::text[]) AS shared_ids
       FROM client_logins l
       WHERE l.client_id = $1::uuid AND l.deleted_at IS NULL
         ${isAssoc ? `AND EXISTS (SELECT 1 FROM client_login_shares ls WHERE ls.login_id = l.id AND ls.staff_id = $2::uuid)` : ''}
       ORDER BY l.name ASC`,
      isAssoc ? [clientId, ctx.user.id] : [clientId]
    );
    const items: ClientLoginSummary[] = res.rows.map((r) => ({
      id: String(r.id),
      clientId: String(r.client_id),
      name: String(r.name),
      category: String(r.category),
      url: r.url ? String(r.url) : null,
      username: String(r.username),
      accountHint: r.account_hint ? String(r.account_hint) : null,
      note: r.note ? String(r.note) : null,
      sharedStaffIds: (r.shared_ids as string[]) ?? [],
      updatedAt: new Date(String(r.updated_at)).toISOString(),
    }));
    return { items };
  });

  app.post('/api/clients/:clientId/logins', async (request, reply) => {
    const ctx = requireAuth(request.auth);
    if (!['administrator', 'partner', 'lead'].includes(ctx.user.role)) throw forbiddenError();
    const { clientId } = z.object({ clientId: z.string().uuid() }).parse(request.params);
    await assertClientInScope(ctx, clientId);
    const input = z.object({
      name: z.string().trim().min(1).max(120),
      category: z.string().trim().min(1).max(60).default('Portal'),
      url: z.string().trim().max(300).optional(),
      username: z.string().trim().min(1).max(120),
      password: z.string().min(1).max(200),
      accountHint: z.string().trim().max(4).optional(),
      note: z.string().trim().max(500).optional(),
      sharedStaffIds: z.array(z.string().uuid()).default([]),
    }).parse(request.body);

    const id = await withTransaction(async (client) => {
      const ins = await client.query<{ id: string }>(
        `INSERT INTO client_logins (client_id, name, category, url, username, password_encrypted, account_hint, note, created_by, updated_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $9) RETURNING id`,
        [clientId, input.name, input.category, input.url ?? null, input.username, encryptField(input.password), input.accountHint ?? null, input.note ?? null, ctx.user.id]
      );
      for (const sid of input.sharedStaffIds) {
        await client.query(`INSERT INTO client_login_shares (login_id, staff_id, created_by) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`, [ins.rows[0].id, sid, ctx.user.id]);
      }
      await writeAuditLog(client, {
        actorId: ctx.user.id,
        action: 'client_login.created',
        recordType: 'client_login',
        recordId: ins.rows[0].id,
        newValues: { clientId, name: input.name, category: input.category },
        ip: request.ip,
      });
      return ins.rows[0].id;
    });
    return reply.status(201).send({ id });
  });

  app.post('/api/logins/:id/reveal', async (request) => {
    const ctx = requireAuth(request.auth);
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    if (ctx.user.role === 'finance') {
      await writeAuditLog(pool, { actorId: ctx.user.id, action: 'client_login.denied', recordType: 'client_login', recordId: id, ip: request.ip });
      throw forbiddenError();
    }
    const res = await pool.query<Record<string, unknown>>(
      `SELECT l.id, l.client_id, l.name, l.password_encrypted,
              EXISTS (SELECT 1 FROM client_login_shares ls WHERE ls.login_id = l.id AND ls.staff_id = $2::uuid) AS is_shared
       FROM client_logins l WHERE l.id = $1::uuid AND l.deleted_at IS NULL`,
      [id, ctx.user.id]
    );
    if (res.rows.length === 0) throw notFoundError();
    const row = res.rows[0];
    try {
      await assertClientInScope(ctx, String(row.client_id));
    } catch {
      await writeAuditLog(pool, { actorId: ctx.user.id, action: 'client_login.denied', recordType: 'client_login', recordId: id, ip: request.ip });
      throw forbiddenError();
    }
    if (ctx.user.role === 'associate' && !row.is_shared) {
      await writeAuditLog(pool, { actorId: ctx.user.id, action: 'client_login.denied', recordType: 'client_login', recordId: id, ip: request.ip });
      throw forbiddenError();
    }

    // Rule 8.5: Log every view — NEVER record the password itself!
    await writeAuditLog(pool, {
      actorId: ctx.user.id,
      action: 'client_login.revealed',
      recordType: 'client_login',
      recordId: id,
      newValues: { loginName: String(row.name) },
      ip: request.ip,
    });
    return { password: decryptField(String(row.password_encrypted)), hideAfterSeconds: 30 };
  });
}

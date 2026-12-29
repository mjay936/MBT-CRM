import type {
  ClientDetail,
  ClientListItem,
  ClientRelationshipItem,
  ClientStatus,
  ClientType,
  MissingActivationItem,
  OwnerResultSource,
  OwnerYearResult,
  TagDef,
} from '@muse/shared';
import type { Queryable } from '../../db/pool.js';
import { keyedFingerprint } from '../../lib/crypto.js';
import type { AuthContext } from '../access/access.service.js';
import { maskTaxId, normalizeTaxId } from './client-id.js';

/**
 * Builds the parameterized SQL scope predicate restricting `clients c` to what `ctx` may open.
 * Rule 3.1 & 3.2: Applied on EVERY read, search, count, export, and group member count.
 */
export function buildClientScopeSql(
  ctx: AuthContext,
  startParamIndex: number,
  alias = 'c'
): { sql: string; params: unknown[] } {
  const role = ctx.user.role;
  const userId = ctx.user.id;
  const params: unknown[] = [];

  if (role === 'administrator') {
    return { sql: 'TRUE', params };
  }

  const clauses: string[] = [];

  if (role === 'partner') {
    params.push(userId);
    const p = `$${startParamIndex + params.length - 1}`;
    clauses.push(`(${alias}.partner_id = ${p} OR ${alias}.lead_id IN (SELECT id FROM staff WHERE manager_id = ${p}))`);
  } else if (role === 'lead') {
    params.push(userId);
    clauses.push(`${alias}.lead_id = $${startParamIndex + params.length - 1}`);
  } else if (role === 'finance') {
    // Section 3 table: Finance sees all activated clients
    clauses.push(`${alias}.activated_at IS NOT NULL`);
  } else if (role === 'associate') {
    // Rule 3.7: An Associate reaches a client only through open assigned work (or explicit grant below)
    params.push(userId);
    const p = `$${startParamIndex + params.length - 1}::uuid`;
    clauses.push(
      `EXISTS (
         SELECT 1 FROM projects ap
         WHERE ap.client_id = ${alias}.id
           AND ap.deleted_at IS NULL
           AND ap.status NOT IN ('completed', 'cancelled')
           AND (
             ap.assignee_id = ${p}
             OR ap.reviewer_id = ${p}
             OR EXISTS (SELECT 1 FROM tasks at WHERE at.project_id = ap.id AND at.assignee_id = ${p} AND at.status <> 'done')
           )
       )`
    );
  }

  // Check active extra access grants widening client visibility (Rule 3.4 & 3.8)
  const relevantGrants = ctx.activeGrants.filter((g) =>
    ['view_clients_in_scope', 'edit_client_details', 'manage_groups_and_tags'].includes(g.feature)
  );
  for (const g of relevantGrants) {
    if (g.scopeType === 'firm') {
      return { sql: 'TRUE', params: [] };
    }
    if (g.scopeType === 'tree' && g.scopeId) {
      params.push(g.scopeId);
      clauses.push(`${alias}.partner_id = $${startParamIndex + params.length - 1}`);
    } else if (g.scopeType === 'team' && g.scopeId) {
      params.push(g.scopeId);
      clauses.push(`${alias}.lead_id = $${startParamIndex + params.length - 1}`);
    } else if (g.scopeType === 'clients') {
      params.push(g.id);
      clauses.push(
        `${alias}.id IN (SELECT client_id FROM access_grant_clients WHERE grant_id = $${startParamIndex + params.length - 1})`
      );
    }
  }

  if (clauses.length === 0) {
    return { sql: 'FALSE', params: [] };
  }

  return { sql: `(${clauses.join(' OR ')})`, params };
}

export async function writeActivity(
  db: Queryable,
  input: {
    clientId: string;
    actorId: string | null;
    kind: string;
    summary: string;
    recordType: string;
    recordId: string;
    hasAmount?: boolean;
  }
): Promise<void> {
  await db.query(
    `INSERT INTO activity (client_id, actor_id, kind, summary, record_type, record_id, has_amount, created_by, updated_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $2, $2)`,
    [
      input.clientId,
      input.actorId,
      input.kind,
      input.summary,
      input.recordType,
      input.recordId,
      input.hasAmount ?? false,
    ]
  );
}

/** Rule 2.6: Duplicate SSN/EIN check returning generic boolean without revealing other clients */
export async function checkDuplicateTaxId(
  db: Queryable,
  type: ClientType,
  rawTaxId: string,
  excludeClientId?: string
): Promise<boolean> {
  const digits = normalizeTaxId(rawTaxId);
  if (digits.length !== 9) return false;
  const fp = keyedFingerprint(`${type}:${digits}`);
  const crossFp = keyedFingerprint(`${type === 'individual' ? 'business' : 'individual'}:${digits}`);
  const res = await db.query(
    `SELECT 1 FROM clients
     WHERE deleted_at IS NULL
       AND tax_id_match IN ($1, $2)
       ${excludeClientId ? 'AND id <> $3' : ''}
     LIMIT 1`,
    excludeClientId ? [fp, crossFp, excludeClientId] : [fp, crossFp]
  );
  return res.rows.length > 0;
}

export function computeTaxIdMatch(type: ClientType, digits: string): string {
  return keyedFingerprint(`${type}:${digits}`);
}

/** Prevents circular ownership chains (Section 14.3) */
export async function wouldCreateOwnershipCycle(
  db: Queryable,
  ownerId: string,
  businessId: string
): Promise<boolean> {
  if (ownerId === businessId) return true;
  const res = await db.query(
    `WITH RECURSIVE chain AS (
       SELECT from_client_id, to_client_id
       FROM client_relationships
       WHERE kind = 'owner' AND to_client_id = $1
       UNION
       SELECT r.from_client_id, r.to_client_id
       FROM client_relationships r
       JOIN chain c ON r.to_client_id = c.from_client_id
       WHERE r.kind = 'owner'
     )
     SELECT 1 FROM chain WHERE from_client_id = $2 LIMIT 1`,
    [ownerId, businessId]
  );
  return res.rows.length > 0;
}

export async function computeMissingForActivation(
  db: Queryable,
  clientRow: Record<string, unknown>
): Promise<MissingActivationItem[]> {
  const missing: MissingActivationItem[] = [];
  const clientId = String(clientRow.id);
  const type = clientRow.type as ClientType;

  if (!clientRow.legal_name || !String(clientRow.legal_name).trim()) {
    missing.push({ key: 'legal_name', label: 'Legal name', step: 1 });
  }
  if (type === 'business' && !clientRow.entity_type) {
    missing.push({ key: 'entity_type', label: 'Entity type', step: 1 });
  }

  const contactsRes = await db.query<{ is_primary: boolean; is_registered_signer: boolean; email: string | null }>(
    `SELECT is_primary, is_registered_signer, email FROM client_contacts WHERE client_id = $1`,
    [clientId]
  );
  if (contactsRes.rows.length === 0 || !contactsRes.rows.some((c) => c.is_primary)) {
    missing.push({ key: 'primary_contact', label: 'Main contact', step: 2 });
  }
  if (!contactsRes.rows.some((c) => c.is_registered_signer && c.email)) {
    missing.push({ key: 'registered_signer', label: 'Registered signer with email', step: 2 });
  }

  if (!clientRow.tax_id_encrypted) {
    missing.push({ key: 'tax_id', label: type === 'individual' ? 'SSN' : 'EIN', step: 3 });
  }

  const statesRes = await db.query<{ cnt: string }>(
    `SELECT COUNT(*)::text AS cnt FROM client_filing_states WHERE client_id = $1`,
    [clientId]
  );
  if (Number(statesRes.rows[0].cnt) === 0) {
    missing.push({ key: 'filing_states', label: 'At least one filing state', step: 3 });
  }

  // Rule 8.3: Required custom fields block activation for new clients
  const reqFieldsRes = await db.query<{ id: string; name: string; value: unknown }>(
    `SELECT cf.id, cf.name, cfv.value
     FROM custom_fields cf
     LEFT JOIN custom_field_values cfv ON cfv.field_id = cf.id AND cfv.client_id = $1
     WHERE cf.archived_at IS NULL
       AND cf.required_for_activation = true
       AND (cf.applies_to = 'both' OR cf.applies_to = $2)
     ORDER BY cf.sort_order, cf.name`,
    [clientId, type]
  );
  for (const rf of reqFieldsRes.rows) {
    const val = rf.value;
    const isEmpty =
      val === null ||
      val === undefined ||
      (typeof val === 'string' && val.trim() === '') ||
      (Array.isArray(val) && val.length === 0);
    if (isEmpty) {
      missing.push({ key: `cf:${rf.id}`, label: `Custom field: ${rf.name}`, step: 3 });
    }
  }

  return missing;
}

export async function getClientDetail(
  db: Queryable,
  ctx: AuthContext,
  clientId: string
): Promise<ClientDetail | null> {
  const scope = buildClientScopeSql(ctx, 2, 'c');
  const res = await db.query<Record<string, unknown>>(
    `SELECT c.*,
            p.name AS partner_name,
            l.name AS lead_name,
            ab.name AS activated_by_name,
            ub.name AS updated_by_name,
            EXISTS (SELECT 1 FROM favorites f WHERE f.staff_id = $1 AND f.client_id = c.id) AS is_favorite
     FROM clients c
     JOIN staff p ON p.id = c.partner_id
     JOIN staff l ON l.id = c.lead_id
     LEFT JOIN staff ab ON ab.id = c.activated_by
     LEFT JOIN staff ub ON ub.id = c.updated_by
     WHERE c.id = $1::uuid AND c.deleted_at IS NULL AND ${scope.sql}`.replace('$1::uuid', `$${scope.params.length + 2}::uuid`),
    [ctx.user.id, ...scope.params, clientId]
  );

  if (res.rows.length === 0) return null;
  const c = res.rows[0];
  const type = c.type as ClientType;

  const contactsRes = await db.query<Record<string, unknown>>(`SELECT * FROM client_contacts WHERE client_id = $1 ORDER BY is_primary DESC, name`, [clientId]);
  const addressesRes = await db.query<Record<string, unknown>>(`SELECT * FROM client_addresses WHERE client_id = $1 ORDER BY kind`, [clientId]);
  const statesRes = await db.query<Record<string, unknown>>(`SELECT * FROM client_filing_states WHERE client_id = $1 ORDER BY state, starts_on`, [clientId]);
  const teamRes = await db.query<Record<string, unknown>>(
    `SELECT ct.place, ct.staff_id, s.name AS staff_name
     FROM client_team ct JOIN staff s ON s.id = ct.staff_id
     WHERE ct.client_id = $1`,
    [clientId]
  );
  const groupsRes = await db.query<{ id: string; name: string }>(
    `SELECT g.id, g.name FROM client_groups g JOIN client_group_members gm ON gm.group_id = g.id WHERE gm.client_id = $1 ORDER BY g.name`,
    [clientId]
  );
  const tagsRes = await db.query<Record<string, unknown>>(
    `SELECT t.id, t.name, t.color, t.archived_at, t.version
     FROM tags t JOIN taggings tg ON tg.tag_id = t.id
     WHERE tg.record_type = 'client' AND tg.record_id = $1 AND t.archived_at IS NULL
     ORDER BY t.name`,
    [clientId]
  );
  const cfvRes = await db.query<{ field_id: string; value: unknown }>(
    `SELECT field_id, value FROM custom_field_values WHERE client_id = $1`,
    [clientId]
  );
  const payAuthRes = await db.query<Record<string, unknown>>(`SELECT * FROM payment_authorizations WHERE client_id = $1`, [clientId]);
  const notesRes = await db.query<Record<string, unknown>>(
    `SELECT n.*, u.name AS created_by_name
     FROM pinned_notes n LEFT JOIN staff u ON u.id = n.created_by
     WHERE n.client_id = $1 ORDER BY n.sort_order, n.created_at DESC`,
    [clientId]
  );
  const relsRes = await db.query<Record<string, unknown>>(
    `SELECT r.*,
            fc.display_name AS from_name, fc.public_id AS from_public_id,
            tc.display_name AS to_name, tc.public_id AS to_public_id
     FROM client_relationships r
     JOIN clients fc ON fc.id = r.from_client_id
     JOIN clients tc ON tc.id = r.to_client_id
     WHERE (r.from_client_id = $1 OR r.to_client_id = $1)
       AND fc.deleted_at IS NULL AND tc.deleted_at IS NULL
     ORDER BY r.kind, tc.display_name`,
    [clientId]
  );

  // Compute which related client IDs this viewer can open (Rule 3.1)
  const relOtherIds = [...new Set(relsRes.rows.map((r) => (String(r.from_client_id) === clientId ? String(r.to_client_id) : String(r.from_client_id))))];
  const accessibleSet = new Set<string>();
  if (relOtherIds.length > 0) {
    const scopeCheck = buildClientScopeSql(ctx, 2, 'oc');
    const accRes = await db.query<{ id: string }>(
      `SELECT oc.id FROM clients oc WHERE oc.id = ANY($1::uuid[]) AND oc.deleted_at IS NULL AND ${scopeCheck.sql}`,
      [relOtherIds, ...scopeCheck.params]
    );
    for (const row of accRes.rows) accessibleSet.add(row.id);
  }

  const relationships: ClientRelationshipItem[] = relsRes.rows.map((r) => {
    const otherId = String(r.from_client_id) === clientId ? String(r.to_client_id) : String(r.from_client_id);
    return {
      id: String(r.id),
      fromClientId: String(r.from_client_id),
      fromClientName: String(r.from_name),
      fromPublicId: String(r.from_public_id),
      toClientId: String(r.to_client_id),
      toClientName: String(r.to_name),
      toPublicId: String(r.to_public_id),
      kind: r.kind as ClientRelationshipItem['kind'],
      ownershipBp: r.ownership_bp !== null ? Number(r.ownership_bp) : null,
      startsOn: String(r.starts_on).slice(0, 10),
      endsOn: r.ends_on ? String(r.ends_on).slice(0, 10) : null,
      canOpen: accessibleSet.has(otherId),
    };
  });

  // Total ownership percent for a business (Section 8.2)
  let totalOwnershipPercent: number | null = null;
  if (type === 'business') {
    const ownerRels = relationships.filter((r) => r.kind === 'owner' && r.toClientId === clientId && r.ownershipBp !== null);
    if (ownerRels.length > 0) {
      totalOwnershipPercent = Math.round(ownerRels.reduce((s, r) => s + (r.ownershipBp ?? 0), 0)) / 100;
    }
  }

  // Owner P/L roll-up (Section 8.2) — only for billing roles OR owner view (wait: Rule 2.15 protects firm prices, not client books, though we keep amounts clean)
  const ownerResultsRes = await db.query<Record<string, unknown>>(
    `SELECT o.*,
            bc.display_name AS business_name,
            bc.public_id AS business_public_id,
            cr.ownership_bp
     FROM owner_year_results o
     JOIN clients bc ON bc.id = o.business_client_id
     LEFT JOIN client_relationships cr
       ON cr.kind = 'owner' AND cr.from_client_id = o.owner_client_id AND cr.to_client_id = o.business_client_id
     WHERE (o.owner_client_id = $1 OR o.business_client_id = $1)
       AND bc.deleted_at IS NULL
     ORDER BY o.tax_year DESC, bc.display_name ASC`,
    [clientId]
  );

  const ownerYearResults: OwnerYearResult[] = ownerResultsRes.rows.map((r) => {
    const bp = r.ownership_bp !== null ? Number(r.ownership_bp) : null;
    const est = r.estimate_cents !== null ? Number(r.estimate_cents) : null;
    const fin = r.final_cents !== null ? Number(r.final_cents) : null;
    const base = fin ?? est;
    const ownerShareCents = base !== null && bp !== null ? Math.round((base * bp) / 10000) : null;
    const varianceCents = est !== null && fin !== null ? fin - est : null;
    return {
      id: String(r.id),
      ownerClientId: String(r.owner_client_id),
      businessClientId: String(r.business_client_id),
      businessName: String(r.business_name),
      businessPublicId: String(r.business_public_id),
      ownershipBp: bp,
      taxYear: Number(r.tax_year),
      estimateCents: est,
      finalCents: fin,
      ownerShareCents,
      varianceCents,
      source: r.source as OwnerResultSource,
      version: Number(r.version),
    };
  });

  const customValues: Record<string, unknown> = {};
  for (const row of cfvRes.rows) customValues[row.field_id] = row.value;

  const missingForActivation = await computeMissingForActivation(db, c);

  // Check if an active grant widens access for this exact client
  const wideningGrant = ctx.activeGrants.find(
    (g) =>
      g.scopeType === 'firm' ||
      (g.scopeType === 'tree' && g.scopeId === String(c.partner_id)) ||
      (g.scopeType === 'team' && g.scopeId === String(c.lead_id))
  );

  return {
    id: String(c.id),
    publicId: String(c.public_id),
    type,
    legalName: String(c.legal_name),
    displayName: String(c.display_name),
    status: c.status as ClientStatus,
    entityType: c.entity_type ? String(c.entity_type) : null,
    taxReturnType: c.tax_return_type ? String(c.tax_return_type) : null,
    hasTaxId: Boolean(c.tax_id_encrypted),
    maskedTaxId: maskTaxId(type, c.tax_id_last4 ? String(c.tax_id_last4) : null),
    yearEndMonth: Number(c.year_end_month),
    yearEndDay: Number(c.year_end_day),
    accountingSoftware: c.accounting_software ? String(c.accounting_software) : null,
    contactMethod: String(c.contact_method),
    requestedServices: (c.requested_services as string[]) ?? [],
    partnerId: String(c.partner_id),
    partnerName: String(c.partner_name),
    leadId: String(c.lead_id),
    leadName: String(c.lead_name),
    personalTaxEnrolled: Boolean(c.personal_tax_enrolled),
    onboardingStep: Number(c.onboarding_step),
    submittedForApprovalAt: c.submitted_for_approval_at ? new Date(String(c.submitted_for_approval_at)).toISOString() : null,
    activatedAt: c.activated_at ? new Date(String(c.activated_at)).toISOString() : null,
    activatedByName: c.activated_by_name ? String(c.activated_by_name) : null,
    endedReason: c.ended_reason ? String(c.ended_reason) : null,
    isFavorite: Boolean(c.is_favorite),
    extraAccessUntil: wideningGrant?.endsOn ?? null,
    version: Number(c.version),
    updatedAt: new Date(String(c.updated_at)).toISOString(),
    updatedByName: c.updated_by_name ? String(c.updated_by_name) : null,
    contacts: contactsRes.rows.map((r) => ({
      id: String(r.id),
      name: String(r.name),
      relationship: String(r.relationship),
      email: r.email ? String(r.email) : null,
      mobile: r.mobile ? String(r.mobile) : null,
      isPrimary: Boolean(r.is_primary),
      isRegisteredSigner: Boolean(r.is_registered_signer),
      smsConsentAt: r.sms_consent_at ? new Date(String(r.sms_consent_at)).toISOString() : null,
      smsOptOutAt: r.sms_opt_out_at ? new Date(String(r.sms_opt_out_at)).toISOString() : null,
    })),
    addresses: addressesRes.rows.map((r) => ({
      id: String(r.id),
      kind: r.kind as ClientDetail['addresses'][number]['kind'],
      line1: String(r.line1),
      line2: r.line2 ? String(r.line2) : null,
      city: String(r.city),
      state: String(r.state),
      zip: String(r.zip),
    })),
    filingStates: statesRes.rows.map((r) => ({
      id: String(r.id),
      state: String(r.state),
      taxes: (r.taxes as string[]) ?? [],
      startsOn: String(r.starts_on).slice(0, 10),
      endsOn: r.ends_on ? String(r.ends_on).slice(0, 10) : null,
    })),
    team: teamRes.rows.map((r) => ({
      place: r.place as ClientDetail['team'][number]['place'],
      staffId: String(r.staff_id),
      staffName: String(r.staff_name),
    })),
    groups: groupsRes.rows,
    tags: tagsRes.rows.map((t) => ({
      id: String(t.id),
      name: String(t.name),
      color: String(t.color),
      archivedAt: null,
      version: Number(t.version),
    })),
    customValues,
    paymentAuthorization: payAuthRes.rows[0]
      ? {
          id: String(payAuthRes.rows[0].id),
          allowedMethods: (payAuthRes.rows[0].allowed_methods as string[]) ?? [],
          authorizedByName: payAuthRes.rows[0].authorized_by_name ? String(payAuthRes.rows[0].authorized_by_name) : null,
          authorizedOn: payAuthRes.rows[0].authorized_on ? String(payAuthRes.rows[0].authorized_on).slice(0, 10) : null,
          status: payAuthRes.rows[0].status as 'none' | 'pending' | 'signed',
        }
      : null,
    pinnedNotes: notesRes.rows.map((n) => ({
      id: String(n.id),
      text: String(n.text),
      sortOrder: Number(n.sort_order),
      createdByName: n.created_by_name ? String(n.created_by_name) : null,
      updatedAt: new Date(String(n.updated_at)).toISOString(),
      version: Number(n.version),
    })),
    relationships,
    ownerYearResults,
    totalOwnershipPercent,
    missingForActivation,
  };
}

export async function attachListRelations(
  db: Queryable,
  rows: Record<string, unknown>[]
): Promise<ClientListItem[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((r) => String(r.id));

  const [groupsRes, tagsRes] = await Promise.all([
    db.query<{ client_id: string; id: string; name: string }>(
      `SELECT gm.client_id, g.id, g.name
       FROM client_group_members gm
       JOIN client_groups g ON g.id = gm.group_id
       WHERE gm.client_id = ANY($1::uuid[])
       ORDER BY g.name`,
      [ids]
    ),
    db.query<{ record_id: string; id: string; name: string; color: string; version: number }>(
      `SELECT tg.record_id, t.id, t.name, t.color, t.version
       FROM taggings tg
       JOIN tags t ON t.id = tg.tag_id
       WHERE tg.record_type = 'client' AND tg.record_id = ANY($1::uuid[]) AND t.archived_at IS NULL
       ORDER BY t.name`,
      [ids]
    ),
  ]);

  const groupsByClient = new Map<string, { id: string; name: string }[]>();
  for (const g of groupsRes.rows) {
    const arr = groupsByClient.get(g.client_id) ?? [];
    arr.push({ id: g.id, name: g.name });
    groupsByClient.set(g.client_id, arr);
  }

  const tagsByClient = new Map<string, TagDef[]>();
  for (const t of tagsRes.rows) {
    const arr = tagsByClient.get(t.record_id) ?? [];
    arr.push({ id: t.id, name: t.name, color: t.color, archivedAt: null, version: t.version });
    tagsByClient.set(t.record_id, arr);
  }

  const projRes = await db.query<{ client_id: string; open_count: number; next_due: string | null }>(
    `SELECT client_id, COUNT(*)::int AS open_count, MIN(client_due_on)::text AS next_due
     FROM projects
     WHERE deleted_at IS NULL
       AND status NOT IN ('completed', 'cancelled')
       AND client_id = ANY($1::uuid[])
     GROUP BY client_id`,
    [ids]
  ).catch(() => ({ rows: [] }));

  const projMap = new Map<string, { openCount: number; nextDue: string | null }>();
  for (const p of projRes.rows) {
    projMap.set(p.client_id, { openCount: p.open_count, nextDue: p.next_due ? p.next_due.slice(0, 10) : null });
  }

  return rows.map((r) => {
    const cid = String(r.id);
    const pm = projMap.get(cid);
    return {
      id: cid,
      publicId: String(r.public_id),
      type: r.type as ClientType,
      legalName: String(r.legal_name),
      displayName: String(r.display_name),
      status: r.status as ClientStatus,
      partnerId: String(r.partner_id),
      partnerName: String(r.partner_name),
      leadId: String(r.lead_id),
      leadName: String(r.lead_name),
      groups: groupsByClient.get(cid) ?? [],
      tags: tagsByClient.get(cid) ?? [],
      openProjectsCount: pm?.openCount ?? 0,
      nextDueDate: pm?.nextDue ?? null,
      isFavorite: Boolean(r.is_favorite),
      missingCount: Number(r.missing_count ?? 0),
      extraAccessUntil: null,
    };
  });
}

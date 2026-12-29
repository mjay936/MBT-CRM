import type pg from 'pg';
import { encryptField } from '../lib/crypto.js';
import { generateUniqueClientPublicId } from '../modules/clients/client-id.js';
import { computeTaxIdMatch } from '../modules/clients/clients.service.js';

/**
 * Seeds the exact 10 fictional clients from Section 17.2 plus Cedar Ridge Florist LLC
 * (per accepted #13, leaving Riverbend Cafe LLC clean in Onboarding for the walkthrough).
 * All emails end in example.com, phones use 555-01xx, tax IDs are fictional (00-xxxxxxx / 900-xx-xxxx).
 */
export async function seedDemoClients(client: pg.PoolClient): Promise<void> {
  const existing = await client.query<{ cnt: string }>(`SELECT COUNT(*)::text AS cnt FROM clients`);
  if (Number(existing.rows[0].cnt) > 0) return;

  const staffRes = await client.query<{ id: string; email: string }>(`SELECT id, email FROM staff`);
  const staff = new Map(staffRes.rows.map((r) => [r.email, r.id]));
  const req = (email: string) => {
    const id = staff.get(email);
    if (!id) throw new Error(`Missing staff member: ${email}`);
    return id;
  };

  const admin = req('alex.morgan@example.com');
  const avery = req('avery.stone@example.com');
  const jordan = req('jordan.blake@example.com');
  const maya = req('maya.chen@example.com');
  const priya = req('priya.nair@example.com');
  const sam = req('sam.ortiz@example.com');
  const lena = req('lena.park@example.com');
  const nina = req('nina.alvarez@example.com');
  const omar = req('omar.reed@example.com');
  const ben = req('ben.carter@example.com');
  const sara = req('sara.kim@example.com');
  const ivy = req('ivy.ross@example.com');
  const noah = req('noah.bell@example.com');

  const createClient = async (spec: {
    type: 'individual' | 'business';
    legalName: string;
    displayName: string;
    status: string;
    entityType?: string;
    taxReturnType?: string;
    fictionalTaxId?: string;
    yearEndMonth?: number;
    yearEndDay?: number;
    software?: string;
    partnerId: string;
    leadId: string;
    personalTaxEnrolled?: boolean;
    onboardingStep?: number;
    states: { state: string; taxes: string[] }[];
    contact: { name: string; email: string; mobile: string; relationship: string; smsConsent?: boolean };
    address: { kind: 'mailing' | 'business' | 'home'; line1: string; city: string; state: string; zip: string };
    services: string[];
    team: { place: string; staffId: string }[];
    paymentStatus?: 'none' | 'pending' | 'signed';
    note?: string;
  }): Promise<string> => {
    const digits = spec.fictionalTaxId?.replace(/\D/g, '') ?? null;
    const publicId = await generateUniqueClientPublicId(client, spec.legalName, digits);
    const isActive = spec.status !== 'onboarding';

    const ins = await client.query<{ id: string }>(
      `INSERT INTO clients (
         public_id, type, legal_name, display_name, status, entity_type, tax_return_type,
         tax_id_encrypted, tax_id_match, tax_id_last4, year_end_month, year_end_day,
         accounting_software, requested_services, partner_id, lead_id, personal_tax_enrolled,
         onboarding_step, activated_at, activated_by, created_by, updated_by
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14::text[],$15,$16,$17,$18,$19,$20,$21,$21)
       RETURNING id`,
      [
        publicId,
        spec.type,
        spec.legalName,
        spec.displayName,
        spec.status,
        spec.entityType ?? null,
        spec.taxReturnType ?? null,
        digits ? encryptField(digits) : null,
        digits ? computeTaxIdMatch(spec.type, digits) : null,
        digits ? digits.slice(-4) : null,
        spec.yearEndMonth ?? 12,
        spec.yearEndDay ?? 31,
        spec.software ?? null,
        spec.services,
        spec.partnerId,
        spec.leadId,
        spec.personalTaxEnrolled ?? false,
        spec.onboardingStep ?? (isActive ? 7 : 4),
        isActive ? new Date() : null,
        isActive ? admin : null,
        admin,
      ]
    );
    const cid = ins.rows[0].id;

    await client.query(
      `INSERT INTO client_contacts (client_id, name, relationship, email, mobile, is_primary, is_registered_signer, sms_consent_at, created_by, updated_by)
       VALUES ($1,$2,$3,$4,$5,true,true,$6,$7,$7)`,
      [cid, spec.contact.name, spec.contact.relationship, spec.contact.email, spec.contact.mobile, spec.contact.smsConsent ? new Date() : null, admin]
    );

    await client.query(
      `INSERT INTO client_addresses (client_id, kind, line1, city, state, zip, created_by, updated_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$7)`,
      [cid, spec.address.kind, spec.address.line1, spec.address.city, spec.address.state, spec.address.zip, admin]
    );

    for (const s of spec.states) {
      await client.query(
        `INSERT INTO client_filing_states (client_id, state, taxes, starts_on, created_by, updated_by)
         VALUES ($1,$2,$3::text[],'2025-01-01',$4,$4)`,
        [cid, s.state, s.taxes, admin]
      );
    }

    for (const t of spec.team) {
      await client.query(
        `INSERT INTO client_team (client_id, place, staff_id, created_by, updated_by)
         VALUES ($1,$2,$3,$4,$4) ON CONFLICT DO NOTHING`,
        [cid, t.place, t.staffId, admin]
      );
    }

    await client.query(
      `INSERT INTO payment_authorizations (client_id, allowed_methods, authorized_by_name, authorized_on, status, created_by, updated_by)
       VALUES ($1, ARRAY['check','wire']::text[], $2, $3, $4, $5, $5)`,
      [cid, spec.paymentStatus === 'signed' ? spec.contact.name : null, spec.paymentStatus === 'signed' ? '2026-01-15' : null, spec.paymentStatus ?? 'none', admin]
    );

    if (spec.note) {
      await client.query(
        `INSERT INTO pinned_notes (client_id, text, created_by, updated_by) VALUES ($1,$2,$3,$3)`,
        [cid, spec.note, admin]
      );
    }

    await client.query(
      `INSERT INTO activity (client_id, actor_id, kind, summary, record_type, record_id, created_by, updated_by)
       VALUES ($1::uuid,$2,'client_created',$3,'client',$1::text,$2,$2)`,
      [cid, admin, isActive ? `Client activated (${publicId}).` : `Onboarding draft started (${publicId}).`]
    );

    return cid;
  };

  // Seed tags & groups
  const tagHospitality = (await client.query<{ id: string }>(`INSERT INTO tags (name, color, created_by, updated_by) VALUES ('Hospitality', '#7A4F00', $1, $1) ON CONFLICT (name) DO UPDATE SET name = EXCLUDED.name RETURNING id`, [admin])).rows[0].id;
  const tagHealthcare = (await client.query<{ id: string }>(`INSERT INTO tags (name, color, created_by, updated_by) VALUES ('Healthcare', '#0B6E63', $1, $1) ON CONFLICT (name) DO UPDATE SET name = EXCLUDED.name RETURNING id`, [admin])).rows[0].id;
  const tagMultiState = (await client.query<{ id: string }>(`INSERT INTO tags (name, color, created_by, updated_by) VALUES ('Multi-state', '#23598F', $1, $1) ON CONFLICT (name) DO UPDATE SET name = EXCLUDED.name RETURNING id`, [admin])).rows[0].id;
  const tagPriority = (await client.query<{ id: string }>(`INSERT INTO tags (name, color, created_by, updated_by) VALUES ('Priority', '#B03421', $1, $1) ON CONFLICT (name) DO UPDATE SET name = EXCLUDED.name RETURNING id`, [admin])).rows[0].id;

  const grpWhitfield = (await client.query<{ id: string }>(`INSERT INTO client_groups (name, description, created_by, updated_by) VALUES ('Whitfield Family & Entities', 'Dana Whitfield personal tax plus linked LLCs.', $1, $1) ON CONFLICT (name) DO UPDATE SET name = EXCLUDED.name RETURNING id`, [admin])).rows[0].id;
  const grpNJRetail = (await client.query<{ id: string }>(`INSERT INTO client_groups (name, description, created_by, updated_by) VALUES ('NJ Retail & Food', 'New Jersey retail, bakery, cafe, and convenience clients.', $1, $1) ON CONFLICT (name) DO UPDATE SET name = EXCLUDED.name RETURNING id`, [admin])).rows[0].id;

  // Custom field starter (non-sensitive)
  const cfIndustry = (await client.query<{ id: string }>(
    `INSERT INTO custom_fields (name, help_text, kind, choices, applies_to, required_for_activation, sort_order, created_by, updated_by)
     VALUES ('Primary industry', 'Used for year-end benchmarking and grouping.', 'single_select', ARRAY['Healthcare','Real estate','Food & beverage','Retail','Legal','Other']::text[], 'business', false, 1, $1, $1)
     ON CONFLICT (name) DO UPDATE SET name = EXCLUDED.name RETURNING id`,
    [admin]
  )).rows[0].id;

  // 1. Dana Whitfield (individual, Maya Chen, personal tax enrolled)
  const danaId = await createClient({
    type: 'individual', legalName: 'Dana Whitfield', displayName: 'Dana Whitfield', status: 'active',
    taxReturnType: '1040', fictionalTaxId: '900112233', partnerId: avery, leadId: maya, personalTaxEnrolled: true,
    states: [{ state: 'NJ', taxes: ['Income tax'] }],
    contact: { name: 'Dana Whitfield', email: 'dana.whitfield@example.com', mobile: '555-0141', relationship: 'Self', smsConsent: true },
    address: { kind: 'home', line1: '42 Maple Ave', city: 'Montclair', state: 'NJ', zip: '07042' },
    services: ['Individual Tax Preparation', 'Quarterly Estimated Taxes'],
    team: [{ place: 'partner', staffId: avery }, { place: 'lead', staffId: maya }, { place: 'preparer', staffId: nina }, { place: 'reviewer', staffId: maya }],
    paymentStatus: 'signed',
    note: 'Owner of Harbor Lane Dental LLC (100%) and Harbor Lane Realty LLC (60%). Personal tax enrolled.',
  });

  // 2. Chris Whitfield (spouse)
  const chrisId = await createClient({
    type: 'individual', legalName: 'Chris Whitfield', displayName: 'Chris Whitfield', status: 'active',
    taxReturnType: '1040', fictionalTaxId: '900112234', partnerId: avery, leadId: maya, personalTaxEnrolled: true,
    states: [{ state: 'NJ', taxes: ['Income tax'] }],
    contact: { name: 'Chris Whitfield', email: 'chris.whitfield@example.com', mobile: '555-0142', relationship: 'Self' },
    address: { kind: 'home', line1: '42 Maple Ave', city: 'Montclair', state: 'NJ', zip: '07042' },
    services: ['Individual Tax Preparation'],
    team: [{ place: 'partner', staffId: avery }, { place: 'lead', staffId: maya }, { place: 'preparer', staffId: nina }, { place: 'reviewer', staffId: maya }],
    paymentStatus: 'signed',
  });

  // 3. Harbor Lane Dental LLC (100% Dana)
  const dentalId = await createClient({
    type: 'business', legalName: 'Harbor Lane Dental LLC', displayName: 'Harbor Lane Dental LLC', status: 'active',
    entityType: 's_corp', taxReturnType: '1120-S', fictionalTaxId: '001112201', software: 'QuickBooks Online',
    partnerId: avery, leadId: maya,
    states: [{ state: 'NJ', taxes: ['Income tax', 'Payroll'] }],
    contact: { name: 'Dana Whitfield', email: 'billing@harborlanedental.example.com', mobile: '555-0141', relationship: 'Owner', smsConsent: true },
    address: { kind: 'business', line1: '18 Harbor Lane', city: 'Hoboken', state: 'NJ', zip: '07030' },
    services: ['Bookkeeping & General Ledger', 'Business Tax Preparation', 'Cash Flow Management'],
    team: [{ place: 'partner', staffId: avery }, { place: 'lead', staffId: maya }, { place: 'bookkeeper', staffId: omar }, { place: 'preparer', staffId: nina }, { place: 'reviewer', staffId: maya }],
    paymentStatus: 'signed',
    note: 'Send monthly statements by the 15th.',
  });

  // 4. Harbor Lane Realty LLC (60% Dana — estimate only, no final figure)
  const realtyId = await createClient({
    type: 'business', legalName: 'Harbor Lane Realty LLC', displayName: 'Harbor Lane Realty LLC', status: 'active',
    entityType: 'partnership', taxReturnType: '1065', fictionalTaxId: '001112202', software: 'QuickBooks Online',
    partnerId: avery, leadId: maya,
    states: [{ state: 'NJ', taxes: ['Income tax'] }, { state: 'NY', taxes: ['Income tax'] }],
    contact: { name: 'Dana Whitfield', email: 'ops@harborlanerealty.example.com', mobile: '555-0141', relationship: 'Managing Member' },
    address: { kind: 'business', line1: '20 Harbor Lane', city: 'Hoboken', state: 'NJ', zip: '07030' },
    services: ['Bookkeeping & General Ledger', 'Business Tax Preparation'],
    team: [{ place: 'partner', staffId: avery }, { place: 'lead', staffId: maya }, { place: 'bookkeeper', staffId: omar }, { place: 'preparer', staffId: nina }, { place: 'reviewer', staffId: maya }],
    paymentStatus: 'signed',
    note: 'Remaining 40% owned by external partner (not a client of this firm).',
  });

  // 5. Bluebird Bakery LLC (Priya Nair)
  const bakeryId = await createClient({
    type: 'business', legalName: 'Bluebird Bakery LLC', displayName: 'Bluebird Bakery LLC', status: 'active',
    entityType: 'llc_single', taxReturnType: '1040 + Schedule C', fictionalTaxId: '001112203', software: 'QuickBooks Online',
    partnerId: avery, leadId: priya,
    states: [{ state: 'NJ', taxes: ['Sales tax', 'Payroll'] }],
    contact: { name: 'Elena Morales', email: 'elena@bluebirdbakery.example.com', mobile: '555-0150', relationship: 'Owner', smsConsent: true },
    address: { kind: 'business', line1: '88 Main St', city: 'Princeton', state: 'NJ', zip: '08540' },
    services: ['Bookkeeping & General Ledger', 'Payroll Services', 'Sales Tax Compliance'],
    team: [{ place: 'partner', staffId: avery }, { place: 'lead', staffId: priya }, { place: 'payroll_specialist', staffId: ben }, { place: 'bookkeeper', staffId: sara }, { place: 'reviewer', staffId: priya }],
    paymentStatus: 'signed',
  });

  // 6. Riverbend Cafe LLC (Onboarding — kept clean for Phase 7 walkthrough!)
  const cafeId = await createClient({
    type: 'business', legalName: 'Riverbend Cafe LLC', displayName: 'Riverbend Cafe LLC', status: 'onboarding',
    entityType: 'llc_multi', taxReturnType: '1065', software: 'QuickBooks Online',
    partnerId: avery, leadId: priya, onboardingStep: 5,
    states: [{ state: 'NJ', taxes: ['Sales tax', 'Payroll'] }],
    contact: { name: 'Marcus Hale', email: 'marcus@riverbendcafe.example.com', mobile: '555-0152', relationship: 'Managing Partner', smsConsent: true },
    address: { kind: 'business', line1: '214 River Rd', city: 'New Brunswick', state: 'NJ', zip: '08901' },
    services: ['Bookkeeping & General Ledger', 'Payroll Services', 'Sales Tax Compliance'],
    team: [{ place: 'partner', staffId: avery }, { place: 'lead', staffId: priya }, { place: 'preparer', staffId: sara }, { place: 'reviewer', staffId: priya }],
    paymentStatus: 'pending',
    note: 'Walkthrough client: EIN still needed before activation.',
  });

  // 7. Victor Lane (individual, Sam Ortiz, NOT enrolled for personal tax)
  const victorId = await createClient({
    type: 'individual', legalName: 'Victor Lane', displayName: 'Victor Lane', status: 'active',
    fictionalTaxId: '900112290', partnerId: jordan, leadId: sam, personalTaxEnrolled: false,
    states: [{ state: 'NJ', taxes: ['Income tax'] }],
    contact: { name: 'Victor Lane', email: 'victor.lane@example.com', mobile: '555-0160', relationship: 'Self' },
    address: { kind: 'home', line1: '109 Oak St', city: 'Edison', state: 'NJ', zip: '08817' },
    services: [],
    team: [{ place: 'partner', staffId: jordan }, { place: 'lead', staffId: sam }],
    paymentStatus: 'none',
    note: 'Owner record only — NOT enrolled for personal tax returns.',
  });

  // 8. Northgate Gas Station LLC (80% Victor)
  const gasId = await createClient({
    type: 'business', legalName: 'Northgate Gas Station LLC', displayName: 'Northgate Gas Station LLC', status: 'active',
    entityType: 's_corp', taxReturnType: '1120-S', fictionalTaxId: '001112204', software: 'QuickBooks Desktop',
    partnerId: jordan, leadId: sam,
    states: [{ state: 'NJ', taxes: ['Sales tax', 'Payroll', 'Income tax'] }],
    contact: { name: 'Victor Lane', email: 'accounts@northgategas.example.com', mobile: '555-0160', relationship: 'Owner' },
    address: { kind: 'business', line1: '701 Route 1', city: 'Edison', state: 'NJ', zip: '08817' },
    services: ['Sales Tax Compliance', 'Payroll Services', 'Business Tax Preparation'],
    team: [{ place: 'partner', staffId: jordan }, { place: 'lead', staffId: sam }, { place: 'payroll_specialist', staffId: ivy }, { place: 'preparer', staffId: ivy }, { place: 'reviewer', staffId: sam }],
    paymentStatus: 'signed',
  });

  // 9. Patel Retail Group LLC
  const patelId = await createClient({
    type: 'business', legalName: 'Patel Retail Group LLC', displayName: 'Patel Retail Group LLC', status: 'active',
    entityType: 'partnership', taxReturnType: '1065', fictionalTaxId: '001112205', software: 'Xero',
    partnerId: jordan, leadId: sam,
    states: [{ state: 'NJ', taxes: ['Sales tax', 'Income tax'] }, { state: 'PA', taxes: ['Sales tax'] }],
    contact: { name: 'Rohan Patel', email: 'rohan@patelretail.example.com', mobile: '555-0165', relationship: 'Managing Member', smsConsent: true },
    address: { kind: 'business', line1: '55 Market St', city: 'Cherry Hill', state: 'NJ', zip: '08002' },
    services: ['Bookkeeping & General Ledger', 'Sales Tax Compliance', 'Business Tax Preparation'],
    team: [{ place: 'partner', staffId: jordan }, { place: 'lead', staffId: sam }, { place: 'preparer', staffId: ivy }, { place: 'reviewer', staffId: sam }],
    paymentStatus: 'signed',
    note: 'Multi-state retail group (NJ and PA).',
  });

  // 10. Summit Legal PC (Lena Park)
  await createClient({
    type: 'business', legalName: 'Summit Legal PC', displayName: 'Summit Legal PC', status: 'active',
    entityType: 'pc', taxReturnType: '1120', fictionalTaxId: '001112206', yearEndMonth: 6, yearEndDay: 30,
    software: 'QuickBooks Online', partnerId: jordan, leadId: lena,
    states: [{ state: 'NY', taxes: ['Income tax'] }],
    contact: { name: 'Hannah Cho', email: 'hannah@summitlegal.example.com', mobile: '555-0172', relationship: 'Managing Partner' },
    address: { kind: 'business', line1: '400 Lexington Ave', city: 'New York', state: 'NY', zip: '10174' },
    services: ['Business Tax Preparation', 'Cash Flow Management'],
    team: [{ place: 'partner', staffId: jordan }, { place: 'lead', staffId: lena }, { place: 'preparer', staffId: noah }, { place: 'reviewer', staffId: lena }],
    paymentStatus: 'signed',
    note: 'June 30 fiscal year-end.',
  });

  // 11. Cedar Ridge Florist LLC (Onboarding draft per accepted #13, keeps Riverbend Cafe clean for walkthrough)
  await createClient({
    type: 'business', legalName: 'Cedar Ridge Florist LLC', displayName: 'Cedar Ridge Florist LLC', status: 'onboarding',
    entityType: 'llc_single', software: 'Wave', partnerId: avery, leadId: priya, onboardingStep: 6,
    states: [{ state: 'NJ', taxes: ['Sales tax'] }],
    contact: { name: 'Claire Donovan', email: 'claire@cedarridge.example.com', mobile: '555-0158', relationship: 'Owner' },
    address: { kind: 'business', line1: '19 Ridge Ave', city: 'Summit', state: 'NJ', zip: '07901' },
    services: ['Bookkeeping & General Ledger', 'Sales Tax Compliance'],
    team: [{ place: 'partner', staffId: avery }, { place: 'lead', staffId: priya }],
    paymentStatus: 'pending',
    note: 'Waiting for EIN and activation (reserved for signed-proposal-waiting demo in Phase 6).',
  });

  // Link relationships (Rule 2.7)
  await client.query(
    `INSERT INTO client_relationships (from_client_id, to_client_id, kind, ownership_bp, starts_on, created_by, updated_by) VALUES
       ($1, $2, 'spouse', NULL, '2020-01-01', $7, $7),
       ($1, $3, 'owner', 10000, '2019-03-01', $7, $7),
       ($1, $4, 'owner', 6000, '2021-06-15', $7, $7),
       ($5, $6, 'owner', 8000, '2018-01-01', $7, $7)
     ON CONFLICT DO NOTHING`,
    [danaId, chrisId, dentalId, realtyId, victorId, gasId, admin]
  );

  // Owner year P/L roll-up rows (Section 8.2: Harbor Lane Realty has estimate with NO final figure!)
  await client.query(
    `INSERT INTO owner_year_results (owner_client_id, business_client_id, tax_year, estimate_cents, final_cents, source, created_by, updated_by) VALUES
       ($1, $2, 2025, 18400000, 19250000, 'K-1', $4, $4),
       ($1, $3, 2025, 6200000, NULL, 'books', $4, $4),
       ($1, $2, 2026, 20500000, NULL, 'books', $4, $4)
     ON CONFLICT DO NOTHING`,
    [danaId, dentalId, realtyId, admin]
  );

  // Groups, Tags & Custom Field Values
  for (const cid of [danaId, chrisId, dentalId, realtyId]) {
    await client.query(`INSERT INTO client_group_members (group_id, client_id, created_by, updated_by) VALUES ($1,$2,$3,$3) ON CONFLICT DO NOTHING`, [grpWhitfield, cid, admin]);
  }
  for (const cid of [bakeryId, cafeId, gasId, patelId]) {
    await client.query(`INSERT INTO client_group_members (group_id, client_id, created_by, updated_by) VALUES ($1,$2,$3,$3) ON CONFLICT DO NOTHING`, [grpNJRetail, cid, admin]);
  }
  await client.query(
    `INSERT INTO taggings (tag_id, record_type, record_id, created_by, updated_by) VALUES
       ($1, 'client', $5, $9, $9),
       ($2, 'client', $6, $9, $9),
       ($2, 'client', $7, $9, $9),
       ($3, 'client', $8, $9, $9),
       ($4, 'client', $8, $9, $9)
     ON CONFLICT DO NOTHING`,
    [tagHealthcare, tagHospitality, tagMultiState, tagPriority, dentalId, bakeryId, cafeId, patelId, admin]
  );
  await client.query(
    `INSERT INTO custom_field_values (field_id, client_id, value, created_by, updated_by) VALUES
       ($1, $2, '"Healthcare"'::jsonb, $5, $5),
       ($1, $3, '"Real estate"'::jsonb, $5, $5),
       ($1, $4, '"Food & beverage"'::jsonb, $5, $5)
     ON CONFLICT DO NOTHING`,
    [cfIndustry, dentalId, realtyId, bakeryId, admin]
  );

  // Favorites & Contact Log starters
  await client.query(
    `INSERT INTO favorites (staff_id, client_id, created_by, updated_by) VALUES ($1,$2,$1,$1),($1,$3,$1,$1) ON CONFLICT DO NOTHING`,
    [admin, dentalId, cafeId]
  );
  await client.query(
    `INSERT INTO contact_log (client_id, kind, happened_at, summary, created_by, updated_by) VALUES
       ($1, 'call', now() - interval '2 days', 'Confirmed year-end bank statement delivery date with Dana.', $4, $4),
       ($2, 'meeting', now() - interval '5 days', 'Kickoff onboarding call with Marcus; reviewed services and requested EIN letter.', $5, $5),
       ($3, 'note', now() - interval '1 day', 'Received NJ notice copy — flagged for Sam Ortiz to review.', $6, $6)`,
    [dentalId, cafeId, patelId, maya, priya, sam]
  );
  await client.query(
    `INSERT INTO activity (client_id, actor_id, kind, summary, record_type, record_id, created_by, updated_by) VALUES
       ($1, $4, 'contact_call', 'Maya Chen logged a call: Confirmed year-end bank statement delivery date with Dana.', 'contact_log', 'seed', $4, $4),
       ($2, $5, 'contact_meeting', 'Priya Nair logged a meeting: Kickoff onboarding call with Marcus; reviewed services.', 'contact_log', 'seed', $5, $5),
       ($3, $6, 'contact_note', 'Sam Ortiz logged a note: Received NJ notice copy — flagged for review.', 'contact_log', 'seed', $6, $6)`,
    [dentalId, cafeId, patelId, maya, priya, sam]
  );
}

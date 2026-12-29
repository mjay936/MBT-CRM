import type pg from 'pg';
import { encryptField } from '../lib/crypto.js';
import { saveDemoObject } from '../modules/documents/storage.js';

function makeMinimalPdf(title: string, lines: string[]): Buffer {
  const escapePdf = (s: string) => s.replace(/([()\\])/g, '\\$1');
  const content = [
    'BT',
    '/F1 14 Tf',
    '50 750 Td',
    `(${escapePdf(title)}) Tj`,
    '/F1 11 Tf',
    ...lines.map((l) => `0 -20 Td (${escapePdf(l)}) Tj`),
    'ET',
  ].join('\n');
  const objects = [
    '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj',
    '2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj',
    '3 0 obj << /Type /Page /Parent 2 0 R /Resources << /Font << /F1 4 0 R >> >> /MediaBox [0 0 612 792] /Contents 5 0 R >> endobj',
    '4 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj',
    `5 0 obj << /Length ${Buffer.byteLength(content, 'utf8')} >> stream\n${content}\nendstream endobj`,
  ];
  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(pdf, 'utf8'));
    pdf += obj + '\n';
  }
  const xrefPos = Buffer.byteLength(pdf, 'utf8');
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer << /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
  return Buffer.from(pdf, 'utf8');
}

function addDays(baseIso: string, delta: number): string {
  const [y, m, d] = baseIso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + delta)).toISOString().slice(0, 10);
}

/**
 * Seeds Phase 4 fictional documents, requests, inbox messages (incl. Unassigned!),
 * and demo Client Logins (strictly fictional — idempotent).
 */
export async function seedPhase4DocumentsAndInbox(client: pg.PoolClient): Promise<void> {
  const existing = await client.query<{ cnt: string }>(`SELECT COUNT(*)::text AS cnt FROM documents`);
  if (Number(existing.rows[0].cnt) > 0) return;

  const staffRes = await client.query<{ id: string; email: string }>(`SELECT id, email FROM staff`);
  const staff = new Map(staffRes.rows.map((r) => [r.email, r.id]));
  const admin = staff.get('alex.morgan@example.com')!;
  const maya = staff.get('maya.chen@example.com')!;
  const omar = staff.get('omar.reed@example.com')!;
  const nina = staff.get('nina.alvarez@example.com')!;

  const cliRes = await client.query<{ id: string; display_name: string }>(`SELECT id, display_name FROM clients`);
  const cli = new Map(cliRes.rows.map((r) => [r.display_name, r.id]));
  const dentalId = cli.get('Harbor Lane Dental LLC')!;
  const patelId = cli.get('Patel Retail Group LLC')!;
  const legalId = cli.get('Summit Legal PC')!;
  const danaId = cli.get('Dana Whitfield')!;
  const bakeryId = cli.get('Bluebird Bakery LLC')!;

  const projRes = await client.query<{ id: string; name: string }>(`SELECT id, name FROM projects`);
  const dentalProj = projRes.rows.find((p) => p.name.includes('Monthly bookkeeping close'))?.id ?? null;
  const legalProj = projRes.rows.find((p) => p.name.includes('Corporation return'))?.id ?? null;
  const danaProj = projRes.rows.find((p) => p.name.includes('Individual return'))?.id ?? null;
  const today = new Date().toISOString().slice(0, 10);

  const mkDoc = async (spec: {
    clientId: string;
    year: number | null;
    docType: string;
    displayName: string;
    pdfLines: string[];
    projectId?: string | null;
    uploadedBy: string;
  }) => {
    const buf = makeMinimalPdf(spec.displayName, [
      'DEMO DOCUMENT — FICTIONAL DATA ONLY',
      'Not a real tax return, bank statement, or legal agreement.',
      ...spec.pdfLines,
    ]);
    const saved = await saveDemoObject(buf);
    const dIns = await client.query<{ id: string }>(
      `INSERT INTO documents (client_id, folder_year, doc_type, display_name, project_id, created_by, updated_by)
       VALUES ($1, $2, $3, $4, $5, $6, $6) RETURNING id`,
      [spec.clientId, spec.year, spec.docType, spec.displayName, spec.projectId ?? null, spec.uploadedBy]
    );
    const did = dIns.rows[0].id;
    const vIns = await client.query<{ id: string }>(
      `INSERT INTO document_versions (document_id, number, original_name, storage_key, size_bytes, mime_type, sha256, created_by, updated_by)
       VALUES ($1, 1, $2, $3, $4, 'application/pdf', $5, $6, $6) RETURNING id`,
      [did, spec.displayName, saved.storageKey, saved.sizeBytes, saved.sha256, spec.uploadedBy]
    );
    await client.query(`UPDATE documents SET current_version_id = $2 WHERE id = $1`, [did, vIns.rows[0].id]);
    return did;
  };

  // Seed diverse document types to exercise Finance names-only (tax_return, tax_source, identity)
  // AND Associate restriction (engagement_letter)!
  await mkDoc({
    clientId: dentalId,
    year: null,
    docType: 'registration',
    displayName: 'Articles of Organization - Harbor Lane Dental LLC.pdf',
    pdfLines: ['Folder: Registration Papers (permanent)', 'Entity: S Corporation (NJ)'],
    uploadedBy: maya,
  });
  await mkDoc({
    clientId: dentalId,
    year: 2026,
    docType: 'bank_statement',
    displayName: 'Bank statement - Harbor Lane Dental LLC - 2026-11.pdf',
    pdfLines: ['Account ending: 4410 (fictional)', 'Opening balance: demo only'],
    projectId: dentalProj,
    uploadedBy: omar,
  });
  await mkDoc({
    clientId: dentalId,
    year: 2026,
    docType: 'engagement_letter',
    displayName: 'Engagement letter - Harbor Lane Dental LLC - 2026.pdf',
    pdfLines: ['Signed demo agreement (restricted from Associates).'],
    uploadedBy: admin,
  });
  const w2DocId = await mkDoc({
    clientId: danaId,
    year: 2026,
    docType: 'tax_source',
    displayName: 'W-2 - Dana Whitfield - 2026.pdf',
    pdfLines: ['Tax source document (Finance sees name only, cannot open).'],
    projectId: danaProj,
    uploadedBy: nina,
  });
  await mkDoc({
    clientId: legalId,
    year: 2026,
    docType: 'tax_return',
    displayName: 'Form 1120 Draft - Summit Legal PC - FY2026.pdf',
    pdfLines: ['Tax return (Finance sees name only, cannot open).'],
    projectId: legalProj,
    uploadedBy: admin,
  });
  await mkDoc({
    clientId: danaId,
    year: null,
    docType: 'identity',
    displayName: 'Driver License Demo - Dana Whitfield.pdf',
    pdfLines: ['Identity document (Finance sees name only, cannot open).'],
    uploadedBy: maya,
  });
  await mkDoc({
    clientId: patelId,
    year: 2026,
    docType: 'correspondence',
    displayName: 'NJ Sales Tax Notice - Patel Retail Group - 2026.pdf',
    pdfLines: ['Sample state tax notice for demo workflow.'],
    uploadedBy: admin,
  });

  // Seed Document Requests & Items (Dana Whitfield has waiting items; one item received awaiting check!)
  const reqDana = await client.query<{ id: string }>(
    `INSERT INTO document_requests (client_id, project_id, send_mode, sent_at, created_by, updated_by)
     VALUES ($1, $2, 'now', now() - interval '6 days', $3, $3) RETURNING id`,
    [danaId, danaProj, nina]
  );
  await client.query(
    `INSERT INTO document_request_items (request_id, client_id, project_id, name, instructions, period_year, due_on, required, status, document_id, next_reminder_on, created_by, updated_by)
     VALUES
       ($1, $2, $3, 'Form W-2', 'Upload copy from employer payroll portal.', 2026, $4, true, 'received', $5, NULL, $6, $6),
       ($1, $2, $3, 'Form 1098 (Mortgage interest)', 'Needed for itemized deduction review.', 2026, $4, true, 'requested', NULL, $7, $6, $6),
       ($1, $2, $3, '1099-DIV brokerage statements', 'Consolidated annual summary.', 2026, $4, true, 'requested', NULL, $7, $6, $6)`,
    [reqDana.rows[0].id, danaId, danaProj, addDays(today, 2), w2DocId, nina, today]
  );

  const reqDental = await client.query<{ id: string }>(
    `INSERT INTO document_requests (client_id, project_id, send_mode, sent_at, created_by, updated_by)
     VALUES ($1, $2, 'now', now() - interval '4 days', $3, $3) RETURNING id`,
    [dentalId, dentalProj, omar]
  );
  await client.query(
    `INSERT INTO document_request_items (request_id, client_id, project_id, name, instructions, period_year, due_on, required, status, next_reminder_on, created_by, updated_by)
     VALUES
       ($1, $2, $3, 'December credit card statement', 'PDF ending Dec 31 for account close.', 2026, $4, true, 'requested', $5, $6, $6)`,
    [reqDental.rows[0].id, dentalId, dentalProj, addDays(today, 1), today, omar]
  );

  // Seed Inbox Threads (Email, SMS, attachment, and an UNASSIGNED unknown-sender message!)
  const threadDental = '11111111-1111-4111-8111-111111111101';
  const msg1 = await client.query<{ id: string }>(
    `INSERT INTO messages (thread_id, client_id, channel, direction, sender_address, recipient_address, subject, body, sent_at, created_by, updated_by)
     VALUES ($1, $2, 'email', 'in', 'billing@harborlanedental.example.com', 'team@musembt.example.com',
       'December bank export attached',
       'Hi Maya and Omar — attaching our December operating account CSV export for the monthly close. Let us know if anything looks off.',
       now() - interval '3 hours', $3, $3) RETURNING id`,
    [threadDental, dentalId, admin]
  );
  const csvBuf = Buffer.from('Date,Description,Amount\n2026-12-05,Office supplies,-142.50\n2026-12-10,Insurance deposit,4850.00\n', 'utf8');
  const csvSaved = await saveDemoObject(csvBuf);
  await client.query(
    `INSERT INTO message_attachments (message_id, name, mime_type, size_bytes, storage_key, sha256, created_by, updated_by)
     VALUES ($1, 'operating-dec-2026.csv', 'text/csv; charset=utf-8', $2, $3, $4, $5, $5)`,
    [msg1.rows[0].id, csvSaved.sizeBytes, csvSaved.storageKey, csvSaved.sha256, admin]
  );

  const threadBakerySms = '11111111-1111-4111-8111-111111111102';
  await client.query(
    `INSERT INTO messages (thread_id, client_id, channel, direction, sender_address, recipient_address, subject, body, sent_at, simulated_label, read_at, created_by, updated_by)
     VALUES
       ($1, $2, 'sms', 'out', '555-0100', '555-0150', NULL,
         'Hi Elena, friendly reminder that payroll hours for this week are due today at 3 PM ET.',
         now() - interval '1 day', 'Simulated, not sent', now() - interval '1 day', $3, $3),
       ($1, $2, 'sms', 'in', '555-0150', '555-0100', NULL,
         'Thanks! Uploading the sheet before 2 PM today.',
         now() - interval '2 hours', NULL, NULL, $3, $3)`,
    [threadBakerySms, bakeryId, admin]
  );

  // Unknown sender -> lands in UNASSIGNED (Rule 13.3: Admin + Maya's active manage_unassigned_inbox grant see this!)
  const threadUnassigned = '11111111-1111-4111-8111-111111111103';
  await client.query(
    `INSERT INTO messages (thread_id, client_id, channel, direction, sender_address, recipient_address, subject, body, sent_at, created_by, updated_by)
     VALUES ($1, NULL, 'email', 'in', 'accounts@unknown-vendor.example.com', 'team@musembt.example.com',
       'Updated W-9 request for Q4',
       'Hello, we received a notice referencing an account update. Could you confirm which client entity this belongs to?',
       now() - interval '45 minutes', $2, $2)`,
    [threadUnassigned, admin]
  );

  // Seed fictional Client Logins vault (Section 8.5 — strictly made-up passwords, encrypted!)
  const l1 = await client.query<{ id: string }>(
    `INSERT INTO client_logins (client_id, name, category, url, username, password_encrypted, account_hint, note, created_by, updated_by)
     VALUES ($1, 'NJ Tax Portal (Demo)', 'State tax', 'https://example.com/nj-tax', 'harbor_dental_demo', $2, '2201', 'Demo only — made-up password.', $3, $3) RETURNING id`,
    [dentalId, encryptField('DemoPass-NotReal-2026!'), maya]
  );
  await client.query(
    `INSERT INTO client_login_shares (login_id, staff_id, created_by) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
    [l1.rows[0].id, omar, maya]
  );
  await client.query(
    `INSERT INTO client_logins (client_id, name, category, url, username, password_encrypted, account_hint, note, created_by, updated_by)
     VALUES ($1, 'Payroll Provider (Demo)', 'Payroll', 'https://example.com/payroll', 'bluebird_demo', $2, '9012', 'Demo only — made-up password.', $3, $3)`,
    [bakeryId, encryptField('BakeryDemo-Fake-99!'), admin]
  );
}

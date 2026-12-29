import type pg from 'pg';
import { todayInFirmTz } from '@muse/shared';

interface SeedTemplateTask {
  title: string;
  place: string;
  waits?: boolean;
}

interface SeedTemplateSpec {
  name: string;
  category: string;
  service: string | null;
  repeat: 'none' | 'weekly' | 'monthly' | 'quarterly' | 'yearly';
  tasks: SeedTemplateTask[];
  clientItems: string[];
}

const PLACE_MAP: Record<string, string> = {
  'Preparer': 'preparer',
  'Reviewer': 'reviewer',
  'Bookkeeper': 'bookkeeper',
  'Payroll specialist': 'payroll_specialist',
  'Partner': 'partner',
  'Lead': 'lead',
};

/** All 30 Appendix B starting templates across 7 categories */
export const APPENDIX_B_TEMPLATES: readonly SeedTemplateSpec[] = [
  // B.1 Client onboarding
  {
    name: 'New business client onboarding', category: 'Client onboarding', service: 'Initial Consultation', repeat: 'none',
    tasks: [
      { title: 'Confirm signed agreement', place: 'Preparer' },
      { title: 'Collect EIN letter and formation papers', place: 'Preparer' },
      { title: 'Check client record and team', place: 'Preparer', waits: true },
      { title: 'Hold welcome call', place: 'Reviewer', waits: true },
    ],
    clientItems: ['EIN confirmation letter', 'Articles of organization', 'Owner ID'],
  },
  {
    name: 'New individual client onboarding', category: 'Client onboarding', service: 'Initial Consultation', repeat: 'none',
    tasks: [
      { title: 'Confirm signed agreement', place: 'Preparer' },
      { title: 'Collect prior-year return', place: 'Preparer' },
      { title: 'Check client record', place: 'Preparer', waits: true },
      { title: 'Submit for activation', place: 'Reviewer', waits: true },
    ],
    clientItems: ['Prior-year return', 'Photo ID'],
  },
  {
    name: 'Client onboarding follow-up', category: 'Client onboarding', service: 'Initial Consultation', repeat: 'none',
    tasks: [
      { title: 'Check for missing papers', place: 'Preparer' },
      { title: 'Call the client', place: 'Preparer', waits: true },
      { title: 'Record what was agreed', place: 'Preparer', waits: true },
    ],
    clientItems: [],
  },
  {
    name: 'Bookkeeping system setup', category: 'Client onboarding', service: 'Bookkeeping & General Ledger', repeat: 'none',
    tasks: [
      { title: 'Create chart of accounts', place: 'Bookkeeper' },
      { title: 'Connect bank and card feeds', place: 'Bookkeeper' },
      { title: 'Enter opening balances', place: 'Bookkeeper', waits: true },
      { title: 'Review setup', place: 'Reviewer', waits: true },
    ],
    clientItems: ['Last bank statement', 'Prior balance sheet'],
  },
  // B.2 Bookkeeping
  {
    name: 'Monthly bookkeeping close', category: 'Bookkeeping', service: 'Bookkeeping & General Ledger', repeat: 'monthly',
    tasks: [
      { title: 'Import bank and card activity', place: 'Bookkeeper' },
      { title: 'Categorize transactions', place: 'Bookkeeper', waits: true },
      { title: 'Reconcile accounts', place: 'Bookkeeper', waits: true },
      { title: 'Post accruals and depreciation', place: 'Bookkeeper' },
      { title: 'Review financial statements', place: 'Reviewer', waits: true },
      { title: 'Send statements to client', place: 'Bookkeeper', waits: true },
    ],
    clientItems: ['Bank statements', 'Credit card statements', 'Loan statements'],
  },
  {
    name: 'Quarterly bookkeeping close', category: 'Bookkeeping', service: 'Bookkeeping & General Ledger', repeat: 'quarterly',
    tasks: [
      { title: 'Import and categorize three months', place: 'Bookkeeper' },
      { title: 'Reconcile accounts', place: 'Bookkeeper', waits: true },
      { title: 'Review quarter', place: 'Reviewer', waits: true },
      { title: 'Send statements to client', place: 'Bookkeeper', waits: true },
    ],
    clientItems: ['Bank statements', 'Credit card statements'],
  },
  {
    name: 'Year-end close', category: 'Bookkeeping', service: 'Bookkeeping & General Ledger', repeat: 'yearly',
    tasks: [
      { title: 'Reconcile all balance sheet accounts', place: 'Bookkeeper' },
      { title: 'Review fixed assets and depreciation', place: 'Bookkeeper' },
      { title: 'Review loans and equity', place: 'Preparer' },
      { title: 'Post year-end adjustments', place: 'Preparer', waits: true },
      { title: 'Approve final trial balance', place: 'Reviewer', waits: true },
    ],
    clientItems: ['Year-end bank statements', 'Loan statements', 'Inventory count'],
  },
  {
    name: 'Catch-up bookkeeping', category: 'Bookkeeping', service: 'Bookkeeping & General Ledger', repeat: 'none',
    tasks: [
      { title: 'List missing months', place: 'Bookkeeper' },
      { title: 'Enter and categorize activity', place: 'Bookkeeper', waits: true },
      { title: 'Reconcile each month', place: 'Bookkeeper', waits: true },
      { title: 'Review results', place: 'Reviewer', waits: true },
    ],
    clientItems: ['All missing bank statements'],
  },
  {
    name: 'Bank reconciliation', category: 'Bookkeeping', service: 'Bookkeeping & General Ledger', repeat: 'monthly',
    tasks: [
      { title: 'Match cleared items', place: 'Bookkeeper' },
      { title: 'Investigate differences', place: 'Bookkeeper', waits: true },
      { title: 'Approve reconciliation', place: 'Reviewer', waits: true },
    ],
    clientItems: ['Bank statements'],
  },
  // B.3 Payroll
  {
    name: 'Weekly payroll run', category: 'Payroll', service: 'Payroll Services', repeat: 'weekly',
    tasks: [
      { title: 'Collect hours and changes', place: 'Payroll specialist' },
      { title: 'Calculate gross to net', place: 'Payroll specialist', waits: true },
      { title: 'Verify payroll', place: 'Reviewer', waits: true },
      { title: 'Release payroll', place: 'Payroll specialist', waits: true },
    ],
    clientItems: ['Employee hours'],
  },
  {
    name: 'Monthly payroll run', category: 'Payroll', service: 'Payroll Services', repeat: 'monthly',
    tasks: [
      { title: 'Collect hours and changes', place: 'Payroll specialist' },
      { title: 'Calculate gross to net', place: 'Payroll specialist', waits: true },
      { title: 'Verify payroll', place: 'Reviewer', waits: true },
      { title: 'Release payroll', place: 'Payroll specialist', waits: true },
    ],
    clientItems: ['Employee hours'],
  },
  {
    name: 'Quarterly payroll tax returns', category: 'Payroll', service: 'Payroll Services', repeat: 'quarterly',
    tasks: [
      { title: 'Reconcile wages to deposits', place: 'Payroll specialist' },
      { title: 'Prepare Form 941 and state returns', place: 'Payroll specialist', waits: true },
      { title: 'Review returns', place: 'Reviewer', waits: true },
      { title: 'File and save confirmations', place: 'Payroll specialist', waits: true },
    ],
    clientItems: [],
  },
  {
    name: 'Year-end payroll and W-2', category: 'Payroll', service: 'Year End Payroll Filings', repeat: 'yearly',
    tasks: [
      { title: 'Confirm employee addresses', place: 'Payroll specialist' },
      { title: 'Reconcile annual wages', place: 'Payroll specialist' },
      { title: 'Prepare W-2 and W-3', place: 'Payroll specialist', waits: true },
      { title: 'Review forms', place: 'Reviewer', waits: true },
      { title: 'File and distribute', place: 'Payroll specialist', waits: true },
    ],
    clientItems: ['Employee address changes', 'Benefit totals'],
  },
  {
    name: 'New employee setup', category: 'Payroll', service: 'Payroll Services', repeat: 'none',
    tasks: [
      { title: 'Collect W-4 and I-9', place: 'Payroll specialist' },
      { title: 'Add employee and pay rate', place: 'Payroll specialist', waits: true },
      { title: 'Verify setup', place: 'Reviewer', waits: true },
    ],
    clientItems: ['Form W-4', 'Form I-9', 'Direct deposit form'],
  },
  // B.4 Business tax
  {
    name: 'S corporation return (1120-S)', category: 'Business tax', service: 'Business Tax Preparation', repeat: 'yearly',
    tasks: [
      { title: 'Collect tax documents', place: 'Preparer' },
      { title: 'Tie books to trial balance', place: 'Preparer', waits: true },
      { title: 'Prepare return and K-1s', place: 'Preparer', waits: true },
      { title: 'Review return', place: 'Reviewer', waits: true },
      { title: 'Partner approval', place: 'Partner', waits: true },
      { title: 'File and save acceptance', place: 'Preparer', waits: true },
    ],
    clientItems: ['Final trial balance', 'Prior-year return', 'Shareholder changes'],
  },
  {
    name: 'Partnership return (1065)', category: 'Business tax', service: 'Business Tax Preparation', repeat: 'yearly',
    tasks: [
      { title: 'Collect tax documents', place: 'Preparer' },
      { title: 'Update partner capital accounts', place: 'Preparer', waits: true },
      { title: 'Prepare return and K-1s', place: 'Preparer', waits: true },
      { title: 'Review return', place: 'Reviewer', waits: true },
      { title: 'File and save acceptance', place: 'Preparer', waits: true },
    ],
    clientItems: ['Final trial balance', 'Prior-year return', 'Partnership agreement'],
  },
  {
    name: 'Corporation return (1120)', category: 'Business tax', service: 'Business Tax Preparation', repeat: 'yearly',
    tasks: [
      { title: 'Collect tax documents', place: 'Preparer' },
      { title: 'Prepare book-to-tax adjustments', place: 'Preparer', waits: true },
      { title: 'Prepare return', place: 'Preparer', waits: true },
      { title: 'Review return', place: 'Reviewer', waits: true },
      { title: 'File and save acceptance', place: 'Preparer', waits: true },
    ],
    clientItems: ['Final trial balance', 'Prior-year return', 'Estimated payments'],
  },
  {
    name: 'Nonprofit return (990)', category: 'Business tax', service: 'Nonprofit Tax Preparation', repeat: 'yearly',
    tasks: [
      { title: 'Collect tax documents', place: 'Preparer' },
      { title: 'Prepare functional expenses', place: 'Preparer', waits: true },
      { title: 'Prepare return and schedules', place: 'Preparer', waits: true },
      { title: 'Review return', place: 'Reviewer', waits: true },
      { title: 'File and save acceptance', place: 'Preparer', waits: true },
    ],
    clientItems: ['Final trial balance', 'Board list', 'Donor list'],
  },
  {
    name: 'Business tax extension', category: 'Business tax', service: 'Tax Extension', repeat: 'yearly',
    tasks: [
      { title: 'Estimate tax due', place: 'Preparer' },
      { title: 'Review estimate', place: 'Reviewer', waits: true },
      { title: 'File Form 7004 and state extension', place: 'Preparer', waits: true },
    ],
    clientItems: [],
  },
  // B.5 Individual tax
  {
    name: 'Individual return (1040)', category: 'Individual tax', service: 'Individual Tax Preparation', repeat: 'yearly',
    tasks: [
      { title: 'Collect tax documents', place: 'Preparer' },
      { title: 'Prepare return', place: 'Preparer', waits: true },
      { title: 'Review return', place: 'Reviewer', waits: true },
      { title: 'Get signed Form 8879', place: 'Preparer', waits: true },
      { title: 'File and save acceptance', place: 'Preparer', waits: true },
    ],
    clientItems: ['W-2', '1099 forms', 'Mortgage interest statement', 'Prior-year return'],
  },
  {
    name: 'Individual return with business (Schedule C)', category: 'Individual tax', service: 'Individual Tax Preparation', repeat: 'yearly',
    tasks: [
      { title: 'Collect tax documents', place: 'Preparer' },
      { title: 'Summarize business income and expenses', place: 'Bookkeeper' },
      { title: 'Prepare return', place: 'Preparer', waits: true },
      { title: 'Review return', place: 'Reviewer', waits: true },
      { title: 'File and save acceptance', place: 'Preparer', waits: true },
    ],
    clientItems: ['1099 forms', 'Business expense summary', 'Mileage log'],
  },
  {
    name: 'Quarterly estimated taxes', category: 'Individual tax', service: 'Quarterly Estimated Taxes', repeat: 'quarterly',
    tasks: [
      { title: 'Update year-to-date income', place: 'Preparer' },
      { title: 'Calculate estimate', place: 'Preparer', waits: true },
      { title: 'Review estimate', place: 'Reviewer', waits: true },
      { title: 'Send voucher and instructions', place: 'Preparer', waits: true },
    ],
    clientItems: ['Year-to-date income'],
  },
  {
    name: 'Individual tax extension', category: 'Individual tax', service: 'Tax Extension', repeat: 'yearly',
    tasks: [
      { title: 'Estimate tax due', place: 'Preparer' },
      { title: 'Review estimate', place: 'Reviewer', waits: true },
      { title: 'File Form 4868 and state extension', place: 'Preparer', waits: true },
    ],
    clientItems: [],
  },
  // B.6 Sales tax and compliance
  {
    name: 'Monthly sales tax filing', category: 'Sales tax and compliance', service: 'Sales Tax Compliance', repeat: 'monthly',
    tasks: [
      { title: 'Collect sales reports', place: 'Preparer' },
      { title: 'Reconcile taxable sales', place: 'Preparer', waits: true },
      { title: 'Prepare return', place: 'Preparer', waits: true },
      { title: 'Review return', place: 'Reviewer', waits: true },
      { title: 'File and record payment', place: 'Preparer', waits: true },
    ],
    clientItems: ['Sales reports'],
  },
  {
    name: 'Quarterly sales tax filing', category: 'Sales tax and compliance', service: 'Sales Tax Compliance', repeat: 'quarterly',
    tasks: [
      { title: 'Collect sales reports', place: 'Preparer' },
      { title: 'Reconcile taxable sales', place: 'Preparer', waits: true },
      { title: 'Prepare and review return', place: 'Reviewer', waits: true },
      { title: 'File and record payment', place: 'Preparer', waits: true },
    ],
    clientItems: ['Sales reports'],
  },
  {
    name: '1099 filing', category: 'Sales tax and compliance', service: '1099 Filing', repeat: 'yearly',
    tasks: [
      { title: 'List contractors over the threshold', place: 'Bookkeeper' },
      { title: 'Collect missing W-9 forms', place: 'Bookkeeper' },
      { title: 'Prepare 1099 forms', place: 'Preparer', waits: true },
      { title: 'Review forms', place: 'Reviewer', waits: true },
      { title: 'File and distribute', place: 'Preparer', waits: true },
    ],
    clientItems: ['W-9 forms'],
  },
  {
    name: 'State annual report', category: 'Sales tax and compliance', service: null, repeat: 'yearly',
    tasks: [
      { title: 'Confirm officers and address', place: 'Preparer' },
      { title: 'File annual report', place: 'Preparer', waits: true },
      { title: 'Save confirmation', place: 'Preparer', waits: true },
    ],
    clientItems: ['Officer and address changes'],
  },
  // B.7 Advisory and notices
  {
    name: 'Cash flow review', category: 'Advisory and notices', service: 'Cash Flow Management', repeat: 'monthly',
    tasks: [
      { title: 'Update cash forecast', place: 'Bookkeeper' },
      { title: 'Review with Team Lead', place: 'Reviewer', waits: true },
      { title: 'Send summary to client', place: 'Reviewer', waits: true },
    ],
    clientItems: ['Open bills list'],
  },
  {
    name: 'IRS or state notice response', category: 'Advisory and notices', service: null, repeat: 'none',
    tasks: [
      { title: 'Read notice and record the deadline', place: 'Preparer' },
      { title: 'Gather support', place: 'Preparer', waits: true },
      { title: 'Draft response', place: 'Preparer', waits: true },
      { title: 'Review response', place: 'Reviewer', waits: true },
      { title: 'Send and save proof', place: 'Preparer', waits: true },
    ],
    clientItems: ['Copy of the notice'],
  },
  {
    name: 'New business formation', category: 'Advisory and notices', service: 'New Business Formation', repeat: 'none',
    tasks: [
      { title: 'Confirm entity type and state', place: 'Partner' },
      { title: 'File formation papers', place: 'Preparer', waits: true },
      { title: 'Apply for EIN', place: 'Preparer', waits: true },
      { title: 'Register for state taxes', place: 'Preparer', waits: true },
    ],
    clientItems: ['Owner ID', 'Proposed business names'],
  },
];

function addDays(baseIso: string, delta: number): string {
  const [y, m, d] = baseIso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + delta)).toISOString().slice(0, 10);
}

export async function seedPhase3Work(client: pg.PoolClient): Promise<void> {
  const existingTemplates = await client.query<{ cnt: string }>(`SELECT COUNT(*)::text AS cnt FROM templates`);
  if (Number(existingTemplates.rows[0].cnt) > 0) return;

  const staffRes = await client.query<{ id: string; email: string }>(`SELECT id, email FROM staff`);
  const staff = new Map(staffRes.rows.map((r) => [r.email, r.id]));
  const reqStaff = (email: string) => staff.get(email)!;

  const admin = reqStaff('alex.morgan@example.com');
  const maya = reqStaff('maya.chen@example.com');
  const priya = reqStaff('priya.nair@example.com');
  const sam = reqStaff('sam.ortiz@example.com');
  const lena = reqStaff('lena.park@example.com');
  const nina = reqStaff('nina.alvarez@example.com');
  const omar = reqStaff('omar.reed@example.com');
  const ben = reqStaff('ben.carter@example.com');
  const ivy = reqStaff('ivy.ross@example.com');
  const noah = reqStaff('noah.bell@example.com');

  const clientsRes = await client.query<{ id: string; display_name: string }>(`SELECT id, display_name FROM clients WHERE deleted_at IS NULL`);
  const cli = new Map(clientsRes.rows.map((r) => [r.display_name, r.id]));

  // 1. Seed all 30 Appendix B templates as published v1
  const templateByName = new Map<string, { id: string; versionId: string }>();
  for (const spec of APPENDIX_B_TEMPLATES) {
    const tRes = await client.query<{ id: string }>(
      `INSERT INTO templates (name, category, service_name, created_by, updated_by)
       VALUES ($1, $2, $3, $4, $4) RETURNING id`,
      [spec.name, spec.category, spec.service, admin]
    );
    const tid = tRes.rows[0].id;

    const repeatRule = spec.repeat === 'none' ? null : { unit: spec.repeat, every: 1 };
    const vRes = await client.query<{ id: string }>(
      `INSERT INTO template_versions (template_id, number, status, description, repeat_rule, create_ahead_days, internal_due_days_before, reviewer_place, created_by, updated_by)
       VALUES ($1, 1, 'published', $2, $3::jsonb, 28, 3, 'reviewer', $4, $4) RETURNING id`,
      [tid, `Standard ${spec.category.toLowerCase()} workflow.`, repeatRule ? JSON.stringify(repeatRule) : null, admin]
    );
    const vid = vRes.rows[0].id;

    await client.query(`UPDATE templates SET current_version_id = $2 WHERE id = $1`, [tid, vid]);

    const sRes = await client.query<{ id: string }>(
      `INSERT INTO template_sections (version_id, title, sort_order, first_time_only, created_by, updated_by)
       VALUES ($1, 'Steps', 0, false, $2, $2) RETURNING id`,
      [vid, admin]
    );
    const sid = sRes.rows[0].id;

    const prevIds: string[] = [];
    for (let i = 0; i < spec.tasks.length; i++) {
      const t = spec.tasks[i];
      const taskRes = await client.query<{ id: string }>(
        `INSERT INTO template_tasks (section_id, title, place, required, due_anchor, due_days, sort_order, created_by, updated_by)
         VALUES ($1, $2, $3, true, 'before_project_due', $4, $5, $6, $6) RETURNING id`,
        [sid, t.title, PLACE_MAP[t.place] ?? 'preparer', Math.max(0, (spec.tasks.length - 1 - i) * 2), i, admin]
      );
      const taskId = taskRes.rows[0].id;
      if (t.waits && prevIds.length > 0) {
        const lastPrev = prevIds[prevIds.length - 1];
        await client.query(
          `INSERT INTO template_task_links (task_id, waits_for_task_id, created_by, updated_by) VALUES ($1, $2, $3, $3)`,
          [taskId, lastPrev, admin]
        );
      }
      prevIds.push(taskId);
    }

    for (const itemName of spec.clientItems) {
      await client.query(
        `INSERT INTO template_client_items (version_id, name, required, due_rule_days, created_by, updated_by)
         VALUES ($1, $2, true, 10, $3, $3)`,
        [vid, itemName, admin]
      );
    }

    templateByName.set(spec.name, { id: tid, versionId: vid });
  }

  // 2. Starter Saved Views (Section 7.3)
  const starterViews = [
    { name: 'My work this week', filters: { dueWindow: 'this_week', mine: true } },
    { name: 'Overdue', filters: { dueWindow: 'overdue' } },
    { name: "Who's next is me", filters: { whosNext: true } },
    { name: 'Waiting on clients', filters: { status: 'waiting_on_client' } },
    { name: 'In review', filters: { status: 'in_review' } },
    { name: 'Due in 14 days', filters: { dueWindow: 'next_14' } },
  ];
  for (const v of starterViews) {
    await client.query(
      `INSERT INTO saved_views (owner_id, name, page, filters, columns, layout, shared_with, created_by, updated_by)
       VALUES ($1, $2, 'projects', $3::jsonb, '[]'::jsonb, 'list', 'firm', $1, $1)
       ON CONFLICT (owner_id, page, name) DO NOTHING`,
      [admin, v.name, JSON.stringify(v.filters)]
    );
  }

  // 3. Realistic demo projects (relative dates per Section 17.3)
  const today = todayInFirmTz();

  const dentalId = cli.get('Harbor Lane Dental LLC')!;
  const patelId = cli.get('Patel Retail Group LLC')!;
  const legalId = cli.get('Summit Legal PC')!;
  const bakeryId = cli.get('Bluebird Bakery LLC')!;
  const gasId = cli.get('Northgate Gas Station LLC')!;
  const danaId = cli.get('Dana Whitfield')!;

  // Helper to create project with ordered tasks
  const mkProject = async (spec: {
    name: string;
    clientId: string;
    service: string;
    templateName: string;
    status: string;
    priority?: string;
    assigneeId: string;
    reviewerId: string;
    internalDelta: number;
    clientDelta: number;
    periodLabel: string;
    doneCount?: number;
  }) => {
    const tmpl = templateByName.get(spec.templateName)!;
    const pRes = await client.query<{ id: string }>(
      `INSERT INTO projects (
         name, client_id, service_name, template_version_id, period_label,
         start_on, internal_due_on, client_due_on, original_due_on,
         status, priority, assignee_id, reviewer_id, assigned_by, created_by, updated_by
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$8,$9,$10,$11,$12,$13,$13,$13) RETURNING id`,
      [
        spec.name, spec.clientId, spec.service, tmpl.versionId, spec.periodLabel,
        addDays(today, -7), addDays(today, spec.internalDelta), addDays(today, spec.clientDelta),
        spec.status, spec.priority ?? 'normal', spec.assigneeId, spec.reviewerId, admin,
      ]
    );
    const pid = pRes.rows[0].id;
    const secRes = await client.query<{ id: string }>(
      `INSERT INTO project_sections (project_id, title, sort_order, created_by, updated_by) VALUES ($1, 'Steps', 0, $2, $2) RETURNING id`,
      [pid, admin]
    );
    const sid = secRes.rows[0].id;

    const tmplSpec = APPENDIX_B_TEMPLATES.find((t) => t.name === spec.templateName)!;
    const taskIds: string[] = [];
    for (let i = 0; i < tmplSpec.tasks.length; i++) {
      const t = tmplSpec.tasks[i];
      const isDone = i < (spec.doneCount ?? 0);
      const tAssignee = t.place === 'Reviewer' || t.place === 'Partner' ? spec.reviewerId : spec.assigneeId;
      const tRes = await client.query<{ id: string }>(
        `INSERT INTO tasks (project_id, section_id, title, assignee_id, required, due_on, status, done_at, done_by, sort_order, created_by, updated_by)
         VALUES ($1,$2,$3,$4,true,$5,$6,$7,$8,$9,$10,$10) RETURNING id`,
        [
          pid, sid, t.title, tAssignee, addDays(today, spec.internalDelta - Math.max(0, tmplSpec.tasks.length - 1 - i)),
          isDone ? 'done' : 'open', isDone ? new Date() : null, isDone ? tAssignee : null, i, admin,
        ]
      );
      if (t.waits && i > 0) {
        await client.query(
          `INSERT INTO task_links (task_id, waits_for_task_id, created_by, updated_by) VALUES ($1, $2, $3, $3)`,
          [tRes.rows[0].id, taskIds[i - 1], admin]
        );
      }
      taskIds.push(tRes.rows[0].id);
    }
    return { pid, taskIds };
  };

  // A. Harbor Lane Dental — In progress, step 1 & 2 done, step 3 open (step 4 locked behind 3!)
  const dentalProj = await mkProject({
    name: 'Monthly bookkeeping close – Dec 2026', clientId: dentalId, service: 'Bookkeeping & General Ledger',
    templateName: 'Monthly bookkeeping close', status: 'in_progress', assigneeId: omar, reviewerId: maya,
    internalDelta: 0, clientDelta: 3, periodLabel: 'Dec 2026', doneCount: 2,
  });

  // B. Patel Retail Group — OVERDUE project (Section 17.3)
  await mkProject({
    name: 'NJ notice response – Sales tax', clientId: patelId, service: 'Penalty Abatement',
    templateName: 'IRS or state notice response', status: 'in_progress', priority: 'high',
    assigneeId: ivy, reviewerId: sam, internalDelta: -5, clientDelta: -2, periodLabel: '2026', doneCount: 1,
  });

  // C. Summit Legal PC — IN REVIEW with an open Must fix review note (Section 17.2 & 17.3)
  const legalProj = await mkProject({
    name: 'Corporation return (1120) – FY2026', clientId: legalId, service: 'Business Tax Preparation',
    templateName: 'Corporation return (1120)', status: 'in_review', assigneeId: noah, reviewerId: lena,
    internalDelta: 2, clientDelta: 6, periodLabel: 'FY2026', doneCount: 3,
  });
  await client.query(
    `INSERT INTO review_notes (project_id, task_id, author_id, text, kind, state, created_by, updated_by)
     VALUES ($1, $2, $3, 'Confirm prepaid expense adjustment on Schedule L before approval.', 'must_fix', 'open', $3, $3)`,
    [legalProj.pid, legalProj.taskIds[2], lena]
  );

  // D. Bluebird Bakery — Weekly payroll run
  await mkProject({
    name: 'Weekly payroll run – Current', clientId: bakeryId, service: 'Payroll Services',
    templateName: 'Weekly payroll run', status: 'in_progress', assigneeId: ben, reviewerId: priya,
    internalDelta: 1, clientDelta: 4, periodLabel: 'Current week', doneCount: 1,
  });

  // E. Northgate Gas Station — Repeating monthly sales tax schedule (Section 7.9)
  const salesTmpl = templateByName.get('Monthly sales tax filing')!;
  await client.query(
    `INSERT INTO repeat_schedules (client_id, service_name, template_id, rule, create_ahead_days, first_due_on, next_due_on, status, created_by, updated_by)
     VALUES ($1, 'Sales Tax Compliance', $2, $3::jsonb, 28, '2027-01-31', '2027-01-31', 'active', $4, $4)
     ON CONFLICT DO NOTHING`,
    [gasId, salesTmpl.id, JSON.stringify({ unit: 'monthly', every: 1, originalDay: 31 }), admin]
  );
  await mkProject({
    name: 'Monthly sales tax filing – Dec 2026', clientId: gasId, service: 'Sales Tax Compliance',
    templateName: 'Monthly sales tax filing', status: 'not_started', assigneeId: ivy, reviewerId: sam,
    internalDelta: 5, clientDelta: 10, periodLabel: 'Dec 2026', doneCount: 0,
  });

  // F. Dana Whitfield — Waiting on client
  await mkProject({
    name: 'Individual return (1040) – 2026', clientId: danaId, service: 'Individual Tax Preparation',
    templateName: 'Individual return (1040)', status: 'waiting_on_client', assigneeId: nina, reviewerId: maya,
    internalDelta: 8, clientDelta: 12, periodLabel: '2026', doneCount: 0,
  });

  // Pending transfer request in Approvals (requester = Nina Alvarez -> Maya Chen decides!)
  await client.query(
    `INSERT INTO approvals (kind, record_type, record_id, client_id, requested_by, reason, status, meta, created_by, updated_by)
     VALUES ('transfer_request', 'project', $1, $2, $3, 'Shifting reconciliation step to Omar while Nina covers tax prep.', 'pending', $4::jsonb, $3, $3)
     ON CONFLICT DO NOTHING`,
    [dentalProj.pid, dentalId, nina, JSON.stringify({ projectName: 'Monthly bookkeeping close – Dec 2026', targetStaffId: omar, targetStaffName: 'Omar Reed' })]
  );

  // Starter notification (no amounts/tax IDs/passwords — Rule 12.5)
  await client.query(
    `INSERT INTO notifications (staff_id, kind, text, record_type, record_id, event_key, created_by, updated_by)
     VALUES
       ($1, 'ready_for_review', 'Ready for your review: Corporation return (1120) – FY2026', 'project', $2, 'seed-review-lena', $3, $3),
       ($4, 'next_step_ready', 'Your step is ready: Reconcile accounts – Harbor Lane Dental LLC', 'project', $5, 'seed-ready-omar', $3, $3),
       ($6, 'approval_needed', 'Nina Alvarez needs your approval: transfer request for Harbor Lane Dental LLC', 'approval', 'transfer', 'seed-approval-maya', $3, $3)
     ON CONFLICT DO NOTHING`,
    [lena, legalProj.pid, admin, omar, dentalProj.pid, maya]
  );
}

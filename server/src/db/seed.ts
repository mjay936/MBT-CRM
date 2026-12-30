import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_ROLE_PERMISSIONS,
  NON_ADMIN_ROLES,
  PERMISSION_DEFINITIONS,
  todayInFirmTz,
  type Role,
} from '@muse/shared';
import { closePool, withTransaction } from './pool.js';
import { seedDemoClients } from './seed-clients.js';
import { seedPhase4DocumentsAndInbox } from './seed-documents.js';
import { seedPhase5Data } from './seed-phase5.js';
import { seedPhase6Data } from './seed-phase6.js';
import { seedPhase3Work } from './seed-work.js';

interface SeedPerson {
  name: string;
  email: string;
  phone: string;
  role: Role;
  managerEmail: string | null;
  openTaskLimit?: number;
}

// Section 17.1 fictional team (20 staff members, all @example.com, 555-01xx phones)
export const DEMO_PEOPLE: readonly SeedPerson[] = [
  { name: 'Alex Morgan', email: 'alex.morgan@example.com', phone: '555-0100', role: 'administrator', managerEmail: null, openTaskLimit: 25 },
  { name: 'Taylor Brooks', email: 'taylor.brooks@example.com', phone: '555-0101', role: 'finance', managerEmail: 'alex.morgan@example.com', openTaskLimit: 25 },
  { name: 'Avery Stone', email: 'avery.stone@example.com', phone: '555-0102', role: 'partner', managerEmail: 'alex.morgan@example.com', openTaskLimit: 25 },
  { name: 'Jordan Blake', email: 'jordan.blake@example.com', phone: '555-0103', role: 'partner', managerEmail: 'alex.morgan@example.com', openTaskLimit: 25 },
  { name: 'Maya Chen', email: 'maya.chen@example.com', phone: '555-0110', role: 'lead', managerEmail: 'avery.stone@example.com', openTaskLimit: 25 },
  { name: 'Priya Nair', email: 'priya.nair@example.com', phone: '555-0111', role: 'lead', managerEmail: 'avery.stone@example.com', openTaskLimit: 25 },
  { name: 'Sam Ortiz', email: 'sam.ortiz@example.com', phone: '555-0112', role: 'lead', managerEmail: 'jordan.blake@example.com', openTaskLimit: 25 },
  { name: 'Lena Park', email: 'lena.park@example.com', phone: '555-0113', role: 'lead', managerEmail: 'jordan.blake@example.com', openTaskLimit: 25 },
  { name: 'Nina Alvarez', email: 'nina.alvarez@example.com', phone: '555-0120', role: 'associate', managerEmail: 'maya.chen@example.com', openTaskLimit: 25 },
  { name: 'Omar Reed', email: 'omar.reed@example.com', phone: '555-0121', role: 'associate', managerEmail: 'maya.chen@example.com', openTaskLimit: 25 },
  { name: 'Grace Liu', email: 'grace.liu@example.com', phone: '555-0122', role: 'associate', managerEmail: 'maya.chen@example.com', openTaskLimit: 25 },
  { name: 'Ben Carter', email: 'ben.carter@example.com', phone: '555-0123', role: 'associate', managerEmail: 'priya.nair@example.com', openTaskLimit: 25 },
  { name: 'Sara Kim', email: 'sara.kim@example.com', phone: '555-0124', role: 'associate', managerEmail: 'priya.nair@example.com', openTaskLimit: 25 },
  { name: 'Tom Walsh', email: 'tom.walsh@example.com', phone: '555-0125', role: 'associate', managerEmail: 'priya.nair@example.com', openTaskLimit: 25 },
  { name: 'Ivy Ross', email: 'ivy.ross@example.com', phone: '555-0126', role: 'associate', managerEmail: 'sam.ortiz@example.com', openTaskLimit: 25 },
  { name: 'Leo Grant', email: 'leo.grant@example.com', phone: '555-0127', role: 'associate', managerEmail: 'sam.ortiz@example.com', openTaskLimit: 25 },
  { name: 'Mia Ford', email: 'mia.ford@example.com', phone: '555-0128', role: 'associate', managerEmail: 'sam.ortiz@example.com', openTaskLimit: 25 },
  { name: 'Noah Bell', email: 'noah.bell@example.com', phone: '555-0129', role: 'associate', managerEmail: 'lena.park@example.com', openTaskLimit: 25 },
  { name: 'Ella Ray', email: 'ella.ray@example.com', phone: '555-0130', role: 'associate', managerEmail: 'lena.park@example.com', openTaskLimit: 25 },
  { name: 'Max Chen', email: 'max.chen@example.com', phone: '555-0131', role: 'associate', managerEmail: 'lena.park@example.com', openTaskLimit: 25 },
];

function addDaysIso(baseIso: string, days: number): string {
  const [y, m, d] = baseIso.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.toISOString().slice(0, 10);
}

export async function seedDatabase(): Promise<void> {
  await withTransaction(async (client) => {
    const idByEmail = new Map<string, string>();

    // 1. Insert/update staff in hierarchy order
    for (const p of DEMO_PEOPLE) {
      const managerId = p.managerEmail ? idByEmail.get(p.managerEmail) ?? null : null;
      const res = await client.query<{ id: string }>(
        `INSERT INTO staff (name, email, phone, role, manager_id, open_task_limit, time_zone, appearance, active)
         VALUES ($1, $2, $3, $4, $5, $6, 'America/New_York', 'system', true)
         ON CONFLICT (email) DO UPDATE
           SET name = EXCLUDED.name,
               phone = EXCLUDED.phone,
               role = EXCLUDED.role,
               manager_id = EXCLUDED.manager_id,
               open_task_limit = EXCLUDED.open_task_limit
         RETURNING id`,
        [p.name, p.email, p.phone, p.role, managerId, p.openTaskLimit ?? 25]
      );
      idByEmail.set(p.email, res.rows[0].id);
    }

    const adminId = idByEmail.get('alex.morgan@example.com')!;
    const mayaId = idByEmail.get('maya.chen@example.com')!;
    const priyaId = idByEmail.get('priya.nair@example.com')!;

    // 2. Ensure staff_preferences exist for every person
    for (const staffId of idByEmail.values()) {
      await client.query(
        `INSERT INTO staff_preferences (staff_id, table_settings, table_density, sidebar_collapsed, notification_choices)
         VALUES ($1, '{}'::jsonb, 'comfortable', false, '{}'::jsonb)
         ON CONFLICT (staff_id) DO NOTHING`,
        [staffId]
      );
    }

    // 3. Seed default role_permissions from Section 3.6
    // Note: Administrator row is locked all-on in code AND stored as edit for completeness.
    for (const role of ['administrator', ...NON_ADMIN_ROLES] as Role[]) {
      for (const def of PERMISSION_DEFINITIONS) {
        const level = DEFAULT_ROLE_PERMISSIONS[role][def.feature];
        await client.query(
          `INSERT INTO role_permissions (role, feature, level, created_by, updated_by)
           VALUES ($1, $2, $3, $4, $4)
           ON CONFLICT (role, feature) DO NOTHING`,
          [role, def.feature, level, adminId]
        );
      }
    }

    // 4. Seed default firm profile setting (Section 11.8)
    await client.query(
      `INSERT INTO settings (key, value, created_by, updated_by)
       VALUES ('firm_profile', $1::jsonb, $2, $2)
       ON CONFLICT (key) DO NOTHING`,
      [
        JSON.stringify({
          name: 'MUSE MBT Accounting LLP',
          logoText: 'MM',
          brandColor: '#0B6E63',
          address: '100 Market Street, Suite 400, Newark, NJ 07102',
          timeZone: 'America/New_York',
        }),
        adminId,
      ]
    );

    // 5. Seed example access grant (Rule 3.4 & 17.3: access grant with an end date)
    const today = todayInFirmTz();
    const existingGrant = await client.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM access_grants`
    );
    if (Number(existingGrant.rows[0].count) === 0) {
      const endsOn = addDaysIso(today, 30);
      const grantRes = await client.query<{ id: string }>(
        `INSERT INTO access_grants (
           staff_id, feature, level, scope_type, scope_id, scope_label,
           starts_on, ends_on, reason, created_by, updated_by
         ) VALUES ($1, 'manage_unassigned_inbox', 'edit', 'firm', NULL, 'Firm-wide', $2, $3, $4, $5, $5)
         RETURNING id`,
        [
          mayaId,
          today,
          endsOn,
          'Temporary coverage sorting unassigned inbox messages while Alex Morgan is traveling.',
          adminId,
        ]
      );
      await client.query(
        `INSERT INTO audit_log (actor_id, action, record_type, record_id, old_values, new_values, reason)
         VALUES ($1, 'access_grant.created', 'access_grant', $2, NULL, $3::jsonb, $4)`,
        [
          adminId,
          grantRes.rows[0].id,
          JSON.stringify({
            staffName: 'Maya Chen',
            feature: 'manage_unassigned_inbox',
            level: 'edit',
            scopeType: 'firm',
            endsOn,
          }),
          'Temporary coverage sorting unassigned inbox messages while Alex Morgan is traveling.',
        ]
      );

      // Add a second sample grant (already ended/revoked for audit realism)
      await client.query(
        `INSERT INTO access_grants (
           staff_id, feature, level, scope_type, scope_id, scope_label,
           starts_on, ends_on, reason, revoked_at, revoked_by, created_by, updated_by
         ) VALUES ($1, 'edit_templates', 'edit', 'team', $1, 'Priya Nair team', $2, $3, $4, now() - interval '2 days', $5, $5, $5)`,
        [
          priyaId,
          addDaysIso(today, -14),
          addDaysIso(today, -2),
          'Short-term template cleanup for payroll checklists.',
          adminId,
        ]
      );

      // Initial audit log entry documenting foundation seed
      await client.query(
        `INSERT INTO audit_log (actor_id, action, record_type, record_id, old_values, new_values, reason)
         VALUES ($1, 'system.seeded', 'settings', 'firm_profile', NULL, $2::jsonb, 'Initial fictional demo environment setup (Phase 1).')`,
        [
          adminId,
          JSON.stringify({ staffCount: DEMO_PEOPLE.length, demoMode: true }),
        ]
      );
    }

    // 6. Seed one example job_runs entry for scheduled jobs panel
    await client.query(
      `INSERT INTO job_runs (job, run_for_day, state, started_at, finished_at, counts)
       VALUES
         ('access_expiry', $1, 'completed', now() - interval '15 minutes', now() - interval '15 minutes' + interval '42 milliseconds', '{"expired": 0, "checked": 2}'::jsonb),
         ('cleanup', $1, 'completed', now() - interval '3 hours', now() - interval '3 hours' + interval '18 milliseconds', '{"requestKeysRemoved": 0}'::jsonb)
       ON CONFLICT (job, run_for_day) DO NOTHING`,
      [today]
    );

    // 7. Phase 2 demo clients (Section 17.2)
    await seedDemoClients(client);

    // 8. Phase 3 templates (all 30 Appendix B), projects, review, approvals
    await seedPhase3Work(client);

    // 9. Phase 4 documents, requests, inbox, unassigned, client logins
    await seedPhase4DocumentsAndInbox(client);

    // 10. Phase 5 holidays, 51-jurisdiction deadline rules, payroll runs, appointments
    await seedPhase5Data(client);

    // 11. Phase 6 services, proposals, invoices, payments, recurring schedules
    await seedPhase6Data(client);
  });
}

const isCli = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isCli) {
  seedDatabase()
    .then(async () => {
      console.log(`Seeded ${DEMO_PEOPLE.length} fictional staff, role permissions, settings, grants, audit log, and job runs.`);
      await closePool();
    })
    .catch((err) => {
      console.error('Seed failed:', err);
      process.exit(1);
    });
}

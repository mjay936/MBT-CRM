import type { PayrollWarning } from '@muse/shared';

export interface PayrollLineInput {
  employeeLabel: string;
  grossCents: number;
  employeeTaxesCents: number;
  deductionsCents: number;
  netCents: number;
  employerTaxesCents: number;
}

export interface PayrollLineValidationError {
  row: number;
  message: string;
}

/**
 * Validates arithmetic on every payroll line (Section 13.1):
 * gross_cents - employee_taxes_cents - deductions_cents === net_cents
 */
export function validatePayrollLines(lines: PayrollLineInput[]): {
  valid: boolean;
  errors: PayrollLineValidationError[];
  totals: {
    grossCents: number;
    employeeTaxesCents: number;
    deductionsCents: number;
    netCents: number;
    employerTaxesCents: number;
  };
} {
  const errors: PayrollLineValidationError[] = [];
  let grossCents = 0;
  let employeeTaxesCents = 0;
  let deductionsCents = 0;
  let netCents = 0;
  let employerTaxesCents = 0;

  lines.forEach((line, idx) => {
    const row = idx + 1;
    if (!line.employeeLabel.trim()) {
      errors.push({ row, message: 'Enter an employee name or code.' });
    }
    if (!Number.isInteger(line.grossCents) || line.grossCents < 0) {
      errors.push({ row, message: 'Gross pay must be zero or a positive whole-cent amount.' });
    }
    if (!Number.isInteger(line.employeeTaxesCents) || line.employeeTaxesCents < 0) {
      errors.push({ row, message: 'Employee taxes must be zero or positive.' });
    }
    if (!Number.isInteger(line.deductionsCents) || line.deductionsCents < 0) {
      errors.push({ row, message: 'Deductions must be zero or positive.' });
    }
    const expectedNet = line.grossCents - line.employeeTaxesCents - line.deductionsCents;
    if (line.netCents !== expectedNet) {
      errors.push({
        row,
        message: `${line.employeeLabel || `Row ${row}`}: Gross minus taxes minus deductions must equal net pay (expected ${(expectedNet / 100).toFixed(2)}, got ${(line.netCents / 100).toFixed(2)}).`,
      });
    }
    grossCents += line.grossCents;
    employeeTaxesCents += line.employeeTaxesCents;
    deductionsCents += line.deductionsCents;
    netCents += line.netCents;
    employerTaxesCents += line.employerTaxesCents;
  });

  return {
    valid: errors.length === 0,
    errors,
    totals: { grossCents, employeeTaxesCents, deductionsCents, netCents, employerTaxesCents },
  };
}

/**
 * Computes payroll anomaly warnings (Section 13.1):
 * - net pay change > 20% from previous run
 * - new or missing employee vs previous run
 * - zero or negative net pay on any line
 * Warnings require a note, never a hard block.
 */
export function computePayrollWarnings(
  currentLines: PayrollLineInput[],
  previousRun: { netCents: number; employeeLabels: string[] } | null
): PayrollWarning[] {
  const warnings: PayrollWarning[] = [];

  for (const line of currentLines) {
    if (line.netCents <= 0) {
      warnings.push({
        code: 'zero_or_negative_net',
        message: `${line.employeeLabel} has zero or negative net pay (${(line.netCents / 100).toFixed(2)}).`,
      });
    }
  }

  if (previousRun) {
    const curNet = currentLines.reduce((acc, l) => acc + l.netCents, 0);
    if (previousRun.netCents > 0) {
      const pct = Math.abs(curNet - previousRun.netCents) / previousRun.netCents;
      if (pct > 0.2) {
        const dir = curNet > previousRun.netCents ? 'up' : 'down';
        warnings.push({
          code: 'net_change_over_20',
          message: `Total net pay is ${dir} ${(pct * 100).toFixed(1)}% compared with the previous run.`,
        });
      }
    }

    const prevSet = new Set(previousRun.employeeLabels.map((e) => e.trim().toLowerCase()));
    const curSet = new Set(currentLines.map((l) => l.employeeLabel.trim().toLowerCase()));
    const added = currentLines.filter((l) => !prevSet.has(l.employeeLabel.trim().toLowerCase())).map((l) => l.employeeLabel);
    const missing = previousRun.employeeLabels.filter((e) => !curSet.has(e.trim().toLowerCase()));

    if (added.length > 0) {
      warnings.push({
        code: 'new_employee',
        message: `New employee(s) since last run: ${added.join(', ')}.`,
      });
    }
    if (missing.length > 0) {
      warnings.push({
        code: 'missing_employee',
        message: `Missing employee(s) from last run: ${missing.join(', ')}.`,
      });
    }
  }

  return warnings;
}

function parseDollarsToCents(raw: string): number | null {
  const cleaned = raw.trim().replace(/[$,\s]/g, '');
  if (!cleaned) return 0;
  if (!/^-?\d+(\.\d{1,2})?$/.test(cleaned)) return null;
  return Math.round(Number(cleaned) * 100);
}

/**
 * Parses CSV payroll lines: employee,gross,employee_taxes,deductions,net,employer_taxes
 * Refuses SSN/bank columns or malformed rows with clear line-by-line errors.
 */
export function parsePayrollCsv(csvText: string): {
  lines: PayrollLineInput[];
  errors: PayrollLineValidationError[];
} {
  const rawRows = csvText
    .split(/\r?\n/)
    .map((r) => r.trim())
    .filter(Boolean);
  if (rawRows.length === 0) {
    return { lines: [], errors: [{ row: 0, message: 'Paste or upload at least one payroll line.' }] };
  }

  const lines: PayrollLineInput[] = [];
  const errors: PayrollLineValidationError[] = [];

  const firstLower = rawRows[0].toLowerCase();
  const hasHeader = firstLower.includes('employee') || firstLower.includes('gross');
  if (hasHeader && /(ssn|social|routing|account)/i.test(firstLower)) {
    return {
      lines: [],
      errors: [{ row: 1, message: 'Remove SSN, routing, and bank account columns. Payroll lines only allow name or code and amounts.' }],
    };
  }
  const startIdx = hasHeader ? 1 : 0;

  for (let i = startIdx; i < rawRows.length; i++) {
    const rowNum = i + 1;
    const cols = rawRows[i].split(',').map((c) => c.trim().replace(/^"|"$/g, ''));
    if (cols.length < 5) {
      errors.push({ row: rowNum, message: `Expected at least 5 columns (employee, gross, employee taxes, deductions, net).` });
      continue;
    }
    const label = cols[0];
    const gross = parseDollarsToCents(cols[1]);
    const empTax = parseDollarsToCents(cols[2]);
    const ded = parseDollarsToCents(cols[3]);
    const net = parseDollarsToCents(cols[4]);
    const erTax = cols[5] !== undefined ? parseDollarsToCents(cols[5]) : 0;

    if (!label) {
      errors.push({ row: rowNum, message: 'Missing employee name or code.' });
      continue;
    }
    if (gross === null || empTax === null || ded === null || net === null || erTax === null) {
      errors.push({ row: rowNum, message: `${label}: Amounts must be numbers with up to 2 decimal places.` });
      continue;
    }

    const line: PayrollLineInput = {
      employeeLabel: label,
      grossCents: gross,
      employeeTaxesCents: empTax,
      deductionsCents: ded,
      netCents: net,
      employerTaxesCents: erTax,
    };
    const check = validatePayrollLines([line]);
    if (!check.valid) {
      for (const e of check.errors) {
        errors.push({ row: rowNum, message: e.message });
      }
      continue;
    }
    lines.push(line);
  }

  return { lines, errors };
}

export function getPayrollNextAction(status: string): string {
  switch (status) {
    case 'draft':
      return 'Send for verification';
    case 'ready_to_verify':
      return 'Verify or return';
    case 'verified':
      return 'Release (simulated)';
    case 'released':
      return 'Finished (ready for billing check)';
    case 'cancelled':
      return 'None (cancelled)';
    default:
      return '';
  }
}

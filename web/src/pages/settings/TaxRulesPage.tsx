import { formatDateTime } from '@muse/shared';
import { Calculator, CheckCircle2, ShieldAlert } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { useToast } from '@/components/ui/Overlays';
import { Button, Field, StatusBadge, TableSkeleton } from '@/components/ui/Primitives';
import { ApiClientError, apiFetch } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { SettingsLayout } from './SettingsLayout';

interface TaxYearRuleItem {
  id: string;
  taxYear: number;
  jurisdiction: string;
  domain: 'payroll' | 'sales_tax' | 'income_tax' | 'deadlines';
  ruleKey: string;
  title: string;
  rulesJson: Record<string, unknown>;
  sourceUrl: string | null;
  confirmed: boolean;
  confirmedByName: string | null;
  confirmedAt: string | null;
  notes: string | null;
  version: number;
}

interface PreviewResult {
  ruleId: string;
  ruleConfirmed: boolean;
  standardDeductionCents: number;
  taxableIncomeCents: number;
  result: {
    totalCents: number;
    marginalRateBp: number;
    effectiveRateBp: number;
    breakdown: Array<{
      upToCents: number | null;
      rateBp: number;
      taxableInBracketCents: number;
      taxCents: number;
    }>;
  };
}

function fmtUsd(cents: number): string {
  return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(cents / 100);
}

export function TaxRulesPage() {
  const { session } = useAuth();
  const toast = useToast();
  const canConfirm = ['administrator', 'partner'].includes(session?.user.role ?? '');

  const [rules, setRules] = useState<TaxYearRuleItem[] | null>(null);
  const [taxYear, setTaxYear] = useState<string>('');
  const [domain, setDomain] = useState<string>('');
  const [unconfirmedOnly, setUnconfirmedOnly] = useState(false);

  // Bracket preview calculator
  const [grossDollars, setGrossDollars] = useState('185000');
  const [filingStatus, setFilingStatus] = useState<'single' | 'mfj'>('mfj');
  const [preview, setPreview] = useState<PreviewResult | null>(null);
  const [calculating, setCalculating] = useState(false);

  const load = useCallback(async () => {
    const sp = new URLSearchParams();
    if (taxYear) sp.set('taxYear', taxYear);
    if (domain) sp.set('domain', domain);
    const res = await apiFetch<{ items: TaxYearRuleItem[] }>(`/api/tax-rules?${sp}`);
    setRules(res.items);
  }, [taxYear, domain]);

  useEffect(() => {
    void load().catch(() => {
      toast.showError("Tax rules couldn't load. Try again.");
      setRules([]);
    });
  }, [load, toast]);

  const handleConfirm = async (rule: TaxYearRuleItem) => {
    try {
      await apiFetch(`/api/tax-rules/${rule.id}/confirm`, {
        method: 'POST',
        body: JSON.stringify({}),
      });
      toast.showSuccess(`Confirmed "${rule.title}".`);
      void load();
    } catch (err) {
      toast.showError(err instanceof ApiClientError ? err.message : 'Could not confirm rule.');
    }
  };

  const handleCalculatePreview = async () => {
    const num = Number(grossDollars.replace(/[^0-9.]/g, ''));
    if (!Number.isFinite(num) || num < 0) {
      toast.showError('Enter a valid non-negative dollar amount.');
      return;
    }
    setCalculating(true);
    try {
      const res = await apiFetch<PreviewResult>('/api/tax-rules/calculate-preview', {
        method: 'POST',
        body: JSON.stringify({
          taxYear: 2026,
          filingStatus,
          grossIncomeCents: Math.round(num * 100),
          applyStandardDeduction: true,
        }),
      });
      setPreview(res);
    } catch (err) {
      toast.showError(err instanceof ApiClientError ? err.message : 'Preview calculation failed.');
    } finally {
      setCalculating(false);
    }
  };

  const filtered = (rules ?? []).filter((r) => !unconfirmedOnly || !r.confirmed);

  return (
    <SettingsLayout>
      <div className="stack-24">
        <div className="row-between">
          <div>
            <h2 className="t-page">Tax Rules &amp; Brackets</h2>
            <p className="t-body t-muted">
              Shared whole-cent tax year rules for Payroll, Sales Tax, and Tax Planning. State rules stay marked unverified until signed off.
            </p>
          </div>
        </div>

        {/* Filters */}
        <div className="row-12" style={{ flexWrap: 'wrap' }}>
          <select
            className="input"
            aria-label="Filter by tax year"
            value={taxYear}
            onChange={(e) => setTaxYear(e.target.value)}
            style={{ width: 140 }}
          >
            <option value="">All years</option>
            <option value="2027">2027</option>
            <option value="2026">2026</option>
          </select>

          <select
            className="input"
            aria-label="Filter by domain"
            value={domain}
            onChange={(e) => setDomain(e.target.value)}
            style={{ width: 180 }}
          >
            <option value="">All domains</option>
            <option value="payroll">Payroll</option>
            <option value="sales_tax">Sales tax</option>
            <option value="income_tax">Income tax</option>
            <option value="deadlines">Deadlines</option>
          </select>

          <label className="row-8 t-body" style={{ cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={unconfirmedOnly}
              onChange={(e) => setUnconfirmedOnly(e.target.checked)}
              style={{ width: 18, height: 18, accentColor: 'var(--brand)' }}
            />
            Unverified only
          </label>
        </div>

        {/* Rules table */}
        {rules === null ? (
          <TableSkeleton rows={5} columns={5} />
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Year</th>
                  <th>Jurisdiction</th>
                  <th>Domain</th>
                  <th>Rule</th>
                  <th>Verification</th>
                  <th className="num">Action</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((r) => (
                  <tr key={r.id}>
                    <td className="tabular">{r.taxYear}</td>
                    <td>
                      <StatusBadge tone={r.jurisdiction === 'FED' ? 'blue' : 'gray'} label={r.jurisdiction} />
                    </td>
                    <td className="t-muted">{r.domain.replace('_', ' ')}</td>
                    <td>
                      <div className="t-label">{r.title}</div>
                      {r.notes && <div className="t-help">{r.notes}</div>}
                    </td>
                    <td>
                      {r.confirmed ? (
                        <div className="stack-4">
                          <StatusBadge tone="green" label="Verified" />
                          <span className="t-help">
                            {r.confirmedByName ?? 'Confirmed'}
                            {r.confirmedAt ? ` · ${formatDateTime(r.confirmedAt)}` : ''}
                          </span>
                        </div>
                      ) : (
                        <StatusBadge tone="amber" label="Not verified" />
                      )}
                    </td>
                    <td className="num">
                      {!r.confirmed && canConfirm ? (
                        <Button variant="outline" onClick={() => void handleConfirm(r)}>
                          <CheckCircle2 size={16} strokeWidth={1.75} aria-hidden="true" />
                          Confirm rule
                        </Button>
                      ) : r.sourceUrl ? (
                        <a
                          href={r.sourceUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="t-help"
                          style={{ color: 'var(--brand)' }}
                        >
                          Source
                        </a>
                      ) : (
                        <span className="t-help">v{r.version}</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {/* Interactive Whole-Cent Bracket Preview */}
        <div className="card stack-16" style={{ maxWidth: 720 }}>
          <div className="row-8">
            <Calculator size={18} strokeWidth={1.75} aria-hidden="true" />
            <h3 className="t-section">2026 Federal Bracket Calculator Preview</h3>
          </div>
          <p className="t-help">
            Uses the stored 2026 Federal ordinary income rules in whole cents (standard deduction applied).
          </p>
          <div className="row-12" style={{ alignItems: 'flex-end', flexWrap: 'wrap' }}>
            <Field label="Gross income (USD)">
              <input
                type="text"
                className="input"
                value={grossDollars}
                onChange={(e) => setGrossDollars(e.target.value)}
                style={{ width: 180 }}
              />
            </Field>
            <Field label="Filing status">
              <select
                className="input"
                value={filingStatus}
                onChange={(e) => setFilingStatus(e.target.value as 'single' | 'mfj')}
                style={{ width: 200 }}
              >
                <option value="mfj">Married Filing Jointly</option>
                <option value="single">Single</option>
              </select>
            </Field>
            <Button variant="primary" loading={calculating} onClick={() => void handleCalculatePreview()}>
              Calculate tax
            </Button>
          </div>

          {preview && (
            <div className="stack-12" style={{ borderTop: '1px solid var(--divider)', paddingTop: 12 }}>
              {!preview.ruleConfirmed && (
                <div className="row-8 t-help" style={{ color: 'var(--amber-text)' }}>
                  <ShieldAlert size={16} strokeWidth={1.75} />
                  Rule is not verified yet.
                </div>
              )}
              <div className="row-24" style={{ flexWrap: 'wrap' }}>
                <div>
                  <div className="t-help">Standard deduction</div>
                  <div className="t-label tabular">{fmtUsd(preview.standardDeductionCents)}</div>
                </div>
                <div>
                  <div className="t-help">Taxable income</div>
                  <div className="t-label tabular">{fmtUsd(preview.taxableIncomeCents)}</div>
                </div>
                <div>
                  <div className="t-help">Estimated Federal tax</div>
                  <div className="t-section tabular">{fmtUsd(preview.result.totalCents)}</div>
                </div>
                <div>
                  <div className="t-help">Marginal / Effective</div>
                  <div className="t-label tabular">
                    {(preview.result.marginalRateBp / 100).toFixed(1)}% / {(preview.result.effectiveRateBp / 100).toFixed(2)}%
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </SettingsLayout>
  );
}

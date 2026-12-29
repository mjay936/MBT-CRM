import {
  PAYROLL_RUN_STATUS_LABELS,
  PAYROLL_RUN_STATUS_TONES,
  formatDate,
  formatMoneyCents,
  type PayrollLineDTO,
  type PayrollRunDetailDTO,
} from '@muse/shared';
import { ArrowLeft, CheckCircle2, Plus, Send, ShieldAlert, Trash2, Upload } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Modal, useToast } from '@/components/ui/Overlays';
import { AlertBanner, Button, StatusBadge, TableSkeleton } from '@/components/ui/Primitives';
import { ApiClientError, apiFetch } from '@/lib/api';
import { useAuth } from '@/lib/auth';

interface EditableLine {
  employeeLabel: string;
  grossDollars: string;
  empTaxDollars: string;
  dedDollars: string;
  erTaxDollars: string;
}

function toEditable(l: PayrollLineDTO): EditableLine {
  return {
    employeeLabel: l.employeeLabel,
    grossDollars: (l.grossCents / 100).toFixed(2),
    empTaxDollars: (l.employeeTaxesCents / 100).toFixed(2),
    dedDollars: (l.deductionsCents / 100).toFixed(2),
    erTaxDollars: (l.employerTaxesCents / 100).toFixed(2),
  };
}

function toCents(str: string): number {
  const n = Number(str.replace(/[$,\s]/g, ''));
  return Number.isFinite(n) ? Math.round(n * 100) : 0;
}

export function PayrollDetailPage() {
  const { id } = useParams<{ id: string }>();
  const { session } = useAuth();
  const toast = useToast();
  const toastRef = useRef(toast);
  toastRef.current = toast;

  const [run, setRun] = useState<PayrollRunDetailDTO | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [lines, setLines] = useState<EditableLine[]>([]);
  const [warningNote, setWarningNote] = useState('');
  const [notes, setNotes] = useState('');
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);

  // CSV Import Modal
  const [csvOpen, setCsvOpen] = useState(false);
  const [csvText, setCsvText] = useState('employee,gross,employee_taxes,deductions,net,employer_taxes\nEMP-401 Jamie Ortiz,2500.00,450.00,100.00,1950.00,200.00');
  const [csvErrors, setCsvErrors] = useState<Array<{ row: number; message: string }>>([]);
  const [csvPreview, setCsvPreview] = useState<Array<{ employeeLabel: string; grossCents: number; employeeTaxesCents: number; deductionsCents: number; netCents: number; employerTaxesCents: number }>>([]);

  // Return modal
  const [returnOpen, setReturnOpen] = useState(false);
  const [returnReason, setReturnReason] = useState('');

  // Cancel modal
  const [cancelOpen, setCancelOpen] = useState(false);
  const [cancelReason, setCancelReason] = useState('');

  const load = useCallback(async () => {
    if (!id) return;
    try {
      const data = await apiFetch<PayrollRunDetailDTO>(`/api/payroll/${id}`);
      setRun(data);
      setLines(data.lines.map(toEditable));
      setWarningNote(data.warningNote ?? '');
      setNotes(data.notes ?? '');
      setDirty(false);
      setNotFound(false);
    } catch {
      setNotFound(true);
    }
  }, [id]);

  useEffect(() => {
    void load();
  }, [load]);

  if (notFound) {
    return (
      <div className="stack-16">
        <h2 className="t-page">You don&apos;t have access to this page</h2>
        <Link to="/payroll"><Button variant="primary">Go to Payroll</Button></Link>
      </div>
    );
  }

  if (!run) {
    return <TableSkeleton rows={5} columns={5} />;
  }

  const meId = session?.user.id ?? '';
  const myRole = session?.user.role ?? 'associate';
  const isPreparer = meId === run.preparerId;
  const isVerifier = meId === run.verifierId || myRole === 'administrator';
  const canEdit = run.status !== 'released' && run.status !== 'cancelled';
  const canCancel = ['administrator', 'partner', 'lead'].includes(myRole) && run.status !== 'released' && run.status !== 'cancelled';

  const payloadLines = lines.map((l) => {
    const grossCents = toCents(l.grossDollars);
    const employeeTaxesCents = toCents(l.empTaxDollars);
    const deductionsCents = toCents(l.dedDollars);
    const netCents = grossCents - employeeTaxesCents - deductionsCents;
    const employerTaxesCents = toCents(l.erTaxDollars);
    return { employeeLabel: l.employeeLabel.trim(), grossCents, employeeTaxesCents, deductionsCents, netCents, employerTaxesCents };
  });

  const totals = payloadLines.reduce(
    (acc, l) => ({
      gross: acc.gross + l.grossCents,
      empTax: acc.empTax + l.employeeTaxesCents,
      ded: acc.ded + l.deductionsCents,
      net: acc.net + l.netCents,
      erTax: acc.erTax + l.employerTaxesCents,
    }),
    { gross: 0, empTax: 0, ded: 0, net: 0, erTax: 0 }
  );

  const handleSave = async () => {
    setSaving(true);
    try {
      const wasVerified = run.status === 'verified';
      const updated = await apiFetch<PayrollRunDetailDTO>(`/api/payroll/${run.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ lines: payloadLines, warningNote: warningNote.trim() || null, notes: notes.trim() || null }),
      });
      setRun(updated);
      setLines(updated.lines.map(toEditable));
      setDirty(false);
      if (wasVerified && updated.status === 'ready_to_verify') {
        toastRef.current.showSuccess('Saved. Verification was cleared because amounts changed — returned to Ready to verify.');
      } else {
        toastRef.current.showSuccess('Payroll lines saved.');
      }
    } catch (err) {
      toastRef.current.showError(err instanceof ApiClientError ? err.message : 'Could not save payroll lines.');
    } finally {
      setSaving(false);
    }
  };

  const handleSubmitForVerification = async () => {
    try {
      if (dirty) await handleSave();
      const updated = await apiFetch<PayrollRunDetailDTO>(`/api/payroll/${run.id}/submit`, {
        method: 'POST',
        body: JSON.stringify({ warningNote: warningNote.trim() || undefined }),
      });
      setRun(updated);
      toastRef.current.showSuccess('Sent for verification.');
    } catch (err) {
      toastRef.current.showError(err instanceof ApiClientError ? err.message : 'Could not send for verification.');
    }
  };

  const handleVerify = async () => {
    try {
      const updated = await apiFetch<PayrollRunDetailDTO>(`/api/payroll/${run.id}/verify`, { method: 'POST' });
      setRun(updated);
      toastRef.current.showSuccess('Payroll run verified.');
    } catch (err) {
      toastRef.current.showError(err instanceof ApiClientError ? err.message : 'Could not verify payroll run.');
    }
  };

  const handleRelease = async () => {
    try {
      const updated = await apiFetch<PayrollRunDetailDTO>(`/api/payroll/${run.id}/release`, { method: 'POST' });
      setRun(updated);
      toastRef.current.showSuccess('Released (simulated — no money moved).');
    } catch (err) {
      toastRef.current.showError(err instanceof ApiClientError ? err.message : 'Could not release payroll.');
    }
  };

  const handleReturn = async () => {
    try {
      const updated = await apiFetch<PayrollRunDetailDTO>(`/api/payroll/${run.id}/return`, {
        method: 'POST',
        body: JSON.stringify({ reason: returnReason.trim() }),
      });
      setRun(updated);
      setReturnOpen(false);
      setReturnReason('');
      toastRef.current.showSuccess('Returned to draft.');
    } catch (err) {
      toastRef.current.showError(err instanceof ApiClientError ? err.message : 'Could not return payroll run.');
    }
  };

  const handleCancel = async () => {
    try {
      const updated = await apiFetch<PayrollRunDetailDTO>(`/api/payroll/${run.id}/cancel`, {
        method: 'POST',
        body: JSON.stringify({ reason: cancelReason.trim() }),
      });
      setRun(updated);
      setCancelOpen(false);
      setCancelReason('');
      toastRef.current.showSuccess('Payroll run cancelled.');
    } catch (err) {
      toastRef.current.showError(err instanceof ApiClientError ? err.message : 'Could not cancel run.');
    }
  };

  const previewCsv = async () => {
    try {
      const res = await apiFetch<{ lines: typeof csvPreview; errors: typeof csvErrors }>('/api/payroll/parse-csv', {
        method: 'POST',
        body: JSON.stringify({ csvText }),
      });
      setCsvPreview(res.lines);
      setCsvErrors(res.errors);
    } catch (err) {
      toastRef.current.showError(err instanceof ApiClientError ? err.message : 'Could not parse CSV.');
    }
  };

  const applyCsv = () => {
    if (csvPreview.length === 0) return;
    setLines((prev) => [
      ...prev,
      ...csvPreview.map((l) => ({
        employeeLabel: l.employeeLabel,
        grossDollars: (l.grossCents / 100).toFixed(2),
        empTaxDollars: (l.employeeTaxesCents / 100).toFixed(2),
        dedDollars: (l.deductionsCents / 100).toFixed(2),
        erTaxDollars: (l.employerTaxesCents / 100).toFixed(2),
      })),
    ]);
    setDirty(true);
    setCsvOpen(false);
    setCsvPreview([]);
    setCsvErrors([]);
  };

  return (
    <div className="stack-24">
      <div className="row-between" style={{ flexWrap: 'wrap', gap: 12 }}>
        <div className="stack-4">
          <Link to="/payroll" className="row-4 t-help">
            <ArrowLeft size={14} aria-hidden="true" />
            Back to Payroll
          </Link>
          <div className="row-12" style={{ flexWrap: 'wrap' }}>
            <h2 className="t-page">{run.clientName}</h2>
            <StatusBadge tone={PAYROLL_RUN_STATUS_TONES[run.status]} label={PAYROLL_RUN_STATUS_LABELS[run.status]} />
          </div>
          <p className="t-help">
            Period {formatDate(run.periodStart)} – {formatDate(run.periodEnd)} · Pay date {formatDate(run.payDate)} · Preparer: {run.preparerName} · Verifier: {run.verifierName}
          </p>
        </div>

        <div className="row-8" style={{ flexWrap: 'wrap' }}>
          {canEdit && dirty && (
            <Button variant="primary" disabled={saving} onClick={() => void handleSave()}>
              Save changes
            </Button>
          )}
          {run.status === 'draft' && (
            <Button variant={dirty ? 'outline' : 'primary'} onClick={() => void handleSubmitForVerification()}>
              <Send size={16} strokeWidth={1.75} aria-hidden="true" />
              Send for verification
            </Button>
          )}
          {run.status === 'ready_to_verify' && (
            isPreparer ? (
              <span className="t-help" style={{ color: 'var(--amber-fg)' }}>
                Rule 2.10: Preparer cannot verify their own payroll.
              </span>
            ) : isVerifier ? (
              <>
                <Button variant="outline" onClick={() => setReturnOpen(true)}>Return</Button>
                <Button variant="primary" onClick={() => void handleVerify()}>
                  <CheckCircle2 size={16} strokeWidth={1.75} aria-hidden="true" />
                  Verify payroll
                </Button>
              </>
            ) : (
              <span className="t-help">Waiting for {run.verifierName} to verify.</span>
            )
          )}
          {run.status === 'verified' && (isPreparer || ['administrator', 'partner', 'lead'].includes(myRole)) && (
            <Button variant="primary" onClick={() => void handleRelease()}>
              Release (simulated)
            </Button>
          )}
          {canCancel && (
            <Button variant="outline" onClick={() => setCancelOpen(true)}>Cancel run</Button>
          )}
        </div>
      </div>

      {run.status === 'released' && (
        <AlertBanner tone="green">
          <strong>Simulated release — no money moved.</strong> Released payroll runs cannot be edited. Use an extra run for corrections.
        </AlertBanner>
      )}
      {run.status === 'verified' && (
        <AlertBanner tone="amber">
          Verified by {run.verifierName}. Any change to employee amounts will automatically remove verification and return this run to <strong>Ready to verify</strong>.
        </AlertBanner>
      )}
      {run.verificationInvalidatedAt && run.status === 'ready_to_verify' && (
        <AlertBanner tone="amber">
          Verification was cleared because amounts changed after approval. Re-verification by {run.verifierName} is required before release.
        </AlertBanner>
      )}
      {run.warnings.length > 0 && (
        <AlertBanner tone="amber">
          <div className="stack-4">
            <strong style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <ShieldAlert size={16} aria-hidden="true" />
              Anomaly warnings (require a note, not a block):
            </strong>
            {run.warnings.map((w, i) => <div key={i}>{w.message}</div>)}
          </div>
        </AlertBanner>
      )}

      {/* Employee Lines */}
      <div className="stack-12">
        <div className="row-between" style={{ flexWrap: 'wrap', gap: 8 }}>
          <h3 className="t-card">Employee lines (no SSNs or bank numbers)</h3>
          {canEdit && (
            <div className="row-8">
              <Button variant="outline" onClick={() => setCsvOpen(true)}>
                <Upload size={14} aria-hidden="true" />
                Import CSV
              </Button>
              <Button
                variant="outline"
                onClick={() => {
                  setLines((prev) => [...prev, { employeeLabel: '', grossDollars: '0.00', empTaxDollars: '0.00', dedDollars: '0.00', erTaxDollars: '0.00' }]);
                  setDirty(true);
                }}
              >
                <Plus size={14} aria-hidden="true" />
                Add line
              </Button>
            </div>
          )}
        </div>

        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>Employee name or code</th>
                <th style={{ textAlign: 'right' }}>Gross pay</th>
                <th style={{ textAlign: 'right' }}>Employee taxes</th>
                <th style={{ textAlign: 'right' }}>Deductions</th>
                <th style={{ textAlign: 'right' }}>Net pay (auto)</th>
                <th style={{ textAlign: 'right' }}>Employer taxes</th>
                {canEdit && <th />}
              </tr>
            </thead>
            <tbody>
              {lines.map((l, idx) => {
                const netCents = payloadLines[idx]?.netCents ?? 0;
                return (
                  <tr key={idx}>
                    <td>
                      {canEdit ? (
                        <input
                          className="input"
                          value={l.employeeLabel}
                          placeholder="e.g., EMP-101 Name"
                          onChange={(e) => {
                            setLines((prev) => prev.map((row, i) => (i === idx ? { ...row, employeeLabel: e.target.value } : row)));
                            setDirty(true);
                          }}
                        />
                      ) : l.employeeLabel}
                    </td>
                    <td style={{ textAlign: 'right' }}>
                      {canEdit ? (
                        <input
                          className="input tabular"
                          style={{ textAlign: 'right', width: 120 }}
                          value={l.grossDollars}
                          onChange={(e) => {
                            setLines((prev) => prev.map((row, i) => (i === idx ? { ...row, grossDollars: e.target.value } : row)));
                            setDirty(true);
                          }}
                        />
                      ) : <span className="tabular">{formatMoneyCents(payloadLines[idx].grossCents)}</span>}
                    </td>
                    <td style={{ textAlign: 'right' }}>
                      {canEdit ? (
                        <input
                          className="input tabular"
                          style={{ textAlign: 'right', width: 120 }}
                          value={l.empTaxDollars}
                          onChange={(e) => {
                            setLines((prev) => prev.map((row, i) => (i === idx ? { ...row, empTaxDollars: e.target.value } : row)));
                            setDirty(true);
                          }}
                        />
                      ) : <span className="tabular">{formatMoneyCents(payloadLines[idx].employeeTaxesCents)}</span>}
                    </td>
                    <td style={{ textAlign: 'right' }}>
                      {canEdit ? (
                        <input
                          className="input tabular"
                          style={{ textAlign: 'right', width: 120 }}
                          value={l.dedDollars}
                          onChange={(e) => {
                            setLines((prev) => prev.map((row, i) => (i === idx ? { ...row, dedDollars: e.target.value } : row)));
                            setDirty(true);
                          }}
                        />
                      ) : <span className="tabular">{formatMoneyCents(payloadLines[idx].deductionsCents)}</span>}
                    </td>
                    <td style={{ textAlign: 'right' }}>
                      <strong className="tabular" style={{ color: netCents <= 0 ? 'var(--red-fg)' : undefined }}>
                        {formatMoneyCents(netCents)}
                      </strong>
                    </td>
                    <td style={{ textAlign: 'right' }}>
                      {canEdit ? (
                        <input
                          className="input tabular"
                          style={{ textAlign: 'right', width: 120 }}
                          value={l.erTaxDollars}
                          onChange={(e) => {
                            setLines((prev) => prev.map((row, i) => (i === idx ? { ...row, erTaxDollars: e.target.value } : row)));
                            setDirty(true);
                          }}
                        />
                      ) : <span className="tabular">{formatMoneyCents(payloadLines[idx].employerTaxesCents)}</span>}
                    </td>
                    {canEdit && (
                      <td>
                        <button
                          type="button"
                          className="icon-btn"
                          aria-label="Remove line"
                          onClick={() => {
                            setLines((prev) => prev.filter((_, i) => i !== idx));
                            setDirty(true);
                          }}
                        >
                          <Trash2 size={16} strokeWidth={1.75} aria-hidden="true" />
                        </button>
                      </td>
                    )}
                  </tr>
                );
              })}
              <tr style={{ background: 'var(--bg-subtle, var(--selected))' }}>
                <td><strong>Totals ({lines.length} employees)</strong></td>
                <td style={{ textAlign: 'right' }}><strong className="tabular">{formatMoneyCents(totals.gross)}</strong></td>
                <td style={{ textAlign: 'right' }}><strong className="tabular">{formatMoneyCents(totals.empTax)}</strong></td>
                <td style={{ textAlign: 'right' }}><strong className="tabular">{formatMoneyCents(totals.ded)}</strong></td>
                <td style={{ textAlign: 'right' }}><strong className="tabular">{formatMoneyCents(totals.net)}</strong></td>
                <td style={{ textAlign: 'right' }}><strong className="tabular">{formatMoneyCents(totals.erTax)}</strong></td>
                {canEdit && <td />}
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      {/* Notes & Warning Note */}
      <div className="card stack-16" style={{ maxWidth: 720 }}>
        {run.warnings.length > 0 && (
          <div className="field">
            <label className="field-label" htmlFor="pr-warn-note">Warning explanation (required when anomalies are flagged)</label>
            <textarea
              id="pr-warn-note"
              className="textarea"
              disabled={!canEdit}
              value={warningNote}
              onChange={(e) => { setWarningNote(e.target.value); setDirty(true); }}
              placeholder="Explain net pay change, new hire, or departure…"
            />
          </div>
        )}
        <div className="field">
          <label className="field-label" htmlFor="pr-notes">Notes (optional)</label>
          <textarea
            id="pr-notes"
            className="textarea"
            disabled={!canEdit}
            value={notes}
            onChange={(e) => { setNotes(e.target.value); setDirty(true); }}
            placeholder="Run context or handoff note…"
          />
        </div>
      </div>

      {/* CSV Import Modal */}
      <Modal
        open={csvOpen}
        title="Import payroll CSV"
        width={560}
        onClose={() => setCsvOpen(false)}
        footer={
          <div className="row-8" style={{ justifyContent: 'flex-end' }}>
            <Button variant="outline" onClick={() => void previewCsv()}>Preview rows</Button>
            <Button variant="primary" disabled={csvPreview.length === 0} onClick={applyCsv}>Add {csvPreview.length} valid row(s)</Button>
          </div>
        }
      >
        <div className="stack-12">
          <p className="t-help">Columns: <code>employee,gross,employee_taxes,deductions,net,employer_taxes</code>. SSN and bank account columns are rejected.</p>
          <textarea className="textarea" value={csvText} onChange={(e) => setCsvText(e.target.value)} style={{ fontFamily: 'monospace', minHeight: 140 }} />
          {csvErrors.length > 0 && (
            <AlertBanner tone="red">
              {csvErrors.map((e, i) => <div key={i}>Row {e.row}: {e.message}</div>)}
            </AlertBanner>
          )}
          {csvPreview.length > 0 && (
            <AlertBanner tone="green">{csvPreview.length} valid row(s) passed arithmetic checks.</AlertBanner>
          )}
        </div>
      </Modal>

      {/* Return Modal */}
      <Modal
        open={returnOpen}
        title="Return payroll run"
        width={440}
        onClose={() => setReturnOpen(false)}
        footer={
          <div className="row-8" style={{ justifyContent: 'flex-end' }}>
            <Button variant="outline" onClick={() => setReturnOpen(false)}>Cancel</Button>
            <Button variant="primary" disabled={returnReason.trim().length < 3} onClick={() => void handleReturn()}>Return to draft</Button>
          </div>
        }
      >
        <div className="field">
          <label className="field-label" htmlFor="pr-ret">Reason</label>
          <textarea id="pr-ret" className="textarea" value={returnReason} onChange={(e) => setReturnReason(e.target.value)} placeholder="Explain what needs correction…" />
        </div>
      </Modal>

      {/* Cancel Modal */}
      <Modal
        open={cancelOpen}
        title="Cancel payroll run"
        width={440}
        onClose={() => setCancelOpen(false)}
        footer={
          <div className="row-8" style={{ justifyContent: 'flex-end' }}>
            <Button variant="outline" onClick={() => setCancelOpen(false)}>Keep run</Button>
            <Button variant="danger" disabled={cancelReason.trim().length < 3} onClick={() => void handleCancel()}>Cancel run</Button>
          </div>
        }
      >
        <div className="field">
          <label className="field-label" htmlFor="pr-can">Reason</label>
          <textarea id="pr-can" className="textarea" value={cancelReason} onChange={(e) => setCancelReason(e.target.value)} placeholder="Why is this run cancelled?" />
        </div>
      </Modal>
    </div>
  );
}

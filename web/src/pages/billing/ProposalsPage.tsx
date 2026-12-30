import {
  BILLING_FREQUENCY_LABELS,
  PROPOSAL_STATUS_LABELS,
  PROPOSAL_STATUS_TONES,
  formatDate,
  formatMoneyCents,
  isBillingRole,
  todayInFirmTz,
  type ProposalSummaryDTO,
  type ServiceCatalogDTO,
} from '@muse/shared';
import { Plus } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Modal, useToast } from '@/components/ui/Overlays';
import { AlertBanner, Button, EmptyState, StatusBadge, TableSkeleton } from '@/components/ui/Primitives';
import { ApiClientError, apiFetch } from '@/lib/api';
import { useAuth } from '@/lib/auth';

interface SimpleClient { id: string; displayName: string; }

export function ProposalsPage() {
  const { session } = useAuth();
  const navigate = useNavigate();
  const toast = useToast();
  const toastRef = useRef(toast);
  toastRef.current = toast;

  const canSeeAmounts = session ? isBillingRole(session.user.role) : false;

  const [items, setItems] = useState<ProposalSummaryDTO[] | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [clients, setClients] = useState<SimpleClient[]>([]);
  const [services, setServices] = useState<ServiceCatalogDTO[]>([]);

  // 5-step builder modal state
  const [step, setStep] = useState(1);
  const [clientId, setClientId] = useState('');
  const [title, setTitle] = useState('');
  const [startDate, setStartDate] = useState(todayInFirmTz());
  const [signerName, setSignerName] = useState('');
  const [signerEmail, setSignerEmail] = useState('');
  const [introMessage, setIntroMessage] = useState('Thank you for partnering with MUSE MBT Accounting LLP.');
  const [packageName, setPackageName] = useState('Standard Package');
  const [selectedServiceIds, setSelectedServiceIds] = useState<string[]>([]);
  const [discountPct, setDiscountPct] = useState('0');
  const [extraDiscountPct, setExtraDiscountPct] = useState('0');
  const [terms, setTerms] = useState('Engagement letter terms (simulated): Services begin upon activation.');
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await apiFetch<{ items: ProposalSummaryDTO[] }>('/api/proposals');
      setItems(res.items);
    } catch {
      setItems([]);
      toastRef.current.showError("Proposals couldn't load. Try again.");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const openBuilder = async () => {
    setCreateOpen(true);
    setStep(1);
    try {
      const [cRes, sRes] = await Promise.all([
        apiFetch<{ items: SimpleClient[] }>('/api/clients?pageSize=100'),
        apiFetch<{ items: ServiceCatalogDTO[] }>('/api/services'),
      ]);
      setClients(cRes.items);
      setServices(sRes.items.filter((s) => s.active && s.priceCents !== null));
      if (!clientId && cRes.items[0]) setClientId(cRes.items[0].id);
      if (selectedServiceIds.length === 0 && sRes.items[0]) setSelectedServiceIds([sRes.items[0].id]);
    } catch {
      toastRef.current.showError('Could not load clients or services.');
    }
  };

  const selectedSvcs = services.filter((s) => selectedServiceIds.includes(s.id));
  const subtotalCents = selectedSvcs.reduce((sum, s) => sum + (s.priceCents ?? 0), 0);
  const totalDiscBp = Math.min(10000, Math.round((Number(discountPct) + Number(extraDiscountPct)) * 100));
  const discountCents = Math.round((subtotalCents * totalDiscBp) / 10000);
  const totalCents = Math.max(0, subtotalCents - discountCents);

  const handleCreate = async () => {
    setSaving(true);
    try {
      const created = await apiFetch<{ id: string }>('/api/proposals', {
        method: 'POST',
        body: JSON.stringify({
          clientId,
          title: title.trim() || 'Accounting Services Engagement',
          startDate,
          signerName: signerName.trim() || null,
          signerEmail: signerEmail.trim() || null,
          introMessage: introMessage.trim() || null,
          allowedPaymentMethods: ['check', 'wire'],
          engagementTerms: terms.trim(),
          discountPercentBp: Math.round(Number(discountPct || 0) * 100),
          extraDiscountBp: Math.round(Number(extraDiscountPct || 0) * 100),
          packages: [
            {
              name: packageName.trim() || 'Standard Package',
              recommended: true,
              selected: true,
              services: selectedSvcs.map((s) => ({
                serviceId: s.id,
                billingFrequency: s.billingFrequency,
                priceCents: s.priceCents ?? 0,
              })),
            },
          ],
          addons: [],
        }),
      });
      setCreateOpen(false);
      toastRef.current.showSuccess('Proposal draft created.');
      navigate(`/billing/proposals/${created.id}`);
    } catch (err) {
      toastRef.current.showError(err instanceof ApiClientError ? err.message : 'Could not create proposal.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="stack-24">
      <div className="row-between">
        <div>
          <h2 className="t-page">Proposals</h2>
          <p className="t-body t-muted">
            {canSeeAmounts
              ? 'Build service proposals, manage discounts, and send simulated 72-hour signing invitations.'
              : 'View client proposals and services (amounts are hidden for Team Leads).'}
          </p>
        </div>
        {canSeeAmounts && (
          <Button variant="primary" onClick={() => void openBuilder()}>
            <Plus size={16} strokeWidth={1.75} aria-hidden="true" />
            New proposal
          </Button>
        )}
      </div>

      {!canSeeAmounts && (
        <AlertBanner tone="blue">
          Rule 2.15: Team Leads see proposal clients, services, and status without prices or amounts.
        </AlertBanner>
      )}

      {!items ? (
        <TableSkeleton rows={4} columns={canSeeAmounts ? 6 : 5} />
      ) : items.length === 0 ? (
        <EmptyState title="No proposals yet." description="Create a proposal for an existing client to send a signing link." />
      ) : (
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>Title</th>
                <th>Client</th>
                <th>Services</th>
                <th>Start date</th>
                <th>Status</th>
                {canSeeAmounts && <th style={{ textAlign: 'right' }}>Total</th>}
              </tr>
            </thead>
            <tbody>
              {items.map((p) => (
                <tr key={p.id} style={{ cursor: 'pointer' }} onClick={() => navigate(`/billing/proposals/${p.id}`)}>
                  <td className="t-label">{p.title}</td>
                  <td>
                    <Link to={`/clients/${p.clientId}`} onClick={(e) => e.stopPropagation()}>
                      {p.clientName}
                    </Link>
                  </td>
                  <td className="t-help">{p.serviceNames.join(', ') || '—'}</td>
                  <td className="tabular">{formatDate(p.startDate)}</td>
                  <td>
                    <StatusBadge tone={PROPOSAL_STATUS_TONES[p.status]} label={PROPOSAL_STATUS_LABELS[p.status]} />
                  </td>
                  {canSeeAmounts && (
                    <td style={{ textAlign: 'right' }} className="tabular">
                      <strong>{formatMoneyCents(p.totalCents ?? 0)}</strong>
                      {(p.discountPercentBp ?? 0) > 0 && (
                        <div className="t-help">-{((p.discountPercentBp ?? 0) / 100).toFixed(1)}% disc</div>
                      )}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* 5-step Proposal Builder Modal */}
      <Modal
        open={createOpen}
        title={`New proposal — Step ${step} of 5`}
        width={560}
        onClose={() => setCreateOpen(false)}
        footer={
          <div className="row-between" style={{ width: '100%' }}>
            <Button variant="outline" disabled={step === 1} onClick={() => setStep((s) => Math.max(1, s - 1))}>Back</Button>
            {step < 5 ? (
              <Button variant="primary" onClick={() => setStep((s) => Math.min(5, s + 1))}>Next</Button>
            ) : (
              <Button variant="primary" disabled={saving || selectedSvcs.length === 0} onClick={() => void handleCreate()}>
                Save proposal draft
              </Button>
            )}
          </div>
        }
      >
        <div className="stack-16">
          {step === 1 && (
            <>
              <div className="field">
                <label className="field-label" htmlFor="pb-client">Client</label>
                <select id="pb-client" className="select" value={clientId} onChange={(e) => setClientId(e.target.value)}>
                  {clients.map((c) => <option key={c.id} value={c.id}>{c.displayName}</option>)}
                </select>
              </div>
              <div className="field">
                <label className="field-label" htmlFor="pb-title">Proposal title</label>
                <input id="pb-title" className="input" placeholder="2026 Accounting & Tax Engagement" value={title} onChange={(e) => setTitle(e.target.value)} />
              </div>
              <div className="row-12">
                <div className="field" style={{ flex: 1 }}>
                  <label className="field-label" htmlFor="pb-start">Start date</label>
                  <input id="pb-start" type="date" className="input" value={startDate} onChange={(e) => setStartDate(e.target.value)} />
                </div>
                <div className="field" style={{ flex: 1 }}>
                  <label className="field-label" htmlFor="pb-signer">Registered signer</label>
                  <input id="pb-signer" className="input" value={signerName} onChange={(e) => setSignerName(e.target.value)} />
                </div>
              </div>
              <div className="field">
                <label className="field-label" htmlFor="pb-email">Signer email</label>
                <input id="pb-email" type="email" className="input" value={signerEmail} onChange={(e) => setSignerEmail(e.target.value)} />
              </div>
            </>
          )}

          {step === 2 && (
            <>
              <div className="field">
                <label className="field-label" htmlFor="pb-pkg">Package name</label>
                <input id="pb-pkg" className="input" value={packageName} onChange={(e) => setPackageName(e.target.value)} />
              </div>
              <div className="field">
                <span className="field-label">Services included (agreed before sending)</span>
                <div className="stack-4" style={{ maxHeight: 220, overflowY: 'auto', border: '1px solid var(--divider)', borderRadius: 6, padding: 8 }}>
                  {services.map((s) => (
                    <label key={s.id} className="row-between" style={{ padding: '4px 6px', cursor: 'pointer' }}>
                      <span className="row-8">
                        <input
                          type="checkbox"
                          checked={selectedServiceIds.includes(s.id)}
                          onChange={(e) =>
                            setSelectedServiceIds((prev) =>
                              e.target.checked ? [...prev, s.id] : prev.filter((x) => x !== s.id)
                            )
                          }
                        />
                        <span>{s.name} ({BILLING_FREQUENCY_LABELS[s.billingFrequency]})</span>
                      </span>
                      <span className="tabular">{formatMoneyCents(s.priceCents ?? 0)}</span>
                    </label>
                  ))}
                </div>
              </div>
              <div className="row-12">
                <div className="field" style={{ flex: 1 }}>
                  <label className="field-label" htmlFor="pb-disc">Discount (%)</label>
                  <input id="pb-disc" type="number" step="0.1" min="0" max="100" className="input" value={discountPct} onChange={(e) => setDiscountPct(e.target.value)} />
                </div>
                <div className="field" style={{ flex: 1 }}>
                  <label className="field-label" htmlFor="pb-edisc">Stacked extra discount (%)</label>
                  <input id="pb-edisc" type="number" step="0.1" min="0" max="100" className="input" value={extraDiscountPct} onChange={(e) => setExtraDiscountPct(e.target.value)} />
                </div>
              </div>
              {totalDiscBp > 1000 && (
                <AlertBanner tone="amber">Total discount exceeds 10% — sending will require a second approver.</AlertBanner>
              )}
            </>
          )}

          {step === 3 && (
            <div className="stack-12">
              <AlertBanner tone="blue">Allowed payment options: Check, Wire transfer. Online payments remain OFF.</AlertBanner>
              <div className="field">
                <label className="field-label" htmlFor="pb-intro">Introduction message</label>
                <textarea id="pb-intro" className="textarea" value={introMessage} onChange={(e) => setIntroMessage(e.target.value)} />
              </div>
            </div>
          )}

          {step === 4 && (
            <div className="field">
              <label className="field-label" htmlFor="pb-terms">Engagement letter terms</label>
              <textarea id="pb-terms" className="textarea" style={{ minHeight: 160 }} value={terms} onChange={(e) => setTerms(e.target.value)} />
            </div>
          )}

          {step === 5 && (
            <div className="card stack-8">
              <div className="row-between"><span className="t-muted">Services</span><strong>{selectedSvcs.length} selected</strong></div>
              <div className="row-between"><span className="t-muted">Subtotal</span><strong className="tabular">{formatMoneyCents(subtotalCents)}</strong></div>
              <div className="row-between"><span className="t-muted">Discount ({(totalDiscBp / 100).toFixed(2)}%)</span><span className="tabular">-{formatMoneyCents(discountCents)}</span></div>
              <div className="row-between"><span className="t-muted">Total</span><strong className="tabular">{formatMoneyCents(totalCents)}</strong></div>
            </div>
          )}
        </div>
      </Modal>
    </div>
  );
}

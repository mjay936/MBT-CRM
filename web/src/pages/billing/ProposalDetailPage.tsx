import {
  BILLING_FREQUENCY_LABELS,
  PROPOSAL_STATUS_LABELS,
  PROPOSAL_STATUS_TONES,
  formatDate,
  formatDateTime,
  formatMoneyCents,
  isBillingRole,
  type ProposalDetailDTO,
} from '@muse/shared';
import { ArrowLeft, Copy, ExternalLink, Send, XCircle } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useToast } from '@/components/ui/Overlays';
import { AlertBanner, Button, StatusBadge, TableSkeleton } from '@/components/ui/Primitives';
import { ApiClientError, apiFetch } from '@/lib/api';
import { useAuth } from '@/lib/auth';

export function ProposalDetailPage() {
  const { id } = useParams<{ id: string }>();
  const { session } = useAuth();
  const toast = useToast();
  const toastRef = useRef(toast);
  toastRef.current = toast;

  const canSeeAmounts = session ? isBillingRole(session.user.role) : false;

  const [detail, setDetail] = useState<ProposalDetailDTO | null>(null);
  const [notFound, setNotFound] = useState(false);

  const load = useCallback(async () => {
    if (!id) return;
    try {
      const d = await apiFetch<ProposalDetailDTO>(`/api/proposals/${id}`);
      setDetail(d);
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
        <Link to="/billing/proposals"><Button variant="primary">Go to Proposals</Button></Link>
      </div>
    );
  }
  if (!detail) return <TableSkeleton rows={4} columns={4} />;

  const handleSend = async () => {
    try {
      const res = await apiFetch<{ status: string; signingPath: string | null }>(`/api/proposals/${detail.id}/send`, { method: 'POST' });
      if (res.status === 'waiting_approval') {
        toastRef.current.showSuccess('Sent to Approvals because discount exceeds 10%.');
      } else {
        toastRef.current.showSuccess('Simulated 72-hour signing link created.');
      }
      void load();
    } catch (err) {
      toastRef.current.showError(err instanceof ApiClientError ? err.message : 'Could not send proposal.');
    }
  };

  const handleWithdraw = async () => {
    try {
      await apiFetch(`/api/proposals/${detail.id}/withdraw`, { method: 'POST' });
      toastRef.current.showSuccess('Proposal withdrawn and signing link cancelled.');
      void load();
    } catch {
      toastRef.current.showError('Could not withdraw proposal.');
    }
  };

  return (
    <div className="stack-24">
      <div className="row-between" style={{ flexWrap: 'wrap', gap: 12 }}>
        <div className="stack-4">
          <Link to="/billing/proposals" className="row-4 t-help">
            <ArrowLeft size={14} aria-hidden="true" />
            Back to Proposals
          </Link>
          <div className="row-12">
            <h2 className="t-page">{detail.title}</h2>
            <StatusBadge tone={PROPOSAL_STATUS_TONES[detail.status]} label={PROPOSAL_STATUS_LABELS[detail.status]} />
          </div>
          <p className="t-help">
            Client: <Link to={`/clients/${detail.clientId}`}>{detail.clientName}</Link> · Start {formatDate(detail.startDate)}
            {detail.signedAt && ` · Signed ${formatDateTime(detail.signedAt)}`}
          </p>
        </div>

        {canSeeAmounts && (
          <div className="row-8">
            {['draft', 'ready_to_send'].includes(detail.status) && (
              <Button variant="primary" onClick={() => void handleSend()}>
                <Send size={16} strokeWidth={1.75} aria-hidden="true" />
                Send invitation (simulated)
              </Button>
            )}
            {['sent', 'waiting_approval', 'ready_to_send', 'draft'].includes(detail.status) && (
              <Button variant="outline" onClick={() => void handleWithdraw()}>
                <XCircle size={16} strokeWidth={1.75} aria-hidden="true" />
                Withdraw
              </Button>
            )}
          </div>
        )}
      </div>

      {detail.status === 'signed_waiting_activation' && (
        <AlertBanner tone="amber">
          <strong>Signed – waiting for activation.</strong> Complete missing client activation requirements before work or billing begins.
        </AlertBanner>
      )}

      {canSeeAmounts && detail.status === 'sent' && detail.signingTokenPreview && (
        <AlertBanner tone="blue">
          <div className="row-between" style={{ width: '100%', flexWrap: 'wrap', gap: 8 }}>
            <span>
              <strong>Simulated 72h single-use signing link</strong> (expires {formatDateTime(detail.expiresAt)}):{' '}
              <code>/sign/{detail.signingTokenPreview}</code>
            </span>
            <div className="row-8">
              <Button
                variant="outline"
                onClick={() => {
                  void navigator.clipboard?.writeText(`${window.location.origin}/sign/${detail.signingTokenPreview}`);
                  toastRef.current.showSuccess('Signing link copied.');
                }}
              >
                <Copy size={14} aria-hidden="true" />
                Copy link
              </Button>
              <Link to={`/sign/${detail.signingTokenPreview}`} target="_blank" className="btn btn-outline">
                <ExternalLink size={14} aria-hidden="true" />
                Open signing page
              </Link>
            </div>
          </div>
        </AlertBanner>
      )}

      <div className="card stack-16">
        <h3 className="t-card">Included services</h3>
        {detail.packages.map((pkg) => (
          <div key={pkg.id} className="stack-8">
            <div className="row-8">
              <strong>{pkg.name}</strong>
              {pkg.selected && <StatusBadge tone="green" label="Selected" />}
            </div>
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Service</th>
                    <th>Frequency</th>
                    {canSeeAmounts && <th style={{ textAlign: 'right' }}>Price</th>}
                  </tr>
                </thead>
                <tbody>
                  {pkg.services.map((s) => (
                    <tr key={s.serviceId}>
                      <td>{s.serviceName}</td>
                      <td>{BILLING_FREQUENCY_LABELS[s.billingFrequency]}</td>
                      {canSeeAmounts && <td style={{ textAlign: 'right' }} className="tabular">{formatMoneyCents(s.priceCents ?? 0)}</td>}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        ))}

        {canSeeAmounts && (
          <div className="stack-4" style={{ maxWidth: 320, marginLeft: 'auto' }}>
            <div className="row-between"><span className="t-muted">Subtotal</span><span className="tabular">{formatMoneyCents(detail.subtotalCents ?? 0)}</span></div>
            <div className="row-between"><span className="t-muted">Discount ({((detail.discountPercentBp ?? 0) / 100).toFixed(2)}%)</span><span className="tabular">-{formatMoneyCents(detail.discountCents ?? 0)}</span></div>
            <div className="row-between"><span className="t-muted">Sales tax</span><span className="tabular">{formatMoneyCents(detail.taxCents ?? 0)}</span></div>
            <div className="row-between"><strong>Total</strong><strong className="tabular">{formatMoneyCents(detail.totalCents ?? 0)}</strong></div>
          </div>
        )}
      </div>

      <div className="card stack-8">
        <h3 className="t-card">Engagement terms</h3>
        <p className="t-body" style={{ whiteSpace: 'pre-wrap' }}>{detail.engagementTerms}</p>
      </div>
    </div>
  );
}

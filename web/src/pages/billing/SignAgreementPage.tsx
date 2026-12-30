import { formatDate, formatDateTime, formatMoneyCents } from '@muse/shared';
import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { AlertBanner, Button } from '@/components/ui/Primitives';

interface SigningPayload {
  firmName: string;
  clientName: string;
  title: string;
  startDate: string;
  expiresAt: string | null;
  engagementTerms: string;
  subtotalCents: number;
  discountCents: number;
  taxCents: number;
  totalCents: number;
  services: Array<{ name: string; billingFrequency: string; priceCents: number }>;
  notice: string;
}

export function SignAgreementPage() {
  const { token } = useParams<{ token: string }>();
  const [data, setData] = useState<SigningPayload | null>(null);
  const [inactiveMsg, setInactiveMsg] = useState<string | null>(null);
  const [agreed, setAgreed] = useState(false);
  const [signerName, setSignerName] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [signedResult, setSignedResult] = useState<{ status: string } | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!token) return;
    fetch(`/api/sign/${encodeURIComponent(token)}`)
      .then(async (r) => {
        const j = await r.json();
        if (!r.ok) {
          setInactiveMsg(j.message ?? 'This link is no longer active. Please contact your accountant.');
        } else {
          setData(j);
        }
      })
      .catch(() => setInactiveMsg('This link is no longer active. Please contact your accountant.'));
  }, [token]);

  const handleSign = async () => {
    if (!token) return;
    setSubmitting(true);
    setErrorMsg(null);
    try {
      const r = await fetch(`/api/sign/${encodeURIComponent(token)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ agreed: true, signerName: signerName.trim() }),
      });
      const j = await r.json();
      if (!r.ok) {
        setErrorMsg(j.message ?? 'Could not complete signing.');
      } else {
        setSignedResult(j);
      }
    } catch {
      setErrorMsg('Could not complete signing. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div style={{ minHeight: '100vh', background: 'var(--bg)', padding: '32px 16px' }}>
      <div className="card stack-24" style={{ maxWidth: 680, margin: '0 auto' }}>
        {inactiveMsg ? (
          <div className="stack-12">
            <h1 className="t-page">Agreement link</h1>
            <p className="t-body">{inactiveMsg}</p>
          </div>
        ) : !data ? (
          <p className="t-body t-muted">Loading agreement…</p>
        ) : signedResult ? (
          <div className="stack-16">
            <AlertBanner tone="green">
              <strong>Simulated signing. Not legally binding.</strong> Thank you, {signerName}. Your agreement has been recorded.
            </AlertBanner>
            <p className="t-body">
              {signedResult.status === 'signed_waiting_activation'
                ? 'Your accountant will complete final account activation before work begins.'
                : 'Your accounting team has been notified and your services are now active.'}
            </p>
          </div>
        ) : (
          <>
            <AlertBanner tone="amber">
              <strong>{data.notice}</strong> Single-use invitation; no app menu, upload, or payment is included on this page.
            </AlertBanner>

            <div className="stack-4">
              <div className="t-label t-muted">{data.firmName}</div>
              <h1 className="t-page">{data.title}</h1>
              <p className="t-help">
                Client: <strong>{data.clientName}</strong> · Start date {formatDate(data.startDate)}
                {data.expiresAt && ` · Expires ${formatDateTime(data.expiresAt)}`}
              </p>
            </div>

            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Service</th>
                    <th>Schedule</th>
                    <th style={{ textAlign: 'right' }}>Price</th>
                  </tr>
                </thead>
                <tbody>
                  {data.services.map((s, i) => (
                    <tr key={i}>
                      <td>{s.name}</td>
                      <td>{s.billingFrequency}</td>
                      <td style={{ textAlign: 'right' }} className="tabular">{formatMoneyCents(s.priceCents)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="stack-4" style={{ maxWidth: 280, marginLeft: 'auto' }}>
              <div className="row-between"><span className="t-muted">Subtotal</span><span className="tabular">{formatMoneyCents(data.subtotalCents)}</span></div>
              {data.discountCents > 0 && (
                <div className="row-between"><span className="t-muted">Discount</span><span className="tabular">-{formatMoneyCents(data.discountCents)}</span></div>
              )}
              <div className="row-between"><strong>Total</strong><strong className="tabular">{formatMoneyCents(data.totalCents)}</strong></div>
            </div>

            <div className="card" style={{ maxHeight: 200, overflowY: 'auto' }}>
              <p className="t-body" style={{ whiteSpace: 'pre-wrap' }}>{data.engagementTerms}</p>
            </div>

            {errorMsg && <AlertBanner tone="red">{errorMsg}</AlertBanner>}

            <div className="stack-16">
              <label className="row-8 t-label" style={{ cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={agreed}
                  onChange={(e) => setAgreed(e.target.checked)}
                  style={{ width: 18, height: 18, accentColor: 'var(--brand)' }}
                />
                I have read and agree
              </label>

              <div className="field">
                <label className="field-label" htmlFor="sign-name">Type your full name</label>
                <input id="sign-name" className="input" placeholder="Full legal name" value={signerName} onChange={(e) => setSignerName(e.target.value)} />
              </div>

              <Button variant="primary" disabled={submitting || !agreed || signerName.trim().length < 2} onClick={() => void handleSign()}>
                Sign agreement
              </Button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

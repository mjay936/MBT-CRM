import { formatDateTime, type ApprovalItem } from '@muse/shared';
import { useCallback, useEffect, useState } from 'react';
import { Modal, useToast } from '@/components/ui/Overlays';
import { Button, EmptyState, Field, StatusBadge, TableSkeleton } from '@/components/ui/Primitives';
import { ApiClientError, apiFetch } from '@/lib/api';
import { useAuth } from '@/lib/auth';

export function ApprovalsPage() {
  const { session } = useAuth();
  const toast = useToast();
  const [items, setItems] = useState<ApprovalItem[] | null>(null);
  const [rejectTarget, setRejectTarget] = useState<ApprovalItem | null>(null);
  const [rejectReason, setRejectReason] = useState('');

  const load = useCallback(async () => {
    try {
      const res = await apiFetch<{ items: ApprovalItem[] }>('/api/approvals');
      setItems(res.items);
    } catch (err) {
      toast.showError(err instanceof ApiClientError ? err.message : "Approvals couldn't load.");
    }
  }, [toast]);

  useEffect(() => {
    void load();
  }, [load]);

  const decide = async (id: string, decision: 'approve' | 'reject', reason?: string) => {
    try {
      await apiFetch(`/api/approvals/${id}/decide`, {
        method: 'POST',
        body: JSON.stringify({ decision, reason }),
      });
      setRejectTarget(null);
      setRejectReason('');
      toast.showSuccess(decision === 'approve' ? 'Approved and applied.' : 'Rejected and requester notified.');
      void load();
    } catch (err) {
      toast.showError(err instanceof ApiClientError ? err.message : 'Decision failed.');
    }
  };

  return (
    <div className="stack-24">
      <div>
        <h2 className="t-page">Approvals</h2>
        <p className="t-body t-muted">
          One decision queue. Requesters can never approve their own items (Rule 2.16 & 6.10).
        </p>
      </div>

      {!items ? (
        <TableSkeleton rows={4} columns={5} />
      ) : items.length === 0 ? (
        <EmptyState title="Nothing needs your decision." description="Transfer requests, template suggestions, and future billing requests appear here." />
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th className="sticky-col">Type</th>
                <th>Client</th>
                <th>Requester</th>
                <th style={{ minWidth: 240 }}>Reason</th>
                <th>Requested (ET)</th>
                <th>Status</th>
                <th>Action</th>
              </tr>
            </thead>
            <tbody>
              {items.map((ap) => {
                const isSelf = ap.requestedBy === session?.user.id;
                return (
                  <tr key={ap.id}>
                    <td className="sticky-col t-label" style={{ textTransform: 'capitalize' }}>
                      {ap.kind.replace('_', ' ')}
                    </td>
                    <td className="t-muted">{ap.clientName ?? 'Firm'}</td>
                    <td>{ap.requestedByName}</td>
                    <td>{ap.reason}</td>
                    <td className="t-help tabular" style={{ whiteSpace: 'nowrap' }}>{formatDateTime(ap.createdAt)}</td>
                    <td>
                      <StatusBadge
                        tone={ap.status === 'approved' ? 'green' : ap.status === 'rejected' ? 'red' : 'amber'}
                        label={ap.status}
                      />
                    </td>
                    <td>
                      {ap.status !== 'pending' ? (
                        <span className="t-help">{ap.decidedByName ? `By ${ap.decidedByName}` : '—'}</span>
                      ) : isSelf ? (
                        <span className="t-help">Someone else must approve this</span>
                      ) : (
                        <div className="row-8" style={{ flexWrap: 'nowrap' }}>
                          <Button variant="primary" onClick={() => void decide(ap.id, 'approve')}>Approve</Button>
                          <Button variant="outline" onClick={() => { setRejectTarget(ap); setRejectReason(''); }}>Reject</Button>
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <Modal
        open={Boolean(rejectTarget)}
        title="Reject request"
        width={440}
        onClose={() => setRejectTarget(null)}
        footer={
          <>
            <Button variant="outline" onClick={() => setRejectTarget(null)}>Cancel</Button>
            <Button variant="danger" onClick={() => rejectTarget && void decide(rejectTarget.id, 'reject', rejectReason)}>
              Reject request
            </Button>
          </>
        }
      >
        <Field label="Reason (required)" htmlFor="rej-reason">
          <textarea
            id="rej-reason"
            className="textarea"
            value={rejectReason}
            onChange={(e) => setRejectReason(e.target.value)}
            placeholder="Explain why this request was rejected…"
          />
        </Field>
      </Modal>
    </div>
  );
}

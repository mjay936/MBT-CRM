import { formatDate, type ProjectListItem } from '@muse/shared';
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { EmptyState, StatusBadge, TableSkeleton } from '@/components/ui/Primitives';
import { apiFetch } from '@/lib/api';

export function ReviewPage() {
  const navigate = useNavigate();
  const [items, setItems] = useState<ProjectListItem[] | null>(null);

  useEffect(() => {
    void apiFetch<{ items: ProjectListItem[] }>('/api/review')
      .then((res) => setItems(res.items))
      .catch(() => setItems([]));
  }, []);

  return (
    <div className="stack-24">
      <div>
        <h2 className="t-page">Review</h2>
        <p className="t-body t-muted">Work waiting for your review, oldest due date first (Section 7.11).</p>
      </div>

      {!items ? (
        <TableSkeleton rows={4} columns={5} />
      ) : items.length === 0 ? (
        <EmptyState title="Nothing is waiting for your review." description="When preparers send projects for review, they appear here." />
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th className="sticky-col">Project</th>
                <th>Client</th>
                <th>Preparer</th>
                <th>Open Must fix</th>
                <th className="num">Client due</th>
              </tr>
            </thead>
            <tbody>
              {items.map((p) => (
                <tr key={p.id} className="clickable" onClick={() => navigate(`/projects/${p.id}`)}>
                  <td className="sticky-col t-label">{p.name}</td>
                  <td className="t-muted">{p.clientName ?? 'Internal'}</td>
                  <td>{p.assigneeName}</td>
                  <td>
                    {p.openMustFixCount > 0 ? (
                      <StatusBadge tone="red" label={`${p.openMustFixCount} open`} />
                    ) : (
                      <StatusBadge tone="green" label="Ready to approve" />
                    )}
                  </td>
                  <td className="num tabular">{formatDate(p.clientDueOn)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

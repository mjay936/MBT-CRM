import { formatDateTime, type DeletedItemDTO } from '@muse/shared';
import { RotateCcw } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useToast } from '@/components/ui/Overlays';
import { AlertBanner, Button, EmptyState, StatusBadge, TableSkeleton } from '@/components/ui/Primitives';
import { apiFetch } from '@/lib/api';

export function DeletedItemsPage() {
  const toast = useToast();
  const toastRef = useRef(toast);
  toastRef.current = toast;

  const [items, setItems] = useState<DeletedItemDTO[] | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await apiFetch<{ items: DeletedItemDTO[] }>('/api/firm/deleted');
      setItems(res.items);
    } catch {
      setItems([]);
      toastRef.current.showError("Deleted Items couldn't load. Try again.");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleRestore = async (item: DeletedItemDTO) => {
    try {
      await apiFetch('/api/firm/deleted/restore', {
        method: 'POST',
        body: JSON.stringify({ recordType: item.recordType, id: item.id }),
      });
      toastRef.current.showSuccess(`Restored "${item.name}".`);
      void load();
    } catch {
      toastRef.current.showError('Could not restore item.');
    }
  };

  return (
    <div className="stack-24">
      <div>
        <h2 className="t-page">Deleted Items</h2>
        <p className="t-body t-muted">Soft-deleted items are kept for 30 days and can be restored here.</p>
      </div>

      <AlertBanner tone="blue">
        Invoices, payments, signed agreements, and audit entries can never be deleted (use void or credit memo).
      </AlertBanner>

      {!items ? (
        <TableSkeleton rows={4} columns={5} />
      ) : items.length === 0 ? (
        <EmptyState title="No deleted items." description="Deleted clients, projects, documents, fields, and tags appear here for 30 days." />
      ) : (
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>Type</th>
                <th>Name</th>
                <th>Deleted by</th>
                <th>Deleted at</th>
                <th>Days left</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {items.map((item) => (
                <tr key={`${item.recordType}:${item.id}`}>
                  <td><StatusBadge tone="gray" label={item.recordType.replace('_', ' ')} /></td>
                  <td>
                    <div className="t-label">{item.name}</div>
                    <div className="t-help">{item.detail}</div>
                  </td>
                  <td className="t-help">{item.deletedByName ?? '—'}</td>
                  <td className="t-help">{formatDateTime(item.deletedAt)}</td>
                  <td className="tabular">{item.expiresInDays}d</td>
                  <td>
                    <Button variant="outline" onClick={() => void handleRestore(item)}>
                      <RotateCcw size={14} aria-hidden="true" />
                      Restore
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

import { formatDate, formatMoneyCents, type ReadyToBillItemDTO } from '@muse/shared';
import { Receipt } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useToast } from '@/components/ui/Overlays';
import { Button, EmptyState, StatusBadge, TableSkeleton } from '@/components/ui/Primitives';
import { ApiClientError, apiFetch } from '@/lib/api';

type ReadyTab = 'ready_to_bill' | 'needs_price' | 'needs_approval' | 'covered';

export function ReadyToBillPage() {
  const navigate = useNavigate();
  const toast = useToast();
  const toastRef = useRef(toast);
  toastRef.current = toast;

  const [tab, setTab] = useState<ReadyTab>('ready_to_bill');
  const [items, setItems] = useState<ReadyToBillItemDTO[] | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [creating, setCreating] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await apiFetch<{ items: ReadyToBillItemDTO[] }>('/api/billing/ready');
      setItems(res.items);
      setSelected(new Set());
    } catch {
      setItems([]);
      toastRef.current.showError("Ready to Bill couldn't load. Try again.");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const readyItems = (items ?? []).filter((i) => i.result === 'ready_to_bill');
  const needsPriceItems = (items ?? []).filter((i) => i.result === 'needs_price');
  const needsApprovalItems = (items ?? []).filter((i) => i.result === 'needs_approval');
  const coveredItems = (items ?? []).filter((i) => i.result === 'covered_by_package' || i.result === 'no_charge');

  const visible =
    tab === 'ready_to_bill'
      ? readyItems
      : tab === 'needs_price'
        ? needsPriceItems
        : tab === 'needs_approval'
          ? needsApprovalItems
          : coveredItems;

  const handleCreateInvoices = async () => {
    if (selected.size === 0) return;
    setCreating(true);
    try {
      const chosen = readyItems
        .filter((i) => selected.has(`${i.sourceType}:${i.sourceId}`))
        .map((i) => ({ sourceType: i.sourceType, sourceId: i.sourceId }));
      const res = await apiFetch<{ invoices: Array<{ id: string; invoiceNumber: string }> }>(
        '/api/billing/ready/create-invoices',
        { method: 'POST', body: JSON.stringify({ items: chosen }) }
      );
      toastRef.current.showSuccess(
        `Created ${res.invoices.length} invoice(s): ${res.invoices.map((i) => i.invoiceNumber).join(', ')}.`
      );
      if (res.invoices.length === 1) {
        navigate(`/billing/invoices/${res.invoices[0].id}`);
      } else {
        void load();
      }
    } catch (err) {
      toastRef.current.showError(err instanceof ApiClientError ? err.message : 'Could not create invoices.');
    } finally {
      setCreating(false);
    }
  };

  return (
    <div className="stack-24">
      <div className="row-between">
        <div>
          <h2 className="t-page">Ready to Bill</h2>
          <p className="t-body t-muted">
            Finished projects and verified+released payroll runs passed through the shared billing check.
          </p>
        </div>
        {tab === 'ready_to_bill' && (
          <Button variant="primary" disabled={creating || selected.size === 0} onClick={() => void handleCreateInvoices()}>
            <Receipt size={16} strokeWidth={1.75} aria-hidden="true" />
            Create invoice ({selected.size})
          </Button>
        )}
      </div>

      <div className="tabs" role="tablist">
        <button type="button" role="tab" aria-selected={tab === 'ready_to_bill'} className={`tab-btn${tab === 'ready_to_bill' ? ' active' : ''}`} onClick={() => setTab('ready_to_bill')}>
          Ready to bill ({readyItems.length})
        </button>
        <button type="button" role="tab" aria-selected={tab === 'needs_price'} className={`tab-btn${tab === 'needs_price' ? ' active' : ''}`} onClick={() => setTab('needs_price')}>
          Needs a price ({needsPriceItems.length})
        </button>
        <button type="button" role="tab" aria-selected={tab === 'needs_approval'} className={`tab-btn${tab === 'needs_approval' ? ' active' : ''}`} onClick={() => setTab('needs_approval')}>
          Needs approval ({needsApprovalItems.length})
        </button>
        <button type="button" role="tab" aria-selected={tab === 'covered'} className={`tab-btn${tab === 'covered' ? ' active' : ''}`} onClick={() => setTab('covered')}>
          Covered or no charge ({coveredItems.length})
        </button>
      </div>

      {!items ? (
        <TableSkeleton rows={5} columns={6} />
      ) : visible.length === 0 ? (
        <EmptyState
          title={tab === 'ready_to_bill' ? 'All finished work is billed or covered.' : 'Nothing in this tab.'}
          description="Completed projects and verified, released payroll runs appear here automatically."
        />
      ) : (
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                {tab === 'ready_to_bill' && <th style={{ width: 36 }} />}
                <th>Client</th>
                <th>Work item</th>
                <th>Service</th>
                <th>Period</th>
                <th>Finished</th>
                <th>Status / Reason</th>
                <th style={{ textAlign: 'right' }}>Price</th>
              </tr>
            </thead>
            <tbody>
              {visible.map((i) => {
                const key = `${i.sourceType}:${i.sourceId}`;
                const checked = selected.has(key);
                return (
                  <tr key={key}>
                    {tab === 'ready_to_bill' && (
                      <td>
                        <input
                          type="checkbox"
                          checked={checked}
                          aria-label={`Select ${i.title}`}
                          onChange={(e) => {
                            setSelected((prev) => {
                              const next = new Set(prev);
                              if (e.target.checked) next.add(key);
                              else next.delete(key);
                              return next;
                            });
                          }}
                          style={{ width: 16, height: 16, accentColor: 'var(--brand)' }}
                        />
                      </td>
                    )}
                    <td><Link to={`/clients/${i.clientId}`}>{i.clientName}</Link></td>
                    <td className="t-label">
                      <Link to={i.sourceType === 'project' ? `/projects/${i.sourceId}` : `/payroll/${i.sourceId}`}>
                        {i.title}
                      </Link>
                    </td>
                    <td>{i.serviceName}</td>
                    <td className="tabular">{i.periodLabel}</td>
                    <td className="tabular t-help">{formatDate(i.finishedAt)}</td>
                    <td>
                      <StatusBadge
                        tone={i.result === 'ready_to_bill' ? 'green' : i.result === 'covered_by_package' || i.result === 'no_charge' ? 'gray' : 'amber'}
                        label={i.reason}
                      />
                    </td>
                    <td style={{ textAlign: 'right' }} className="tabular">
                      {i.priceCents === null ? '—' : <strong>{formatMoneyCents(i.priceCents)}</strong>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

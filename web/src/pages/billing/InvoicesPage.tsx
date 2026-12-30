import {
  INVOICE_STATUSES,
  INVOICE_STATUS_LABELS,
  INVOICE_STATUS_TONES,
  formatDate,
  formatMoneyCents,
  todayInFirmTz,
  type InvoiceSummaryDTO,
  type ServiceCatalogDTO,
} from '@muse/shared';
import { Plus } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Modal, useToast } from '@/components/ui/Overlays';
import { Button, EmptyState, StatusBadge, SummaryMetric, TableSkeleton } from '@/components/ui/Primitives';
import { ApiClientError, apiFetch } from '@/lib/api';

interface SimpleClient { id: string; displayName: string; }

export function InvoicesPage({ clientIdFilter }: { clientIdFilter?: string }) {
  const navigate = useNavigate();
  const toast = useToast();
  const toastRef = useRef(toast);
  toastRef.current = toast;

  const [items, setItems] = useState<InvoiceSummaryDTO[] | null>(null);
  const [statusFilter, setStatusFilter] = useState('');
  const [search, setSearch] = useState('');

  // New invoice modal
  const [newOpen, setNewOpen] = useState(false);
  const [clients, setClients] = useState<SimpleClient[]>([]);
  const [services, setServices] = useState<ServiceCatalogDTO[]>([]);
  const [clientId, setClientId] = useState(clientIdFilter ?? '');
  const [serviceId, setServiceId] = useState('');
  const [description, setDescription] = useState('');
  const [periodLabel, setPeriodLabel] = useState(todayInFirmTz().slice(0, 7));
  const [unitPrice, setUnitPrice] = useState('0.00');
  const [discountPct, setDiscountPct] = useState('0');
  const [taxDollars, setTaxDollars] = useState('0.00');
  const [creating, setCreating] = useState(false);

  const load = useCallback(async () => {
    try {
      const qs = new URLSearchParams();
      if (clientIdFilter) qs.set('clientId', clientIdFilter);
      if (statusFilter) qs.set('status', statusFilter);
      if (search.trim()) qs.set('search', search.trim());
      const res = await apiFetch<{ items: InvoiceSummaryDTO[] }>(`/api/invoices?${qs.toString()}`);
      setItems(res.items);
    } catch {
      setItems([]);
      toastRef.current.showError("Invoices couldn't load. Try again.");
    }
  }, [clientIdFilter, statusFilter, search]);

  useEffect(() => {
    void load();
  }, [load]);

  const openNewModal = async () => {
    setNewOpen(true);
    try {
      const [cRes, sRes] = await Promise.all([
        apiFetch<{ items: SimpleClient[] }>('/api/clients?pageSize=100'),
        apiFetch<{ items: ServiceCatalogDTO[] }>('/api/services'),
      ]);
      setClients(cRes.items);
      const priced = sRes.items.filter((s) => s.active);
      setServices(priced);
      if (!clientId && cRes.items[0]) setClientId(cRes.items[0].id);
      if (!serviceId && priced[0]) {
        setServiceId(priced[0].id);
        setDescription(`${priced[0].name} – ${periodLabel}`);
        setUnitPrice(priced[0].priceCents !== null ? (priced[0].priceCents / 100).toFixed(2) : '0.00');
      }
    } catch {
      toastRef.current.showError('Could not load clients or services.');
    }
  };

  const handleCreate = async () => {
    setCreating(true);
    try {
      const svc = services.find((s) => s.id === serviceId);
      const created = await apiFetch<{ id: string }>('/api/invoices', {
        method: 'POST',
        body: JSON.stringify({
          clientId,
          discountPercentBp: Math.round(Number(discountPct || 0) * 100),
          taxCents: Math.round(Number(taxDollars || 0) * 100),
          lines: [
            {
              serviceId: svc?.id ?? null,
              serviceName: svc?.name ?? 'Accounting Services',
              description: description.trim() || svc?.name || 'Accounting Services',
              periodLabel: periodLabel.trim() || null,
              quantity: 1,
              unitPriceCents: Math.round(Number(unitPrice || 0) * 100),
            },
          ],
        }),
      });
      setNewOpen(false);
      toastRef.current.showSuccess('Invoice created.');
      navigate(`/billing/invoices/${created.id}`);
    } catch (err) {
      toastRef.current.showError(err instanceof ApiClientError ? err.message : 'Could not create invoice.');
    } finally {
      setCreating(false);
    }
  };

  const list = items ?? [];
  const totalBilled = list.filter((i) => i.status !== 'void').reduce((s, i) => s + i.totalCents, 0);
  const totalOpen = list.filter((i) => !['void', 'paid'].includes(i.status)).reduce((s, i) => s + i.balanceCents, 0);
  const totalOverdue = list.filter((i) => i.status === 'overdue').reduce((s, i) => s + i.balanceCents, 0);

  return (
    <div className="stack-24">
      {!clientIdFilter ? (
        <div className="row-between">
          <div>
            <h2 className="t-page">Invoices</h2>
            <p className="t-body t-muted">Service-based invoices, balances, and approvals (sales tax tracked separately from revenue).</p>
          </div>
          <Button variant="primary" onClick={() => void openNewModal()}>
            <Plus size={16} strokeWidth={1.75} aria-hidden="true" />
            New invoice
          </Button>
        </div>
      ) : (
        <div className="row-between">
          <h3 className="t-card">Client billing &amp; invoices</h3>
          <Button variant="primary" onClick={() => void openNewModal()}>
            <Plus size={16} strokeWidth={1.75} aria-hidden="true" />
            New invoice
          </Button>
        </div>
      )}

      <div className="summary-grid">
        <SummaryMetric label="Total billed" value={formatMoneyCents(totalBilled)} />
        <SummaryMetric label="Open balance" value={formatMoneyCents(totalOpen)} />
        <SummaryMetric label="Overdue" value={formatMoneyCents(totalOverdue)} />
      </div>

      <div className="row-8" style={{ flexWrap: 'wrap' }}>
        {!clientIdFilter && (
          <input
            className="input"
            style={{ flex: '1 1 220px', maxWidth: 320 }}
            placeholder="Search invoice # or client…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        )}
        <select className="select" style={{ width: 180 }} value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
          <option value="">All statuses</option>
          {INVOICE_STATUSES.map((s) => (
            <option key={s} value={s}>{INVOICE_STATUS_LABELS[s]}</option>
          ))}
        </select>
      </div>

      {!items ? (
        <TableSkeleton rows={5} columns={7} />
      ) : items.length === 0 ? (
        <EmptyState title="No invoices yet." description="Create an invoice manually or from Ready to Bill." />
      ) : (
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>Number</th>
                {!clientIdFilter && <th>Client</th>}
                <th>Issue date</th>
                <th>Due date</th>
                <th style={{ textAlign: 'right' }}>Total</th>
                <th style={{ textAlign: 'right' }}>Paid</th>
                <th style={{ textAlign: 'right' }}>Balance</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {items.map((inv) => (
                <tr key={inv.id} style={{ cursor: 'pointer' }} onClick={() => navigate(`/billing/invoices/${inv.id}`)}>
                  <td className="t-label">{inv.invoiceNumber}</td>
                  {!clientIdFilter && (
                    <td>
                      <Link to={`/clients/${inv.clientId}`} onClick={(e) => e.stopPropagation()}>
                        {inv.clientName}
                      </Link>
                    </td>
                  )}
                  <td className="tabular">{formatDate(inv.issueDate)}</td>
                  <td className="tabular">{formatDate(inv.dueDate)}</td>
                  <td style={{ textAlign: 'right' }} className="tabular">{formatMoneyCents(inv.totalCents)}</td>
                  <td style={{ textAlign: 'right' }} className="tabular">{formatMoneyCents(inv.paidCents)}</td>
                  <td style={{ textAlign: 'right' }} className="tabular"><strong>{formatMoneyCents(inv.balanceCents)}</strong></td>
                  <td><StatusBadge tone={INVOICE_STATUS_TONES[inv.status]} label={INVOICE_STATUS_LABELS[inv.status]} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* New Invoice Modal */}
      <Modal
        open={newOpen}
        title="New invoice"
        width={560}
        onClose={() => setNewOpen(false)}
        footer={
          <div className="row-8" style={{ justifyContent: 'flex-end' }}>
            <Button variant="outline" onClick={() => setNewOpen(false)}>Cancel</Button>
            <Button variant="primary" disabled={creating || !clientId} onClick={() => void handleCreate()}>Create invoice</Button>
          </div>
        }
      >
        <div className="stack-12">
          <div className="field">
            <label className="field-label" htmlFor="ni-client">Client</label>
            <select id="ni-client" className="select" value={clientId} onChange={(e) => setClientId(e.target.value)}>
              {clients.map((c) => <option key={c.id} value={c.id}>{c.displayName}</option>)}
            </select>
          </div>
          <div className="field">
            <label className="field-label" htmlFor="ni-svc">Service</label>
            <select
              id="ni-svc"
              className="select"
              value={serviceId}
              onChange={(e) => {
                const nextId = e.target.value;
                setServiceId(nextId);
                const s = services.find((x) => x.id === nextId);
                if (s) {
                  setDescription(`${s.name} – ${periodLabel}`);
                  setUnitPrice(s.priceCents !== null ? (s.priceCents / 100).toFixed(2) : '0.00');
                }
              }}
            >
              {services.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name} ({s.priceCents !== null ? formatMoneyCents(s.priceCents) : 'Needs a price'})
                </option>
              ))}
            </select>
          </div>
          <div className="row-12">
            <div className="field" style={{ flex: 2 }}>
              <label className="field-label" htmlFor="ni-desc">Description</label>
              <input id="ni-desc" className="input" value={description} onChange={(e) => setDescription(e.target.value)} />
            </div>
            <div className="field" style={{ flex: 1 }}>
              <label className="field-label" htmlFor="ni-per">Period</label>
              <input id="ni-per" className="input" value={periodLabel} onChange={(e) => setPeriodLabel(e.target.value)} />
            </div>
          </div>
          <div className="row-12">
            <div className="field" style={{ flex: 1 }}>
              <label className="field-label" htmlFor="ni-price">Amount ($)</label>
              <input id="ni-price" type="number" step="0.01" min="0" className="input" value={unitPrice} onChange={(e) => setUnitPrice(e.target.value)} />
            </div>
            <div className="field" style={{ flex: 1 }}>
              <label className="field-label" htmlFor="ni-disc">Discount (%)</label>
              <input id="ni-disc" type="number" step="0.1" min="0" max="100" className="input" value={discountPct} onChange={(e) => setDiscountPct(e.target.value)} />
            </div>
            <div className="field" style={{ flex: 1 }}>
              <label className="field-label" htmlFor="ni-tax">Sales tax ($)</label>
              <input id="ni-tax" type="number" step="0.01" min="0" className="input" value={taxDollars} onChange={(e) => setTaxDollars(e.target.value)} />
            </div>
          </div>
        </div>
      </Modal>
    </div>
  );
}

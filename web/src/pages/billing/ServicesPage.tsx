import {
  BILLING_FREQUENCIES,
  BILLING_FREQUENCY_LABELS,
  formatDateTime,
  formatMoneyCents,
  type BillingFrequency,
  type CatalogTicketDTO,
  type ServiceCatalogDTO,
} from '@muse/shared';
import { Check, Edit2, Plus } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Modal, useToast } from '@/components/ui/Overlays';
import { AlertBanner, Button, EmptyState, StatusBadge, TableSkeleton } from '@/components/ui/Primitives';
import { ApiClientError, apiFetch } from '@/lib/api';
import { useAuth } from '@/lib/auth';

export function ServicesPage() {
  const { session } = useAuth();
  const toast = useToast();
  const toastRef = useRef(toast);
  toastRef.current = toast;

  const isAdmin = session?.user.role === 'administrator';

  const [tab, setTab] = useState<'services' | 'tickets'>('services');
  const [services, setServices] = useState<ServiceCatalogDTO[] | null>(null);
  const [tickets, setTickets] = useState<CatalogTicketDTO[]>([]);

  // Edit price modal (Admin)
  const [editTarget, setEditTarget] = useState<ServiceCatalogDTO | null>(null);
  const [priceDollars, setPriceDollars] = useState('');
  const [priceConfirmed, setPriceConfirmed] = useState(false);

  // New service modal (Admin)
  const [newOpen, setNewOpen] = useState(false);
  const [newName, setNewName] = useState('');
  const [newCategory, setNewCategory] = useState('Advisory');
  const [newFreq, setNewFreq] = useState<BillingFrequency>('one_time');
  const [newPrice, setNewPrice] = useState('');

  const load = useCallback(async () => {
    try {
      const [sRes, tRes] = await Promise.all([
        apiFetch<{ items: ServiceCatalogDTO[] }>('/api/services'),
        apiFetch<{ items: CatalogTicketDTO[] }>('/api/catalog-tickets'),
      ]);
      setServices(sRes.items);
      setTickets(tRes.items);
    } catch {
      setServices([]);
      toastRef.current.showError("Services couldn't load. Try again.");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleSavePrice = async () => {
    if (!editTarget) return;
    try {
      const cents = priceDollars.trim() === '' ? null : Math.round(Number(priceDollars) * 100);
      await apiFetch(`/api/services/${editTarget.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ priceCents: cents, priceConfirmed }),
      });
      toastRef.current.showSuccess('Catalog price updated (applies to new agreements only).');
      setEditTarget(null);
      void load();
    } catch (err) {
      toastRef.current.showError(err instanceof ApiClientError ? err.message : 'Could not update price.');
    }
  };

  const handleCreateService = async () => {
    try {
      const cents = newPrice.trim() === '' ? null : Math.round(Number(newPrice) * 100);
      await apiFetch('/api/services', {
        method: 'POST',
        body: JSON.stringify({
          name: newName.trim(),
          category: newCategory.trim(),
          billingFrequency: newFreq,
          priceCents: cents,
          priceConfirmed: false,
        }),
      });
      toastRef.current.showSuccess('Service added to catalog.');
      setNewOpen(false);
      setNewName('');
      setNewPrice('');
      void load();
    } catch (err) {
      toastRef.current.showError(err instanceof ApiClientError ? err.message : 'Could not create service.');
    }
  };

  const handleResolveTicket = async (id: string, decision: 'resolved' | 'declined') => {
    try {
      await apiFetch(`/api/catalog-tickets/${id}/resolve`, {
        method: 'POST',
        body: JSON.stringify({ decision, resolutionNote: `Marked ${decision} by Administrator.` }),
      });
      toastRef.current.showSuccess(`Ticket marked ${decision}.`);
      void load();
    } catch {
      toastRef.current.showError('Could not update ticket.');
    }
  };

  return (
    <div className="stack-24">
      <div className="row-between">
        <div>
          <h2 className="t-page">Services and Prices</h2>
          <p className="t-body t-muted">Firm price catalog. Existing clients keep their signed price when catalog fees change.</p>
        </div>
        {isAdmin && (
          <Button variant="primary" onClick={() => setNewOpen(true)}>
            <Plus size={16} strokeWidth={1.75} aria-hidden="true" />
            New service
          </Button>
        )}
      </div>

      <AlertBanner tone="amber">
        Fees marked <strong>To be confirmed</strong> are starter defaults until confirmed by the Administrator. Leads and Associates never see this page or any prices.
      </AlertBanner>

      <div className="tabs" role="tablist">
        <button type="button" role="tab" aria-selected={tab === 'services'} className={`tab-btn${tab === 'services' ? ' active' : ''}`} onClick={() => setTab('services')}>
          Service catalog ({services?.length ?? 0})
        </button>
        <button type="button" role="tab" aria-selected={tab === 'tickets'} className={`tab-btn${tab === 'tickets' ? ' active' : ''}`} onClick={() => setTab('tickets')}>
          Catalog tickets ({tickets.filter((t) => t.status === 'open').length} open)
        </button>
      </div>

      {tab === 'services' ? (
        !services ? (
          <TableSkeleton rows={6} columns={6} />
        ) : (
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Service</th>
                  <th>Category</th>
                  <th>Frequency</th>
                  <th style={{ textAlign: 'right' }}>Price</th>
                  <th>Fee status</th>
                  <th>Linked template</th>
                  <th style={{ textAlign: 'right' }}>Active clients</th>
                  {isAdmin && <th />}
                </tr>
              </thead>
              <tbody>
                {services.map((s) => (
                  <tr key={s.id}>
                    <td className="t-label">{s.name}</td>
                    <td className="t-help">{s.category}</td>
                    <td>{BILLING_FREQUENCY_LABELS[s.billingFrequency]}</td>
                    <td style={{ textAlign: 'right' }} className="tabular">
                      {s.priceState === 'needs_price' ? (
                        <StatusBadge tone="amber" label="Needs a price" />
                      ) : s.priceState === 'zero' ? (
                        <StatusBadge tone="gray" label="$0 (No charge)" />
                      ) : (
                        <strong>{formatMoneyCents(s.priceCents!)}</strong>
                      )}
                    </td>
                    <td>
                      <StatusBadge
                        tone={s.priceConfirmed ? 'green' : 'amber'}
                        label={s.priceConfirmed ? 'Confirmed' : 'To be confirmed'}
                      />
                    </td>
                    <td className="t-help">{s.templateName ?? 'None'}</td>
                    <td style={{ textAlign: 'right' }} className="tabular">{s.clientCount}</td>
                    {isAdmin && (
                      <td>
                        <Button
                          variant="outline"
                          onClick={() => {
                            setEditTarget(s);
                            setPriceDollars(s.priceCents !== null ? (s.priceCents / 100).toFixed(2) : '');
                            setPriceConfirmed(s.priceConfirmed);
                          }}
                        >
                          <Edit2 size={14} aria-hidden="true" />
                          Edit price
                        </Button>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )
      ) : tickets.length === 0 ? (
        <EmptyState title="No catalog tickets." description="Staff can request a missing service when creating one-time work." />
      ) : (
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>Requested service</th>
                <th>Requester</th>
                <th>Reason</th>
                <th>Status</th>
                <th>Created</th>
                {isAdmin && <th />}
              </tr>
            </thead>
            <tbody>
              {tickets.map((t) => (
                <tr key={t.id}>
                  <td className="t-label">{t.requestedName}</td>
                  <td>{t.requestedByName}</td>
                  <td className="t-help">{t.reason}</td>
                  <td>
                    <StatusBadge tone={t.status === 'open' ? 'amber' : t.status === 'resolved' ? 'green' : 'gray'} label={t.status} />
                  </td>
                  <td className="t-help">{formatDateTime(t.createdAt)}</td>
                  {isAdmin && (
                    <td>
                      {t.status === 'open' && (
                        <div className="row-8">
                          <Button variant="outline" onClick={() => void handleResolveTicket(t.id, 'resolved')}>
                            <Check size={14} aria-hidden="true" />
                            Resolve
                          </Button>
                          <Button variant="outline" onClick={() => void handleResolveTicket(t.id, 'declined')}>Decline</Button>
                        </div>
                      )}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Edit Price Modal */}
      <Modal
        open={Boolean(editTarget)}
        title={editTarget ? `Edit price — ${editTarget.name}` : 'Edit price'}
        width={440}
        onClose={() => setEditTarget(null)}
        footer={
          <div className="row-8" style={{ justifyContent: 'flex-end' }}>
            <Button variant="outline" onClick={() => setEditTarget(null)}>Cancel</Button>
            <Button variant="primary" onClick={() => void handleSavePrice()}>Save price</Button>
          </div>
        }
      >
        <div className="stack-16">
          <div className="field">
            <label className="field-label" htmlFor="svc-price">Price (USD — leave blank for Needs a price, 0 for No charge)</label>
            <input id="svc-price" type="number" step="0.01" min="0" className="input" value={priceDollars} onChange={(e) => setPriceDollars(e.target.value)} />
          </div>
          <label className="row-8 t-label" style={{ cursor: 'pointer' }}>
            <input type="checkbox" checked={priceConfirmed} onChange={(e) => setPriceConfirmed(e.target.checked)} style={{ width: 16, height: 16, accentColor: 'var(--brand)' }} />
            Fee confirmed (removes &ldquo;To be confirmed&rdquo; label)
          </label>
        </div>
      </Modal>

      {/* New Service Modal */}
      <Modal
        open={newOpen}
        title="New service"
        width={440}
        onClose={() => setNewOpen(false)}
        footer={
          <div className="row-8" style={{ justifyContent: 'flex-end' }}>
            <Button variant="outline" onClick={() => setNewOpen(false)}>Cancel</Button>
            <Button variant="primary" disabled={newName.trim().length < 2} onClick={() => void handleCreateService()}>Add service</Button>
          </div>
        }
      >
        <div className="stack-12">
          <div className="field">
            <label className="field-label" htmlFor="ns-name">Service name</label>
            <input id="ns-name" className="input" value={newName} onChange={(e) => setNewName(e.target.value)} />
          </div>
          <div className="field">
            <label className="field-label" htmlFor="ns-cat">Category</label>
            <input id="ns-cat" className="input" value={newCategory} onChange={(e) => setNewCategory(e.target.value)} />
          </div>
          <div className="field">
            <label className="field-label" htmlFor="ns-freq">Billing frequency</label>
            <select id="ns-freq" className="select" value={newFreq} onChange={(e) => setNewFreq(e.target.value as BillingFrequency)}>
              {BILLING_FREQUENCIES.map((f) => <option key={f} value={f}>{BILLING_FREQUENCY_LABELS[f]}</option>)}
            </select>
          </div>
          <div className="field">
            <label className="field-label" htmlFor="ns-price">Price (optional)</label>
            <input id="ns-price" type="number" step="0.01" min="0" className="input" value={newPrice} onChange={(e) => setNewPrice(e.target.value)} />
          </div>
        </div>
      </Modal>
    </div>
  );
}

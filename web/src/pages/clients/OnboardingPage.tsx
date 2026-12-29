import {
  ACCOUNTING_SOFTWARE_OPTIONS,
  CLIENT_TEAM_PLACES,
  ENTITY_TYPES,
  ONBOARDING_SERVICE_NAMES,
  PAYMENT_METHOD_OPTIONS,
  TAX_RETURN_TYPES,
  US_STATES,
  type ClientDetail,
  type ClientType,
  type CustomFieldDef,
  type Role,
} from '@muse/shared';
import { ArrowLeft, Check } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useToast } from '@/components/ui/Overlays';
import { AlertBanner, Button, Field, StatusBadge } from '@/components/ui/Primitives';
import { ApiClientError, apiFetch, createRequestKey } from '@/lib/api';
import { useAuth } from '@/lib/auth';

const STEPS = [
  'Client',
  'Contacts',
  'Tax details',
  'Related',
  'Services & team',
  'Payment Authorization',
  'Review and submit',
] as const;

interface StaffOpt {
  id: string;
  name: string;
  role: Role;
  active: boolean;
}

export function OnboardingPage() {
  const { session } = useAuth();
  const navigate = useNavigate();
  const toast = useToast();
  const [params, setParams] = useSearchParams();

  const [step, setStep] = useState(1);
  const [clientId, setClientId] = useState<string | null>(params.get('id'));
  const [detail, setDetail] = useState<ClientDetail | null>(null);
  const [version, setVersion] = useState(1);
  const [staff, setStaff] = useState<StaffOpt[]>([]);
  const [customFields, setCustomFields] = useState<CustomFieldDef[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Step 1
  const [type, setType] = useState<ClientType>('business');
  const [legalName, setLegalName] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [entityType, setEntityType] = useState('llc_single');

  // Step 2
  const [contactName, setContactName] = useState('');
  const [contactEmail, setContactEmail] = useState('');
  const [contactMobile, setContactMobile] = useState('');
  const [smsConsent, setSmsConsent] = useState(false);
  const [addrLine1, setAddrLine1] = useState('');
  const [addrCity, setAddrCity] = useState('');
  const [addrState, setAddrState] = useState('NJ');
  const [addrZip, setAddrZip] = useState('');

  // Step 3
  const [taxId, setTaxId] = useState('');
  const [taxReturnType, setTaxReturnType] = useState('1120-S');
  const [yearEndMonth, setYearEndMonth] = useState(12);
  const [yearEndDay, setYearEndDay] = useState(31);
  const [software, setSoftware] = useState('QuickBooks Online');
  const [filingStates, setFilingStates] = useState<string[]>(['NJ']);
  const [customValues, setCustomValues] = useState<Record<string, unknown>>({});

  // Step 4
  const [personalTaxEnrolled, setPersonalTaxEnrolled] = useState(false);

  // Step 5 (zero prices!)
  const [services, setServices] = useState<string[]>([]);
  const [partnerId, setPartnerId] = useState('');
  const [leadId, setLeadId] = useState('');
  const [teamMap, setTeamMap] = useState<Record<string, string>>({});

  // Step 6
  const [allowedMethods, setAllowedMethods] = useState<string[]>(['check', 'wire']);
  const [authByName, setAuthByName] = useState('');
  const [authOn, setAuthOn] = useState('');
  const [authStatus, setAuthStatus] = useState<'none' | 'pending' | 'signed'>('none');

  const hydrate = (d: ClientDetail) => {
    setDetail(d);
    setClientId(d.id);
    setVersion(d.version);
    setType(d.type);
    setLegalName(d.legalName);
    setDisplayName(d.displayName);
    setEntityType(d.entityType ?? 'llc_single');
    const pc = d.contacts.find((c) => c.isPrimary) ?? d.contacts[0];
    if (pc) {
      setContactName(pc.name);
      setContactEmail(pc.email ?? '');
      setContactMobile(pc.mobile ?? '');
      setSmsConsent(Boolean(pc.smsConsentAt));
    }
    if (d.addresses[0]) {
      setAddrLine1(d.addresses[0].line1);
      setAddrCity(d.addresses[0].city);
      setAddrState(d.addresses[0].state);
      setAddrZip(d.addresses[0].zip);
    }
    setTaxReturnType(d.taxReturnType ?? (d.type === 'individual' ? '1040' : '1120-S'));
    setYearEndMonth(d.yearEndMonth);
    setYearEndDay(d.yearEndDay);
    setSoftware(d.accountingSoftware ?? 'QuickBooks Online');
    setFilingStates(d.filingStates.map((s) => s.state));
    setCustomValues(d.customValues ?? {});
    setPersonalTaxEnrolled(d.personalTaxEnrolled);
    setServices(d.requestedServices);
    setPartnerId(d.partnerId);
    setLeadId(d.leadId);
    const tm: Record<string, string> = {};
    for (const t of d.team) tm[t.place] = t.staffId;
    setTeamMap(tm);
    if (d.paymentAuthorization) {
      setAllowedMethods(d.paymentAuthorization.allowedMethods);
      setAuthByName(d.paymentAuthorization.authorizedByName ?? '');
      setAuthOn(d.paymentAuthorization.authorizedOn ?? '');
      setAuthStatus(d.paymentAuthorization.status);
    }
  };

  useEffect(() => {
    void apiFetch<{ items: StaffOpt[] }>('/api/staff').then((r) => setStaff(r.items.filter((s) => s.active))).catch(() => {});
    void apiFetch<{ items: CustomFieldDef[] }>('/api/custom-fields').then((r) => setCustomFields(r.items)).catch(() => {});
    const existingId = params.get('id');
    if (existingId) {
      void apiFetch<ClientDetail>(`/api/clients/${existingId}`).then(hydrate).catch(() => {});
    }
  }, []);

  const canActivate =
    session?.user.role === 'administrator' ||
    (session?.user.role === 'partner' && detail?.partnerId === session.user.id);

  const saveAndGo = async (targetStep: number) => {
    setSaving(true);
    setError(null);
    try {
      let currentId = clientId;
      let latestDetail = detail;

      if (!currentId) {
        if (!legalName.trim()) {
          setError('Enter a legal name to start the onboarding draft.');
          setSaving(false);
          return;
        }
        const created = await apiFetch<ClientDetail>('/api/clients', {
          method: 'POST',
          requestKey: createRequestKey(),
          body: JSON.stringify({
            type,
            legalName,
            displayName: displayName || legalName,
            entityType: type === 'business' ? entityType : null,
          }),
        });
        currentId = created.id;
        latestDetail = created;
        setParams({ id: created.id });
        hydrate(created);
        toast.showSuccess(`Draft saved (${created.publicId}).`);
      } else if (step === 1) {
        latestDetail = await apiFetch<ClientDetail>(`/api/clients/${currentId}`, {
          method: 'PATCH',
          body: JSON.stringify({
            legalName,
            displayName: displayName || legalName,
            entityType: type === 'business' ? entityType : null,
            onboardingStep: targetStep,
            version,
          }),
        });
        hydrate(latestDetail);
      } else if (step === 2) {
        if (contactName.trim()) {
          latestDetail = await apiFetch<ClientDetail>(`/api/clients/${currentId}/contacts`, {
            method: 'PUT',
            body: JSON.stringify({
              contacts: [
                {
                  name: contactName,
                  relationship: type === 'individual' ? 'Self' : 'Owner',
                  email: contactEmail || null,
                  mobile: contactMobile || null,
                  isPrimary: true,
                  isRegisteredSigner: true,
                  smsConsent,
                },
              ],
            }),
          });
          hydrate(latestDetail);
        }
        if (addrLine1.trim() && addrCity.trim() && addrZip.trim()) {
          latestDetail = await apiFetch<ClientDetail>(`/api/clients/${currentId}/addresses`, {
            method: 'PUT',
            body: JSON.stringify({
              addresses: [
                {
                  kind: type === 'individual' ? 'home' : 'business',
                  line1: addrLine1,
                  city: addrCity,
                  state: addrState,
                  zip: addrZip,
                },
              ],
            }),
          });
          hydrate(latestDetail);
        }
      } else if (step === 3) {
        latestDetail = await apiFetch<ClientDetail>(`/api/clients/${currentId}`, {
          method: 'PATCH',
          body: JSON.stringify({
            taxId: taxId.trim() ? taxId.trim() : null,
            taxReturnType,
            yearEndMonth,
            yearEndDay,
            accountingSoftware: software,
            onboardingStep: targetStep,
            version,
          }),
        });
        setTaxId('');
        latestDetail = await apiFetch<ClientDetail>(`/api/clients/${currentId}/filing-states`, {
          method: 'PUT',
          body: JSON.stringify({
            states: filingStates.map((st) => ({ state: st, taxes: ['Income tax'] })),
          }),
        });
        if (Object.keys(customValues).length > 0) {
          latestDetail = await apiFetch<ClientDetail>(`/api/clients/${currentId}/custom-values`, {
            method: 'PUT',
            body: JSON.stringify({ values: customValues }),
          });
        }
        hydrate(latestDetail);
      } else if (step === 4) {
        latestDetail = await apiFetch<ClientDetail>(`/api/clients/${currentId}`, {
          method: 'PATCH',
          body: JSON.stringify({
            personalTaxEnrolled,
            onboardingStep: targetStep,
            version,
          }),
        });
        hydrate(latestDetail);
      } else if (step === 5) {
        latestDetail = await apiFetch<ClientDetail>(`/api/clients/${currentId}`, {
          method: 'PATCH',
          body: JSON.stringify({
            requestedServices: services,
            partnerId: partnerId || undefined,
            leadId: leadId || undefined,
            onboardingStep: targetStep,
            version,
          }),
        });
        const assignments = Object.entries(teamMap)
          .filter(([, sid]) => Boolean(sid))
          .map(([place, staffId]) => ({ place, staffId }));
        if (assignments.length > 0) {
          latestDetail = await apiFetch<ClientDetail>(`/api/clients/${currentId}/team`, {
            method: 'PUT',
            body: JSON.stringify({ assignments }),
          });
        }
        hydrate(latestDetail);
      } else if (step === 6) {
        latestDetail = await apiFetch<ClientDetail>(`/api/clients/${currentId}/payment-auth`, {
          method: 'PUT',
          body: JSON.stringify({
            allowedMethods: allowedMethods.length > 0 ? allowedMethods : ['check'],
            authorizedByName: authByName || null,
            authorizedOn: authOn || null,
            status: authStatus,
          }),
        });
        hydrate(latestDetail);
      }

      setStep(targetStep);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Could not save step. Try again.');
    } finally {
      setSaving(false);
    }
  };

  const handleActivate = async () => {
    if (!clientId) return;
    setSaving(true);
    setError(null);
    try {
      const activated = await apiFetch<ClientDetail>(`/api/clients/${clientId}/activate`, { method: 'POST' });
      toast.showSuccess(`${activated.displayName} is now Active.`);
      navigate(`/clients/${activated.id}`);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Could not activate client.');
    } finally {
      setSaving(false);
    }
  };

  const handleSubmitDraft = async () => {
    if (!clientId) return;
    setSaving(true);
    setError(null);
    try {
      const updated = await apiFetch<ClientDetail>(`/api/clients/${clientId}/submit`, { method: 'POST' });
      hydrate(updated);
      toast.showSuccess('Submitted to Partner for activation.');
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Could not submit draft.');
    } finally {
      setSaving(false);
    }
  };

  const applicableCustomFields = customFields.filter(
    (f) => f.appliesTo === 'both' || f.appliesTo === type
  );

  return (
    <div className="page-narrow stack-24">
      <div className="stack-8">
        <Link to="/clients" className="row-8 t-label" style={{ width: 'fit-content' }}>
          <ArrowLeft size={16} strokeWidth={1.75} aria-hidden="true" />
          Back to All Clients
        </Link>
        <div className="row-between">
          <h2 className="t-page">New client onboarding</h2>
          {detail && <span className="t-help tabular">ID: {detail.publicId}</span>}
        </div>
      </div>

      {/* Step progress */}
      <div className="row-8" role="navigation" aria-label="Onboarding steps">
        {STEPS.map((label, idx) => {
          const num = idx + 1;
          const active = num === step;
          const done = detail ? num < step : false;
          return (
            <button
              key={label}
              type="button"
              className={`btn ${active ? 'btn-primary' : 'btn-outline'}`}
              style={{ height: 32, padding: '0 10px', fontSize: 12 }}
              disabled={!clientId && num > 1}
              onClick={() => void saveAndGo(num)}
            >
              {done ? <Check size={12} strokeWidth={2} aria-hidden="true" /> : <span>{num}.</span>}
              <span>{label}</span>
            </button>
          );
        })}
      </div>

      {error && <AlertBanner tone="red">{error}</AlertBanner>}

      <div className="card stack-16">
        {step === 1 && (
          <>
            <h3 className="t-card">1. Client</h3>
            <Field label="Client type" htmlFor="ob-type">
              <select id="ob-type" className="select" value={type} disabled={Boolean(clientId)} onChange={(e) => setType(e.target.value as ClientType)}>
                <option value="business">Business</option>
                <option value="individual">Individual</option>
              </select>
            </Field>
            <Field label="Legal name" htmlFor="ob-legal">
              <input id="ob-legal" className="input" value={legalName} onChange={(e) => setLegalName(e.target.value)} placeholder="Riverbend Cafe LLC" />
            </Field>
            <Field label="Display name" htmlFor="ob-display" optional help="Defaults to the legal name.">
              <input id="ob-display" className="input" value={displayName} onChange={(e) => setDisplayName(e.target.value)} placeholder="Riverbend Cafe" />
            </Field>
            {type === 'business' && (
              <Field label="Entity type" htmlFor="ob-entity">
                <select id="ob-entity" className="select" value={entityType} onChange={(e) => setEntityType(e.target.value)}>
                  {ENTITY_TYPES.map((et) => <option key={et.value} value={et.value}>{et.label}</option>)}
                </select>
              </Field>
            )}
          </>
        )}

        {step === 2 && (
          <>
            <h3 className="t-card">2. Contacts & address</h3>
            <Field label="Main contact / registered signer" htmlFor="ob-cname">
              <input id="ob-cname" className="input" value={contactName} onChange={(e) => setContactName(e.target.value)} placeholder="Marcus Hale" />
            </Field>
            <div className="grid-2">
              <Field label="Email" htmlFor="ob-cemail">
                <input id="ob-cemail" type="email" className="input" value={contactEmail} onChange={(e) => setContactEmail(e.target.value)} placeholder="owner@example.com" />
              </Field>
              <Field label="Mobile" htmlFor="ob-cmob" optional>
                <input id="ob-cmob" className="input" value={contactMobile} onChange={(e) => setContactMobile(e.target.value)} placeholder="555-0199" />
              </Field>
            </div>
            <label className="choice-label">
              <input type="checkbox" checked={smsConsent} onChange={(e) => setSmsConsent(e.target.checked)} />
              Recorded SMS consent (required before sending text reminders)
            </label>
            <Field label="Street address" htmlFor="ob-addr1" optional>
              <input id="ob-addr1" className="input" value={addrLine1} onChange={(e) => setAddrLine1(e.target.value)} />
            </Field>
            <div className="grid-3">
              <Field label="City" htmlFor="ob-city" optional><input id="ob-city" className="input" value={addrCity} onChange={(e) => setAddrCity(e.target.value)} /></Field>
              <Field label="State" htmlFor="ob-st" optional>
                <select id="ob-st" className="select" value={addrState} onChange={(e) => setAddrState(e.target.value)}>
                  {US_STATES.map((s) => <option key={s} value={s}>{s}</option>)}
                </select>
              </Field>
              <Field label="ZIP" htmlFor="ob-zip" optional><input id="ob-zip" className="input" value={addrZip} onChange={(e) => setAddrZip(e.target.value)} /></Field>
            </div>
          </>
        )}

        {step === 3 && (
          <>
            <h3 className="t-card">3. Tax details</h3>
            <Field
              label={type === 'individual' ? 'SSN (fictional demo only)' : 'EIN (fictional demo only)'}
              htmlFor="ob-taxid"
              optional
              help={
                detail?.maskedTaxId
                  ? `Currently saved: ${detail.maskedTaxId}. Leave blank to keep it.`
                  : 'Encrypted and masked. Drafts may leave this blank; activation requires it.'
              }
            >
              <input id="ob-taxid" className="input" value={taxId} onChange={(e) => setTaxId(e.target.value)} placeholder={type === 'individual' ? '900-00-0000' : '00-0000000'} />
            </Field>
            <div className="grid-2">
              <Field label="Tax return type" htmlFor="ob-ret">
                <select id="ob-ret" className="select" value={taxReturnType} onChange={(e) => setTaxReturnType(e.target.value)}>
                  {TAX_RETURN_TYPES.map((r) => <option key={r} value={r}>{r}</option>)}
                </select>
              </Field>
              <Field label="Accounting software" htmlFor="ob-sw" optional>
                <select id="ob-sw" className="select" value={software} onChange={(e) => setSoftware(e.target.value)}>
                  {ACCOUNTING_SOFTWARE_OPTIONS.map((s) => <option key={s} value={s}>{s}</option>)}
                </select>
              </Field>
            </div>
            <div className="grid-2">
              <Field label="Fiscal year-end month" htmlFor="ob-yem">
                <input id="ob-yem" type="number" min={1} max={12} className="input" value={yearEndMonth} onChange={(e) => setYearEndMonth(Number(e.target.value))} />
              </Field>
              <Field label="Fiscal year-end day" htmlFor="ob-yed">
                <input id="ob-yed" type="number" min={1} max={31} className="input" value={yearEndDay} onChange={(e) => setYearEndDay(Number(e.target.value))} />
              </Field>
            </div>
            <Field label="Filing states" htmlFor="ob-fs" help="Choose one or more states.">
              <div className="row-8" style={{ maxHeight: 160, overflowY: 'auto', padding: 8, border: '1px solid var(--divider)', borderRadius: 6 }}>
                {US_STATES.map((st) => {
                  const checked = filingStates.includes(st);
                  return (
                    <label key={st} className="choice-label" style={{ minHeight: 28, width: 58 }}>
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() =>
                          setFilingStates((prev) =>
                            checked ? prev.filter((x) => x !== st) : [...prev, st]
                          )
                        }
                      />
                      {st}
                    </label>
                  );
                })}
              </div>
            </Field>
            {applicableCustomFields.length > 0 && (
              <div className="stack-12" style={{ borderTop: '1px solid var(--divider)', paddingTop: 12 }}>
                <span className="t-label">Custom firm fields</span>
                {applicableCustomFields.map((cf) => (
                  <Field key={cf.id} label={cf.name} htmlFor={`cf-${cf.id}`} optional={!cf.requiredForActivation} help={cf.helpText ?? undefined}>
                    {cf.kind === 'single_select' && cf.choices ? (
                      <select
                        id={`cf-${cf.id}`}
                        className="select"
                        value={String(customValues[cf.id] ?? '')}
                        onChange={(e) => setCustomValues((p) => ({ ...p, [cf.id]: e.target.value }))}
                      >
                        <option value="">Select…</option>
                        {cf.choices.map((ch) => <option key={ch} value={ch}>{ch}</option>)}
                      </select>
                    ) : (
                      <input
                        id={`cf-${cf.id}`}
                        className="input"
                        type={cf.kind === 'number' ? 'number' : cf.kind === 'date' ? 'date' : 'text'}
                        value={String(customValues[cf.id] ?? '')}
                        onChange={(e) => setCustomValues((p) => ({ ...p, [cf.id]: e.target.value }))}
                      />
                    )}
                  </Field>
                ))}
              </div>
            )}
          </>
        )}

        {step === 4 && (
          <>
            <h3 className="t-card">4. Related people and businesses</h3>
            <label className="choice-label">
              <input type="checkbox" checked={personalTaxEnrolled} onChange={(e) => setPersonalTaxEnrolled(e.target.checked)} />
              Enrolled to file personal tax return with the firm
            </label>
            <p className="t-body t-muted">
              After saving the client, link owners (with percentages up to 100%), spouse, and dependents from the client’s <strong>Related</strong> tab. Each business and person keeps its own permanent Client ID (Rule 2.7).
            </p>
          </>
        )}

        {step === 5 && (
          <>
            <h3 className="t-card">5. Services and team</h3>
            <p className="t-help">Select interested services. Prices never appear during onboarding or work creation (Rule 2.14).</p>
            <div className="grid-2">
              {ONBOARDING_SERVICE_NAMES.map((svc) => {
                const checked = services.includes(svc);
                return (
                  <label key={svc} className="choice-label" style={{ minHeight: 32 }}>
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() =>
                        setServices((prev) => checked ? prev.filter((x) => x !== svc) : [...prev, svc])
                      }
                    />
                    <span className="t-body">{svc}</span>
                  </label>
                );
              })}
            </div>
            <div className="grid-2" style={{ borderTop: '1px solid var(--divider)', paddingTop: 12 }}>
              {CLIENT_TEAM_PLACES.map(({ place, label }) => (
                <Field key={place} label={label} htmlFor={`tm-${place}`} optional={place !== 'partner' && place !== 'lead'}>
                  <select
                    id={`tm-${place}`}
                    className="select"
                    value={place === 'partner' ? partnerId : place === 'lead' ? leadId : teamMap[place] ?? ''}
                    onChange={(e) => {
                      if (place === 'partner') setPartnerId(e.target.value);
                      else if (place === 'lead') setLeadId(e.target.value);
                      setTeamMap((prev) => ({ ...prev, [place]: e.target.value }));
                    }}
                  >
                    <option value="">Unassigned</option>
                    {staff.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                  </select>
                </Field>
              ))}
            </div>
          </>
        )}

        {step === 6 && (
          <>
            <h3 className="t-card">6. Payment Authorization</h3>
            <AlertBanner tone="blue">
              Record allowed offline payment methods only. Never store card numbers or bank account numbers here (Section 8.8).
            </AlertBanner>
            <div className="stack-4">
              {PAYMENT_METHOD_OPTIONS.map((m) => {
                const checked = allowedMethods.includes(m.value);
                return (
                  <label key={m.value} className="choice-label">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() =>
                        setAllowedMethods((prev) =>
                          checked ? prev.filter((x) => x !== m.value) : [...prev, m.value]
                        )
                      }
                    />
                    {m.label}
                  </label>
                );
              })}
            </div>
            <div className="grid-3">
              <Field label="Authorized by" htmlFor="pa-name" optional>
                <input id="pa-name" className="input" value={authByName} onChange={(e) => setAuthByName(e.target.value)} />
              </Field>
              <Field label="Date signed" htmlFor="pa-date" optional>
                <input id="pa-date" type="date" className="input" value={authOn} onChange={(e) => setAuthOn(e.target.value)} />
              </Field>
              <Field label="Authorization status" htmlFor="pa-status">
                <select id="pa-status" className="select" value={authStatus} onChange={(e) => setAuthStatus(e.target.value as typeof authStatus)}>
                  <option value="none">None yet</option>
                  <option value="pending">Pending</option>
                  <option value="signed">Signed</option>
                </select>
              </Field>
            </div>
          </>
        )}

        {step === 7 && detail && (
          <>
            <h3 className="t-card">7. Review and submit</h3>
            <div className="row-between">
              <div>
                <div className="t-card">{detail.displayName}</div>
                <div className="t-help tabular">{detail.publicId} · {detail.type} · {detail.maskedTaxId ?? 'Tax ID blank'}</div>
              </div>
              <StatusBadge tone={detail.missingForActivation.length === 0 ? 'green' : 'amber'} label={detail.missingForActivation.length === 0 ? 'Ready to activate' : `${detail.missingForActivation.length} missing`} />
            </div>

            {detail.missingForActivation.length > 0 ? (
              <div className="stack-8">
                <p className="t-label">Add these before activating:</p>
                {detail.missingForActivation.map((m) => (
                  <div key={m.key} className="row-between" style={{ padding: '6px 0', borderBottom: '1px solid var(--divider)' }}>
                    <span className="t-body">{m.label}</span>
                    <Button variant="quiet" onClick={() => setStep(m.step)}>Go to step {m.step}</Button>
                  </div>
                ))}
              </div>
            ) : (
              <AlertBanner tone="green">
                All required activation fields are complete.
              </AlertBanner>
            )}

            <div className="row-8">
              <Link to={`/clients/${detail.id}`} className="btn btn-outline">Open client profile</Link>
              {session?.user.role === 'lead' ? (
                <Button variant="primary" loading={saving} onClick={() => void handleSubmitDraft()}>
                  Submit to Partner
                </Button>
              ) : canActivate ? (
                <Button
                  variant="primary"
                  loading={saving}
                  disabled={detail.missingForActivation.length > 0}
                  disabledReason="Complete missing items above before activating."
                  onClick={() => void handleActivate()}
                >
                  Activate client
                </Button>
              ) : null}
            </div>
          </>
        )}

        <div className="row-between" style={{ borderTop: '1px solid var(--divider)', paddingTop: 12 }}>
          <Button variant="outline" disabled={step <= 1 || saving} onClick={() => setStep((s) => Math.max(1, s - 1))}>
            Back
          </Button>
          {step < 7 && (
            <Button variant="primary" loading={saving} onClick={() => void saveAndGo(step + 1)}>
              Save & continue
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}

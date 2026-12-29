import { formatDateTime, type FirmProfile } from '@muse/shared';
import { useCallback, useEffect, useState } from 'react';
import { useToast } from '@/components/ui/Overlays';
import { AlertBanner, Button, Field, TableSkeleton } from '@/components/ui/Primitives';
import { ApiClientError, apiFetch, createRequestKey } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { SettingsLayout } from './SettingsLayout';

export function FirmProfilePage() {
  const { refresh } = useAuth();
  const toast = useToast();

  const [profile, setProfile] = useState<FirmProfile | null>(null);
  const [name, setName] = useState('');
  const [logoText, setLogoText] = useState('');
  const [brandColor, setBrandColor] = useState('#0B6E63');
  const [address, setAddress] = useState('');
  const [timeZone, setTimeZone] = useState('America/New_York');
  const [version, setVersion] = useState(1);

  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [conflictMsg, setConflictMsg] = useState<string | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);

  const applyProfile = (p: FirmProfile) => {
    setProfile(p);
    setName(p.name);
    setLogoText(p.logoText);
    setBrandColor(p.brandColor);
    setAddress(p.address);
    setTimeZone(p.timeZone);
    setVersion(p.version);
  };

  const load = useCallback(async () => {
    setLoadFailed(false);
    try {
      const data = await apiFetch<FirmProfile>('/api/settings/firm');
      applyProfile(data);
    } catch {
      setLoadFailed(true);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    setFieldErrors({});
    setConflictMsg(null);
    try {
      const updated = await apiFetch<FirmProfile>('/api/settings/firm', {
        method: 'PATCH',
        requestKey: createRequestKey(),
        body: JSON.stringify({ name, logoText, brandColor, address, timeZone, version }),
      });
      applyProfile(updated);
      await refresh();
      toast.showSuccess('Firm profile saved.');
    } catch (err) {
      if (err instanceof ApiClientError) {
        if (err.status === 409) {
          setConflictMsg(err.message);
        } else {
          setError(err.message);
          setFieldErrors(err.body.fieldErrors ?? {});
        }
      } else {
        setError('Could not save firm profile. Try again.');
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <SettingsLayout>
      <div className="page-narrow stack-16">
        <div>
          <h2 className="t-page">Firm profile</h2>
          <p className="t-body t-muted">
            Updates save with optimistic version checking (Rule 5.5) and write an audit entry.
          </p>
        </div>

        {loadFailed ? (
          <AlertBanner
            tone="red"
            action={<Button variant="outline" onClick={() => void load()}>Try again</Button>}
          >
            Firm profile couldn't load. Try again.
          </AlertBanner>
        ) : !profile ? (
          <TableSkeleton rows={4} columns={2} />
        ) : (
          <form className="card stack-16" onSubmit={(e) => void handleSave(e)}>
            {conflictMsg && (
              <AlertBanner
                tone="amber"
                action={
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => {
                      setConflictMsg(null);
                      void load();
                    }}
                  >
                    Load latest
                  </Button>
                }
              >
                {conflictMsg} Your unsaved edits stay in the fields below so you can copy them.
              </AlertBanner>
            )}
            {error && <AlertBanner tone="red">{error}</AlertBanner>}

            <Field label="Firm name" htmlFor="firm-name" error={fieldErrors.name}>
              <input
                id="firm-name"
                className={`input${fieldErrors.name ? ' has-error' : ''}`}
                value={name}
                onChange={(e) => setName(e.target.value)}
                required
              />
            </Field>

            <div className="grid-2">
              <Field label="Logo initials" htmlFor="firm-logo" help="1 to 4 letters in the sidebar mark." error={fieldErrors.logoText}>
                <input
                  id="firm-logo"
                  className={`input${fieldErrors.logoText ? ' has-error' : ''}`}
                  value={logoText}
                  maxLength={4}
                  onChange={(e) => setLogoText(e.target.value)}
                />
              </Field>
              <Field label="Brand color" htmlFor="firm-color" help="Default teal is #0B6E63." error={fieldErrors.brandColor}>
                <div className="row-8" style={{ flexWrap: 'nowrap' }}>
                  <input
                    type="color"
                    aria-label="Pick brand color"
                    value={/^#[0-9A-Fa-f]{6}$/.test(brandColor) ? brandColor : '#0B6E63'}
                    onChange={(e) => setBrandColor(e.target.value)}
                    style={{ width: 40, height: 36, padding: 2, border: '1px solid var(--input-border)', borderRadius: 6, background: 'var(--card)' }}
                  />
                  <input
                    id="firm-color"
                    className={`input${fieldErrors.brandColor ? ' has-error' : ''}`}
                    value={brandColor}
                    onChange={(e) => setBrandColor(e.target.value)}
                  />
                </div>
              </Field>
            </div>

            <Field label="Office address" htmlFor="firm-address" optional error={fieldErrors.address}>
              <input
                id="firm-address"
                className="input"
                value={address}
                onChange={(e) => setAddress(e.target.value)}
              />
            </Field>

            <Field label="Time zone" htmlFor="firm-tz" error={fieldErrors.timeZone}>
              <select
                id="firm-tz"
                className="select"
                value={timeZone}
                onChange={(e) => setTimeZone(e.target.value)}
              >
                <option value="America/New_York">Eastern (America/New_York)</option>
                <option value="America/Chicago">Central (America/Chicago)</option>
                <option value="America/Denver">Mountain (America/Denver)</option>
                <option value="America/Los_Angeles">Pacific (America/Los_Angeles)</option>
              </select>
            </Field>

            <div className="row-between" style={{ paddingTop: 8, borderTop: '1px solid var(--divider)' }}>
              <span className="t-help">
                Version {version} · Last updated {formatDateTime(profile.updatedAt)}
                {profile.updatedByName ? ` by ${profile.updatedByName}` : ''}
              </span>
              <Button type="submit" variant="primary" loading={saving}>
                Save changes
              </Button>
            </div>
          </form>
        )}
      </div>
    </SettingsLayout>
  );
}

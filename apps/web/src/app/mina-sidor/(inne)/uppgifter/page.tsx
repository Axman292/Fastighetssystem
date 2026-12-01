'use client';

import { FormEvent, useEffect, useState } from 'react';
import { PortalTitle } from '@/components/portal-frame';
import { Button, Card, ErrorNote, Field, Input } from '@/components/ui';
import { ApiError, errorsOutside } from '@/lib/api';
import { DELIVERY_LABEL } from '@/lib/format';
import { portalApi, PortalProfile } from '@/lib/portal';

export default function PortalProfilePage() {
  const [p, setP] = useState<PortalProfile | null>(null);
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [error, setError] = useState<ApiError | null>(null);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);

  function load(d: PortalProfile) {
    setP(d);
    setEmail(d.email ?? '');
    setPhone(d.phone ?? '');
  }
  useEffect(() => {
    portalApi<PortalProfile>('/portal/profile').then(load, (e) => setError(e));
  }, []);

  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      load(await portalApi<PortalProfile>('/portal/profile', { method: 'PATCH', body: { email, phone } }));
      setSaved(true);
    } catch (err) {
      setError(err instanceof ApiError ? err : new ApiError(0, 'Kunde inte spara'));
    }
    setBusy(false);
  }

  const fe = (k: string) => error?.fields.find((f) => f.path === k)?.message;
  return (
    <>
      <PortalTitle title="Mina uppgifter" description="Det här har vi registrerat om dig. Håll gärna e-post och telefon aktuella så att vi når dig." />
      {p && (
        <>
          <Card className="p-4 sm:p-5">
            <dl className="grid grid-cols-1 gap-x-6 gap-y-3 text-[14px] sm:grid-cols-2">
              <div>
                <dt className="text-[12px] text-ink-3">Namn</dt>
                <dd>{p.name}</dd>
              </div>
              <div>
                <dt className="text-[12px] text-ink-3">Kundnummer</dt>
                <dd className="tabular">{p.customerNr}</dd>
              </div>
              <div>
                <dt className="text-[12px] text-ink-3">Adress</dt>
                <dd>{[p.careOf ? `c/o ${p.careOf}` : null, p.addressLine, [p.postalCode, p.city].filter(Boolean).join(' ')].filter(Boolean).join(', ') || '–'}</dd>
              </div>
              <div>
                <dt className="text-[12px] text-ink-3">Avierna skickas med</dt>
                <dd>{DELIVERY_LABEL[p.deliveryMethod] ?? p.deliveryMethod}</dd>
              </div>
            </dl>
            <p className="mt-4 text-[12.5px] text-ink-3">Ska namn eller adress ändras? Kontakta din hyresvärd.</p>
          </Card>

          <form onSubmit={save}>
            <Card className="mt-4 space-y-4 p-4 sm:p-5">
              <div className="text-[14px] font-semibold">Kontaktuppgifter</div>
              <Field label="E-post" error={fe('email')} hint="Hit skickar vi avier och besked.">
                <Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} disabled={!p.allowContactUpdate} className="h-10 text-[14px]" autoComplete="email" />
              </Field>
              <Field label="Telefon" error={fe('phone')}>
                <Input type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} disabled={!p.allowContactUpdate} className="h-10 text-[14px]" autoComplete="tel" />
              </Field>
              <ErrorNote message={errorsOutside(error, ['email', 'phone'])} />
              {saved && <div className="rounded-md bg-good-soft px-3 py-2.5 text-[13px] text-good" role="status">Dina uppgifter är sparade.</div>}
              {p.allowContactUpdate ? (
                <Button type="submit" disabled={busy} className="h-10 w-full sm:w-auto">
                  {busy ? 'Sparar…' : 'Spara'}
                </Button>
              ) : (
                <p className="text-[12.5px] text-ink-3">Kontakta din hyresvärd för att ändra dina uppgifter.</p>
              )}
            </Card>
          </form>

          <Card className="mt-4 p-4 text-[13px] text-ink-2 sm:p-5">
            Du loggar in på Mina sidor med <b className="font-medium text-ink">{p.loginEmail}</b>. Vill du logga in med en annan adress, kontakta din hyresvärd.
          </Card>
        </>
      )}
      {!p && <ErrorNote message={error?.message} />}
    </>
  );
}

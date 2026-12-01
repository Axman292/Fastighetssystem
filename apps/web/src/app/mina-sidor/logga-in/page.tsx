'use client';

import { FormEvent, useEffect, useState } from 'react';
import { PortalAuthFrame } from '@/components/portal-frame';
import { Button, ErrorNote, Field, Input } from '@/components/ui';
import { ApiError } from '@/lib/api';
import { portalApi } from '@/lib/portal';

/** Hyresgästen skriver sin e-postadress och får en inloggningslänk. Inget lösenord. */
export default function PortalLoginPage() {
  const [email, setEmail] = useState('');
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    if (q.get('utloggad')) setNotice('Du är utloggad. Logga in igen för att fortsätta.');
    if (q.get('gammal')) setNotice('Länken har redan använts eller gått ut. Be om en ny här.');
  }, []);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await portalApi('/portal/auth/request', { method: 'POST', body: { email } });
      setSent(true);
    } catch (err) {
      setError(err instanceof ApiError ? err : new ApiError(0, 'Kunde inte skicka länken'));
    }
    setBusy(false);
  }

  if (sent) {
    return (
      <PortalAuthFrame title="Kolla din e-post" subtitle={`Om ${email} är registrerad hos oss har vi skickat en länk för att logga in. Länken gäller i 30 minuter.`}>
        <p className="text-[13px] leading-relaxed text-ink-3">
          Hittar du inget? Titta i skräpposten, eller kontrollera att du skrev samma adress som du har lämnat till din hyresvärd.
        </p>
        <Button variant="secondary" className="mt-5 h-9 w-full" onClick={() => setSent(false)}>
          Skicka till en annan adress
        </Button>
      </PortalAuthFrame>
    );
  }

  const fieldError = error?.fields.find((f) => f.path === 'email')?.message;
  return (
    <PortalAuthFrame title="Logga in" subtitle="Skriv din e-postadress så skickar vi en inloggningslänk. Du behöver inget lösenord.">
      {notice && <div className="mb-4 rounded-md bg-accent-soft px-3 py-2.5 text-[13px] text-accent">{notice}</div>}
      <form onSubmit={submit} className="space-y-4">
        <Field label="E-postadress" error={fieldError}>
          <Input type="email" autoComplete="email" inputMode="email" required value={email} onChange={(e) => setEmail(e.target.value)} className="h-10" />
        </Field>
        <ErrorNote message={error && !fieldError ? error.message : null} />
        <Button type="submit" disabled={busy} className="h-10 w-full text-[14px]">
          {busy ? 'Skickar…' : 'Skicka inloggningslänk'}
        </Button>
      </form>
      <p className="mt-6 text-[12.5px] leading-relaxed text-ink-3">
        Mina sidor öppnas av din hyresvärd. Har du inte fått en inbjudan, kontakta hyresvärden.
      </p>
    </PortalAuthFrame>
  );
}

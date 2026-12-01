'use client';

import { useEffect, useState } from 'react';
import { Button, ErrorNote } from '@/components/ui';
import { ApiError } from '@/lib/api';
import { portalApi } from '@/lib/portal';
import { PortalAuthFrame } from '@/components/portal-frame';

/**
 * Sidan som länken i e-posten pekar på. Länken löses in först när hyresgästen
 * trycker på knappen, så att e-postprogram som förhandsgranskar länkar inte förbrukar den.
 */
export default function PortalLinkPage() {
  const [token, setToken] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setToken(new URLSearchParams(window.location.search).get('token'));
  }, []);

  async function go() {
    if (!token) return;
    setBusy(true);
    setError(null);
    try {
      await portalApi('/portal/auth/verify', { method: 'POST', body: { token } });
      window.location.href = '/mina-sidor';
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Kunde inte logga in');
      setBusy(false);
    }
  }

  return (
    <PortalAuthFrame title="Välkommen till Mina sidor" subtitle="Tryck på knappen för att logga in.">
      <ErrorNote message={error} />
      {token === null ? null : !token ? (
        <ErrorNote message="Länken saknar inloggningsnyckel. Öppna länken i e-posten igen, eller be om en ny." />
      ) : (
        <Button onClick={go} disabled={busy} className="mt-2 h-10 w-full text-[14px]">
          {busy ? 'Loggar in…' : 'Logga in på Mina sidor'}
        </Button>
      )}
      {error && (
        <a href="/mina-sidor/logga-in" className="mt-4 block text-[13px] text-accent hover:underline">
          Be om en ny länk
        </a>
      )}
    </PortalAuthFrame>
  );
}

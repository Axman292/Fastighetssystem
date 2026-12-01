'use client';

import { useCallback, useEffect, useState } from 'react';
import { Toggle } from '@/components/message-parts';
import { Badge, Button, Card, Dialog, ErrorNote, Field, Input, PageHeader, Table, Td, formatDateTime } from '@/components/ui';
import { TextArea } from '@/components/work-order-form';
import { api, ApiError, errorsOutside } from '@/lib/api';
import { useSession } from '@/lib/session';

interface Settings {
  enabled: boolean;
  welcomeText: string | null;
  allowFaultReports: boolean;
  allowContactUpdate: boolean;
}

interface Row {
  customerId: string;
  customerNr: number;
  name: string;
  email: string | null;
  accountId: string | null;
  accountEmail: string | null;
  status: 'invited' | 'active' | 'disabled' | null;
  invitedAt: string | null;
  lastLoginAt: string | null;
  objects: string;
  hasContract: boolean;
}

const STATUS: Record<string, { label: string; tone: 'neutral' | 'good' | 'warn' | 'bad' | 'accent' }> = {
  invited: { label: 'Inbjuden', tone: 'accent' },
  active: { label: 'Aktiv', tone: 'good' },
  disabled: { label: 'Spärrad', tone: 'bad' },
};

/** Mina sidor för personalen: slå på per bolag, bjud in hyresgäster och spärra konton. */
export default function PortalAdminPage() {
  const { active, can, version } = useSession();
  const [settings, setSettings] = useState<Settings | null>(null);
  const [draft, setDraft] = useState<Settings | null>(null);
  const [rows, setRows] = useState<Row[] | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [inviting, setInviting] = useState<Row | null>(null);
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteError, setInviteError] = useState<ApiError | null>(null);
  const [confirmAll, setConfirmAll] = useState(false);
  const editable = can('portal.manage');

  const load = useCallback(() => {
    if (!active) return;
    api<Settings>('/portal-admin/settings').then((s) => {
      setSettings(s);
      setDraft(s);
    });
    api<Row[]>('/portal-admin/accounts').then(setRows);
  }, [active]);
  useEffect(load, [load, version]);

  if (!active) {
    return (
      <>
        <PageHeader title="Mina sidor" description="Hyresgästernas egna sidor. Välj ett bolag för att slå på Mina sidor och bjuda in hyresgäster." />
      </>
    );
  }

  async function run(fn: () => Promise<unknown>, done?: string) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await fn();
      if (done) setNotice(done);
      load();
    } catch (err) {
      setError(err instanceof ApiError ? err : new ApiError(0, 'Något gick fel'));
    }
    setBusy(false);
  }

  async function saveSettings() {
    if (!draft) return;
    await run(() => api('/portal-admin/settings', { method: 'PUT', body: draft }), draft.enabled ? 'Inställningarna är sparade.' : 'Mina sidor är avstängt för bolaget.');
  }

  async function invite() {
    if (!inviting) return;
    setInviteError(null);
    try {
      const r = await api<{ email: string; mail: { status: string; note: string | null } }>('/portal-admin/accounts', {
        method: 'POST',
        body: { customerId: inviting.customerId, email: inviteEmail },
      });
      setInviting(null);
      setNotice(
        r.mail.status === 'sent'
          ? `Inbjudan skickad till ${r.email}.`
          : r.mail.status === 'test'
            ? `Inbjudan skapad för ${r.email}. E-post är i testläge, så den skickades inte på riktigt.`
            : `Kontot är skapat men e-posten gick inte iväg: ${r.mail.note ?? 'okänt fel'}.`,
      );
      load();
    } catch (err) {
      setInviteError(err instanceof ApiError ? err : new ApiError(0, 'Kunde inte bjuda in'));
    }
  }

  const loginUrl = typeof window === 'undefined' ? '/mina-sidor' : `${window.location.origin}/mina-sidor`;
  const notInvited = rows?.filter((r) => r.hasContract && !r.accountId) ?? [];
  const withEmail = notInvited.filter((r) => r.email);
  const dirty = JSON.stringify(settings) !== JSON.stringify(draft);

  return (
    <>
      <PageHeader
        title="Mina sidor"
        description={`Hyresgästernas egna sidor för ${active.companyName}. Där ser de sina avier och vad som är betalt, laddar ner avtalet, gör felanmälan och läser era meddelanden. De loggar in med en länk som skickas till deras e-post.`}
      />
      <div className="mb-4 space-y-3">
        <ErrorNote message={error ? errorsOutside(error, []) : null} />
        {notice && (
          <div className="rounded-md bg-good-soft px-3 py-2.5 text-[13px] text-good" role="status">
            {notice}
          </div>
        )}
      </div>

      {draft && (
        <Card className="mb-6 space-y-4 p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="text-[14px] font-semibold">Inställningar</div>
              <div className="text-[12.5px] text-ink-3">{settings?.enabled ? 'Mina sidor är påslaget för bolaget.' : 'Mina sidor är avstängt. Ingen hyresgäst kan logga in.'}</div>
            </div>
            <Badge tone={settings?.enabled ? 'good' : 'neutral'}>{settings?.enabled ? 'Påslaget' : 'Avstängt'}</Badge>
          </div>
          <div className="grid grid-cols-1 gap-3 lg:grid-cols-3">
            <Toggle checked={draft.enabled} onChange={(v) => setDraft({ ...draft, enabled: v })} label="Mina sidor är påslaget" hint="Stängs det av loggas alla hyresgäster ut direkt." />
            <Toggle checked={draft.allowFaultReports} onChange={(v) => setDraft({ ...draft, allowFaultReports: v })} label="Felanmälan på Mina sidor" hint="Blir ärenden under Felanmälan, kopplade till hyresgästen." />
            <Toggle checked={draft.allowContactUpdate} onChange={(v) => setDraft({ ...draft, allowContactUpdate: v })} label="Hyresgästen får ändra e-post och telefon" hint="Ändringen loggas på kunden." />
          </div>
          <Field label="Välkomsttext" hint="Visas överst på hyresgästens startsida. Lämna tomt för en standardtext.">
            <TextArea rows={2} maxLength={2000} value={draft.welcomeText ?? ''} onChange={(e) => setDraft({ ...draft, welcomeText: e.target.value })} disabled={!editable} />
          </Field>
          {editable && (
            <div className="flex flex-wrap items-center gap-3">
              <Button onClick={saveSettings} disabled={busy || !dirty}>
                Spara inställningar
              </Button>
              {settings?.enabled && (
                <span className="text-[12.5px] text-ink-3">
                  Adress till hyresgästerna: <span className="font-mono text-ink-2">{loginUrl}</span>
                </span>
              )}
            </div>
          )}
        </Card>
      )}

      <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-[15px] font-semibold">Hyresgäster</h2>
          <p className="text-[12.5px] text-ink-3">Hyresgäster med gällande avtal, och alla som har ett konto.</p>
        </div>
        {editable && settings?.enabled && withEmail.length > 0 && (
          <Button onClick={() => setConfirmAll(true)} disabled={busy}>
            Bjud in alla ({withEmail.length})
          </Button>
        )}
      </div>
      <Table head={['Hyresgäst', 'Objekt', 'E-post', 'Status', 'Senast inloggad', '']} empty={rows ? 'Inga hyresgäster med gällande avtal.' : 'Laddar…'}>
        {rows?.map((r) => {
          const st = r.status ? STATUS[r.status] : null;
          return (
            <tr key={r.customerId}>
              <Td className="font-medium">
                {r.name}
                <span className="ml-1.5 text-[12px] font-normal text-ink-3 tabular">{r.customerNr}</span>
              </Td>
              <Td className="text-ink-2">{r.objects || '–'}</Td>
              <Td className="text-ink-2">{r.accountEmail ?? r.email ?? <span className="text-warn">Saknar e-post</span>}</Td>
              <Td sortValue={r.status ?? ''}>{st ? <Badge tone={st.tone}>{st.label}</Badge> : <span className="text-[12.5px] text-ink-3">Inte inbjuden</span>}</Td>
              <Td className="text-ink-2" sortValue={r.lastLoginAt ?? ''}>{r.lastLoginAt ? formatDateTime(r.lastLoginAt) : '–'}</Td>
              <Td className="text-right">
                {editable && settings?.enabled && (
                  <div className="flex justify-end gap-1">
                    {!r.accountId && (
                      <Button
                        size="sm"
                        variant="secondary"
                        onClick={() => {
                          setInviting(r);
                          setInviteEmail(r.email ?? '');
                          setInviteError(null);
                        }}
                      >
                        Bjud in
                      </Button>
                    )}
                    {r.accountId && r.status !== 'disabled' && (
                      <Button size="sm" variant="ghost" disabled={busy} onClick={() => run(() => api(`/portal-admin/accounts/${r.accountId}/resend`, { method: 'POST' }), `Ny inloggningslänk skickad till ${r.accountEmail}.`)}>
                        Skicka länk
                      </Button>
                    )}
                    {r.accountId && r.status !== 'disabled' && (
                      <Button size="sm" variant="ghost" disabled={busy} onClick={() => run(() => api(`/portal-admin/accounts/${r.accountId}`, { method: 'PATCH', body: { status: 'disabled' } }), `${r.name} är spärrad och utloggad.`)}>
                        Spärra
                      </Button>
                    )}
                    {r.accountId && r.status === 'disabled' && (
                      <Button size="sm" variant="ghost" disabled={busy} onClick={() => run(() => api(`/portal-admin/accounts/${r.accountId}`, { method: 'PATCH', body: { status: 'active' } }), `${r.name} kan logga in igen.`)}>
                        Öppna
                      </Button>
                    )}
                  </div>
                )}
              </Td>
            </tr>
          );
        })}
      </Table>

      <Dialog open={!!inviting} onClose={() => setInviting(null)} title={inviting ? `Bjud in ${inviting.name}` : ''}>
        <div className="space-y-4">
          <p className="text-[13px] text-ink-2">Hyresgästen får ett e-postmeddelande med en länk till Mina sidor. Länken gäller i 14 dagar. Därefter loggar de in med sin e-postadress.</p>
          <Field label="E-postadress" error={inviteError?.fields.find((f) => f.path === 'email')?.message} hint="Normalt hyresgästens e-post. Den används för inloggningen.">
            <Input type="email" value={inviteEmail} onChange={(e) => setInviteEmail(e.target.value)} />
          </Field>
          <ErrorNote message={errorsOutside(inviteError, ['email'])} />
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setInviting(null)}>
              Avbryt
            </Button>
            <Button onClick={invite}>Skicka inbjudan</Button>
          </div>
        </div>
      </Dialog>

      <Dialog open={confirmAll} onClose={() => setConfirmAll(false)} title="Bjud in alla">
        <div className="space-y-4 text-[13px]">
          <p className="text-ink-2">
            {withEmail.length} {withEmail.length === 1 ? 'hyresgäst' : 'hyresgäster'} med gällande avtal får en inbjudan med e-post.
            {notInvited.length > withEmail.length && ` ${notInvited.length - withEmail.length} saknar e-post och hoppas över.`}
          </p>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setConfirmAll(false)}>
              Avbryt
            </Button>
            <Button
              disabled={busy}
              onClick={async () => {
                setConfirmAll(false);
                await run(async () => {
                  const r = await api<{ invited: number; failed: number; missingEmail: string[] }>('/portal-admin/invite-all', { method: 'POST' });
                  setNotice(`${r.invited} inbjudningar skickade.${r.failed ? ` ${r.failed} kunde inte skickas.` : ''}${r.missingEmail.length ? ` ${r.missingEmail.length} saknar e-post.` : ''}`);
                });
              }}
            >
              Skicka inbjudningar
            </Button>
          </div>
        </div>
      </Dialog>
    </>
  );
}

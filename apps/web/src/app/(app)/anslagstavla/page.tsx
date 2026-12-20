'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { Chip, TextArea, Toggle } from '@/components/message-parts';
import { Badge, Button, Card, Dialog, ErrorNote, Field, Input, PageHeader, Select, cx, formatDateTime } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { Notice, NOTICE_STATE, NoticeState } from '@/lib/messages';
import { useSession } from '@/lib/session';

type Filter = 'current' | NoticeState | 'all';

interface Draft {
  id: string | null;
  propertyId: string;
  title: string;
  body: string;
  pinned: boolean;
  publishFrom: string;
  publishUntil: string;
}

const todayStr = () => new Date().toLocaleDateString('sv-SE');
const empty = (): Draft => ({ id: null, propertyId: '', title: '', body: '', pinned: false, publishFrom: todayStr(), publishUntil: '' });

/** Anslagstavlan: anslag som hyresgästerna ser på Mina sidor. */
export default function NoticeBoardPage() {
  const { active, can, version } = useSession();
  const [rows, setRows] = useState<Notice[] | null>(null);
  const [properties, setProperties] = useState<{ id: string; name: string }[]>([]);
  const [filter, setFilter] = useState<Filter>('current');
  const [draft, setDraft] = useState<Draft | null>(null);
  const [remove, setRemove] = useState<Notice | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const [portalOn, setPortalOn] = useState<boolean | null>(null);

  const load = useCallback(() => api<Notice[]>('/notices').then(setRows), []);
  useEffect(() => {
    load();
    api<{ id: string; name: string }[]>('/properties').then(setProperties);
    setPortalOn(null);
    api<{ enabled: boolean }>('/portal-admin/settings').then((r) => setPortalOn(r.enabled), () => setPortalOn(null));
  }, [load, version]);

  const editable = !!active && can('message.send');
  const list = (rows ?? []).filter((n) => (filter === 'all' ? true : filter === 'current' ? n.state !== 'expired' : n.state === filter));
  const count = (f: Filter) => (rows ?? []).filter((n) => (f === 'all' ? true : f === 'current' ? n.state !== 'expired' : n.state === f)).length;
  const portalOff = !!active && portalOn === false;

  function edit(n: Notice) {
    setError(null);
    setDraft({ id: n.id, propertyId: n.propertyId ?? '', title: n.title, body: n.body, pinned: n.pinned, publishFrom: n.publishFrom, publishUntil: n.publishUntil ?? '' });
  }

  async function save() {
    if (!draft) return;
    setBusy(true);
    setError(null);
    const body = {
      propertyId: draft.propertyId || null,
      title: draft.title,
      body: draft.body,
      pinned: draft.pinned,
      publishFrom: draft.publishFrom,
      publishUntil: draft.publishUntil || null,
    };
    try {
      if (draft.id) await api(`/notices/${draft.id}`, { method: 'PATCH', body });
      else await api('/notices', { method: 'POST', body });
      setDraft(null);
      await load();
    } catch (e) {
      setError(e as ApiError);
    } finally {
      setBusy(false);
    }
  }

  async function act(n: Notice, kind: 'end' | 'delete') {
    setBusy(true);
    setError(null);
    try {
      if (kind === 'end') await api(`/notices/${n.id}/end`, { method: 'POST', companyId: n.companyId });
      else await api(`/notices/${n.id}`, { method: 'DELETE', companyId: n.companyId });
      setRemove(null);
      await load();
    } catch (e) {
      setError(e as ApiError);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <PageHeader
        title="Anslagstavla"
        description="Anslag som hyresgästerna ser när de loggar in på Mina sidor, till exempel om städdag, tvättstugan eller julstängt. Ett anslag kan gälla hela bolaget eller en fastighet."
        actions={
          editable && (
            <Button
              onClick={() => {
                setError(null);
                setDraft(empty());
              }}
            >
              Nytt anslag
            </Button>
          )
        }
      />
      {!active && <p className="mb-3 text-[12px] text-ink-3">Välj ett bolag för att sätta upp ett anslag. Listan visar hela koncernen.</p>}
      {portalOff && (
        <div className="mb-4 rounded-md bg-warn-soft px-3 py-2 text-[13px] text-warn">
          Mina sidor är avstängt för {active?.companyName}, så hyresgästerna ser inte anslagen än. Slå på det under{' '}
          <Link href="/hyresgastportal" className="underline">
            Mina sidor
          </Link>
          .
        </div>
      )}
      <ErrorNote message={!draft && !remove && error ? error.message : null} />

      <div className="mb-3 flex flex-wrap gap-1">
        {(
          [
            ['current', 'Aktuella'],
            ['active', 'Visas nu'],
            ['upcoming', 'Kommande'],
            ['expired', 'Avslutade'],
            ['all', 'Alla'],
          ] as [Filter, string][]
        ).map(([f, label]) => (
          <Chip key={f} active={filter === f} onClick={() => setFilter(f)}>
            {label} {count(f)}
          </Chip>
        ))}
      </div>

      {rows && !list.length ? (
        <Card className="px-4 py-10 text-center text-[13px] text-ink-3">{rows.length ? 'Inga anslag i den här vyn.' : 'Anslagstavlan är tom. Sätt upp ett anslag så syns det för hyresgästerna på Mina sidor.'}</Card>
      ) : (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          {list.map((n) => {
            const own = editable && active?.companyId === n.companyId;
            return (
              <Card key={n.id} className={cx('flex flex-col p-4', n.state === 'expired' && 'opacity-70')}>
                <div className="flex flex-wrap items-center gap-1.5">
                  <Badge tone={NOTICE_STATE[n.state].tone}>{NOTICE_STATE[n.state].label}</Badge>
                  {n.pinned && <Badge tone="accent">Fäst överst</Badge>}
                  <span className="text-[12px] text-ink-3">{n.propertyName ?? 'Alla fastigheter'}</span>
                  {!active && <span className="text-[12px] text-ink-3">· {n.companyName}</span>}
                </div>
                <h3 className="mt-2 text-[15px] font-semibold text-ink">{n.title}</h3>
                <p className="mt-1 line-clamp-6 whitespace-pre-wrap text-[13px] leading-relaxed text-ink-2">{n.body}</p>
                <div className="mt-auto pt-3 text-[12px] text-ink-3">
                  {n.publishUntil ? `${n.publishFrom} – ${n.publishUntil}` : `Från ${n.publishFrom}, tills vidare`}
                  {n.createdByName && ` · ${n.createdByName}`} · ändrat {formatDateTime(n.updatedAt)}
                </div>
                {own && (
                  <div className="mt-2 flex flex-wrap gap-1 border-t border-line pt-2">
                    <Button size="sm" variant="ghost" onClick={() => edit(n)}>
                      Ändra
                    </Button>
                    {n.state !== 'expired' && (
                      <Button size="sm" variant="ghost" onClick={() => act(n, 'end')} disabled={busy}>
                        Ta ner
                      </Button>
                    )}
                    <Button size="sm" variant="ghost" onClick={() => { setError(null); setRemove(n); }}>
                      Ta bort
                    </Button>
                  </div>
                )}
              </Card>
            );
          })}
        </div>
      )}

      <Dialog open={!!draft} onClose={() => setDraft(null)} title={draft?.id ? 'Ändra anslag' : 'Nytt anslag'} wide>
        {draft && (
          <div className="space-y-3">
            <Field label="Rubrik">
              <Input value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} placeholder="Städdag lördag 12 april" />
            </Field>
            <Field label="Text">
              <TextArea rows={7} value={draft.body} onChange={(e) => setDraft({ ...draft, body: e.target.value })} placeholder="Välkommen till gemensam städdag på gården kl. 10–13. Vi bjuder på fika." />
            </Field>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <Field label="Visas för">
                <Select value={draft.propertyId} onChange={(e) => setDraft({ ...draft, propertyId: e.target.value })}>
                  <option value="">Alla fastigheter</option>
                  {properties.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="Visas från">
                <Input type="date" value={draft.publishFrom} onChange={(e) => setDraft({ ...draft, publishFrom: e.target.value })} />
              </Field>
              <Field label="Sista dag" hint="Tomt = tills vidare">
                <Input type="date" value={draft.publishUntil} onChange={(e) => setDraft({ ...draft, publishUntil: e.target.value })} />
              </Field>
            </div>
            <Toggle checked={draft.pinned} onChange={(v) => setDraft({ ...draft, pinned: v })} label="Fäst överst" hint="Viktiga anslag visas först." />
            <p className="text-[12px] text-ink-3">Hyresgäster ser anslag för hela bolaget och för de fastigheter där de hyr just nu.</p>
            {error && <ErrorNote message={error.fields.length ? error.fields.map((f) => f.message).join('. ') : error.message} />}
            <div className="flex justify-end gap-2 pt-1">
              <Button variant="ghost" onClick={() => setDraft(null)}>
                Avbryt
              </Button>
              <Button onClick={save} disabled={busy || !draft.title.trim() || !draft.body.trim()}>
                {busy ? 'Sparar…' : draft.id ? 'Spara' : 'Sätt upp'}
              </Button>
            </div>
          </div>
        )}
      </Dialog>

      <Dialog open={!!remove} onClose={() => setRemove(null)} title="Ta bort anslaget">
        {remove && (
          <div className="space-y-3 text-[13px]">
            <p className="text-ink-2">
              &quot;{remove.title}&quot; tas bort helt. Vill du bara att det slutar synas kan du i stället välja Ta ner, så finns det kvar bland avslutade anslag.
            </p>
            <ErrorNote message={error?.message ?? null} />
            <div className="flex justify-end gap-2">
              <Button variant="ghost" onClick={() => setRemove(null)}>
                Avbryt
              </Button>
              <Button variant="danger" onClick={() => act(remove, 'delete')} disabled={busy}>
                Ta bort
              </Button>
            </div>
          </div>
        )}
      </Dialog>
    </>
  );
}

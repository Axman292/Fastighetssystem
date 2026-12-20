'use client';

import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useMemo, useState } from 'react';
import { LetterPaper } from '@/components/letter-paper';
import { CheckList, Chip, MergeText, Step } from '@/components/message-parts';
import { Badge, Button, Card, Dialog, ErrorNote, Field, Input, PageHeader, Select, Stat, Table, Td, cx } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { CONTRACT_TYPE_LABEL, OBJECT_TYPE_LABEL } from '@/lib/format';
import { addressLines, BuiltInTemplate, CONTRACT_STATUS_LABEL, LetterPreview, Template } from '@/lib/messages';
import { useSession } from '@/lib/session';

const PRESETS: { label: string; types: string[] }[] = [
  { label: 'Alla', types: [] },
  { label: 'Bostäder', types: ['apartment', 'hotel_apartment'] },
  { label: 'Lokaler', types: ['commercial', 'office', 'restaurant'] },
  { label: 'Parkering och förråd', types: ['parking', 'storage'] },
];

export default function NewLetterPage() {
  return (
    <Suspense>
      <NewLetter />
    </Suspense>
  );
}

function NewLetter() {
  const router = useRouter();
  const params = useSearchParams();
  const { active, can, version } = useSession();
  const [properties, setProperties] = useState<{ id: string; name: string }[]>([]);
  const [templates, setTemplates] = useState<{ builtIn: BuiltInTemplate[]; own: Template[] }>({ builtIn: [], own: [] });

  const [name, setName] = useState('');
  const [templateId, setTemplateId] = useState('');
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [propertyIds, setPropertyIds] = useState<string[]>([]);
  const [objectTypes, setObjectTypes] = useState<string[]>([]);
  const [contractTypes, setContractTypes] = useState<string[]>([]);
  const [contractStatuses, setContractStatuses] = useState<string[]>(['current', 'notice']);
  const [customerIds, setCustomerIds] = useState<string[]>([]);

  const [preview, setPreview] = useState<LetterPreview | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [excluded, setExcluded] = useState<Set<string>>(new Set());
  const [shownId, setShownId] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);

  useEffect(() => {
    api<{ id: string; name: string }[]>('/properties').then(setProperties);
    api<{ builtIn: BuiltInTemplate[]; own: Template[] }>('/messages/templates').then(setTemplates);
    setPropertyIds([]);
  }, [version]);

  // Brev till en enda hyresgäst från hyresgästens sida: ?kund=<id>
  useEffect(() => {
    const k = params.get('kund');
    if (k) {
      setCustomerIds([k]);
      setContractStatuses([]);
    }
    const p = params.get('fastighet');
    if (p) setPropertyIds([p]);
  }, [params]);

  function chooseTemplate(key: string) {
    setTemplateId(key);
    const t = key.startsWith('builtin:') ? templates.builtIn.find((b) => `builtin:${b.key}` === key) : templates.own.find((o) => o.id === key);
    if (!t) return;
    setSubject(t.subject);
    setBody(t.body);
    if (!name.trim()) setName(`${t.name} ${new Date().toLocaleDateString('sv-SE')}`);
  }

  const criteria = useMemo(
    () => ({ propertyIds, objectTypes, contractTypes, contractStatuses, customerIds }),
    [propertyIds, objectTypes, contractTypes, contractStatuses, customerIds],
  );
  const content = useMemo(() => ({ subject, body }), [subject, body]);

  useEffect(() => {
    if (!active) return;
    setLoading(true);
    const t = setTimeout(() => {
      api<LetterPreview>('/letters/preview', { method: 'POST', body: { criteria, content } })
        .then((p) => {
          setPreview(p);
          setPreviewError(null);
        })
        .catch((e) => setPreviewError((e as ApiError).message))
        .finally(() => setLoading(false));
    }, 350);
    return () => clearTimeout(t);
  }, [criteria, content, active, version]);

  useEffect(() => setExcluded(new Set()), [criteria]);

  const rows = preview?.recipients ?? [];
  const chosen = rows.filter((r) => !excluded.has(r.customerId));
  const missing = chosen.filter((r) => !r.addressSource).length;
  const shown = rows.find((r) => r.customerId === shownId) ?? chosen[0] ?? rows[0] ?? null;
  const allChecked = rows.length > 0 && rows.every((r) => !excluded.has(r.customerId));
  const canSave = !!preview && !preview.issues.length && chosen.length > 0 && !!name.trim() && !loading;
  const single = customerIds.length > 0;

  const toggle = (id: string) =>
    setExcluded((prev) => {
      const n = new Set(prev);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  async function save() {
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ id: string }>('/letters', {
        method: 'POST',
        body: { name, criteria, content, templateId: templateId && !templateId.startsWith('builtin:') ? templateId : null, excludeCustomerIds: [...excluded] },
      });
      router.push(`/brev/${r.id}?ny=1`);
    } catch (e) {
      setError(e as ApiError);
      setBusy(false);
    }
  }

  if (!active || !can('message.send')) {
    return (
      <>
        <PageHeader title="Nytt brev" />
        <p className="text-[13px] text-ink-2">Välj ett bolag i menyn till vänster. Ett brev skrivs för ett bolag i taget.</p>
      </>
    );
  }

  const today = new Date().toLocaleDateString('sv-SE');
  return (
    <>
      <div className="mb-2 text-[12px] text-ink-3">
        <Link href="/brev" className="hover:text-ink">
          Brev
        </Link>{' '}
        / Nytt
      </div>
      <PageHeader
        title="Nytt brev"
        description={`Skriv ett brev till hyresgästerna i ${active.companyName}. Varje hyresgäst får ett eget brev med sitt namn och sin adress. Du skriver ut PDF:en och skickar med vanlig post.`}
      />

      <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-[320px_1fr]">
        <Card className="space-y-4 p-4">
          <Step n={1} title="Mottagare">
            {single ? (
              <div className="space-y-2 text-[13px]">
                <p className="text-ink-2">Brevet skrivs till {rows[0]?.name ?? 'en hyresgäst'}.</p>
                <Button size="sm" variant="secondary" onClick={() => { setCustomerIds([]); setContractStatuses(['current', 'notice']); }}>
                  Välj fler hyresgäster
                </Button>
              </div>
            ) : (
              <>
                <div>
                  <div className="mb-1.5 text-[12px] font-medium text-ink-2">Vilka hyresgäster</div>
                  <CheckList options={CONTRACT_STATUS_LABEL} selected={contractStatuses} onChange={setContractStatuses} allLabel="Alla med avtal" />
                </div>
                <div>
                  <div className="mb-1.5 text-[12px] font-medium text-ink-2">Fastigheter</div>
                  <CheckList options={Object.fromEntries(properties.map((p) => [p.id, p.name]))} selected={propertyIds} onChange={setPropertyIds} allLabel="Alla fastigheter" />
                </div>
                <div>
                  <div className="mb-1.5 text-[12px] font-medium text-ink-2">Objekttyper</div>
                  <div className="mb-2 flex flex-wrap gap-1">
                    {PRESETS.map((p) => (
                      <Chip key={p.label} active={sameSet(objectTypes, p.types)} onClick={() => setObjectTypes(p.types)}>
                        {p.label}
                      </Chip>
                    ))}
                  </div>
                  <CheckList options={OBJECT_TYPE_LABEL} selected={objectTypes} onChange={setObjectTypes} allLabel="Alla objekttyper" />
                </div>
                <div>
                  <div className="mb-1.5 text-[12px] font-medium text-ink-2">Avtalstyper</div>
                  <CheckList options={CONTRACT_TYPE_LABEL} selected={contractTypes} onChange={setContractTypes} allLabel="Alla avtalstyper" />
                </div>
              </>
            )}
          </Step>
          <Step n={2} title="Adress">
            <p className="text-[12px] leading-relaxed text-ink-3">
              Brevet går till hyresgästens adress. Saknas den används adressen till lägenheten eller lokalen de hyr, med fastighetens postnummer och ort.
            </p>
          </Step>
        </Card>

        <section className="min-w-0 space-y-4">
          <Card className="space-y-4 p-4">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Field label="Mall">
                <Select value={templateId} onChange={(e) => chooseTemplate(e.target.value)}>
                  <option value="">Ingen mall, skriv fritt</option>
                  <optgroup label="Färdiga mallar">
                    {templates.builtIn.map((t) => (
                      <option key={t.key} value={`builtin:${t.key}`}>
                        {t.name}
                      </option>
                    ))}
                  </optgroup>
                  {templates.own.filter((t) => t.active && t.companyId === active.companyId && t.body).length > 0 && (
                    <optgroup label="Egna mallar">
                      {templates.own
                        .filter((t) => t.active && t.companyId === active.companyId && t.body)
                        .map((t) => (
                          <option key={t.id} value={t.id}>
                            {t.name}
                          </option>
                        ))}
                    </optgroup>
                  )}
                </Select>
              </Field>
              <Field label="Namn på brevet" hint="Syns bara här i systemet">
                <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Stambyte Kornet, mars" />
              </Field>
            </div>
            <Field label="Rubrik">
              <MergeText single value={subject} onChange={setSubject} fields={preview?.fields ?? []} />
            </Field>
            <Field label="Brevets text">
              <MergeText value={body} onChange={setBody} fields={preview?.fields ?? []} rows={12} />
            </Field>
            <p className="text-[12px] text-ink-3">
              Klamrarna fylls i för varje hyresgäst, till exempel blir <span className="font-mono">{'{namn}'}</span> hyresgästens namn. Mallarna är samma som i Utskick.
            </p>
            {/\[[^\]]+\]/.test(subject + body) && (
              <div className="rounded-md bg-warn-soft px-3 py-2 text-[13px] text-warn">Texten innehåller fortfarande platshållare inom [hakparenteser]. Byt ut dem innan du skriver ut.</div>
            )}
          </Card>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Stat label="Brev" value={preview ? chosen.length : '–'} sub={preview && excluded.size ? `${excluded.size} bortvalda` : undefined} />
            <Stat label="Saknar adress" value={preview ? missing : '–'} sub={missing ? 'Fyll i adressen på hyresgästen' : 'Alla har adress'} />
          </div>

          {previewError && <ErrorNote message={previewError} />}
          {preview && preview.issues.length > 0 && (subject || body) && <ErrorNote message={preview.issues.join('. ')} />}

          {shown && preview && (
            <Card className="p-4">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-y-2">
                <div className="text-[13px] font-semibold">Så ser brevet ut för {shown.name}</div>
                {rows.length > 1 && <span className="text-[12px] text-ink-3">Klicka på en hyresgäst i listan för att se deras brev</span>}
              </div>
              <div className="rounded-md bg-subtle p-4">
                <LetterPaper company={preview.company} name={shown.name} address={shown.address} subject={shown.subject} body={shown.body} date={today} customerNr={shown.customerNr} />
              </div>
            </Card>
          )}

          {preview && (
            <div className={cx('transition-opacity', loading && 'opacity-60')}>
              <div className="mb-2 flex justify-end text-[12px] text-ink-3">{loading ? 'Räknar…' : `${chosen.length} av ${rows.length} valda`}</div>
              <Table
                head={[
                  <input
                    key="all"
                    type="checkbox"
                    aria-label="Välj alla"
                    className="size-4 accent-[var(--color-brand)]"
                    checked={allChecked}
                    onChange={() => setExcluded(allChecked ? new Set(rows.map((r) => r.customerId)) : new Set())}
                  />,
                  'Hyresgäst',
                  'Hyr',
                  'Adress',
                ]}
                empty="Inga hyresgäster matchar urvalet."
              >
                {rows.map((r) => {
                  const on = !excluded.has(r.customerId);
                  return (
                    <tr
                      key={r.customerId}
                      className={cx('cursor-pointer hover:bg-subtle/50', !on && 'text-ink-3', shown?.customerId === r.customerId && 'bg-subtle/60')}
                      onClick={() => setShownId(r.customerId)}
                    >
                      <Td className="w-10">
                        <input
                          type="checkbox"
                          aria-label={`Välj ${r.name}`}
                          className="size-4 accent-[var(--color-brand)]"
                          checked={on}
                          onClick={(e) => e.stopPropagation()}
                          onChange={() => toggle(r.customerId)}
                        />
                      </Td>
                      <Td>
                        <span className={cx('font-medium', on && 'text-ink')}>{r.name}</span>
                        <div className="text-[12px] text-ink-3">Kund {r.customerNr}</div>
                      </Td>
                      <Td className="text-ink-2">
                        {r.objects.join(', ')}
                        <div className="text-[12px] text-ink-3">{r.properties.join(', ')}</div>
                      </Td>
                      <Td className="text-[12.5px]">
                        {r.addressSource ? (
                          <>
                            <span className="text-ink-2">{addressLines(r.address).join(', ')}</span>
                            {r.addressSource === 'object' && <div className="text-[11.5px] text-ink-3">Objektets adress</div>}
                          </>
                        ) : (
                          <Badge tone="warn">Adress saknas</Badge>
                        )}
                      </Td>
                    </tr>
                  );
                })}
              </Table>
            </div>
          )}

          <div className="flex justify-end gap-2">
            <Link href="/brev">
              <Button variant="ghost">Avbryt</Button>
            </Link>
            <Button disabled={!canSave} onClick={() => setConfirm(true)}>
              Skapa {chosen.length} brev
            </Button>
          </div>
          {!name.trim() && preview && rows.length > 0 && <p className="-mt-2 text-right text-[12px] text-ink-3">Ge brevet ett namn för att kunna skapa det.</p>}
        </section>
      </div>

      <Dialog open={confirm} onClose={() => setConfirm(false)} title="Skapa brevet">
        <div className="space-y-3 text-[13px]">
          <p className="text-ink-2">
            {chosen.length} brev sparas och loggas på hyresgästerna. Därefter hämtar du PDF:en och skriver ut. Inget skickas automatiskt.
          </p>
          {missing > 0 && (
            <p className="text-warn">
              {missing} {missing === 1 ? 'hyresgäst saknar' : 'hyresgäster saknar'} adress. Deras brev märks med &quot;Adress saknas&quot; så att de inte postas av misstag.
            </p>
          )}
          {error && <ErrorNote message={error.fields.length ? error.fields.map((f) => f.message).join('. ') : error.message} />}
          <div className="flex justify-end gap-2 pt-1">
            <Button variant="ghost" onClick={() => setConfirm(false)}>
              Avbryt
            </Button>
            <Button onClick={save} disabled={busy}>
              {busy ? 'Sparar…' : 'Skapa brev'}
            </Button>
          </div>
        </div>
      </Dialog>
    </>
  );
}

function sameSet(a: string[], b: string[]) {
  return a.length === b.length && a.every((x) => b.includes(x));
}

'use client';

import Link from 'next/link';
import { ChangeEvent, FormEvent, use, useCallback, useEffect, useRef, useState } from 'react';
import { Button, Card, ErrorNote, Field, Input, PageHeader, cx } from '@/components/ui';
import { api, ApiError, Company, errorsOutside } from '@/lib/api';
import { useSession } from '@/lib/session';
import { COMPANY_COLORS, companyColor } from '@/lib/company-color';
import { CompanyMark } from '@/components/company-mark';
import { SectionHeader } from '@/components/edit-form';

/**
 * Fakturans utseende per bolag: logotyp överst till vänster, accentfärg,
 * kontaktuppgifter i sidfoten och ett meddelande på alla avier. Till höger
 * visas en exempel-PDF som ändras medan man väljer, innan något sparas.
 */

type Kind = 'rent_notice' | 'invoice' | 'credit_note' | 'reminder';
const KINDS: { key: Kind; label: string }[] = [
  { key: 'rent_notice', label: 'Hyresavi' },
  { key: 'invoice', label: 'Faktura' },
  { key: 'credit_note', label: 'Kreditfaktura' },
  { key: 'reminder', label: 'Påminnelse' },
];

const SIZES = [
  { key: 'small', label: 'Liten' },
  { key: 'medium', label: 'Mellan' },
  { key: 'large', label: 'Stor' },
] as const;

/** Bolagsfärgerna i ljust läge, samma som på PDF:en (som alltid är ljus). */
const PDF_HEX: Record<string, string> = {
  gron: '#2e6b52',
  terrakotta: '#b0502f',
  skiffer: '#46618a',
  guld: '#9c6f12',
  rosa: '#a3466a',
  petrol: '#1d6b74',
  oliv: '#63721f',
  grafit: '#5a625e',
};

interface Settings {
  invoiceAccent: string;
  invoiceLogoSize: 'small' | 'medium' | 'large';
  invoiceShowName: boolean;
  invoicePhone: string;
  invoiceWebsite: string;
  invoiceMessage: string;
  invoiceFooter: string;
}

const fromCompany = (c: Company): Settings => ({
  invoiceAccent: c.invoiceAccent ?? 'company',
  invoiceLogoSize: c.invoiceLogoSize ?? 'medium',
  invoiceShowName: c.invoiceShowName ?? true,
  invoicePhone: c.invoicePhone ?? '',
  invoiceWebsite: c.invoiceWebsite ?? '',
  invoiceMessage: c.invoiceMessage ?? '',
  invoiceFooter: c.invoiceFooter ?? '',
});

const TEXTAREA =
  'w-full rounded-md border border-line-strong bg-surface px-2.5 py-1.5 text-[13px] text-ink placeholder:text-ink-3 transition-colors hover:border-ink-3/60 focus:border-accent focus:outline-none focus:ring-[3px] focus:ring-accent/20 disabled:cursor-not-allowed disabled:bg-subtle disabled:text-ink-3';

export default function InvoiceAppearancePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const { can } = useSession();
  const [company, setCompany] = useState<Company | null>(null);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [kind, setKind] = useState<Kind>('rent_notice');

  useEffect(() => {
    api<Company>(`/companies/${id}`)
      .then((c) => {
        setCompany(c);
        setSettings(fromCompany(c));
      })
      .catch((e: ApiError) => setLoadError(e.message));
  }, [id]);

  if (loadError) return <ErrorNote message={loadError} />;
  if (!company || !settings) return null;

  const editable = can('company.write', id);
  const dirty = JSON.stringify(settings) !== JSON.stringify(fromCompany(company));
  const set = <K extends keyof Settings>(k: K, v: Settings[K]) => {
    setSaved(false);
    setSettings({ ...settings, [k]: v });
  };
  const fe = (p: string) => error?.fields.find((f) => f.path === p)?.message;

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!settings) return;
    setBusy(true);
    setError(null);
    try {
      const c = await api<Company>(`/companies/${id}`, { method: 'PATCH', body: settings });
      setCompany(c);
      setSettings(fromCompany(c));
      setSaved(true);
    } catch (err) {
      setError(err as ApiError);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <div className="mb-2 text-[12px] text-ink-3">
        <Link href="/bolag" className="hover:text-ink">
          Bolag
        </Link>{' '}
        /{' '}
        <Link href={`/bolag/${id}`} className="hover:text-ink">
          {company.name}
        </Link>{' '}
        / Fakturans utseende
      </div>
      <PageHeader
        title={
          <span className="flex items-center gap-3">
            <CompanyMark name={company.name} shortName={company.shortName} color={company.color} size={34} />
            Fakturans utseende
          </span>
        }
        description={`Logotyp, färg och texter på hyresavier, fakturor, kreditfakturor och påminnelser från ${company.name}.`}
      />
      <div className="grid grid-cols-1 items-start gap-6 xl:grid-cols-[minmax(0,1fr)_minmax(420px,560px)]">
        <form onSubmit={submit} className="space-y-8">
          <fieldset disabled={!editable} className="space-y-8">
            <LogoSection company={company} editable={editable} onChanged={setCompany} settings={settings} set={set} />

            <section>
              <SectionHeader title="Färg" description="En färgad list överst, linjen under rubrikerna och kanten på betalningsrutan. Texten och OCR-numret är alltid svarta." />
              <Card className="p-5">
                <AccentPicker company={company} value={settings.invoiceAccent} onChange={(v) => set('invoiceAccent', v)} error={fe('invoiceAccent')} />
              </Card>
            </section>

            <section>
              <SectionHeader title="Kontaktuppgifter i sidfoten" description="Visas längst ned på varje sida tillsammans med bolagets adress, org.nr, F-skatt och bankgiro." />
              <Card className="space-y-4 p-5">
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <Field label="Telefon" error={fe('invoicePhone')}>
                    <Input value={settings.invoicePhone} maxLength={40} onChange={(e) => set('invoicePhone', e.target.value)} placeholder="040-12 34 56" />
                  </Field>
                  <Field label="Webbplats" error={fe('invoiceWebsite')}>
                    <Input value={settings.invoiceWebsite} maxLength={100} onChange={(e) => set('invoiceWebsite', e.target.value)} placeholder="www.exempel.se" />
                  </Field>
                </div>
                <Field label="Text längst ned på sidan" error={fe('invoiceFooter')} hint="En rad i mitten under sidfoten, till exempel styrelsens säte.">
                  <Input value={settings.invoiceFooter} maxLength={500} onChange={(e) => set('invoiceFooter', e.target.value)} placeholder="Styrelsens säte: Malmö" />
                </Field>
                <FromCompany company={company} />
              </Card>
            </section>

            <section>
              <SectionHeader title="Meddelande på avier och fakturor" description="Skrivs under summan på alla hyresavier och fakturor. En avisering med eget meddelande använder det i stället." />
              <Card className="p-5">
                <Field label="Meddelande" error={fe('invoiceMessage')} hint={`${settings.invoiceMessage.length} av 600 tecken.`}>
                  <textarea
                    className={TEXTAREA}
                    rows={3}
                    maxLength={600}
                    value={settings.invoiceMessage}
                    onChange={(e) => set('invoiceMessage', e.target.value)}
                    placeholder="Till exempel: Felanmälan gör du på www.exempel.se/felanmalan eller på 040-12 34 56."
                  />
                </Field>
              </Card>
            </section>
          </fieldset>

          {editable && (
            <div className="sticky bottom-0 z-10 -mx-1 flex items-center justify-end gap-3 border-t border-line bg-canvas/95 px-1 py-3 backdrop-blur">
              {dirty && !saved && <span className="text-[12px] text-ink-3">Ändringarna är inte sparade</span>}
              {saved && !dirty && <span className="text-[12px] text-good">Sparat. Nya avier och fakturor får det nya utseendet.</span>}
              <ErrorNote message={errorsOutside(error, ['invoiceAccent', 'invoicePhone', 'invoiceWebsite', 'invoiceFooter', 'invoiceMessage'])} />
              <Button type="button" variant="ghost" disabled={!dirty || busy} onClick={() => (setSettings(fromCompany(company)), setError(null))}>
                Ångra
              </Button>
              <Button type="submit" disabled={busy || !dirty}>
                Spara
              </Button>
            </div>
          )}
        </form>

        <Preview companyId={id} kind={kind} setKind={setKind} settings={settings} logoVersion={company.invoiceLogoUpdatedAt ?? ''} />
      </div>
    </>
  );
}

function LogoSection({
  company,
  editable,
  onChanged,
  settings,
  set,
}: {
  company: Company;
  editable: boolean;
  onChanged: (c: Company) => void;
  settings: Settings;
  set: <K extends keyof Settings>(k: K, v: Settings[K]) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const hasLogo = !!company.invoiceLogoName;

  async function upload(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setError(null);
    if (file.size > 2 * 1024 * 1024) {
      setError('Bilden är större än 2 MB. Spara den i mindre storlek och försök igen.');
      return;
    }
    setBusy(true);
    try {
      const fd = new FormData();
      fd.append('file', file);
      const res = await fetch(`/api/companies/${company.id}/logo`, { method: 'POST', body: fd, credentials: 'same-origin' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.message ?? 'Logotypen kunde inte laddas upp');
      onChanged(data as Company);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    setError(null);
    setBusy(true);
    try {
      onChanged(await api<Company>(`/companies/${company.id}/logo`, { method: 'DELETE' }));
    } catch (err) {
      setError((err as ApiError).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section>
      <SectionHeader title="Logotyp" description="Visas överst till vänster. Utan logotyp skrivs bolagets namn och adress där i stället." />
      <Card className="p-5">
        <div className="flex flex-col gap-5 sm:flex-row sm:items-start">
          {/* Logotypen visas på vitt, som på papperet, även i mörkt läge */}
          <div className="flex h-[96px] w-full shrink-0 items-center justify-center rounded-md border border-line bg-[var(--color-paper)] p-3 sm:w-[220px]" data-testid="logo-preview">
            {hasLogo ? (
              <img src={`/api/companies/${company.id}/logo?v=${encodeURIComponent(company.invoiceLogoUpdatedAt ?? '')}`} alt={`Logotyp för ${company.name}`} className="max-h-full max-w-full object-contain" />
            ) : (
              <span className="text-center text-[12px] text-[var(--color-paper-ink)]">Ingen logotyp ännu</span>
            )}
          </div>
          <div className="min-w-0 flex-1 space-y-3">
            {hasLogo && <div className="truncate text-[12.5px] text-ink-2">{company.invoiceLogoName}</div>}
            <div className="flex flex-wrap gap-2">
              <input ref={input} type="file" accept="image/png,image/jpeg" className="sr-only" onChange={upload} aria-label="Välj logotyp" />
              <Button type="button" variant="secondary" disabled={!editable || busy} onClick={() => input.current?.click()}>
                {busy ? 'Laddar upp …' : hasLogo ? 'Byt logotyp' : 'Ladda upp logotyp'}
              </Button>
              {hasLogo && (
                <Button type="button" variant="ghost" disabled={!editable || busy} onClick={remove}>
                  Ta bort
                </Button>
              )}
            </div>
            <p className="text-[12px] leading-snug text-ink-3">PNG eller JPG, högst 2 MB. Bäst blir en PNG med genomskinlig bakgrund, minst 600 bildpunkter bred. Logotypen sparas direkt.</p>
            {error && (
              <p role="alert" className="text-[12px] text-bad">
                {error}
              </p>
            )}
          </div>
        </div>

        <div className={cx('mt-5 grid grid-cols-1 gap-4 border-t border-line pt-4 sm:grid-cols-2', !hasLogo && 'opacity-60')}>
          <div>
            <div className="mb-1.5 text-[12.5px] font-medium text-ink-2">Storlek</div>
            <div className="inline-flex rounded-md bg-subtle p-0.5" role="radiogroup" aria-label="Logotypens storlek">
              {SIZES.map((s) => (
                <button
                  key={s.key}
                  type="button"
                  role="radio"
                  aria-checked={settings.invoiceLogoSize === s.key}
                  onClick={() => set('invoiceLogoSize', s.key)}
                  className={cx(
                    'h-7 rounded px-3 text-[12.5px] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-accent disabled:cursor-not-allowed',
                    settings.invoiceLogoSize === s.key ? 'bg-surface text-ink shadow-card' : 'text-ink-3 hover:text-ink',
                  )}
                >
                  {s.label}
                </button>
              ))}
            </div>
          </div>
          <label className="flex items-start gap-2 text-[13px] text-ink sm:pt-6">
            <input type="checkbox" className="mt-0.5 accent-[var(--color-accent)]" checked={settings.invoiceShowName} onChange={(e) => set('invoiceShowName', e.target.checked)} />
            <span>
              Skriv bolagsnamnet under logotypen
              <span className="block text-[12px] text-ink-3">Stäng av om namnet redan står i logotypen.</span>
            </span>
          </label>
        </div>
      </Card>
    </section>
  );
}

function AccentPicker({ company, value, onChange, error }: { company: Company; value: string; onChange: (v: string) => void; error?: string }) {
  const custom = value.startsWith('#');
  const [hex, setHex] = useState(custom ? value : '#1d6b74');
  useEffect(() => {
    if (value.startsWith('#')) setHex(value);
  }, [value]);
  const companyHex = PDF_HEX[company.color ?? ''] ?? PDF_HEX.gron;
  const options: { key: string; label: string; color: string | null }[] = [
    { key: 'company', label: `Bolagets färg (${COMPANY_COLORS.find((c) => c.key === company.color)?.label.toLowerCase() ?? 'grön'})`, color: companyHex },
    ...COMPANY_COLORS.filter((c) => c.key !== company.color).map((c) => ({ key: c.key, label: c.label, color: PDF_HEX[c.key] })),
    { key: 'none', label: 'Ingen färg', color: null },
  ];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2" role="radiogroup" aria-label="Fakturans färg">
        {options.map((o) => {
          const on = value === o.key;
          return (
            <button
              key={o.key}
              type="button"
              role="radio"
              aria-checked={on}
              title={o.label}
              onClick={() => onChange(o.key)}
              className="flex size-8 items-center justify-center rounded-full border border-line-strong focus-visible:outline-2 focus-visible:outline-accent disabled:cursor-not-allowed"
              style={{
                background: o.color ?? 'repeating-linear-gradient(135deg, var(--color-surface) 0 5px, var(--color-subtle) 5px 10px)',
                boxShadow: on ? `0 0 0 2px var(--color-surface), 0 0 0 4px ${o.color ?? 'var(--color-ink-3)'}` : undefined,
              }}
            >
              {on && (
                <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden>
                  <path d="M3 7.5 6 10l5-6" fill="none" stroke={o.color ? 'var(--color-paper)' : 'var(--color-ink)'} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              )}
              <span className="sr-only">{o.label}</span>
            </button>
          );
        })}
        <span className="mx-1 h-6 w-px bg-line" aria-hidden />
        <button
          type="button"
          role="radio"
          aria-checked={custom}
          onClick={() => onChange(hex)}
          className={cx(
            'flex h-8 items-center gap-2 rounded-full border px-2.5 text-[12.5px] font-medium focus-visible:outline-2 focus-visible:outline-accent disabled:cursor-not-allowed',
            custom ? 'border-accent bg-accent-soft text-ink' : 'border-line-strong text-ink-2 hover:text-ink',
          )}
        >
          <span className="size-4 rounded-full border border-line-strong" style={{ background: hex }} aria-hidden />
          Egen färg
        </button>
      </div>
      <div className="text-[12.5px] text-ink-2">
        Vald: <span className="font-medium text-ink">{custom ? `Egen färg ${value}` : options.find((o) => o.key === value)?.label ?? value}</span>
      </div>
      {custom && (
        <div className="flex flex-wrap items-end gap-3">
          <Field label="Färgkod" error={error} hint="Till exempel färgen i er logotyp. Skriv koden eller välj i rutan.">
            <div className="flex items-center gap-2">
              <input
                type="color"
                aria-label="Välj färg"
                value={/^#[0-9a-fA-F]{6}$/.test(hex) ? hex : '#1d6b74'}
                onChange={(e) => (setHex(e.target.value), onChange(e.target.value))}
                className="h-8 w-10 cursor-pointer rounded-md border border-line-strong bg-surface p-0.5"
              />
              <Input
                aria-label="Färgkod"
                className="w-[120px] font-mono"
                value={hex}
                maxLength={7}
                onChange={(e) => {
                  const v = e.target.value.trim();
                  setHex(v);
                  onChange(v.startsWith('#') ? v : `#${v}`);
                }}
              />
            </div>
          </Field>
        </div>
      )}
      {!custom && error && (
        <p role="alert" className="text-[12px] text-bad">
          {error}
        </p>
      )}
    </div>
  );
}

/** Uppgifter som hämtas från bolaget och inte ändras här. */
function FromCompany({ company }: { company: Company }) {
  const rows: [string, string | null][] = [
    ['Adress', [company.addressLine, [company.postalCode, company.city].filter(Boolean).join(' ')].filter(Boolean).join(', ') || null],
    ['Org.nr', company.orgNr],
    ['Momsreg.nr', company.vatNr],
    ['F-skatt', company.fTax ? 'Godkänd för F-skatt' : null],
    ['Bankgiro', company.bankgiro],
    ['Plusgiro', company.plusgiro],
    ['E-post', company.invoiceEmail],
  ];
  return (
    <div className="rounded-md bg-subtle px-3.5 py-3">
      <div className="mb-2 flex items-center justify-between gap-3">
        <span className="text-[12px] font-medium text-ink-2">Hämtas från bolagets uppgifter</span>
        <Link href={`/bolag/${company.id}`} className="text-[12px] font-medium text-accent hover:underline">
          Ändra under Bolag
        </Link>
      </div>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-[12.5px]">
        {rows
          .filter(([, v]) => v)
          .map(([k, v]) => (
            <div key={k} className="contents">
              <dt className="text-ink-3">{k}</dt>
              <dd className="text-ink [overflow-wrap:anywhere]">{v}</dd>
            </div>
          ))}
      </dl>
    </div>
  );
}

/** Exempel-PDF som uppdateras en kort stund efter varje ändring. */
function Preview({ companyId, kind, setKind, settings, logoVersion }: { companyId: string; kind: Kind; setKind: (k: Kind) => void; settings: Settings; logoVersion: string }) {
  const [url, setUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const key = JSON.stringify({ kind, settings, logoVersion });

  const render = useCallback(
    async (signal: AbortSignal) => {
      setLoading(true);
      setError(null);
      try {
        const res = await fetch(`/api/companies/${companyId}/invoice-preview`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ kind, settings: validForPreview(settings) }),
          credentials: 'same-origin',
          signal,
        });
        if (!res.ok) throw new Error((await res.json().catch(() => ({}))).message ?? 'Förhandsvisningen gick inte att skapa');
        const blob = await res.blob();
        setUrl((old) => {
          if (old) URL.revokeObjectURL(old);
          return URL.createObjectURL(blob);
        });
      } catch (e) {
        if ((e as Error).name !== 'AbortError') setError((e as Error).message);
      } finally {
        if (!signal.aborted) setLoading(false);
      }
    },
    // key innehåller allt som påverkar förhandsvisningen
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [companyId, key],
  );

  useEffect(() => {
    const ctrl = new AbortController();
    const t = setTimeout(() => render(ctrl.signal), 450);
    return () => {
      clearTimeout(t);
      ctrl.abort();
    };
  }, [render]);

  useEffect(() => () => setUrl((old) => (old && URL.revokeObjectURL(old), null)), []);

  return (
    <aside className="xl:sticky xl:top-6" aria-label="Förhandsvisning">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-[14px] font-semibold">Förhandsvisning</h2>
        <div className="inline-flex flex-wrap rounded-md bg-subtle p-0.5" role="tablist" aria-label="Typ av dokument">
          {KINDS.map((k) => (
            <button
              key={k.key}
              type="button"
              role="tab"
              aria-selected={kind === k.key}
              onClick={() => setKind(k.key)}
              className={cx(
                'h-7 rounded px-2.5 text-[12.5px] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-accent',
                kind === k.key ? 'bg-surface text-ink shadow-card' : 'text-ink-3 hover:text-ink',
              )}
            >
              {k.label}
            </button>
          ))}
        </div>
      </div>
      <Card className="relative overflow-hidden">
        <div className="aspect-[210/297] w-full bg-subtle">
          {url && <iframe key={url} src={`${url}#toolbar=0&navpanes=0&view=FitH`} title="Exempel-PDF" className="size-full border-0 bg-[var(--color-paper)]" data-testid="invoice-preview" />}
        </div>
        {loading && <div className="absolute right-3 top-3 rounded-full bg-surface px-2.5 py-1 text-[11.5px] text-ink-3 shadow-card">Uppdaterar …</div>}
      </Card>
      {error && <ErrorNote message={error} />}
      <div className="mt-2 flex items-center justify-between gap-3 text-[12px] text-ink-3">
        <span>Påhittad hyresgäst och belopp. Bolagets riktiga uppgifter.</span>
        {url && (
          <a href={url} target="_blank" rel="noreferrer" className="shrink-0 font-medium text-accent hover:underline">
            Öppna som PDF
          </a>
        )}
      </div>
    </aside>
  );
}

/** En halvskriven färgkod visas inte förrän den är hel, så att förhandsvisningen inte blinkar till fel. */
function validForPreview(s: Settings) {
  const { invoiceAccent, ...rest } = s;
  const accentOk = !invoiceAccent.startsWith('#') || /^#[0-9a-fA-F]{6}$/.test(invoiceAccent);
  return { ...rest, ...(accentOk ? { invoiceAccent } : {}) };
}

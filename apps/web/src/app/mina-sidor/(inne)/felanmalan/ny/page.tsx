'use client';

import { useRouter } from 'next/navigation';
import { FormEvent, useEffect, useRef, useState } from 'react';
import { PortalTitle } from '@/components/portal-frame';
import { Button, Card, ErrorNote, Field, Input, Select } from '@/components/ui';
import { TextArea } from '@/components/work-order-form';
import { ApiError } from '@/lib/api';
import { OBJECT_TYPE_LABEL } from '@/lib/format';
import { portalApi } from '@/lib/portal';

interface FormInfo {
  enabled: boolean;
  intro: string | null;
  objects: { id: string; objectNr: string; type: string; addressLine: string | null; apartmentNr: string | null; propertyName: string }[];
  categories: { value: string; label: string }[];
}

export default function NewPortalCase() {
  const router = useRouter();
  const [info, setInfo] = useState<FormInfo | null>(null);
  const [files, setFiles] = useState<File[]>([]);
  const [error, setError] = useState<ApiError | null>(null);
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    portalApi<FormInfo>('/portal/cases/form').then(setInfo, (e) => setError(e));
  }, []);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const fd = new FormData(e.currentTarget);
    fd.delete('photos');
    for (const f of files) fd.append('photos', f);
    try {
      const r = await portalApi<{ id: string }>('/portal/cases', { method: 'POST', form: fd });
      router.push(`/mina-sidor/felanmalan/${r.id}?ny=1`);
    } catch (err) {
      setError(err instanceof ApiError ? err : new ApiError(0, 'Kunde inte skicka. Kontrollera din internetanslutning och försök igen.'));
      setBusy(false);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  }

  const fe = (k: string) => error?.fields.find((f) => f.path === k)?.message;
  const outside = error && (!error.fields.length || error.fields.some((f) => f.path !== 'title' && f.path !== 'description')) ? error.message : null;

  if (info && !info.enabled) {
    return (
      <>
        <PortalTitle title="Gör en felanmälan" />
        <Card className="p-5 text-[14px] text-ink-2">Felanmälan görs just nu inte via Mina sidor. Kontakta din hyresvärd.</Card>
      </>
    );
  }
  if (info && !info.objects.length) {
    return (
      <>
        <PortalTitle title="Gör en felanmälan" />
        <Card className="p-5 text-[14px] text-ink-2">Du har inget gällande avtal att göra felanmälan på. Kontakta din hyresvärd.</Card>
      </>
    );
  }

  return (
    <>
      <PortalTitle title="Gör en felanmälan" description="Beskriv felet så skickar vi ärendet till rätt person. Du får besked här och med e-post." />
      {info?.intro && <Card className="mb-4 whitespace-pre-wrap border-l-4 border-accent p-4 text-[13.5px]">{info.intro}</Card>}
      {info && (
        <form onSubmit={submit} className="space-y-4">
          <ErrorNote message={outside} />
          <Card className="space-y-4 p-4 sm:p-5">
            {info.objects.length > 1 ? (
              <Field label="Gäller">
                <Select name="objectId" required defaultValue="" className="h-10 text-[14px]">
                  <option value="" disabled>
                    Välj lägenhet eller lokal
                  </option>
                  {info.objects.map((o) => (
                    <option key={o.id} value={o.id}>
                      {OBJECT_TYPE_LABEL[o.type] ?? 'Objekt'} {o.apartmentNr ?? o.objectNr}
                      {o.addressLine ? `, ${o.addressLine}` : ''}
                    </option>
                  ))}
                </Select>
              </Field>
            ) : (
              <input type="hidden" name="objectId" value={info.objects[0].id} />
            )}
            <Field label="Typ av fel">
              <Select name="category" defaultValue="other" className="h-10 text-[14px]">
                {info.categories.map((c) => (
                  <option key={c.value} value={c.value}>
                    {c.label}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Vad är fel?" error={fe('title')}>
              <Input name="title" required minLength={3} maxLength={200} placeholder="T.ex. Kranen i köket droppar" className="h-10 text-[14px]" />
            </Field>
            <Field label="Beskriv gärna mer" error={fe('description')}>
              <TextArea name="description" rows={4} maxLength={5000} placeholder="När började det? Hur ofta händer det?" className="text-[14px]" />
            </Field>
            <Field label="Var?">
              <Input name="location" maxLength={200} placeholder="T.ex. badrummet" className="h-10 text-[14px]" />
            </Field>
            <div>
              <span className="text-[12.5px] font-medium text-ink-2">Bilder (frivilligt, högst 5)</span>
              <input
                ref={fileRef}
                type="file"
                accept="image/*"
                multiple
                className="hidden"
                aria-label="Välj bilder"
                onChange={(e) => setFiles((cur) => [...cur, ...Array.from(e.target.files ?? [])].slice(0, 5))}
              />
              <div className="mt-1.5 flex flex-wrap items-center gap-2">
                {files.map((f, i) => (
                  <span key={i} className="inline-flex items-center gap-1 rounded bg-subtle px-2 py-1 text-[12px]">
                    {f.name.slice(0, 24)}
                    <button type="button" className="px-1 text-ink-3 hover:text-bad" onClick={() => setFiles((cur) => cur.filter((_, j) => j !== i))} aria-label="Ta bort bilden">
                      ×
                    </button>
                  </span>
                ))}
                {files.length < 5 && (
                  <Button type="button" variant="secondary" className="h-9" onClick={() => fileRef.current?.click()}>
                    Lägg till bild
                  </Button>
                )}
              </div>
            </div>
          </Card>
          <Card className="space-y-4 p-4 sm:p-5">
            <label className="flex items-start gap-2.5 text-[14px]">
              <input type="checkbox" name="masterKeyOk" value="true" className="mt-1 size-4" />
              <span>Hantverkaren får gå in med huvudnyckel om jag inte är hemma</span>
            </label>
            <Field label="Något mer vi behöver veta?" hint="T.ex. husdjur, när du är hemma eller portkod">
              <Input name="accessNote" maxLength={1000} className="h-10 text-[14px]" />
            </Field>
            <label className="flex items-start gap-2.5 text-[14px]">
              <input type="checkbox" name="urgent" value="true" className="mt-1 size-4" />
              <span>
                Det är brådskande
                <span className="block text-[12.5px] text-ink-3">Vid vattenläcka, strömavbrott, inbrott eller om du är utelåst: ring din hyresvärd eller jouren direkt.</span>
              </span>
            </label>
          </Card>
          <Button type="submit" disabled={busy} className="h-11 w-full text-[14.5px]">
            {busy ? 'Skickar…' : 'Skicka felanmälan'}
          </Button>
        </form>
      )}
    </>
  );
}

import { addressLines, LetterAddress } from '@/lib/messages';
import { cx } from './ui';

/** Ett brev som det ser ut på papper: avsändare, adressruta, rubrik och text. */
export function LetterPaper({
  company,
  name,
  address,
  subject,
  body,
  date,
  customerNr,
  bare,
  className,
}: {
  company: { name: string; addressLine?: string | null; postalCode?: string | null; city?: string | null };
  name: string;
  address: LetterAddress | null;
  subject: string;
  body: string;
  date: string;
  customerNr?: number | null;
  /** Bara datum, rubrik och text (när avsändare och adress inte är kända). */
  bare?: boolean;
  className?: string;
}) {
  const lines = addressLines(address);
  return (
    <div className={cx('mx-auto w-full max-w-[560px] rounded-md border border-line bg-surface px-7 py-8 text-ink shadow-sm', className)}>
      {bare ? (
        <div className="text-right text-[11px] text-ink-3">{date}</div>
      ) : (
      <>
      <div className="flex items-start justify-between gap-4">
        <div>
          <div className="text-[14px] font-semibold">{company.name}</div>
          <div className="text-[11px] text-ink-3">{[company.addressLine, [company.postalCode, company.city].filter(Boolean).join(' ')].filter(Boolean).join(', ')}</div>
        </div>
        <div className="text-right text-[11px] text-ink-3">
          <div>{date}</div>
          {customerNr ? <div>Kund {customerNr}</div> : null}
        </div>
      </div>
      <div className="mt-6 min-h-[64px] text-[12.5px] leading-snug">
        <div>{name}</div>
        {lines.length ? lines.map((l) => <div key={l}>{l}</div>) : <div className="text-warn">Adress saknas</div>}
      </div>
      </>
      )}
      <div className="mt-7 text-[16px] font-semibold">{subject || <span className="text-ink-3">Rubrik</span>}</div>
      <div className="mt-3 whitespace-pre-wrap text-[13px] leading-relaxed text-ink-2">{body || <span className="text-ink-3">Brevets text</span>}</div>
    </div>
  );
}

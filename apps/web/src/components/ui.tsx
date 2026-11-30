'use client';

import {
  ButtonHTMLAttributes,
  Children,
  InputHTMLAttributes,
  ReactElement,
  ReactNode,
  SelectHTMLAttributes,
  cloneElement,
  isValidElement,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { usePathname } from 'next/navigation';
import { SortDir, compareSortValues, normalizePath, parseSortValue, useSortState } from '@/lib/table-sort';

export function cx(...c: (string | false | null | undefined)[]) {
  return c.filter(Boolean).join(' ');
}

export function Button({
  variant = 'primary',
  size = 'md',
  className,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'primary' | 'secondary' | 'ghost' | 'danger'; size?: 'sm' | 'md' }) {
  return (
    <button
      {...props}
      className={cx(
        'inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-md font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:cursor-not-allowed disabled:opacity-50',
        size === 'sm' ? 'h-7 px-2.5 text-[13px]' : 'h-8 px-3 text-[13px]',
        variant === 'primary' && 'bg-brand text-on-brand shadow-[inset_0_1px_0_rgb(255_255_255/0.08)] hover:bg-brand-hover',
        variant === 'secondary' && 'bg-surface text-ink shadow-card hover:bg-subtle hover:shadow-[0_0_0_1px_var(--color-line-strong)]',
        variant === 'ghost' && 'text-ink-2 hover:bg-subtle hover:text-ink',
        variant === 'danger' && 'bg-surface text-bad shadow-card hover:bg-bad-soft',
        className,
      )}
    />
  );
}

const inputBase =
  'h-8 w-full rounded-md border border-line-strong bg-surface px-2.5 text-[13px] text-ink shadow-[0_1px_0_rgb(0_0_0/0.02)] transition-colors placeholder:text-ink-3 hover:border-ink-3/60 focus:border-accent focus:outline-none focus:ring-[3px] focus:ring-accent/20 disabled:cursor-not-allowed disabled:bg-subtle disabled:text-ink-3 read-only:bg-subtle/50';

/** Textfält. Sökfält (type="search" eller platshållare som börjar med "Sök") får ett förstoringsglas. */
export function Input({ className, ...props }: InputHTMLAttributes<HTMLInputElement>) {
  const search = props.type === 'search' || (typeof props.placeholder === 'string' && /^Sök\b/.test(props.placeholder));
  if (search) {
    return (
      <div className={cx('relative w-full', className)}>
        <svg width="14" height="14" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-ink-3">
          <path d="M9 15A6 6 0 1 0 9 3a6 6 0 0 0 0 12zM17 17l-3.8-3.8" />
        </svg>
        <input {...props} className={cx(inputBase, 'pl-8')} />
      </div>
    );
  }
  return <input {...props} className={cx(inputBase, className)} />;
}

export function Select({ className, ...props }: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select
      {...props}
      className={cx(
        'h-8 w-full cursor-pointer rounded-md border border-line-strong bg-surface px-2 text-[13px] text-ink transition-colors hover:border-ink-3/60 focus:border-accent focus:outline-none focus:ring-[3px] focus:ring-accent/20 disabled:cursor-not-allowed disabled:bg-subtle disabled:text-ink-3',
        className,
      )}
    />
  );
}

export function Field({ label, error, hint, children }: { label: string; error?: string; hint?: string; children: ReactNode }) {
  return (
    <label className="block space-y-1.5">
      <span className="block text-[12.5px] font-medium text-ink-2">{label}</span>
      {children}
      {error ? (
        <span className="flex items-start gap-1.5 text-[12px] leading-snug text-bad" role="alert">
          <svg width="13" height="13" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden className="mt-px shrink-0">
            <path d="M10 17.5a7.5 7.5 0 1 0 0-15 7.5 7.5 0 0 0 0 15zM10 6.5v4.5M10 13.8v.1" />
          </svg>
          {error}
        </span>
      ) : hint ? (
        <span className="block text-[12px] leading-snug text-ink-3">{hint}</span>
      ) : null}
    </label>
  );
}

export function Card({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cx('rounded-lg bg-surface shadow-card', className)}>{children}</div>;
}

export function PageHeader({ title, description, actions, eyebrow }: { title: ReactNode; description?: ReactNode; actions?: ReactNode; eyebrow?: ReactNode }) {
  return (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-x-6 gap-y-3 lg:mb-7">
      <div className="min-w-0 max-w-full">
        {eyebrow && <div className="mb-1.5 text-[11.5px] font-semibold uppercase tracking-[0.07em] text-accent">{eyebrow}</div>}
        <h1 className="text-[20px] font-semibold leading-tight tracking-[-0.015em] text-ink [overflow-wrap:anywhere] sm:text-[22px]">{title}</h1>
        {description && <p className="mt-1.5 max-w-[70ch] text-[13.5px] leading-relaxed text-ink-2">{description}</p>}
      </div>
      {actions && <div className="flex max-w-full flex-wrap gap-2 sm:shrink-0">{actions}</div>}
    </div>
  );
}

/** Statusmärke. Färgade märken får en liten prick så att status syns även utan färgseende. */
export function Badge({ tone = 'neutral', children }: { tone?: 'neutral' | 'good' | 'warn' | 'bad' | 'accent'; children: ReactNode }) {
  return (
    <span
      className={cx(
        'inline-flex h-[22px] items-center gap-1.5 whitespace-nowrap rounded-full px-2 text-[11.5px] font-medium leading-none',
        tone === 'neutral' && 'bg-subtle text-ink-2 ring-1 ring-inset ring-line',
        tone === 'good' && 'bg-good-soft text-good',
        tone === 'warn' && 'bg-warn-soft text-warn',
        tone === 'bad' && 'bg-bad-soft text-bad',
        tone === 'accent' && 'bg-accent-soft text-accent',
      )}
    >
      {tone !== 'neutral' && <span className="size-1.5 shrink-0 rounded-full bg-current" aria-hidden />}
      {children}
    </span>
  );
}

/** Rubrikens text, även när rubriken är ett element som <span className="text-right">Belopp</span>. */
function headText(h: ReactNode): string {
  if (typeof h === 'string' || typeof h === 'number') return String(h);
  if (Array.isArray(h)) return h.map(headText).join('');
  if (isValidElement<{ children?: ReactNode }>(h)) return headText(h.props.children);
  return '';
}

function headAlignedRight(h: ReactNode): boolean {
  return isValidElement<{ className?: string }>(h) && /\btext-right\b/.test(h.props.className ?? '');
}

/** Liten pil som visar sorteringen. Utan aktiv sortering syns den svagt när man pekar på rubriken. */
export function SortArrow({ dir }: { dir?: SortDir | null }) {
  return (
    <svg
      width="10"
      height="10"
      viewBox="0 0 10 10"
      aria-hidden
      className={cx('shrink-0', dir ? 'text-ink' : 'text-ink-3 opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100')}
    >
      {dir === 'desc' ? (
        <path d="M5 8 1.5 3.5h7z" fill="currentColor" />
      ) : dir === 'asc' ? (
        <path d="M5 2 8.5 6.5h-7z" fill="currentColor" />
      ) : (
        <path d="M5 1 7.5 4h-5zM5 9 2.5 6h5z" fill="currentColor" />
      )}
    </svg>
  );
}

/** Klickbar rubrik. Används av Table och av tabeller som sorterar på egen data (t.ex. rapporter). */
export function SortHeader({
  label,
  dir,
  onClick,
  alignRight,
  children,
}: {
  label: string;
  dir?: SortDir | null;
  onClick: () => void;
  alignRight?: boolean;
  children?: ReactNode;
}) {
  const next = !dir ? 'stigande' : dir === 'asc' ? 'fallande' : 'ursprunglig ordning';
  return (
    <button
      type="button"
      onClick={onClick}
      title={`Sortera på ${label.toLowerCase()} (${next})`}
      className={cx(
        'group -mx-1 inline-flex items-center gap-1 whitespace-nowrap rounded px-1 font-medium hover:text-ink focus-visible:outline-2 focus-visible:outline-accent',
        dir && 'text-ink',
        alignRight && 'w-[calc(100%+0.5rem)] justify-end',
      )}
    >
      {children ?? label}
      <SortArrow dir={dir} />
    </button>
  );
}

/**
 * Standardtabellen. Rubriker med text går att klicka på för att sortera
 * (stigande, fallande, tillbaka). Sorteringen läser det som visas i cellerna, så
 * belopp, datum, namn (svensk ordning, å ä ö sist) och status sorteras som man
 * ser dem. En cell kan ange eget sorteringsvärde med <Td sortValue={…}>.
 * Summarader läggs i `foot` så att de stannar sist. Valet sparas per sida och tabell.
 */
export function Table({
  head,
  children,
  empty,
  foot,
  sortable = true,
  sortKey,
  pageSize,
  scrollX = false,
}: {
  head: ReactNode[];
  children: ReactNode;
  empty?: ReactNode;
  /** Rader som alltid ligger sist, t.ex. summa. */
  foot?: ReactNode;
  /** false för tabeller där ordningen betyder något, t.ex. redigerbara rader. */
  sortable?: boolean;
  /** Egen nyckel för att spara sorteringen. Standard är sidan och rubrikerna. */
  sortKey?: string;
  /** Visa raderna sida för sida. Sorteringen gäller alltid alla rader. */
  pageSize?: number;
  /** Rulla i sidled när kolumnerna inte får plats (rubrikraden slutar då vara klibbig). */
  scrollX?: boolean;
}) {
  const items = Children.toArray(children).filter(isValidElement) as ReactElement[];
  const labels = head.map(headText);
  const pathname = usePathname() ?? '';
  // "Bolag" visas bara när alla bolag är valda; den ska inte ge en ny nyckel.
  const key = sortKey ?? `${normalizePath(pathname)}|${labels.filter((l) => l && l !== 'Bolag').join('|')}`;
  const { sort, toggle } = useSortState(key);
  const col = sort ? labels.indexOf(sort.label) : -1;
  const active = sortable && sort && col >= 0 ? { col, dir: sort.dir } : null;

  const [order, setOrder] = useState<string[] | null>(null);
  const [rowsMatch, setRowsMatch] = useState(true);
  const tbodyRef = useRef<HTMLTableSectionElement>(null);
  const [page, setPage] = useState(0);

  let shown = items;
  if (active && order) {
    const byKey = new Map(items.map((el) => [String(el.key), el]));
    const seen = new Set<string>();
    shown = [];
    for (const k of order) {
      const el = byKey.get(k);
      if (el) {
        shown.push(el);
        seen.add(k);
      }
    }
    for (const el of items) if (!seen.has(String(el.key))) shown.push(el);
  }

  // Sidindelning: utan sortering ritas bara sidans rader. Med sortering ritas alla
  // (övriga dolda) så att sorteringen kan läsa cellerna och gälla hela listan.
  const pages = pageSize ? Math.max(1, Math.ceil(items.length / pageSize)) : 1;
  useEffect(() => setPage(0), [items.length, pageSize, active?.col, active?.dir]);
  const current = Math.min(page, pages - 1);
  const start = pageSize ? current * pageSize : 0;
  const end = pageSize ? start + pageSize : items.length;
  const rendered =
    pages <= 1
      ? shown
      : active
        ? shown.map((el, i) => (i >= start && i < end ? el : cloneElement(el as ReactElement<{ hidden?: boolean }>, { hidden: true })))
        : shown.slice(start, end);

  // Läser de visade cellerna efter varje rendering och ordnar raderna. Körs innan
  // skärmen ritas, så ingen hoppande lista syns. Ordningen är entydig (lika värden
  // behåller ursprunglig ordning) och blir därför stabil efter en omgång.
  useLayoutEffect(() => {
    const tbody = tbodyRef.current;
    if (!tbody) return;
    const match = tbody.rows.length === rendered.length;
    if (match !== rowsMatch) setRowsMatch(match);
    if (!active || !match) {
      if (order) setOrder(null);
      return;
    }
    const original = new Map(items.map((el, i) => [String(el.key), i]));
    const values = shown.map((el, i) => {
      const cell = tbody.rows[i].cells[active.col] as HTMLTableCellElement | undefined;
      const raw = cell ? (cell.dataset.sort ?? cell.textContent ?? '') : '';
      return { key: String(el.key), idx: original.get(String(el.key)) ?? i, v: parseSortValue(raw) };
    });
    values.sort((a, b) => compareSortValues(a.v, b.v, active.dir) || a.idx - b.idx);
    const next = values.map((x) => x.key);
    const same = (o: string[] | null) => !!o && o.length === next.length && o.every((k, i) => k === next[i]);
    if (!same(order) || !same(shown.map((el) => String(el.key)))) setOrder(next);
  });

  const canSort = sortable && rowsMatch && items.length > 1;
  return (
    // overflow-clip i stället för hidden: rundade hörn utan att stoppa den klibbiga rubrikraden.
    <Card className="overflow-clip">
      {/* På smala skärmar rullar alla tabeller i sidled i stället för att trycka ut sidan. */}
      <div className={scrollX ? 'overflow-x-auto' : 'max-lg:overflow-x-auto'}>
      {/* Med många kolumner får tabellen en minsta bredd på mobilen och rullar i sidled, i stället för att pressa texten till en ord per rad. */}
      <table className={cx('w-full text-left text-[13px]', head.length >= 6 ? 'max-lg:min-w-[760px]' : head.length >= 4 ? 'max-lg:min-w-[600px]' : undefined)}>
        <thead className="sticky top-0 z-10">
          <tr className="bg-subtle shadow-[inset_0_-1px_0_var(--color-line)]">
            {head.map((h, i) => {
              const label = labels[i].trim();
              const dir = active?.col === i ? active.dir : null;
              return (
                <th
                  key={i}
                  className="h-9 whitespace-nowrap px-4 text-[12px] font-medium text-ink-3 first:pl-5 last:pr-5"
                  aria-sort={dir ? (dir === 'asc' ? 'ascending' : 'descending') : undefined}
                >
                  {canSort && label ? (
                    <SortHeader label={label} dir={dir} onClick={() => toggle(label)} alignRight={headAlignedRight(h)} />
                  ) : (
                    h
                  )}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody ref={tbodyRef} className="divide-y divide-line [&>tr]:transition-colors [&>tr:hover]:bg-subtle/45">
          {rendered}
        </tbody>
        {foot && <tfoot className="border-t border-line">{foot}</tfoot>}
      </table>
      </div>
      {items.length === 0 && empty && <EmptyState>{empty}</EmptyState>}
      {pages > 1 && (
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line px-4 py-2.5 text-[12.5px] text-ink-3 sm:px-5">
          <span className="tabular">
            Visar {start + 1}–{Math.min(end, items.length)} av {items.length}
          </span>
          <div className="flex items-center gap-1.5">
            <Button size="sm" variant="ghost" disabled={current === 0} onClick={() => setPage(current - 1)}>
              ← Föregående
            </Button>
            <span className="tabular px-1">
              Sida {current + 1} av {pages}
            </span>
            <Button size="sm" variant="ghost" disabled={current >= pages - 1} onClick={() => setPage(current + 1)}>
              Nästa →
            </Button>
          </div>
        </div>
      )}
    </Card>
  );
}

/** Tomt läge i listor och kort: lugn ikon och en rad text. */
export function EmptyState({ children }: { children: ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-2.5 px-4 py-12 text-center text-[13px] text-ink-3">
      <span className="flex size-9 items-center justify-center rounded-full bg-subtle text-ink-3" aria-hidden>
        <svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
          <path d="M3 11.5 5.5 5h9l2.5 6.5V16H3zM3 11.5h4.5l1 2h3l1-2H17" />
        </svg>
      </span>
      <div className="max-w-[46ch]">{children}</div>
    </div>
  );
}

/** Korta värden (datum, belopp, perioder, nummer) bryts aldrig över två rader. */
function isShortText(c: ReactNode): boolean {
  if (typeof c === 'number') return true;
  if (typeof c === 'string') return c.length <= 24;
  if (Array.isArray(c)) return c.every((x) => typeof x === 'string' || typeof x === 'number') && c.join('').length <= 24;
  return false;
}

export function Td({ children, className, sortValue }: { children?: ReactNode; className?: string; sortValue?: string | number | null }) {
  return (
    <td
      className={cx('h-11 px-4 first:pl-5 last:pr-5', isShortText(children) && 'whitespace-nowrap', className)}
      data-sort={sortValue === undefined ? undefined : String(sortValue ?? '')}
    >
      {children}
    </td>
  );
}

export function Dialog({ open, onClose, title, children, wide }: { open: boolean; onClose: () => void; title: string; children: ReactNode; wide?: boolean }) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-backdrop p-2 pt-3 sm:p-4 sm:pt-[8vh]" onMouseDown={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className={cx('w-full min-w-0 rounded-xl bg-surface shadow-pop', wide ? 'max-w-2xl' : 'max-w-md')}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-3 border-b border-line py-3.5 pl-4 pr-2 sm:pl-6 sm:pr-3">
          <div className="text-[15px] font-semibold tracking-[-0.01em]">{title}</div>
          <button type="button" onClick={onClose} title="Stäng" className="rounded-md p-1.5 text-ink-3 hover:bg-subtle hover:text-ink focus-visible:outline-2 focus-visible:outline-accent">
            <svg width="14" height="14" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden>
              <path d="M5 5l10 10M15 5 5 15" />
            </svg>
          </button>
        </div>
        <div className="px-4 py-5 sm:px-6">{children}</div>
      </div>
    </div>
  );
}

export function ErrorNote({ message }: { message?: string | null }) {
  if (!message) return null;
  return (
    <div className="flex items-start gap-2 rounded-md bg-bad-soft px-3 py-2.5 text-[13px] text-bad ring-1 ring-inset ring-bad/20" role="alert">
      <svg width="15" height="15" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden className="mt-px shrink-0">
        <path d="M10 17.5a7.5 7.5 0 1 0 0-15 7.5 7.5 0 0 0 0 15zM10 6.5v4.5M10 13.8v.1" />
      </svg>
      <span>{message}</span>
    </div>
  );
}

export function formatDateTime(iso: string) {
  return new Intl.DateTimeFormat('sv-SE', { dateStyle: 'short', timeStyle: 'short' }).format(new Date(iso));
}

/**
 * TerraMetrys märke: en kvadratisk ram av fyra hörn med en romb i mitten.
 * Ritas i textfärgen (currentColor), så den fungerar i både ljust och mörkt läge.
 */
export function Logo({ size = 22, className }: { size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 44 44" aria-hidden className={cx('shrink-0 text-ink', className)} fill="currentColor">
      <path d="M0 0h17v6H6v11H0zM27 0h17v17h-6V6H27zM0 27h6v11h11v6H0zM38 27h6v17H27v-6h11zM22 13.5 30.5 22 22 30.5 13.5 22z" />
    </svg>
  );
}

/** TerraMetrys ordmärke: märket och namnet i en enkel, ren stil. */
export function Wordmark({ className }: { className?: string }) {
  return <span className={cx('text-[17px] font-normal leading-none tracking-[-0.015em] text-ink', className)}>TerraMetry</span>;
}

export function Tabs<T extends string>({ tabs, value, onChange }: { tabs: { key: T; label: string; count?: number }[]; value: T; onChange: (t: T) => void }) {
  return (
    <div className="mb-6 flex gap-1 overflow-x-auto border-b border-line" role="tablist">
      {tabs.map((t) => (
        <button
          key={t.key}
          role="tab"
          aria-selected={value === t.key}
          onClick={() => onChange(t.key)}
          className={cx(
            '-mb-px flex h-10 shrink-0 items-center gap-1.5 border-b-2 px-3 text-[13px] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-accent',
            value === t.key ? 'border-accent text-ink' : 'border-transparent text-ink-3 hover:border-line-strong hover:text-ink',
          )}
        >
          {t.label}
          {t.count !== undefined && (
            <span className={cx('rounded-full px-1.5 py-px text-[11px] tabular', value === t.key ? 'bg-accent-soft text-accent' : 'bg-subtle text-ink-3')}>{t.count}</span>
          )}
        </button>
      ))}
    </div>
  );
}

export function Stat({ label, value, sub }: { label: string; value: ReactNode; sub?: ReactNode }) {
  return (
    <Card className="px-5 py-4">
      <div className="text-[12px] font-medium text-ink-3">{label}</div>
      <div className="mt-1.5 text-[22px] font-semibold leading-none tabular tracking-[-0.02em]">{value}</div>
      {sub && <div className="mt-1.5 text-[12px] text-ink-3">{sub}</div>}
    </Card>
  );
}

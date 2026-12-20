'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { ReactNode, useEffect, useRef, useState } from 'react';
import { api } from '@/lib/api';
import { companyColor, companyTint } from '@/lib/company-color';
import { useSession } from '@/lib/session';
import { CompanyMark } from './company-mark';
import { ThemeToggle } from './theme';
import { Logo, Wordmark, cx } from './ui';

type NavLink = { href: string; label: string; icon: ReactNode };
type NavGroup = { key: string; label: string; items: NavLink[] };

const MY_TASKS_ICON = 'M4 5.5l1.5 1.5L8 4.5M4 10.5 5.5 12 8 9.5M4 15.5 5.5 17 8 14.5M10.5 6h6M10.5 11h6M10.5 16h6';

/** Menyn för fastighetsskötaren, som bara når sina uppgifter. */
const limitedTop: NavLink[] = [{ href: '/mina-uppgifter', label: 'Mina uppgifter', icon: <Icon d={MY_TASKS_ICON} /> }];

/** Huvudlänkar överst, utan grupp. */
const top: NavLink[] = [
  { href: '/', label: 'Översikt', icon: <Icon d="M3 10.5 10 4l7 6.5V17h-5v-4H8v4H3z" /> },
  { href: '/mina-uppgifter', label: 'Mina uppgifter', icon: <Icon d={MY_TASKS_ICON} /> },
  { href: '/rapporter', label: 'Rapporter', icon: <Icon d="M5 3h10v14H5zM8 7h4M8 10h4M8 13h2" /> },
];

/** Grupperna i sidomenyn. Varje grupp går att fälla ihop; valet sparas i webbläsaren. */
const groups: NavGroup[] = [
  {
    key: 'forvaltning',
    label: 'Förvaltning',
    items: [
      { href: '/bolag', label: 'Bolag', icon: <Icon d="M4 17V5h8v12M12 9h4v8M7 8h2M7 11h2M7 14h2" /> },
      { href: '/fastigheter', label: 'Fastigheter', icon: <Icon d="M3 17h14M5 17V8l5-3 5 3v9" /> },
      { href: '/objekt', label: 'Objekt', icon: <Icon d="M4 4h5v5H4zM11 4h5v5h-5zM4 11h5v5H4zM11 11h5v5h-5z" /> },
      { href: '/lediga', label: 'Lediga objekt', icon: <Icon d="M4 4h12v12H4zM8 10h4M10 8v4" /> },
      { href: '/arenden', label: 'Felanmälan', icon: <Icon d="M14.5 3.5a3 3 0 0 0-3.9 3.9L4 14v2h2l6.6-6.6a3 3 0 0 0 3.9-3.9l-1.8 1.8-1.7-.3-.3-1.7z" /> },
      { href: '/uppgifter', label: 'Uppgifter', icon: <Icon d="M5 3.5h10v13H5zM7.5 7.5l1 1 2-2M7.5 12l1 1 2-2M12 7.5h1.5M12 12h1.5" /> },
      { href: '/myndighetskrav', label: 'Myndighetskrav', icon: <Icon d="M7.5 3.5h5v2.5h-5zM7.5 4.5H5V17h10V4.5h-2.5M7.5 11.5l2 2 3.5-3.5" /> },
      { href: '/nycklar', label: 'Nycklar', icon: <Icon d="M7.5 12.5a3.5 3.5 0 1 1 3.2-4.9L17 7.5v2.5h-2v2h-2.5v-2h-1.8a3.5 3.5 0 0 1-3.2 2.5zM6.5 9h.01" /> },
    ],
  },
  {
    key: 'uthyrning',
    label: 'Uthyrning',
    items: [
      { href: '/kunder', label: 'Hyresgäster', icon: <Icon d="M10 10a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM4 17c0-3 3-5 6-5s6 2 6 5" /> },
      { href: '/avtal', label: 'Avtal', icon: <Icon d="M6 3h6l3 3v11H6zM9 9h4M9 12h4" /> },
      { href: '/avtal/bevakning', label: 'Avtalsbevakning', icon: <Icon d="M4 5h12v11H4zM4 8.5h12M7.5 3v3.5M12.5 3v3.5M7 12l2 1.5 3.5-3" /> },
      { href: '/avtal/gransdragning', label: 'Gränsdragning', icon: <Icon d="M4 4h12v12H4zM10 4v12M6 8h2M6 11h2M12 8h2M12 11h2" /> },
      { href: '/intresse', label: 'Intresselista', icon: <Icon d="M4 5h12M4 10h12M4 15h7M14.5 13.5l1.5 1.5 3-3" /> },
      { href: '/hyresgastportal', label: 'Mina sidor', icon: <Icon d="M10 10a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM4.5 17c.5-2.7 2.8-4.5 5.5-4.5M13 15.5l1.5 1.5 3-3.5" /> },
    ],
  },
  {
    key: 'meddelanden',
    label: 'Meddelanden',
    items: [
      { href: '/utskick', label: 'E-post och SMS', icon: <Icon d="M3 9.5 16.5 4 13 17l-3.5-5.5zM9.5 11.5 16.5 4" /> },
      { href: '/brev', label: 'Brev', icon: <Icon d="M5 3h7l3 3v11H5zM12 3v3h3M7.5 9.5h5M7.5 12.5h5" /> },
      { href: '/anslagstavla', label: 'Anslagstavla', icon: <Icon d="M3.5 4.5h13v9h-13zM10 13.5V17M7 17h6M6.5 8h4M6.5 10.5h7" /> },
    ],
  },
  {
    key: 'intakter',
    label: 'Hyror och betalningar',
    items: [
      { href: '/avisering', label: 'Avisering', icon: <Icon d="M4 6h12v9H4zM4 6l6 5 6-5" /> },
      { href: '/fakturor', label: 'Fakturor', icon: <Icon d="M6 3h8v14l-2-1.5-2 1.5-2-1.5L6 17zM8.5 7h3M8.5 10h3" /> },
      { href: '/inbetalningar', label: 'Inbetalningar', icon: <Icon d="M3 7h14v9H3zM3 10h14M6 13h3" /> },
      { href: '/autogiro', label: 'Autogiro', icon: <Icon d="M4 10a6 6 0 0 1 10.5-4M16 10a6 6 0 0 1-10.5 4M14.5 3v3h-3M5.5 17v-3h3" /> },
      { href: '/paminnelser', label: 'Påminnelser', icon: <Icon d="M10 3a5 5 0 0 0-5 5v3l-1.5 3h13L15 11V8a5 5 0 0 0-5-5zM8 16a2 2 0 0 0 4 0" /> },
      { href: '/inkasso', label: 'Ränta och inkasso', icon: <Icon d="M4 16h12M6 16V9M10 16V6M14 16v-4M4 6l3-2 3 2 3-2 3 2" /> },
      { href: '/reskontra', label: 'Kundreskontra', icon: <Icon d="M4 4h12v12H4zM4 8h12M8 8v8" /> },
    ],
  },
  {
    key: 'ekonomi',
    label: 'Ekonomi',
    items: [
      { href: '/ekonomi', label: 'Fastighetsekonomi', icon: <Icon d="M4 16V9M8 16V5M12 16v-5M16 16V7" /> },
      { href: '/leverantorer', label: 'Leverantörer', icon: <Icon d="M3 6h9v8H3zM12 9h3l2 2.5V14h-5M6 16.5a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3zM14 16.5a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3z" /> },
      { href: '/leverantorsfakturor', label: 'Leverantörsfakturor', icon: <Icon d="M6 3h8v14l-2-1.5-2 1.5-2-1.5L6 17zM8.5 7h3M8.5 10h3M8.5 13h2" /> },
      { href: '/bokforing', label: 'Bokföring', icon: <Icon d="M4 4h12v12H4zM10 4v12M6.5 8h2M6.5 11h2M11.5 8h2M11.5 11h2" /> },
      { href: '/kontoplan', label: 'Kontoplan', icon: <Icon d="M4 4h12v12H4zM4 8h12M4 12h12M8 4v12" /> },
      { href: '/artiklar', label: 'Artiklar', icon: <Icon d="M4 5h12M4 10h12M4 15h7M15 13l2 2-2 2" /> },
    ],
  },
  {
    key: 'admin',
    label: 'Administration',
    items: [
      { href: '/import', label: 'Importcentral', icon: <Icon d="M10 3v9M6 8l4 4 4-4M4 14v3h12v-3" /> },
      { href: '/anvandare', label: 'Användare', icon: <Icon d="M8 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM2 16c0-3 3-4.5 6-4.5s6 1.5 6 4.5M14 4a2.5 2.5 0 0 1 0 5M16 11.5c1.5.5 2.5 1.8 2.5 4" /> },
      { href: '/dataskydd', label: 'Dataskydd', icon: <Icon d="M10 3l6 2.5v4.5c0 3.5-2.5 6-6 7-3.5-1-6-3.5-6-7V5.5zM7.5 10l2 2 3.5-3.5" /> },
      { href: '/automation', label: 'Automation Center', icon: <Icon d="M10 2.5l1.6 4.4 4.4 1.6-4.4 1.6L10 14.5l-1.6-4.4L4 8.5l4.4-1.6zM15.5 13l.7 1.8 1.8.7-1.8.7-.7 1.8-.7-1.8-1.8-.7 1.8-.7z" /> },
      { href: '/logg', label: 'Revisionslogg', icon: <Icon d="M10 4v6l4 2M10 18a8 8 0 1 0 0-16 8 8 0 0 0 0 16z" /> },
    ],
  },
];

const allLinks = [...top, ...groups.flatMap((g) => g.items)];

/** Grupper som är ihopfällda. Standard: bara Administration. */
const COLLAPSED_KEY = 'nav-collapsed';
const defaultCollapsed = ['admin'];

function readCollapsed(): string[] {
  try {
    const raw = localStorage.getItem(COLLAPSED_KEY);
    const v = raw ? JSON.parse(raw) : null;
    return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : defaultCollapsed;
  } catch {
    return defaultCollapsed;
  }
}

export function Shell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const { me, active, limited } = useSession();
  const topLinks = limited ? limitedTop : top;
  const navGroups = limited ? [] : groups;
  const home = limited ? '/mina-uppgifter' : '/';
  const [collapsed, setCollapsed] = useState<string[]>(defaultCollapsed);

  useEffect(() => setCollapsed(readCollapsed()), []);

  // Mobil: menyn ligger bakom en knapp och stängs när man byter sida eller trycker Esc.
  const [menuOpen, setMenuOpen] = useState(false);
  useEffect(() => setMenuOpen(false), [pathname]);
  useEffect(() => {
    if (!menuOpen) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setMenuOpen(false);
    window.addEventListener('keydown', onKey);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = overflow;
    };
  }, [menuOpen]);

  function toggle(key: string) {
    setCollapsed((c) => {
      const next = c.includes(key) ? c.filter((k) => k !== key) : [...c, key];
      try {
        localStorage.setItem(COLLAPSED_KEY, JSON.stringify(next));
      } catch {
        // Utan lagring gäller valet bara tills sidan laddas om.
      }
      return next;
    });
  }

  return (
    <div className="flex min-h-screen">
      {/* Mörk bakgrund bakom menyn på mobil; ett tryck utanför stänger den. */}
      <div
        className={cx('fixed inset-0 z-40 bg-backdrop transition-opacity lg:hidden', menuOpen ? 'opacity-100' : 'pointer-events-none opacity-0')}
        onClick={() => setMenuOpen(false)}
        aria-hidden
      />
      <aside
        id="huvudmeny"
        className={cx(
          'fixed inset-y-0 left-0 z-50 flex h-dvh w-[280px] max-w-[85vw] shrink-0 flex-col border-r border-line bg-nav transition-[transform,visibility] duration-200',
          'lg:sticky lg:top-0 lg:z-auto lg:h-screen lg:w-[248px] lg:max-w-none lg:translate-x-0 lg:visible lg:transition-none',
          menuOpen ? 'translate-x-0 shadow-pop' : 'invisible -translate-x-full',
        )}
      >
        <div className="flex items-center justify-between gap-2 px-5 pb-4 pt-5">
          <Link href={home} className="flex items-center gap-3 rounded-md focus-visible:outline-2 focus-visible:outline-accent" aria-label={limited ? "TerraMetry, till Mina uppgifter" : "TerraMetry, till översikten"}>
            <Logo size={19} />
            <Wordmark className="text-[21px]" />
          </Link>
          <button
            type="button"
            onClick={() => setMenuOpen(false)}
            className="-mr-2 flex size-9 items-center justify-center rounded-md text-ink-3 hover:bg-subtle hover:text-ink focus-visible:outline-2 focus-visible:outline-accent lg:hidden"
            aria-label="Stäng menyn"
          >
            <Icon d="M5 5l10 10M15 5 5 15" />
          </button>
        </div>
        {!limited && (
          <div className="px-3">
            <CompanySwitcher />
          </div>
        )}

        <nav className="mt-3 flex-1 overflow-y-auto px-3 pb-4" aria-label="Huvudmeny">
          <div className="space-y-px">
            {topLinks.map((n) => (
              <NavItem key={n.href} {...n} active={isActive(n.href, pathname)} />
            ))}
          </div>
          {navGroups.map((g) => {
            const hasActive = g.items.some((n) => isActive(n.href, pathname));
            const open = hasActive || !collapsed.includes(g.key);
            return (
              <div key={g.key} className="mt-4">
                <button
                  type="button"
                  onClick={() => toggle(g.key)}
                  aria-expanded={open}
                  className="group flex h-6 w-full items-center gap-1.5 rounded px-2 text-left text-[11px] font-semibold uppercase tracking-[0.07em] text-ink-3 hover:text-ink-2 focus-visible:outline-2 focus-visible:outline-accent"
                >
                  <span className="flex-1 truncate">{g.label}</span>
                  <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden className={cx('shrink-0 transition-transform', open ? 'rotate-0' : '-rotate-90', 'opacity-60 group-hover:opacity-100')}>
                    <path d="M3 4.5 6 7.5 9 4.5" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                </button>
                {open && (
                  <div className="mt-1 space-y-px">
                    {g.items.map((n) => (
                      <NavItem key={n.href} {...n} active={isActive(n.href, pathname)} />
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </nav>

        <div className="border-t border-line px-3 pb-3 pt-3">
          <ThemeToggle className="mx-1" />
          <div className="mt-2 flex items-center gap-2.5 rounded-md px-1 py-1.5">
            <div className="flex size-8 shrink-0 items-center justify-center rounded-full bg-accent-soft text-[12px] font-semibold text-accent">
              {initials(me.user.name)}
            </div>
            <Link href="/konto" className="min-w-0 flex-1 rounded hover:text-accent" title="Mitt konto">
              <div className="truncate text-[13px] font-medium">{me.user.name}</div>
              <div className={cx('truncate text-[11.5px]', me.mfaSetupRequired ? 'text-warn' : 'text-ink-3')}>
                {me.mfaSetupRequired ? 'Slå på tvåstegsverifiering' : 'Mitt konto'}
              </div>
            </Link>
            <button
              className="rounded-md p-1.5 text-ink-3 hover:bg-subtle hover:text-ink"
              title="Logga ut"
              onClick={async () => {
                await api('/auth/logout', { method: 'POST' });
                window.location.href = '/login';
              }}
            >
              <Icon d="M8 4H4v12h4M12 7l3 3-3 3M15 10H8" />
            </button>
          </div>
        </div>
      </aside>
      <main className="relative min-w-0 flex-1">
        {/* Färgad list i bolagets färg, så att det alltid syns vilket bolag man är i */}
        <div className="sticky top-0 z-30">
          <div className="h-1" style={{ background: active && !limited ? companyColor(active.color) : 'var(--color-line-strong)' }} aria-hidden />
          {/* Mobil: rad med menyknapp, märket och bolaget man arbetar i. */}
          <div className="flex h-14 items-center gap-2 border-b border-line bg-canvas/95 px-2 backdrop-blur lg:hidden">
            <button
              type="button"
              onClick={() => setMenuOpen(true)}
              className="flex size-10 shrink-0 items-center justify-center rounded-md text-ink-2 hover:bg-subtle hover:text-ink focus-visible:outline-2 focus-visible:outline-accent"
              aria-label="Öppna menyn"
              aria-controls="huvudmeny"
              aria-expanded={menuOpen}
            >
              <svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden>
                <path d="M3.5 6h13M3.5 10h13M3.5 14h13" />
              </svg>
            </button>
            <Link href={home} className="flex shrink-0 items-center gap-2 rounded-md focus-visible:outline-2 focus-visible:outline-accent" aria-label={limited ? "TerraMetry, till Mina uppgifter" : "TerraMetry, till översikten"}>
              <Logo size={16} />
              <Wordmark className="text-[17px] max-[359px]:hidden" />
            </Link>
            {!limited && (
              <div className="ml-auto flex min-w-0 justify-end pr-1">
                <ActiveCompanyChip inline />
              </div>
            )}
          </div>
        </div>
        <div className="px-4 pb-16 pt-5 sm:px-6 lg:px-10 lg:pt-9">
          <div className="relative mx-auto max-w-[1180px]">
            {!limited && (
              <div className="hidden lg:block">
                <ActiveCompanyChip />
              </div>
            )}
            {children}
          </div>
        </div>
      </main>
    </div>
  );
}

/** Aktiv menypunkt. När flera passar (Avtal och Avtalsbevakning) vinner den längsta. */
function isActive(href: string, pathname: string): boolean {
  if (href === '/') return pathname === '/';
  if (!(pathname === href || pathname.startsWith(`${href}/`))) return false;
  return !allLinks.some((o) => o.href.length > href.length && o.href.startsWith(`${href}/`) && (pathname === o.href || pathname.startsWith(`${o.href}/`)));
}

function NavItem({ href, label, icon, active }: NavLink & { active: boolean }) {
  return (
    <Link
      href={href}
      aria-current={active ? 'page' : undefined}
      className={cx(
        'relative flex h-10 items-center gap-2.5 rounded-md px-2 text-[14px] lg:h-8 lg:text-[13px] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-accent',
        active ? 'bg-accent-soft text-ink' : 'text-ink-2 hover:bg-subtle hover:text-ink',
      )}
    >
      {active && <span className="absolute -left-3 top-1.5 bottom-1.5 w-[3px] rounded-r-full bg-accent" aria-hidden />}
      <span className={cx('flex', active ? 'text-accent' : 'text-ink-3')}>{icon}</span>
      <span className="truncate">{label}</span>
    </Link>
  );
}

/** Bolagsväljaren: byter bolag utan ny inloggning, eller visar hela koncernen. */
function CompanySwitcher() {
  const { me, active, switchCompany } = useSession();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const close = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && setOpen(false);
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, []);

  const label = active ? active.companyName : 'Hela koncernen';
  const many = me.companies.length > 1;

  return (
    <div ref={ref} className="relative">
      <button
        onClick={() => setOpen((o) => !o)}
        className="flex w-full items-center gap-2.5 rounded-lg bg-surface py-2 pl-3 pr-2.5 text-left shadow-card transition-colors hover:bg-subtle focus-visible:outline-2 focus-visible:outline-accent"
        style={{
          boxShadow: active ? `inset 4px 0 0 ${companyColor(active.color)}, 0 0 0 1px ${companyTint(active.color, 40)}` : undefined,
          background: active ? `linear-gradient(90deg, ${companyTint(active.color, 16)}, transparent 85%), var(--color-surface)` : undefined,
        }}
        aria-haspopup="listbox"
        aria-expanded={open}
        title={active ? `Du arbetar i ${active.companyName}` : 'Du ser hela koncernen'}
      >
        {active ? (
          <CompanyMark name={active.companyName} shortName={active.shortName} color={active.color} size={30} />
        ) : (
          <span className="flex size-[30px] shrink-0 items-center justify-center rounded-md bg-subtle text-[12px] font-semibold text-ink-2">K</span>
        )}
        <div className="min-w-0 flex-1">
          {active?.shortName && (
            <div className="truncate text-[11px] font-semibold uppercase tracking-[0.06em]" style={{ color: companyColor(active.color) }}>
              {active.shortName}
            </div>
          )}
          <div className="text-[13px] font-semibold leading-[1.25] [overflow-wrap:anywhere]">{label}</div>
          <div className="truncate text-[11.5px] text-ink-3">{active ? active.roleName : `${me.companies.length} bolag · läsläge`}</div>
        </div>
        <Icon d="M7 8l3-3 3 3M7 12l3 3 3-3" />
      </button>
      {open && (
        <div role="listbox" className="absolute left-0 top-full z-40 mt-1 w-[300px] max-w-[calc(100vw-1.5rem)] rounded-lg bg-surface p-1 shadow-pop">
          {many && (
            <Option selected={!active} onClick={() => switchCompany(null).then(() => setOpen(false))}>
              <span className="flex size-6 shrink-0 items-center justify-center rounded-md bg-subtle text-[10px] font-semibold text-ink-2">K</span>
              <span className="font-medium">Hela koncernen</span>
              <span className="ml-auto text-[11.5px] text-ink-3">läsläge</span>
            </Option>
          )}
          {many && <div className="my-1 border-t border-line" />}
          {me.companies.map((c) => (
            <Option key={c.companyId} selected={active?.companyId === c.companyId} onClick={() => switchCompany(c.companyId).then(() => setOpen(false))}>
              <CompanyMark name={c.companyName} shortName={c.shortName} color={c.color} size={24} />
              <span className="min-w-0 flex-1 leading-[1.25]">
                <span className="block">{c.companyName}</span>
                {c.shortName && <span className="block text-[11.5px] text-ink-3">{c.shortName}</span>}
              </span>
            </Option>
          ))}
        </div>
      )}
    </div>
  );
}

/** Bolaget man arbetar i, uppe till höger på varje sida. */
function ActiveCompanyChip({ inline }: { inline?: boolean }) {
  const { active } = useSession();
  return (
    <div className={cx('pointer-events-none flex items-center gap-1.5 text-[12px]', inline ? 'min-w-0' : 'absolute -top-7 right-0 max-w-[60%]')}>
      {active ? (
        <span
          className="flex min-w-0 items-center gap-1.5 rounded-full py-0.5 pl-2 pr-2.5 font-medium"
          style={{ background: companyColor(active.color), color: 'var(--color-on-co)' }}
        >
          <span className="size-1.5 shrink-0 rounded-full" style={{ background: 'var(--color-on-co)' }} aria-hidden />
          <span className="truncate">{active.companyName}</span>
        </span>
      ) : (
        <span className="truncate rounded-full bg-subtle px-2.5 py-0.5 font-medium text-ink-2">Hela koncernen · läsläge</span>
      )}
    </div>
  );
}

function Option({ selected, onClick, children }: { selected: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      role="option"
      aria-selected={selected}
      onClick={onClick}
      className={cx('flex min-h-8 w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[13px] hover:bg-subtle', selected && 'bg-subtle')}
    >
      <span className={cx('size-1.5 shrink-0 rounded-full', selected ? 'bg-accent' : 'bg-transparent')} />
      {children}
    </button>
  );
}

function Icon({ d }: { d: string }) {
  return (
    <svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden className="shrink-0">
      <path d={d} />
    </svg>
  );
}

function initials(name: string) {
  return name
    .split(/\s+/)
    .filter((w) => /^[A-Za-zÅÄÖåäö]/.test(w))
    .slice(0, 2)
    .map((w) => w[0].toUpperCase())
    .join('');
}

'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { createContext, ReactNode, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { portalApi, PortalMe } from '@/lib/portal';
import { ThemeToggle } from './theme';
import { cx, Logo, Wordmark } from './ui';

interface PortalSession {
  me: PortalMe;
  refresh: () => Promise<void>;
}

const Ctx = createContext<PortalSession | null>(null);

export function usePortal(): PortalSession {
  const s = useContext(Ctx);
  if (!s) throw new Error('usePortal utanför PortalProvider');
  return s;
}

/** Hämtar hyresgästens uppgifter en gång. Utan inloggning skickas man till inloggningen. */
export function PortalProvider({ children }: { children: ReactNode }) {
  const [me, setMe] = useState<PortalMe | null>(null);
  const refresh = useCallback(async () => {
    setMe(await portalApi<PortalMe>('/portal/me'));
  }, []);
  useEffect(() => {
    refresh().catch(() => undefined);
  }, [refresh]);
  if (!me) return <div className="flex h-screen items-center justify-center text-[13px] text-ink-3">Laddar…</div>;
  return <Ctx.Provider value={{ me, refresh }}>{children}</Ctx.Provider>;
}

type IconName = 'home' | 'invoice' | 'contract' | 'fault' | 'message' | 'user';

function Icon({ name, className }: { name: IconName; className?: string }) {
  const d: Record<IconName, string> = {
    home: 'M3.5 9.5 10 4l6.5 5.5V16a1 1 0 0 1-1 1h-3.5v-4.5h-4V17H4.5a1 1 0 0 1-1-1z',
    invoice: 'M5 2.75h10v14.5l-2-1.25-1.5 1.25L10 16l-1.5 1.25L7 16l-2 1.25zM7.5 7h5M7.5 10h5M7.5 13h3',
    contract: 'M5.5 2.75h6l3 3v11.5h-9zM11.5 2.75v3h3M8 10h4.5M8 13h4.5',
    fault: 'M12.5 3.5a3.5 3.5 0 0 0-3.3 4.6L3.8 13.5a1.5 1.5 0 0 0 2.1 2.1l5.4-5.4a3.5 3.5 0 0 0 4.6-3.3l-2 2-2-.5-.5-2z',
    message: 'M3.5 5.5a1.5 1.5 0 0 1 1.5-1.5h10a1.5 1.5 0 0 1 1.5 1.5v7a1.5 1.5 0 0 1-1.5 1.5H8.5L5 16.5V14a1.5 1.5 0 0 1-1.5-1.5z',
    user: 'M10 10a3.25 3.25 0 1 0 0-6.5 3.25 3.25 0 0 0 0 6.5zM3.75 17c.6-3 3.2-4.75 6.25-4.75S15.65 14 16.25 17',
  };
  return (
    <svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden className={className}>
      <path d={d[name]} />
    </svg>
  );
}

const NAV: { href: string; label: string; short: string; icon: IconName }[] = [
  { href: '/mina-sidor', label: 'Översikt', short: 'Hem', icon: 'home' },
  { href: '/mina-sidor/avier', label: 'Avier och betalningar', short: 'Avier', icon: 'invoice' },
  { href: '/mina-sidor/avtal', label: 'Avtal och nycklar', short: 'Avtal', icon: 'contract' },
  { href: '/mina-sidor/felanmalan', label: 'Felanmälan', short: 'Felanmälan', icon: 'fault' },
  { href: '/mina-sidor/meddelanden', label: 'Meddelanden', short: 'Meddelanden', icon: 'message' },
];

function isActive(pathname: string, href: string) {
  return href === '/mina-sidor' ? pathname === href : pathname === href || pathname.startsWith(`${href}/`);
}

/** Bolagets logotyp på en vit platta, så att den ser rätt ut även i mörkt läge. */
export function CompanyBadge({ me, size = 'md' }: { me: PortalMe; size?: 'md' | 'lg' }) {
  const c = me.company;
  if (c.hasLogo) {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <span className={cx('inline-flex items-center rounded-md bg-(--color-paper) px-2 py-1 ring-1 ring-inset ring-line', size === 'lg' ? 'h-12' : 'h-9')}>
        <img src={`/api/portal/logo?v=${c.logoVersion ?? 0}`} alt={c.name} className="h-full w-auto max-w-[160px] object-contain" />
      </span>
    );
  }
  const initials = (c.shortName ?? c.name).replace(/\b(AB|Fastighets?|K)\b/g, '').trim().slice(0, 2).toUpperCase();
  return (
    <span
      className={cx('inline-flex shrink-0 items-center justify-center rounded-md font-semibold text-(--color-on-co)', size === 'lg' ? 'size-12 text-[16px]' : 'size-9 text-[13px]')}
      style={{ background: c.accent }}
      aria-hidden
    >
      {initials || 'MS'}
    </span>
  );
}

function AccountMenu({ me }: { me: PortalMe }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const pathname = usePathname();
  useEffect(() => setOpen(false), [pathname]);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', esc);
    };
  }, [open]);

  async function logout() {
    await portalApi('/portal/auth/logout', { method: 'POST' }).catch(() => undefined);
    window.location.href = '/mina-sidor/logga-in?utloggad=1';
  }

  return (
    <div className="relative" ref={ref}>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-label="Konto och inställningar"
        className="flex size-9 items-center justify-center rounded-full bg-subtle text-ink-2 ring-1 ring-inset ring-line transition-colors hover:text-ink"
      >
        <Icon name="user" />
      </button>
      {open && (
        <div className="absolute right-0 top-11 z-30 w-[260px] rounded-lg bg-surface p-2 shadow-pop">
          <div className="px-2.5 pb-2 pt-1.5">
            <div className="truncate text-[13.5px] font-medium">{me.customer.name}</div>
            <div className="truncate text-[12px] text-ink-3">{me.account.email}</div>
          </div>
          <Link href="/mina-sidor/uppgifter" className="block rounded-md px-2.5 py-2 text-[13.5px] hover:bg-subtle">
            Mina uppgifter
          </Link>
          <div className="px-2.5 py-2">
            <div className="mb-1.5 text-[12px] text-ink-3">Utseende</div>
            <ThemeToggle className="w-full" />
          </div>
          <button type="button" onClick={logout} className="block w-full rounded-md px-2.5 py-2 text-left text-[13.5px] text-bad hover:bg-bad-soft">
            Logga ut
          </button>
        </div>
      )}
    </div>
  );
}

/** Ramen för Mina sidor: bolagets namn och logotyp överst, menyrad på dator och flikrad längst ned på mobilen. */
export function PortalFrame({ children }: { children: ReactNode }) {
  const { me } = usePortal();
  const pathname = usePathname();
  return (
    <div className="min-h-screen pb-[calc(72px+env(safe-area-inset-bottom))] sm:pb-10">
      <div className="h-1 w-full" style={{ background: me.company.accent }} aria-hidden />
      <header className="border-b border-line bg-surface">
        <div className="mx-auto flex w-full max-w-[880px] items-center gap-3 px-4 py-3">
          <CompanyBadge me={me} />
          <div className="min-w-0 flex-1">
            <div className="truncate text-[14px] font-semibold leading-tight">{me.company.name}</div>
            <div className="text-[12px] text-ink-3">Mina sidor</div>
          </div>
          <AccountMenu me={me} />
        </div>
        <nav aria-label="Mina sidor" className="mx-auto hidden w-full max-w-[880px] gap-1 px-2 sm:flex">
          {NAV.map((n) => {
            const active = isActive(pathname, n.href);
            return (
              <Link
                key={n.href}
                href={n.href}
                aria-current={active ? 'page' : undefined}
                className={cx(
                  '-mb-px flex h-10 items-center gap-1.5 border-b-2 px-3 text-[13px] font-medium transition-colors',
                  active ? 'border-accent text-ink' : 'border-transparent text-ink-3 hover:text-ink',
                )}
              >
                {n.label}
                {n.icon === 'message' && me.unreadMessages > 0 && (
                  <span className="rounded-full bg-accent-soft px-1.5 py-px text-[11px] text-accent tabular">{me.unreadMessages}</span>
                )}
              </Link>
            );
          })}
        </nav>
      </header>

      <main className="mx-auto w-full max-w-[880px] px-4 py-5 sm:py-8">{children}</main>

      <footer className="mx-auto hidden w-full max-w-[880px] items-center gap-2 px-4 pb-2 text-[12px] text-ink-3 sm:flex">
        <Logo size={12} className="text-ink-3" />
        <span>
          Drivs med <Wordmark className="text-[12px] text-ink-3" />
        </span>
      </footer>

      <nav
        aria-label="Mina sidor"
        className="fixed inset-x-0 bottom-0 z-20 grid grid-cols-5 border-t border-line bg-surface pb-[env(safe-area-inset-bottom)] sm:hidden"
      >
        {NAV.map((n) => {
          const active = isActive(pathname, n.href);
          return (
            <Link
              key={n.href}
              href={n.href}
              aria-current={active ? 'page' : undefined}
              className={cx('relative flex h-16 flex-col items-center justify-center gap-1 text-[11px] font-medium', active ? 'text-accent' : 'text-ink-3')}
            >
              <Icon name={n.icon} />
              <span className="max-w-full truncate px-0.5">{n.short}</span>
              {n.icon === 'message' && me.unreadMessages > 0 && (
                <span className="absolute right-[calc(50%-18px)] top-2 flex size-4 items-center justify-center rounded-full bg-brand text-[10px] text-on-brand tabular">
                  {me.unreadMessages}
                </span>
              )}
            </Link>
          );
        })}
      </nav>
    </div>
  );
}

/** Rubrik på en sida i Mina sidor. */
export function PortalTitle({ title, description, actions }: { title: string; description?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
      <div className="min-w-0">
        <h1 className="text-[20px] font-semibold leading-tight tracking-[-0.015em] sm:text-[22px]">{title}</h1>
        {description && <p className="mt-1 text-[13.5px] text-ink-2">{description}</p>}
      </div>
      {actions}
    </div>
  );
}

/** Länk som ser ut som en knapp. */
export function LinkButton({ href, children, variant = 'primary', className, external }: { href: string; children: ReactNode; variant?: 'primary' | 'secondary'; className?: string; external?: boolean }) {
  const cls = cx(
    'inline-flex h-9 items-center justify-center gap-1.5 whitespace-nowrap rounded-md px-3.5 text-[13.5px] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent',
    variant === 'primary' ? 'bg-brand text-on-brand hover:bg-brand-hover' : 'bg-surface text-ink shadow-card hover:bg-subtle',
    className,
  );
  if (external) {
    return (
      <a href={href} className={cls} target="_blank" rel="noopener">
        {children}
      </a>
    );
  }
  return (
    <Link href={href} className={cls}>
      {children}
    </Link>
  );
}

/** Ram för Mina sidor innan hyresgästen loggat in. Bolaget är okänt här, så ramen är neutral. */
export function PortalAuthFrame({ title, subtitle, children }: { title: string; subtitle?: string; children: ReactNode }) {
  return (
    <main className="relative flex min-h-screen items-center justify-center p-4">
      <ThemeToggle className="absolute right-4 top-4 w-24" />
      <div className="w-full max-w-[380px]">
        <div className="mb-8 text-[12px] font-semibold uppercase tracking-[0.08em] text-accent">Mina sidor för hyresgäster</div>
        <h1 className="text-[22px] font-semibold tracking-[-0.01em]">{title}</h1>
        {subtitle && <p className="mt-1.5 text-[13.5px] leading-relaxed text-ink-2">{subtitle}</p>}
        <div className="mt-6">{children}</div>
      </div>
    </main>
  );
}


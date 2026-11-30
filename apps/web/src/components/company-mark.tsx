import { companyColor, companyInitials } from '@/lib/company-color';
import { cx } from './ui';

/** Fyrkantigt bolagsmärke i bolagets färg, med kortnamn eller initialer. */
export function CompanyMark({
  name,
  shortName,
  color,
  size = 28,
  className,
}: {
  name: string;
  shortName?: string | null;
  color: string | null | undefined;
  size?: number;
  className?: string;
}) {
  const letters = companyInitials(name, shortName);
  return (
    <span
      aria-hidden
      className={cx('flex shrink-0 items-center justify-center rounded-md font-semibold tracking-[0.02em]', className)}
      style={{
        width: size,
        height: size,
        fontSize: letters.length > 2 ? size * 0.34 : size * 0.4,
        background: companyColor(color),
        color: 'var(--color-on-co)',
      }}
    >
      {letters}
    </span>
  );
}

/** Liten färgprick i bolagets färg, för listor. */
export function CompanyDot({ color, className }: { color: string | null | undefined; className?: string }) {
  return <span aria-hidden className={cx('inline-block size-2 shrink-0 rounded-full', className)} style={{ background: companyColor(color) }} />;
}

/**
 * Bolagsfärger. Varje bolag har en egen färg (vald under Bolag) som visas i
 * bolagsväljaren, i listen överst på sidan och i bolagsmärket. Värdena är
 * tokens i globals.css med egna nyanser för ljust och mörkt läge.
 */
export const COMPANY_COLORS = [
  { key: 'gron', label: 'Grön' },
  { key: 'terrakotta', label: 'Terrakotta' },
  { key: 'skiffer', label: 'Skifferblå' },
  { key: 'guld', label: 'Guld' },
  { key: 'rosa', label: 'Rosa' },
  { key: 'petrol', label: 'Petrol' },
  { key: 'oliv', label: 'Oliv' },
  { key: 'grafit', label: 'Grafit' },
] as const;

/** CSS-färg för ett bolag. Okänd eller saknad färg blir grön. */
export function companyColor(key: string | null | undefined): string {
  const k = COMPANY_COLORS.some((c) => c.key === key) ? key : 'gron';
  return `var(--color-co-${k})`;
}

/** Svag bakgrund i bolagets färg, fungerar i både ljust och mörkt läge. */
export function companyTint(key: string | null | undefined, percent = 16): string {
  return `color-mix(in srgb, ${companyColor(key)} ${percent}%, transparent)`;
}

/** Bokstäverna i bolagsmärket: kortnamnet om det är högst tre tecken, annars initialer eller två första bokstäverna. */
export function companyInitials(name: string, shortName?: string | null): string {
  const s = shortName?.trim();
  if (s && s.length <= 3 && !/\s/.test(s)) return s.toUpperCase();
  const words = (s || name).split(/\s+/).filter((w) => /^[A-Za-zÅÄÖåäö0-9]/.test(w));
  // Ett ensamt ord (Hemporten) blir två bokstäver (HE), så att det skiljer sig från andra på H.
  if (s && words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return words
    .slice(0, 2)
    .map((w) => w[0].toUpperCase())
    .join('');
}

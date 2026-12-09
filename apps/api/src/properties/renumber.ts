/**
 * Förslag på logiska objektsnummer: <FASTIGHETENS KORTNAMN>-<nummer>.
 *
 *   Lägenhet   BANK-1001  (Lantmäteriets fyrsiffriga lägenhetsnummer)
 *   Lokal      BANK-L01   (även kontor och restaurang)
 *   Parkering  BANK-P01
 *   Förråd     BANK-F01
 *   Hotell     BANK-H01
 *   Övrigt     BANK-X01
 *
 * Lägenheter utan känt lägenhetsnummer får BANK-B01 och en anteckning om att
 * numret bör kontrolleras. Rena funktioner utan databas, så att de kan testas.
 */

export interface RenumberProperty {
  id: string;
  companyId: string;
  name: string;
  addressLine: string | null;
  shortCode: string | null;
}

export interface RenumberObject {
  id: string;
  companyId: string;
  propertyId: string;
  objectNr: string;
  type: string;
  apartmentNr: string | null;
  addressLine: string | null;
  description: string | null;
}

export interface Suggestion {
  id: string;
  suggestedNr: string;
  note: string | null;
}

const TYPE_LETTER: Record<string, string> = {
  commercial: 'L',
  office: 'L',
  restaurant: 'L',
  parking: 'P',
  storage: 'F',
  hotel_room: 'H',
  hotel_apartment: 'H',
  other: 'X',
};

/** Ord som inte säger något om vilken gata det är ("Norra Skolgatan" → SKOL). */
const SKIP_WORDS = new Set(['norra', 'södra', 'östra', 'västra', 'n', 's', 'ö', 'v', 'lilla', 'stora', 'nya', 'gamla', 'gamle']);

export const SHORT_CODE_RE = /^[A-Z0-9ÅÄÖ]{1,10}$/;

/** Natursortering: 10002 före 10010 och P2 före P10. */
export function naturalCompare(a: string, b: string): number {
  return a.localeCompare(b, 'sv', { numeric: true, sensitivity: 'base' });
}

function fold(s: string): string {
  return s
    .toUpperCase()
    .replace(/[ÅÄ]/g, 'A')
    .replace(/Ö/g, 'O')
    .normalize('NFD')
    .replace(/[^A-Z0-9]/g, '');
}

/** Kortnamn från fastighetens namn eller adress: fyra första bokstäverna i gatunamnet. */
export function deriveShortCode(p: Pick<RenumberProperty, 'name' | 'addressLine'>): string {
  for (const source of [p.addressLine, p.name]) {
    if (!source) continue;
    const words = source.split(/[\s,]+/).filter((w) => /[a-zåäö]/i.test(w));
    const word = words.find((w) => !SKIP_WORDS.has(w.toLowerCase().replace(/\.$/, ''))) ?? words[0];
    const code = word ? fold(word).slice(0, 4) : '';
    if (code) return code;
  }
  return 'FAST';
}

function houseNumber(p: Pick<RenumberProperty, 'name' | 'addressLine'>): string {
  return (p.addressLine ?? p.name).match(/\b(\d+)\s*[A-Za-z]?\b/)?.[1] ?? '';
}

/**
 * Kortnamn per fastighet. Ett sparat kortnamn används som det är. Annars föreslås
 * ett från gatunamnet, och om två fastigheter får samma läggs husnumret till (BANK18).
 */
export function shortCodes(props: RenumberProperty[], overrides: Record<string, string> = {}): Map<string, string> {
  const out = new Map<string, string>();
  const used = new Set<string>();
  const fixed = props.filter((p) => overrides[p.id] || p.shortCode);
  for (const p of fixed) {
    const code = overrides[p.id] || p.shortCode!;
    out.set(p.id, code);
    used.add(code);
  }
  const rest = props.filter((p) => !out.has(p.id));
  const base = new Map(rest.map((p) => [p.id, deriveShortCode(p)]));
  const count = new Map<string, number>();
  for (const c of base.values()) count.set(c, (count.get(c) ?? 0) + 1);
  for (const p of rest) {
    let code = base.get(p.id)!;
    if ((count.get(code) ?? 0) > 1 || used.has(code)) code = (code + houseNumber(p)).slice(0, 10);
    let candidate = code;
    for (let i = 2; used.has(candidate); i++) candidate = `${code.slice(0, 9)}${i}`;
    out.set(p.id, candidate);
    used.add(candidate);
  }
  return out;
}

/** Fyrsiffrigt lägenhetsnummer enligt Lantmäteriet, om det går att hitta. */
export function apartmentNumber(o: Pick<RenumberObject, 'apartmentNr' | 'addressLine' | 'description' | 'objectNr'>): string | null {
  const own = o.apartmentNr?.trim().replace(/^lgh\.?\s*/i, '');
  if (own && /^\d{4}$/.test(own)) return own;
  const re = /(?:skatteverkets?\s*(?:nummer|nr)|lägenhetsnummer|lgh\.?\s*(?:nr\.?)?)\s*[:.]?\s*(\d{4})(?!\d)/i;
  for (const text of [o.addressLine, o.description]) {
    const m = text?.match(re);
    if (m) return m[1];
  }
  // Nuvarande nummer som redan är ett lägenhetsnummer (1001) eller slutar med ett (7-1101)
  const fromNr = o.objectNr.match(/^(?:[^-]+-)?(\d{4})$/);
  return fromNr ? fromNr[1] : null;
}

/**
 * Förslag för alla objekt. Objekten numreras per fastighet och typ i ordning
 * efter nuvarande nummer, så att ordningen från Hogia behålls.
 */
export function suggestNumbers(props: RenumberProperty[], objects: RenumberObject[], overrides: Record<string, string> = {}): Suggestion[] {
  const codes = shortCodes(props, overrides);
  const out = new Map<string, Suggestion>();
  const byProperty = new Map<string, RenumberObject[]>();
  for (const o of objects) byProperty.set(o.propertyId, [...(byProperty.get(o.propertyId) ?? []), o]);

  for (const [propertyId, list] of byProperty) {
    const code = codes.get(propertyId) ?? 'FAST';
    const sorted = [...list].sort((a, b) => naturalCompare(a.objectNr, b.objectNr));

    // Lägenheter: lägenhetsnumret om det finns och inte redan är taget
    const taken = new Map<string, string>();
    const withoutNr: RenumberObject[] = [];
    const series = new Map<string, RenumberObject[]>();
    for (const o of sorted) {
      if (o.type === 'apartment') {
        const nr = apartmentNumber(o);
        if (nr && !taken.has(nr)) {
          taken.set(nr, o.objectNr);
          out.set(o.id, { id: o.id, suggestedNr: `${code}-${nr}`, note: null });
          continue;
        }
        withoutNr.push(o);
        out.set(o.id, {
          id: o.id,
          suggestedNr: '',
          note: nr
            ? `Lägenhetsnummer ${nr} används redan av ${taken.get(nr)}. Kontrollera och skriv rätt nummer.`
            : 'Lägenhetsnumret saknas. Skriv in Lantmäteriets nummer (t.ex. 1001) om du vet det.',
        });
        continue;
      }
      const letter = TYPE_LETTER[o.type] ?? 'X';
      series.set(letter, [...(series.get(letter) ?? []), o]);
    }
    if (withoutNr.length) series.set('B', withoutNr);

    for (const [letter, items] of series) {
      const width = Math.max(2, String(items.length).length);
      items.forEach((o, i) => {
        const nr = `${code}-${letter}${String(i + 1).padStart(width, '0')}`;
        const prev = out.get(o.id);
        out.set(o.id, { id: o.id, suggestedNr: nr, note: prev?.note ?? null });
      });
    }
  }
  return objects.map((o) => out.get(o.id)!);
}

export interface RenumberProblem {
  id: string;
  message: string;
}

/**
 * Kontrollerar en lista med nya nummer mot alla objekt i bolagen: tomma nummer,
 * för långa nummer och dubbletter efter bytet (även mot objekt som inte byter nummer).
 */
export function checkRenumber(objects: Pick<RenumberObject, 'id' | 'companyId' | 'objectNr'>[], changes: { id: string; newNr: string }[]): RenumberProblem[] {
  const problems: RenumberProblem[] = [];
  const byId = new Map(objects.map((o) => [o.id, o]));
  const finalNr = new Map(objects.map((o) => [o.id, o.objectNr]));
  const seen = new Set<string>();
  for (const c of changes) {
    if (seen.has(c.id))
      problems.push({
        id: c.id,
        message: 'Objektet finns två gånger i listan',
      });
    seen.add(c.id);
    if (!byId.has(c.id)) {
      problems.push({
        id: c.id,
        message: 'Objektet finns inte, eller så saknar du behörighet att ändra det',
      });
      continue;
    }
    const nr = c.newNr.trim();
    if (!nr) problems.push({ id: c.id, message: 'Nytt nummer saknas' });
    else if (nr.length > 50) problems.push({ id: c.id, message: 'Numret får vara högst 50 tecken' });
    finalNr.set(c.id, nr);
  }
  const owners = new Map<string, string[]>();
  for (const o of objects) {
    const key = `${o.companyId}|${finalNr.get(o.id)!.toLowerCase()}`;
    owners.set(key, [...(owners.get(key) ?? []), o.id]);
  }
  const changed = new Set(changes.map((c) => c.id));
  for (const ids of owners.values()) {
    if (ids.length < 2) continue;
    for (const id of ids) {
      if (!changed.has(id)) continue;
      const others = ids.filter((x) => x !== id).map((x) => byId.get(x)!.objectNr);
      problems.push({
        id,
        message: `${finalNr.get(id)} blir samma nummer som för ${others.join(', ')}`,
      });
    }
  }
  return problems;
}

/**
 * Maskering av personuppgifter innan text lämnar TerraMetry.
 *
 * Personnummer och samordningsnummer, bankkontonummer, IBAN, e-postadresser och
 * telefonnummer byts mot platshållare som [PERSONNR_1]. Platshållarna och vad de
 * stod för stannar i TerraMetry, så att ett svar som pekar på en platshållare kan
 * översättas tillbaka här. Organisationsnummer för bolag (månadssiffra 20 eller
 * högre), bankgiro och OCR-nummer lämnas kvar eftersom de behövs för att känna
 * igen leverantörer och betalningar och inte pekar ut en privatperson.
 */

export type MaskKind = 'PERSONNR' | 'KONTO' | 'IBAN' | 'EPOST' | 'TELEFON';

export interface MaskResult {
  text: string;
  /** Platshållare till ursprunglig text. Skickas aldrig till leverantören. */
  map: Record<string, string>;
  counts: Record<MaskKind, number>;
}

const validDate = (yy: string, mm: string, dd: string): boolean => {
  const m = Number(mm);
  let d = Number(dd);
  if (d > 60) d -= 60; // samordningsnummer
  return m >= 1 && m <= 12 && d >= 1 && d <= 31 && yy.length > 0;
};

interface Rule {
  kind: MaskKind;
  re: RegExp;
  accept?: (m: RegExpExecArray) => boolean;
}

// Ordningen spelar roll: IBAN och personnummer före kontonummer och telefon.
const RULES: Rule[] = [
  { kind: 'EPOST', re: /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g },
  { kind: 'IBAN', re: /\bSE\s?\d{2}(?:\s?\d{4}){5}\b/gi },
  {
    // ÅÅÅÅMMDD-NNNN, ÅÅMMDD-NNNN, ÅÅMMDD+NNNN, ÅÅÅÅMMDDNNNN och ÅÅMMDDNNNN
    kind: 'PERSONNR',
    re: /(?<![\d-])((?:19|20)?)(\d{2})(\d{2})(\d{2})\s?[-+]?\s?(\d{4})(?![\d-])/g,
    accept: (m) => validDate(m[2], m[3], m[4]),
  },
  {
    // Clearingnummer följt av kontonummer: 8327-9 123 456 789-1, 1234-5678901, 1234 12 34567
    kind: 'KONTO',
    re: /(?<!\d)\d{4}(?:-\d)?[\s,-]+\d[\d\s-]{5,14}\d(?!\d)/g,
    accept: (m) => {
      const digits = m[0].replace(/\D/g, '');
      return digits.length >= 10 && digits.length <= 17;
    },
  },
  { kind: 'TELEFON', re: /(?<![\d])(?:\+46|0046|0)\s?7\d(?:[\s-]?\d){7}(?!\d)/g },
  { kind: 'TELEFON', re: /(?<![\d])(?:\+46|0046)\s?\d{1,3}(?:[\s-]?\d){5,8}(?!\d)/g },
];

export function mask(input: string, start?: MaskResult): MaskResult {
  const out: MaskResult = start ?? { text: '', map: {}, counts: { PERSONNR: 0, KONTO: 0, IBAN: 0, EPOST: 0, TELEFON: 0 } };
  const reverse = new Map(Object.entries(out.map).map(([k, v]) => [v, k]));
  let text = input;
  for (const rule of RULES) {
    text = text.replace(rule.re, (...args) => {
      const match = args[0] as string;
      const groups = args.slice(0, -2) as string[];
      const exec = Object.assign([...groups], { index: 0, input: text }) as unknown as RegExpExecArray;
      if (rule.accept && !rule.accept(exec)) return match;
      const existing = reverse.get(match);
      if (existing) return existing;
      out.counts[rule.kind] += 1;
      const token = `[${rule.kind}_${out.counts[rule.kind]}]`;
      out.map[token] = match;
      reverse.set(match, token);
      return token;
    });
  }
  out.text = text;
  return out;
}

/** Totalt antal maskerade uppgifter. */
export function maskedCount(r: MaskResult): number {
  return Object.values(r.counts).reduce((s, n) => s + n, 0);
}

/**
 * Sista kontrollen innan något skickas: finns det fortfarande något som ser ut
 * som ett personnummer eller ett bankkonto? Då stoppas anropet hellre än att
 * uppgiften läcker.
 */
export function leaksPersonalData(text: string): boolean {
  const check = mask(text);
  return check.counts.PERSONNR > 0 || check.counts.KONTO > 0 || check.counts.IBAN > 0;
}

/** Sätter tillbaka ursprunglig text för platshållare i ett svar (bara inom TerraMetry). */
export function unmask(text: string, map: Record<string, string>): string {
  return text.replace(/\[(PERSONNR|KONTO|IBAN|EPOST|TELEFON)_\d+\]/g, (t) => map[t] ?? t);
}

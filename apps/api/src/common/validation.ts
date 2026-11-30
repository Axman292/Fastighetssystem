import { BadRequestException } from '@nestjs/common';
import { z, ZodTypeAny } from 'zod';

/** Luhn-kontroll (modulus 10) som används för organisationsnummer, personnummer och OCR. */
export function luhnValid(digits: string): boolean {
  if (!/^\d+$/.test(digits)) return false;
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
  }
  return sum % 10 === 0;
}

/** Normaliserar till NNNNNN-NNNN och kontrollerar kontrollsiffran. */
export function normalizeOrgNr(input: string): string | null {
  const digits = input.replace(/\D/g, '');
  const ten = digits.length === 12 ? digits.slice(2) : digits;
  if (ten.length !== 10 || !luhnValid(ten)) return null;
  return `${ten.slice(0, 6)}-${ten.slice(6)}`;
}

export const orgNrSchema = z
  .string()
  .transform((v, ctx) => {
    const n = normalizeOrgNr(v);
    if (!n) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Ogiltigt organisationsnummer' });
      return z.NEVER;
    }
    return n;
  });

const optionalText = z
  .string()
  .trim()
  .max(200)
  .optional()
  .nullable()
  .transform((v) => (v ? v : null));

export const text = { optional: optionalText };

/** Bankgiro NNN-NNNN eller NNNN-NNNN med kontrollsiffra. */
export function normalizeBankgiro(input: string): string | null {
  const d = input.replace(/\D/g, '');
  if (d.length < 7 || d.length > 8 || !luhnValid(d)) return null;
  return `${d.slice(0, d.length - 4)}-${d.slice(-4)}`;
}

/** Plusgiro: 2–8 siffror med kontrollsiffra, skrivs med bindestreck före sista siffran. */
export function normalizePlusgiro(input: string): string | null {
  const d = input.replace(/\D/g, '');
  if (d.length < 2 || d.length > 8 || !luhnValid(d)) return null;
  return `${d.slice(0, -1)}-${d.slice(-1)}`;
}

/** Fält för bank- eller plusgiro: tomt blir null, annars kontrolleras och normaliseras numret. */
export const giro = (fn: (s: string) => string | null, message: string) =>
  z
    .string()
    .trim()
    .nullable()
    .optional()
    .transform((v, ctx) => {
      if (!v) return null;
      const n = fn(v);
      if (!n) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message });
        return z.NEVER;
      }
      return n;
    });


/**
 * Svenska felmeddelanden för zods standardfel, så att användaren aldrig ser
 * "Expected string, received null" eller "Required". Egna meddelanden i schemana gäller först.
 */
const svenskaFel: z.ZodErrorMap = (issue, ctx) => {
  switch (issue.code) {
    case z.ZodIssueCode.invalid_type:
      if (issue.received === 'undefined' || issue.received === 'null') return { message: 'Måste fyllas i' };
      if (issue.expected === 'number') return { message: 'Ange ett tal' };
      if (issue.expected === 'string') return { message: 'Ange en text' };
      if (issue.expected === 'boolean') return { message: 'Ange ja eller nej' };
      return { message: 'Ogiltigt värde' };
    case z.ZodIssueCode.invalid_enum_value:
      return { message: 'Välj ett av alternativen' };
    case z.ZodIssueCode.invalid_string:
      if (issue.validation === 'email') return { message: 'Ogiltig e-postadress' };
      if (issue.validation === 'uuid') return { message: 'Måste väljas' };
      if (issue.validation === 'regex') return { message: 'Ogiltigt format' };
      return { message: 'Ogiltig text' };
    case z.ZodIssueCode.too_small:
      if (issue.type === 'string') return { message: Number(issue.minimum) <= 1 ? 'Måste fyllas i' : `Minst ${issue.minimum} tecken` };
      if (issue.type === 'array') return { message: Number(issue.minimum) <= 1 ? 'Välj minst en' : `Välj minst ${issue.minimum}` };
      if (issue.type === 'number') return { message: issue.inclusive ? `Minst ${issue.minimum}` : `Måste vara större än ${issue.minimum}` };
      return { message: 'För litet värde' };
    case z.ZodIssueCode.too_big:
      if (issue.type === 'string') return { message: `Högst ${issue.maximum} tecken` };
      if (issue.type === 'array') return { message: `Högst ${issue.maximum} st` };
      if (issue.type === 'number') return { message: issue.inclusive ? `Högst ${issue.maximum}` : `Måste vara mindre än ${issue.maximum}` };
      return { message: 'För stort värde' };
    case z.ZodIssueCode.not_finite:
      return { message: 'Ange ett tal' };
    case z.ZodIssueCode.invalid_date:
      return { message: 'Ogiltigt datum' };
    default:
      return { message: ctx.defaultError };
  }
};
z.setErrorMap(svenskaFel);

/** Tar bort värdet på en sökväg i ett objekt (en kopia görs). */
function withoutPath(body: unknown, path: (string | number)[]): unknown {
  if (!path.length || body === null || typeof body !== 'object') return body;
  const [head, ...rest] = path;
  if (Array.isArray(body)) {
    if (!rest.length) return body;
    const copy = [...body];
    copy[Number(head)] = withoutPath(copy[Number(head)], rest);
    return copy;
  }
  const copy: Record<string, unknown> = { ...(body as Record<string, unknown>) };
  if (rest.length) copy[head] = withoutPath(copy[head], rest);
  else delete copy[head];
  return copy;
}

export function parse<S extends ZodTypeAny>(schema: S, body: unknown): z.output<S> {
  let r = schema.safeParse(body);
  // Formulären skickar tomma fält som null. Ett fält som inte tar emot null räknas då som
  // inte ifyllt, i stället för att ge ett obegripligt fel ("Expected string, received null").
  for (let i = 0; i < 50 && !r.success; i++) {
    const nulls = r.error.issues.filter((x) => x.code === z.ZodIssueCode.invalid_type && x.received === 'null' && x.path.length > 0);
    if (!nulls.length) break;
    for (const n of nulls) body = withoutPath(body, n.path);
    r = schema.safeParse(body);
  }
  if (!r.success) {
    throw new BadRequestException({
      message: 'Ogiltiga uppgifter',
      fields: r.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
    });
  }
  return r.data;
}

import { BadRequestException } from '@nestjs/common';
import { z } from 'zod';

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
      ctx.addIssue({ code: 'custom', message: 'Ogiltigt organisationsnummer' });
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
        ctx.addIssue({ code: 'custom', message });
        return z.NEVER;
      }
      return n;
    });


/**
 * Svenska felmeddelanden för zods standardfel, så att användaren aldrig ser
 * "Invalid input: expected string, received null" eller liknande. Egna meddelanden i schemana gäller först.
 */
const svenskaFel = (issue: z.core.$ZodRawIssue): string | undefined => {
  switch (issue.code) {
    case 'invalid_type':
      if (issue.input === undefined || issue.input === null) return 'Måste fyllas i';
      if (issue.expected === 'number') return 'Ange ett tal';
      if (issue.expected === 'string') return 'Ange en text';
      if (issue.expected === 'boolean') return 'Ange ja eller nej';
      if (issue.expected === 'date') return 'Ogiltigt datum';
      return 'Ogiltigt värde';
    case 'invalid_value':
      return 'Välj ett av alternativen';
    case 'invalid_format':
      if (issue.format === 'email') return 'Ogiltig e-postadress';
      if (issue.format === 'uuid' || issue.format === 'guid') return 'Måste väljas';
      if (issue.format === 'regex') return 'Ogiltigt format';
      return 'Ogiltig text';
    case 'too_small':
      if (issue.origin === 'string') return Number(issue.minimum) <= 1 ? 'Måste fyllas i' : `Minst ${issue.minimum} tecken`;
      if (issue.origin === 'array' || issue.origin === 'set') return Number(issue.minimum) <= 1 ? 'Välj minst en' : `Välj minst ${issue.minimum}`;
      if (issue.origin === 'number' || issue.origin === 'int' || issue.origin === 'bigint')
        return issue.inclusive ? `Minst ${issue.minimum}` : `Måste vara större än ${issue.minimum}`;
      return 'För litet värde';
    case 'too_big':
      if (issue.origin === 'string') return `Högst ${issue.maximum} tecken`;
      if (issue.origin === 'array' || issue.origin === 'set') return `Högst ${issue.maximum} st`;
      if (issue.origin === 'number' || issue.origin === 'int' || issue.origin === 'bigint')
        return issue.inclusive ? `Högst ${issue.maximum}` : `Måste vara mindre än ${issue.maximum}`;
      return 'För stort värde';
    case 'not_multiple_of':
      return 'Ogiltigt värde';
    case 'unrecognized_keys':
      return 'Okända fält';
    default:
      return undefined;
  }
};
z.config({ customError: svenskaFel });

/**
 * Eget meddelande när värdet har fel typ, t.ex. text i ett beloppsfält. Saknas värdet
 * gäller det vanliga "Måste fyllas i" (motsvarar zod 3:s invalid_type_error).
 */
export const typeError = (message: string) => (issue: z.core.$ZodRawIssue) =>
  issue.code === 'invalid_type' && issue.input !== undefined && issue.input !== null ? message : undefined;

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

export function parse<S extends z.ZodType>(schema: S, body: unknown): z.output<S> {
  const run = (b: unknown) => schema.safeParse(b, { reportInput: true });
  let r = run(body);
  // Formulären skickar tomma fält som null. Ett fält som inte tar emot null räknas då som
  // inte ifyllt, i stället för att ge ett obegripligt fel ("Expected string, received null").
  for (let i = 0; i < 50 && !r.success; i++) {
    const nulls = r.error.issues.filter((x) => x.code === 'invalid_type' && x.input === null && x.path.length > 0);
    if (!nulls.length) break;
    for (const n of nulls) body = withoutPath(body, n.path as (string | number)[]);
    r = run(body);
  }
  if (!r.success) {
    throw new BadRequestException({
      message: 'Ogiltiga uppgifter',
      fields: r.error.issues.map((i) => ({ path: i.path.map(String).join('.'), message: i.message })),
    });
  }
  return r.data;
}

/**
 * Tar bort standardvärden ur ett objektschema, för ändringar (PATCH) med `.partial()`.
 * I zod 4 sätts standardvärden även på valfria fält, så `schema.partial()` skulle annars skriva
 * över sparade värden med standardvärdet när fältet inte skickas.
 */
export function withoutDefaults<T extends z.ZodObject>(o: T): T {
  const strip = (t: z.ZodType): z.ZodType => {
    const def = t._zod.def as { type: string; innerType?: z.ZodType };
    if ((def.type === 'default' || def.type === 'prefault') && def.innerType) return strip(def.innerType);
    if (def.type === 'optional' && def.innerType) return strip(def.innerType).optional();
    if (def.type === 'nullable' && def.innerType) return strip(def.innerType).nullable();
    return t;
  };
  const shape: Record<string, z.ZodType> = {};
  for (const [k, v] of Object.entries(o.shape)) shape[k] = strip(v as z.ZodType);
  return z.object(shape) as unknown as T;
}

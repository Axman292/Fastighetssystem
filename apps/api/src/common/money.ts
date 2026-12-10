import { z } from 'zod';
import { typeError } from './validation';

/** Kronor (upp till två decimaler) till öre. Belopp lagras alltid som heltal i öre. */
export function kronorToOre(kr: number): number {
  return Math.round(kr * 100);
}

export function oreToKronor(ore: number | null | undefined): number | null {
  return ore === null || ore === undefined ? null : ore / 100;
}

/** Tar emot ett belopp i kronor och ger öre. */
export const kronor = z
  .number({ error: typeError('Ange ett belopp') })
  .finite()
  .min(0, 'Beloppet kan inte vara negativt')
  .max(1e12)
  .transform(kronorToOre);

export const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Ange datum som ÅÅÅÅ-MM-DD')
  .refine((s) => {
    const d = new Date(`${s}T00:00:00Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
  }, 'Datumet finns inte');

/** Dagen före ett ISO-datum. */
export function dayBefore(iso: string): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

/** Systemets tidszon. Datum som "i dag", förfallodag och räntedagar räknas alltid i svensk tid. */
export const TIME_ZONE = 'Europe/Stockholm';

const swedishDate = new Intl.DateTimeFormat('sv-SE', { timeZone: TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit' });

/** Dagens datum i Sverige (ÅÅÅÅ-MM-DD), inte i UTC. Strax efter midnatt är det alltså redan den nya dagen. */
export function today(at: Date = new Date()): string {
  return swedishDate.format(at);
}

/** Innevarande år i Sverige. */
export function currentYear(at: Date = new Date()): number {
  return Number(today(at).slice(0, 4));
}

import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { giro, normalizeBankgiro, parse, typeError, withoutDefaults } from '../src/common/validation';

const fieldsOf = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    return (e as { response: { fields: { path: string; message: string }[] } }).response.fields;
  }
  throw new Error('inget fel');
};

describe('parse', () => {
  const schema = z.object({ name: z.string(), from: z.string().optional(), nested: z.object({ a: z.string().optional() }).optional() });

  it('räknar null i ett fält som inte tar emot null som inte ifyllt', () => {
    expect(parse(schema, { name: 'x', from: null, nested: { a: null } })).toEqual({ name: 'x', nested: {} });
  });

  it('ger svenska felmeddelanden i stället för zods engelska', () => {
    expect(fieldsOf(() => parse(schema, { name: null }))).toEqual([{ path: 'name', message: 'Måste fyllas i' }]);
    expect(fieldsOf(() => parse(z.object({ n: z.number() }), { n: 'abc' }))).toEqual([{ path: 'n', message: 'Ange ett tal' }]);
    expect(fieldsOf(() => parse(z.object({ t: z.enum(['a', 'b']) }), { t: 'c' }))).toEqual([{ path: 't', message: 'Välj ett av alternativen' }]);
  });

  it('svenska meddelanden även för format, längd, antal och e-post (zod 4)', () => {
    const f = z.object({ e: z.string().email(), id: z.string().uuid(), s: z.string().max(3), l: z.array(z.string()).min(1), n: z.number().int().min(5) });
    expect(fieldsOf(() => parse(f, { e: 'x', id: 'y', s: 'abcd', l: [], n: 2 }))).toEqual([
      { path: 'e', message: 'Ogiltig e-postadress' },
      { path: 'id', message: 'Måste väljas' },
      { path: 's', message: 'Högst 3 tecken' },
      { path: 'l', message: 'Välj minst en' },
      { path: 'n', message: 'Minst 5' },
    ]);
    expect(fieldsOf(() => parse(z.object({ n: z.number() }), { n: Infinity }))).toEqual([{ path: 'n', message: 'Ange ett tal' }]);
  });

  it('eget typfel gäller bara fel typ, inte ett tomt fält', () => {
    const s = z.object({ amount: z.number({ error: typeError('Ange ett belopp') }) });
    expect(fieldsOf(() => parse(s, { amount: 'tio' }))).toEqual([{ path: 'amount', message: 'Ange ett belopp' }]);
    expect(fieldsOf(() => parse(s, { amount: null }))).toEqual([{ path: 'amount', message: 'Måste fyllas i' }]);
  });

  it('ändringar med partial sätter inte standardvärden på fält som inte skickats', () => {
    const base = z.object({ name: z.string(), count: z.number().default(1), on: z.boolean().default(false).optional() });
    expect(base.partial().parse({ name: 'x' })).toEqual({ name: 'x', count: 1, on: false });
    expect(parse(withoutDefaults(base).partial(), { name: 'x' })).toEqual({ name: 'x' });
    expect(parse(withoutDefaults(base).partial(), { count: 3 })).toEqual({ count: 3 });
  });

  it('egna meddelanden i schemat gäller före de svenska standardmeddelandena', () => {
    expect(fieldsOf(() => parse(z.object({ s: z.string().min(2, 'Ange namn') }), { s: 'a' }))).toEqual([{ path: 's', message: 'Ange namn' }]);
  });
});

describe('giro', () => {
  const schema = z.object({ bankgiro: giro(normalizeBankgiro, 'Ogiltigt bankgironummer') }).partial();
  it('kontrollerar och normaliserar bankgiro', () => {
    expect(parse(schema, { bankgiro: '50501055' })).toEqual({ bankgiro: '5050-1055' });
    expect(parse(schema, { bankgiro: '' })).toEqual({ bankgiro: null });
    expect(parse(schema, {})).toEqual({});
    expect(fieldsOf(() => parse(schema, { bankgiro: '12' }))).toEqual([{ path: 'bankgiro', message: 'Ogiltigt bankgironummer' }]);
  });
});

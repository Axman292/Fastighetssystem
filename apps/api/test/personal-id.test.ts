import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { maskPersonalId } from '../src/common/personal-id';
import { login, startApp } from './helpers';

/** Personnummer visas bara för roller med rättigheten customer.personal_id.read. */
let app: INestApplication;
let stop: () => Promise<void>;

beforeAll(async () => {
  ({ app, stop } = await startApp('fastighet_test_personnummer'));
});
afterAll(async () => stop());

const PNR = '19121212-1212'; // Skatteverkets testpersonnummer

describe('personnummer efter roll', () => {
  it('maskerar de fyra sista siffrorna', () => {
    expect(maskPersonalId('19121212-1212')).toBe('19121212-****');
    expect(maskPersonalId(null)).toBeNull();
  });

  it('läsbehörig och attestant ser maskerat personnummer, förvaltare ser hela', async () => {
    const admin = await login(app);
    const companies = (await admin.get('/companies').expect(200)).body as { id: string; name: string }[];
    const companyId = companies.find((c) => c.name === 'P Dahlqvist Förvaltning AB')!.id;
    await admin.post('/auth/switch-company').send({ companyId }).expect(200);

    const person = (
      await admin.post('/customers').send({ kind: 'person', name: 'Test Testsson', nationalId: PNR, deliveryMethod: 'post' }).expect(201)
    ).body;
    const org = (await admin.post('/customers').send({ kind: 'organization', name: 'Testbolaget AB', nationalId: '5590000039', deliveryMethod: 'post' }).expect(201)).body;

    const users = [
      ['lisa@example.se', 'reader', true],
      ['atte@example.se', 'approver', true],
      ['frida@example.se', 'manager', false],
      ['rev@example.se', 'auditor', false],
    ] as const;
    for (const [email, roleKey] of users) {
      await admin.post('/users').send({ name: email, email, roleKey, password: 'Ett-langt-testlosen-99' }).expect(201);
    }

    for (const [email, , masked] of users) {
      const agent = await login(app, email, 'Ett-langt-testlosen-99');
      await agent.post('/auth/switch-company').send({ companyId }).expect(200);
      const expected = masked ? '19121212-****' : PNR;

      const list = (await agent.get('/customers').expect(200)).body as { id: string; nationalId: string | null }[];
      expect(list.find((c) => c.id === person.id)!.nationalId).toBe(expected);
      expect(list.find((c) => c.id === org.id)!.nationalId).toBe(org.nationalId);

      const one = (await agent.get(`/customers/${person.id}`).expect(200)).body;
      expect(one.nationalId).toBe(expected);

      // Den som inte får se personnummer kan inte heller söka fram någon på dem
      const search = (await agent.get(`/customers?q=${encodeURIComponent('1212-1212')}`).expect(200)).body as unknown[];
      expect(search).toHaveLength(masked ? 0 : 1);
    }

    // Koncernadministratören ser hela personnumret
    const full = (await admin.get(`/customers/${person.id}`).expect(200)).body;
    expect(full.nationalId).toBe(PNR);
  });
});

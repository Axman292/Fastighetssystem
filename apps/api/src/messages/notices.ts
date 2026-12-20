import type { PoolClient } from 'pg';
import { z } from 'zod';

/**
 * Anslagstavlan: anslag som hyresgästerna ser på Mina sidor, för hela bolaget
 * eller en fastighet, mellan publiceringsdatum och sista dag.
 */

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Ange datum som ÅÅÅÅ-MM-DD');

export const noticeSchema = z
  .object({
    propertyId: z.string().uuid().nullable().optional().or(z.literal('').transform(() => null)),
    title: z.string().trim().min(1, 'Skriv en rubrik').max(200),
    body: z.string().trim().min(1, 'Skriv anslagets text').max(10000),
    pinned: z.boolean().default(false),
    publishFrom: date,
    publishUntil: date.nullable().optional().or(z.literal('').transform(() => null)),
  })
  .refine((v) => !v.publishUntil || v.publishUntil >= v.publishFrom, { path: ['publishUntil'], message: 'Sista dag kan inte vara före publiceringsdatum' });

export type NoticeState = 'active' | 'upcoming' | 'expired';

export function noticeState(n: { publishFrom: string; publishUntil: string | null }, today: string): NoticeState {
  if (n.publishFrom > today) return 'upcoming';
  if (n.publishUntil && n.publishUntil < today) return 'expired';
  return 'active';
}

export const NOTICE_COLUMNS = `n.id, n.company_id as "companyId", n.property_id as "propertyId", p.name as "propertyName", n.title, n.body, n.pinned,
  n.publish_from::text as "publishFrom", n.publish_until::text as "publishUntil", n.created_at as "createdAt", n.updated_at as "updatedAt"`;

/** Anslag som en hyresgäst ser i dag: bolagets allmänna anslag och anslag för fastigheter där hyresgästen hyr nu. */
export async function tenantNotices(client: PoolClient, companyId: string, customerId: string, today: string) {
  const { rows } = await client.query(
    `select n.id, n.title, n.body, n.pinned, n.publish_from::text as "publishFrom", n.publish_until::text as "publishUntil", p.name as "propertyName"
     from notice n
     left join property p on p.id = n.property_id
     where n.company_id = $1
       and n.publish_from <= $3::date and (n.publish_until is null or n.publish_until >= $3::date)
       and (n.property_id is null or n.property_id in (
         select ro.property_id
         from contract k
         join contract_object x on x.contract_id = k.id
         join rental_object ro on ro.id = x.object_id
         where k.customer_id = $2 and k.company_id = $1 and k.status in ('active','terminated')
           and (k.end_date is null or k.end_date >= $3::date)
           and (x.valid_to is null or x.valid_to >= $3::date)
       ))
     order by n.pinned desc, n.publish_from desc, n.created_at desc
     limit 50`,
    [companyId, customerId, today],
  );
  return rows as { id: string; title: string; body: string; pinned: boolean; publishFrom: string; publishUntil: string | null; propertyName: string | null }[];
}

import { Body, Controller, Delete, Get, HttpCode, NotFoundException, Param, ParseUUIDPipe, Post, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import { Ctx, dbContext, RequestContext, requireCompany } from '../auth/request-context';
import { companyInfo } from '../billing/invoice-store';
import { parse } from '../common/validation';
import { withContext } from '../db/db';
import { createLetter, letterCreateSchema, letterPreview, letterPreviewSchema, printedLetters, renderLettersPdf } from './letters';

const pdfQuery = z.object({ mottagare: z.string().uuid().optional() });

/**
 * Brev till hyresgäster som skrivs ut och skickas med post. Systemet skickar
 * ingenting själv: brevet sparas och hämtas som PDF.
 */
@Controller('letters')
export class LettersController {
  @Get()
  list(@Ctx() ctx: RequestContext) {
    return withContext(dbContext(ctx), async (_db, client) =>
      (
        await client.query(
          `select l.id, l.company_id as "companyId", co.name as "companyName", l.letter_nr as "letterNr", l.name, l.subject,
                  l.recipient_count as "recipientCount", l.printed_at as "printedAt", l.created_at as "createdAt", u.name as "createdByName",
                  (select count(*)::int from letter_recipient r where r.letter_id = l.id and r.missing_address) as "missingAddress"
           from letter l
           join company co on co.id = l.company_id
           left join app_user u on u.id = l.created_by
           order by l.created_at desc`,
        )
      ).rows,
    );
  }

  /** Visar vilka som får brevet och hur det blir för var och en. Inget sparas. */
  @Post('preview')
  @HttpCode(200)
  preview(@Ctx() ctx: RequestContext, @Body() body: unknown) {
    const companyId = requireCompany(ctx, 'message.send');
    const input = parse(letterPreviewSchema, body);
    return withContext(dbContext(ctx), (_db, client) => letterPreview(client, companyId, input));
  }

  @Post()
  create(@Ctx() ctx: RequestContext, @Body() body: unknown) {
    const companyId = requireCompany(ctx, 'message.send');
    const input = parse(letterCreateSchema, body);
    return withContext(dbContext(ctx, [companyId]), (_db, client) => createLetter(client, companyId, input));
  }

  /** Brev som hyresgästen har fått. */
  @Get('customer/:customerId')
  forCustomer(@Ctx() ctx: RequestContext, @Param('customerId', ParseUUIDPipe) customerId: string) {
    return withContext(dbContext(ctx), async (_db, client) =>
      (
        await client.query(
          `select r.id, r.letter_id as "letterId", l.letter_nr as "letterNr", l.name as "letterName", r.subject, r.body,
                  r.missing_address as "missingAddress", l.printed_at as "printedAt", r.created_at as "createdAt"
           from letter_recipient r join letter l on l.id = r.letter_id
           where r.customer_id = $1
           order by r.created_at desc`,
          [customerId],
        )
      ).rows,
    );
  }

  @Get(':id')
  get(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string) {
    return withContext(dbContext(ctx), async (_db, client) => {
      const { rows } = await client.query(
        `select l.id, l.company_id as "companyId", co.name as "companyName", l.letter_nr as "letterNr", l.name, l.subject, l.body, l.criteria,
                l.recipient_count as "recipientCount", l.printed_at as "printedAt", l.created_at as "createdAt", u.name as "createdByName",
                t.name as "templateName"
         from letter l
         join company co on co.id = l.company_id
         left join app_user u on u.id = l.created_by
         left join message_template t on t.id = l.template_id
         where l.id = $1`,
        [id],
      );
      if (!rows[0]) throw new NotFoundException('Brevet finns inte');
      const { rows: recipients } = await client.query(
        `select r.id, r.customer_id as "customerId", r.customer_nr as "customerNr", r.customer_name as "customerName",
                r.address, r.missing_address as "missingAddress", r.subject, r.body
         from letter_recipient r
         where r.letter_id = $1
         order by r.customer_name, r.customer_nr`,
        [id],
      );
      return { ...rows[0], recipients };
    });
  }

  /** Alla brev i en PDF, eller ett enda med ?mottagare=<id>. */
  @Get(':id/pdf')
  async pdf(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Query() query: unknown, @Res() res: Response) {
    const q = parse(pdfQuery, query);
    const { company, letters, nr } = await withContext(dbContext(ctx), async (_db, client) => {
      const l = (await client.query('select company_id, letter_nr from letter where id = $1', [id])).rows[0];
      if (!l) throw new NotFoundException('Brevet finns inte');
      const letters = await printedLetters(client, id, q.mottagare);
      if (!letters.length) throw new NotFoundException('Brevet finns inte');
      // Markeras som utskrivet första gången hela brevet hämtas, bara för den som får skapa brev.
      if (!q.mottagare && ctx.access.some((a) => a.companyId === l.company_id && a.permissions.includes('message.send'))) {
        await client.query('update letter set printed_at = now() where id = $1 and printed_at is null', [id]);
      }
      return { company: await companyInfo(client, l.company_id), letters, nr: l.letter_nr as number };
    });
    const pdf = await renderLettersPdf(company, letters, `Brev ${nr}`);
    res.setHeader('content-type', 'application/pdf');
    res.setHeader('content-disposition', `inline; filename="brev-${nr}${q.mottagare ? `-${letters[0].customerNr ?? ''}` : ''}.pdf"`);
    res.end(pdf);
  }

  @Delete(':id')
  @HttpCode(204)
  async remove(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string) {
    const companyId = requireCompany(ctx, 'message.send');
    await withContext(dbContext(ctx, [companyId]), async (_db, client) => {
      const r = await client.query('delete from letter where id = $1', [id]);
      if (!r.rowCount) throw new NotFoundException('Brevet finns inte');
    });
  }
}

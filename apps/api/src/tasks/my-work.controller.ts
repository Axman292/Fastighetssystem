import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  Res,
  UploadedFiles,
  UseInterceptors,
} from '@nestjs/common';
import { FilesInterceptor } from '@nestjs/platform-express';
import type { Request, Response } from 'express';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { isoDate, today } from '../common/money';
import { parse } from '../common/validation';
import { withContext } from '../db/db';
import { AllowLimitedRole, Ctx, dbContext, RequestContext } from '../auth/request-context';
import { addDays } from '../compliance/compliance';
import { applyStatus } from '../work-orders/work-orders.controller';
import { addEvent, Detail, loadDetail, MAX_PHOTO_BYTES, MAX_PHOTOS, OPEN_STATUSES, PRIORITY_LABEL, savePhotos, STATUS_LABEL } from '../work-orders/work-orders';
import { completeSchema } from './tasks.controller';
import {
  assertCanComplete,
  checkRefs,
  companiesWith,
  completeTask,
  decorate,
  has,
  loadTask,
  MANAGE,
  OWN,
  TASK_COLUMNS,
  TASK_FROM,
  TaskRow,
  undoCompletion,
} from './tasks';

const WORK_ORDER_MANAGE = 'work_order.manage';

const ownTaskSchema = z.object({
  companyId: z.string().uuid().nullable().optional(),
  propertyId: z.string().uuid().nullable().optional().or(z.literal('').transform(() => null)),
  title: z.string().trim().min(1, 'Skriv vad som ska göras').max(200),
  description: z.string().trim().max(5000).nullable().optional().transform((v) => v || null),
  location: z.string().trim().max(200).nullable().optional().transform((v) => v || null),
  nextDue: isoDate.nullable().optional().or(z.literal('').transform(() => null)),
  priority: z.enum(['normal', 'high']).default('normal'),
});

const myStatusSchema = z.object({
  status: z.enum(['in_progress', 'waiting', 'done']),
  message: z.string().trim().max(2000).nullable().optional().transform((v) => v || null),
});

const commentSchema = z.object({ body: z.string().trim().min(1, 'Skriv en kommentar').max(5000) });

/**
 * Mina uppgifter: det en person ska göra, i alla bolag där hen har uppgifter.
 * Öppen även för fastighetsskötare, som inte når något annat i systemet.
 * Allt här är begränsat till det som är tilldelat den inloggade.
 */
@AllowLimitedRole()
@Controller('my-work')
export class MyWorkController {
  @Get()
  overview(@Ctx() ctx: RequestContext) {
    const taskCompanies = companiesWith(ctx, OWN, MANAGE);
    const orderCompanies = companiesWith(ctx, OWN, WORK_ORDER_MANAGE);
    const companies = [...new Set([...taskCompanies, ...orderCompanies])];
    if (!companies.length) return { tasks: [], workOrders: [], recentlyDone: [], canCreateIn: [] };
    return withContext(dbContext(ctx, companies), async (_db, client) => {
      const now = today();
      const tasks = (
        await client.query(
          `select ${TASK_COLUMNS} ${TASK_FROM}
           where t.assignee_user_id = $1 and t.active and not t.done and t.company_id = any($2::uuid[])
           order by t.next_due nulls first, t.priority desc, t.title`,
          [ctx.userId, taskCompanies],
        )
      ).rows.map((r: TaskRow) => decorate(r, now));
      const workOrders = (
        await client.query(
          `select w.id, w.company_id as "companyId", co.name as "companyName", w.order_nr as "orderNr", w.title, w.priority, w.status,
                  p.name as "propertyName", coalesce(o.address_line, p.address_line) as "addressLine", o.object_nr as "objectNr", w.location,
                  w.due_date::text as "dueDate", w.scheduled_date::text as "scheduledDate", w.created_at as "createdAt",
                  (w.due_date is not null and w.due_date < $3::date) as overdue
           from work_order w
           join company co on co.id = w.company_id
           join property p on p.id = w.property_id
           left join rental_object o on o.id = w.object_id
           where w.assignee_user_id = $1 and w.status = any($2::text[]) and w.company_id = any($4::uuid[])
           order by case w.priority when 'urgent' then 0 when 'high' then 1 else 2 end, w.due_date nulls last, w.created_at`,
          [ctx.userId, OPEN_STATUSES, now, orderCompanies],
        )
      ).rows.map((w) => ({ ...w, statusLabel: STATUS_LABEL[w.status as keyof typeof STATUS_LABEL], priorityLabel: PRIORITY_LABEL[w.priority as keyof typeof PRIORITY_LABEL] }));
      const recentlyDone = (
        await client.query(
          `select x.id, x.task_id as "taskId", t.title, p.name as "propertyName", x.done_date::text as "doneDate", x.note, x.next_due::text as "nextDue"
           from task_completion x join task t on t.id = x.task_id left join property p on p.id = t.property_id
           where x.done_by = $1 and x.done_date >= $2
           order by x.done_date desc, x.created_at desc limit 50`,
          [ctx.userId, addDays(now, -14)],
        )
      ).rows;
      const canCreateIn = ctx.access
        .filter((a) => a.permissions.includes(OWN) || a.permissions.includes(MANAGE))
        .map((a) => ({ companyId: a.companyId, companyName: a.companyName }));
      return { tasks, workOrders, recentlyDone, canCreateIn };
    });
  }

  /** Fastigheter att välja när man lägger upp en egen uppgift. */
  @Get('options')
  options(@Ctx() ctx: RequestContext) {
    const companies = companiesWith(ctx, OWN, MANAGE);
    if (!companies.length) return { properties: [] };
    return withContext(dbContext(ctx, companies), async (_db, client) => ({
      properties: (
        await client.query(
          `select p.id, p.name, p.company_id as "companyId", c.name as "companyName"
           from property p join company c on c.id = p.company_id where p.sold_date is null order by p.name`,
        )
      ).rows,
    }));
  }

  // -------------------------------------------------------------------
  // Uppgifter
  // -------------------------------------------------------------------

  @Get('tasks/:id')
  task(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string) {
    return withContext(dbContext(ctx, companiesWith(ctx, OWN, MANAGE)), async (_db, client) => {
      const t = await loadTask(client, id);
      assertCanComplete(ctx, t);
      return t;
    });
  }

  /** Egen uppgift, till exempel något man såg under en runda och ska fixa senare. Tilldelas en själv. */
  @Post('tasks')
  create(@Ctx() ctx: RequestContext, @Body() body: unknown) {
    const v = parse(ownTaskSchema, body);
    const allowed = companiesWith(ctx, OWN, MANAGE);
    if (!allowed.length) throw new ForbiddenException('Du kan inte lägga upp uppgifter');
    return withContext(dbContext(ctx, allowed), async (_db, client) => {
      let companyId = v.companyId ?? null;
      if (v.propertyId) {
        const p = (await client.query('select company_id from property where id = $1', [v.propertyId])).rows[0];
        if (!p) throw new BadRequestException('Fastigheten finns inte');
        companyId = p.company_id;
      }
      if (!companyId && allowed.length === 1) companyId = allowed[0];
      if (!companyId) throw new BadRequestException('Välj fastighet eller bolag');
      if (!allowed.includes(companyId)) throw new ForbiddenException('Du kan inte lägga upp uppgifter i det bolaget');
      await checkRefs(client, companyId, { propertyId: v.propertyId ?? null, assigneeUserId: ctx.userId });
      const r = await client.query(
        `insert into task (company_id, property_id, title, description, location, assignee_user_id, priority, next_due, lead_days)
         values ($1, $2, $3, $4, $5, $6, $7, $8, 7) returning id`,
        [companyId, v.propertyId ?? null, v.title, v.description, v.location, ctx.userId, v.priority, v.nextDue ?? null],
      );
      return loadTask(client, r.rows[0].id);
    });
  }

  @Post('tasks/:id/complete')
  complete(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const v = parse(completeSchema, body);
    return withContext(dbContext(ctx, companiesWith(ctx, OWN, MANAGE)), async (_db, client) => {
      await completeTask(client, ctx, id, { doneDate: v.doneDate ?? today(), note: v.note, checklist: v.checklist });
      return loadTask(client, id);
    });
  }

  @Delete('tasks/:id/completions/:completionId')
  undo(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Param('completionId', ParseUUIDPipe) completionId: string) {
    return withContext(dbContext(ctx, companiesWith(ctx, OWN, MANAGE)), async (_db, client) => {
      await undoCompletion(client, ctx, id, completionId);
      return loadTask(client, id);
    });
  }

  // -------------------------------------------------------------------
  // Felanmälningar som tilldelats mig
  // -------------------------------------------------------------------

  @Get('work-orders/:id')
  workOrder(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string) {
    return withContext(dbContext(ctx, companiesWith(ctx, OWN, WORK_ORDER_MANAGE)), async (_db, client) => limitedView(await myOrder(client, ctx, id)));
  }

  /** Påbörjad, väntar eller klar. Anmälaren får besked som vanligt när det är valt på ärendet. */
  @Post('work-orders/:id/status')
  workOrderStatus(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @Req() req: Request) {
    const v = parse(myStatusSchema, body);
    return withContext(dbContext(ctx, companiesWith(ctx, OWN, WORK_ORDER_MANAGE)), async (_db, client) => {
      const cur = await myOrder(client, ctx, id);
      if (!(OPEN_STATUSES as string[]).includes(cur.status) && cur.status !== 'done') throw new BadRequestException('Ärendet är avslutat');
      await applyStatus(client, cur, { status: v.status, message: v.message, resolution: v.status === 'done' ? v.message : null, notifyReporter: true }, req);
      return limitedView(await myOrder(client, ctx, id));
    });
  }

  /** Intern kommentar på ärendet, syns för förvaltaren. */
  @Post('work-orders/:id/comments')
  workOrderComment(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const v = parse(commentSchema, body);
    return withContext(dbContext(ctx, companiesWith(ctx, OWN, WORK_ORDER_MANAGE)), async (_db, client) => {
      const cur = await myOrder(client, ctx, id);
      await addEvent(client, cur.companyId, id, 'comment', v.body, { visibility: 'internal' });
      return limitedView(await myOrder(client, ctx, id));
    });
  }

  @Post('work-orders/:id/photos')
  @UseInterceptors(FilesInterceptor('photos', MAX_PHOTOS, { limits: { fileSize: MAX_PHOTO_BYTES } }))
  workOrderPhotos(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @UploadedFiles() files: Express.Multer.File[] = []) {
    if (!files.length) throw new BadRequestException('Välj en eller flera bilder');
    return withContext(dbContext(ctx, companiesWith(ctx, OWN, WORK_ORDER_MANAGE)), async (_db, client) => {
      const cur = await myOrder(client, ctx, id);
      const n = await savePhotos(client, cur.companyId, id, files, null);
      if (!n) throw new BadRequestException('Bilderna måste vara JPEG, PNG, WebP, HEIC eller GIF');
      await addEvent(client, cur.companyId, id, 'photo', n === 1 ? '1 bild tillagd' : `${n} bilder tillagda`);
      return limitedView(await myOrder(client, ctx, id));
    });
  }

  @Get('work-orders/:id/photos/:docId')
  async workOrderPhoto(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Param('docId', ParseUUIDPipe) docId: string, @Res() res: Response) {
    const doc = await withContext(dbContext(ctx, companiesWith(ctx, OWN, WORK_ORDER_MANAGE)), async (_db, client) => {
      await myOrder(client, ctx, id);
      return (
        await client.query(
          `select d.file_name, d.mime_type, c.content from document d join document_content c on c.id = d.id
           where d.id = $1 and d.entity_type = 'work_order' and d.entity_id = $2`,
          [docId, id],
        )
      ).rows[0];
    });
    if (!doc) throw new NotFoundException('Bilden finns inte');
    res.setHeader('content-type', doc.mime_type);
    res.setHeader('content-disposition', `inline; filename*=UTF-8''${encodeURIComponent(doc.file_name)}`);
    res.setHeader('x-content-type-options', 'nosniff');
    res.send(doc.content);
  }
}

/** Ärendet, om det är tilldelat den inloggade (eller hen hanterar ärenden i bolaget). */
async function myOrder(client: PoolClient, ctx: RequestContext, id: string): Promise<Detail> {
  const d = await loadDetail(client, id);
  if (!d) throw new NotFoundException('Ärendet finns inte');
  if (d.assigneeUserId !== ctx.userId && !has(ctx, d.companyId, WORK_ORDER_MANAGE)) throw new NotFoundException('Ärendet finns inte');
  return d;
}

/** Det fastighetsskötaren behöver: var, vad, tillträde och kontakt. Inga kostnader, länkar eller kunduppgifter. */
function limitedView(d: Detail) {
  return {
    id: d.id,
    companyId: d.companyId,
    companyName: d.companyName,
    orderNr: d.orderNr,
    title: d.title,
    description: d.description,
    location: d.location,
    priority: d.priority,
    priorityLabel: PRIORITY_LABEL[d.priority as keyof typeof PRIORITY_LABEL],
    status: d.status,
    statusLabel: STATUS_LABEL[d.status as keyof typeof STATUS_LABEL],
    propertyName: d.propertyName,
    addressLine: d.addressLine,
    postalCode: d.postalCode,
    city: d.city,
    objectNr: d.objectNr,
    apartmentNr: d.apartmentNr,
    floor: d.floor,
    reporterName: d.reporterName,
    reporterPhone: d.reporterPhone,
    masterKeyOk: d.masterKeyOk,
    accessNote: d.accessNote,
    dueDate: d.dueDate,
    scheduledDate: d.scheduledDate,
    overdue: !!(d as { overdue?: boolean }).overdue,
    createdAt: d.createdAt,
    events: d.events.map((e) => ({ id: e.id, kind: e.kind, body: e.body, author: e.author, createdAt: e.createdAt })),
    photos: d.photos.map((p) => ({ id: p.id, fileName: p.fileName })),
  };
}

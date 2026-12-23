import { ArgumentsHost, Catch, ExceptionFilter, HttpException, Logger } from '@nestjs/common';
import type { Response } from 'express';

/** Översätter databasfel till begripliga svar på svenska. */
@Catch()
export class DbErrorsFilter implements ExceptionFilter {
  private readonly log = new Logger('Fel');

  catch(exception: unknown, host: ArgumentsHost) {
    const res = host.switchToHttp().getResponse<Response>();
    if (exception instanceof HttpException) {
      const body = exception.getResponse();
      if (typeof body === 'object' && (body as { message?: unknown }).message === 'Validation failed (uuid is expected)') {
        // Nests egen text från ParseUUIDPipe, t.ex. när någon ändrar adressen för hand.
        res.status(400).json({ ...body, message: 'Uppgiften finns inte. Kontrollera adressen.' });
        return;
      }
      res.status(exception.getStatus()).json(typeof body === 'string' ? { message: body } : body);
      return;
    }
    // Drizzle kastar detta när en ändring (PATCH) saknar fält att ändra, t.ex. en tom begäran.
    if (exception instanceof Error && exception.message === 'No values to set') {
      res.status(400).json({ message: 'Inga ändringar att spara' });
      return;
    }
    const err = (exception as { cause?: unknown })?.cause ?? exception;
    const code = (err as { code?: string })?.code;
    if (code === '23505') {
      res.status(409).json({ message: 'Uppgiften finns redan', detail: (err as { detail?: string }).detail });
      return;
    }
    if (code === '42501') {
      res.status(403).json({ message: 'Databasen nekade åtkomst till bolaget' });
      return;
    }
    if (code === '23514') {
      const msg = (err as { message?: string }).message ?? '';
      res.status(400).json({ message: msg.includes('violates check constraint') ? 'Ogiltiga uppgifter' : msg });
      return;
    }
    // 22P02 ogiltig text, 22007/22008 datum som inte finns, 22003 för stort tal
    if (code === '22P02' || code === '22007' || code === '22008' || code === '22003') {
      res.status(400).json({ message: 'Ogiltiga uppgifter' });
      return;
    }
    if (code === '23503') {
      if ((err as { constraint?: string }).constraint?.endsWith('_article_fk')) {
        res.status(400).json({ message: 'Artikeln finns inte i bolagets artikelregister' });
        return;
      }
      res.status(400).json({ message: 'Uppgiften hänvisar till något som inte finns i valt bolag' });
      return;
    }
    if (code === '23P01') {
      const table = (err as { table?: string }).table;
      res.status(409).json({
        message:
          table === 'contract_object'
            ? 'Objektet ingår redan i ett annat avtal under perioden'
            : 'Perioden överlappar en befintlig period',
      });
      return;
    }
    if (code === '40P01' || code === '40001') {
      // Dödläge eller serialiseringsfel: databasen avbröt hela transaktionen, så inget sparades.
      this.log.warn(`Samtidig ändring avbröts (${code})`);
      res.status(409).json({ message: 'Någon annan ändrade samma uppgifter samtidigt. Inget sparades. Försök igen.' });
      return;
    }
    this.log.error(exception);
    res.status(500).json({ message: 'Något gick fel' });
  }
}

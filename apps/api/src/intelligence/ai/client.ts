import { z } from 'zod';
import { DbContext, withContext } from '../../db/db';
import { AUTONOMY } from '../autonomy';
import { loadControl, loadSetting } from '../control';
import { leaksPersonalData, mask, maskedCount, MaskResult } from './mask';
import { costOre, estimateOre } from './pricing';
import { AiUnavailableError, currentProvider, ModelTier } from './provider';

/** AI-anropet stoppades av en regel (nödstopp, budget, avstängd funktion, data). */
export class AiBlockedError extends Error {}

export interface AiCallInput<S extends z.ZodType> {
  companyId: string;
  /** Automationens eller funktionens nyckel, samma som i automation_setting. */
  feature: string;
  tier: ModelTier;
  system: string;
  /** Textdelar som maskeras innan de skickas. */
  parts: string[];
  schema: S;
  maxOutputTokens?: number;
  runId?: string | null;
}

export interface AiCallResult<T> {
  output: T;
  callId: string;
  costOre: number;
  masked: MaskResult;
}

const TIMEOUT_MS = () => Number(process.env.AI_TIMEOUT_MS ?? 60_000);

/**
 * Gör ett AI-anrop med alla skydd:
 *  1. nödstoppet och funktionens nivå (minst Rekommendationer) kontrolleras,
 *  2. riktiga data skickas till en extern leverantör bara om koncernen har godkänt det,
 *  3. texten maskeras och kontrolleras igen; hittas ett personnummer stoppas anropet,
 *  4. kostnaden reserveras mot månadstaket i en egen transaktion innan anropet,
 *  5. svaret måste följa schemat, annars räknas anropet som misslyckat,
 *  6. faktisk kostnad avräknas efteråt. Vid fel står reservationen kvar.
 * Anropet görs utanför databastransaktionen, så att inget lås hålls under tiden.
 */
export async function runAi<S extends z.ZodType>(ctx: DbContext, input: AiCallInput<S>): Promise<AiCallResult<z.output<S>>> {
  const provider = currentProvider();
  const maxOut = input.maxOutputTokens ?? 1500;

  let masked = mask('');
  const texts: string[] = [];
  for (const part of input.parts) {
    masked = mask(part, masked);
    texts.push(masked.text);
  }
  masked.text = texts.join('\n\n');
  if (leaksPersonalData(masked.text)) throw new AiBlockedError('Texten innehåller fortfarande personuppgifter och skickas inte');

  const estimate = estimateOre(input.tier, input.system.length + masked.text.length, maxOut);
  const callId = await withContext(ctx, async (_db, client) => {
    const control = await loadControl(client, ctx.groupId);
    if (control.paused) throw new AiBlockedError('All agentisk aktivitet är pausad');
    const setting = await loadSetting(client, input.companyId, input.feature);
    if (setting.autonomy < AUTONOMY.RECOMMEND) throw new AiBlockedError('AI-funktionen är avstängd för bolaget');
    if (provider.name === 'none') throw new AiUnavailableError('Ingen AI-leverantör är vald');
    if (provider.external && !control.realDataApproved) {
      throw new AiBlockedError('Riktiga data får inte skickas till en AI-leverantör förrän EU-kontrollen är godkänd');
    }
    const { rows } = await client.query(`select app.reserve_ai_budget($1, $2, $3, $4, $5) as id`, [
      input.companyId,
      input.feature,
      provider.name,
      estimate,
      input.runId ?? null,
    ]);
    if (!rows[0].id) throw new AiBlockedError('Månadens AI-budget räcker inte, eller så är AI pausad');
    return rows[0].id as string;
  });

  const settle = (status: 'succeeded' | 'failed', cost: number | null, model: string | null, inTok: number | null, outTok: number | null, error: string | null) =>
    withContext(ctx, (_db, client) =>
      client.query(`select app.settle_ai_call($1, $2, $3, $4, $5, $6, $7, $8)`, [
        callId, status, cost, model, inTok, outTok, maskedCount(masked), error,
      ]),
    );

  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), TIMEOUT_MS());
  // Vänta aldrig längre än tidsgränsen, även om leverantören inte lyssnar på avbrottssignalen
  const expired = new Promise<never>((_, reject) => abort.signal.addEventListener('abort', () => reject(new Error('Tidsgränsen passerades'))));
  let response;
  try {
    response = await Promise.race([expired, provider.complete(
      {
        feature: input.feature,
        tier: input.tier,
        system: input.system,
        input: masked.text,
        schema: z.toJSONSchema(input.schema) as Record<string, unknown>,
        maxOutputTokens: maxOut,
      },
      abort.signal,
    )]);
  } catch (e) {
    // Okänd kostnad: reservationen står kvar som kostnad.
    await settle('failed', null, null, null, null, (e as Error).message);
    throw e instanceof AiUnavailableError ? e : new AiUnavailableError(`AI-leverantören svarade inte: ${(e as Error).message}`);
  } finally {
    clearTimeout(timer);
  }

  const cost = costOre(input.tier, response.inputTokens, response.outputTokens);
  const parsed = input.schema.safeParse(response.output);
  if (!parsed.success) {
    await settle('failed', cost, response.model, response.inputTokens, response.outputTokens, 'Svaret följde inte formatet');
    throw new AiUnavailableError('AI:ns svar följde inte formatet och användes inte');
  }
  await settle('succeeded', cost, response.model, response.inputTokens, response.outputTokens, null);
  return { output: parsed.data, callId, costOre: cost, masked };
}

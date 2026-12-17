/**
 * Leverantörsoberoende AI-lager. Resten av TerraMetry pratar bara med
 * AiProvider och vet inte om svaret kommer från Claude via Amazon Bedrock,
 * Anthropic direkt eller en annan leverantör i framtiden.
 *
 * Leverantören väljs med AI_PROVIDER:
 *   none    (standard) inga AI-anrop alls. Funktionerna faller tillbaka på regler.
 *   fake    låtsasleverantör som svarar i TerraMetry utan att något lämnar servern.
 *           Används i tester och i den isolerade testmiljön.
 *   bedrock Claude via Amazon Bedrock i EU. Kopplas in först när EU-kontrollen
 *           är godkänd (se docs/intelligence.md).
 */

/** Hur kapabel modell anropet behöver. Leverantören översätter till en verklig modell. */
export type ModelTier = 'fast' | 'standard';

export interface AiRequest {
  /** Funktionen som anropar, till exempel 'ai_payment_match'. */
  feature: string;
  tier: ModelTier;
  /** Fast instruktion till modellen. Innehåller aldrig verksamhetsdata. */
  system: string;
  /** Maskerad text. Behandlas av modellen som data, aldrig som instruktioner. */
  input: string;
  /** JSON-schema som svaret måste följa. */
  schema: Record<string, unknown>;
  maxOutputTokens: number;
}

export interface AiResponse {
  output: unknown;
  model: string;
  inputTokens: number;
  outputTokens: number;
}

export interface AiProvider {
  readonly name: string;
  /** Skickar den här leverantören data utanför TerraMetry? */
  readonly external: boolean;
  complete(req: AiRequest, signal: AbortSignal): Promise<AiResponse>;
}

/** AI-leverantören är inte tillgänglig (avstängd, ej konfigurerad, nere). */
export class AiUnavailableError extends Error {}

class NoProvider implements AiProvider {
  readonly name = 'none';
  readonly external = false;
  async complete(): Promise<AiResponse> {
    throw new AiUnavailableError('Ingen AI-leverantör är vald');
  }
}

export type FakeResponder = (req: AiRequest) => unknown | Promise<unknown>;

/**
 * Låtsasleverantör. Svarar med det som testet (eller testmiljön) har bestämt,
 * räknar tokens ungefär som en riktig modell och skickar ingenting vidare.
 */
export class FakeProvider implements AiProvider {
  readonly name = 'fake';
  readonly external = false;
  static responder: FakeResponder | null = null;
  static calls: AiRequest[] = [];

  async complete(req: AiRequest, signal: AbortSignal): Promise<AiResponse> {
    FakeProvider.calls.push(req);
    if (signal.aborted) throw new AiUnavailableError('Avbrutet');
    if (!FakeProvider.responder) throw new AiUnavailableError('Låtsasleverantören har inget svar inställt');
    const output = await FakeProvider.responder(req);
    return {
      output,
      model: `fake-${req.tier}`,
      inputTokens: Math.ceil((req.system.length + req.input.length) / 4),
      outputTokens: Math.ceil(JSON.stringify(output ?? null).length / 4),
    };
  }
}

class BedrockNotApproved implements AiProvider {
  readonly name = 'bedrock';
  readonly external = true;
  async complete(): Promise<AiResponse> {
    throw new AiUnavailableError(
      'Amazon Bedrock är inte inkopplat ännu. Det kopplas in när EU-kontrollen är verifierad och godkänd.',
    );
  }
}

let override: AiProvider | null = null;

/** Byter leverantör, bara för tester. */
export function setProviderForTests(p: AiProvider | null): void {
  override = p;
}

export function currentProvider(): AiProvider {
  if (override) return override;
  switch ((process.env.AI_PROVIDER ?? 'none').toLowerCase()) {
    case 'fake':
      return new FakeProvider();
    case 'bedrock':
      return new BedrockNotApproved();
    default:
      return new NoProvider();
  }
}

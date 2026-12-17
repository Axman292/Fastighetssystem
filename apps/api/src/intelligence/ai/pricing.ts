import type { ModelTier } from './provider';

/**
 * Priser i öre per miljon tokens. Räknat på Anthropics listpriser i december 2026
 * (Claude Sonnet 5.5: 2 USD in / 10 USD ut, Claude Haiku 5.5: 0,10 / 0,50) och
 * 11 kr per dollar, alltså något högre än dagskursen så att taket håller.
 * Ses över när Bedrock kopplas in, eftersom Amazons priser kan skilja sig något.
 */
export const PRICE_ORE_PER_MTOK: Record<ModelTier, { input: number; output: number }> = {
  fast: { input: 110, output: 550 },
  standard: { input: 2200, output: 11000 },
};

export function costOre(tier: ModelTier, inputTokens: number, outputTokens: number): number {
  const p = PRICE_ORE_PER_MTOK[tier];
  return Math.ceil((inputTokens * p.input + outputTokens * p.output) / 1_000_000);
}

/**
 * Övre uppskattning före anropet: tecken / 3 som tokens (svensk text ger färre)
 * och hela svarsutrymmet. Minst 1 öre så att varje anrop syns mot taket.
 */
export function estimateOre(tier: ModelTier, inputChars: number, maxOutputTokens: number): number {
  return Math.max(1, costOre(tier, Math.ceil(inputChars / 3), maxOutputTokens));
}

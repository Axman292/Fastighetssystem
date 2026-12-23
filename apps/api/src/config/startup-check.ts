/**
 * Kontroll av inställningar vid start (SECURITY_REVIEW 7 och 12).
 *
 * I en driftsatt miljö (NODE_ENV=production eller COOKIE_SECURE=true, alltså
 * när systemet nås över https) vägrar API:et starta om någon av nycklarna eller
 * webbadressen saknas. Annars skulle systemet tyst:
 *  - spara hemligheter för tvåstegsverifiering okrypterade (AUTH_SECRET),
 *  - inte kunna kryptera bankens nyckel och länkar i arbetsordrar (APP_SECRET_KEY),
 *  - bygga länkar i e-post från adressen i anropet, som en angripare styr (APP_URL).
 *  - skicka e-post till alla om utskicksspärren glömts eller stavats fel (EMAIL_ALLOWLIST_ONLY).
 */
export function isDeployed(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.NODE_ENV === 'production' || env.COOKIE_SECURE === 'true';
}

export function startupProblems(env: NodeJS.ProcessEnv = process.env): string[] {
  if (!isDeployed(env)) return [];
  const problems: string[] = [];
  const authSecret = env.AUTH_SECRET?.trim() ?? '';
  if (authSecret.length < 16) problems.push('AUTH_SECRET saknas eller är kortare än 16 tecken');
  const appSecret = env.APP_SECRET_KEY?.trim() ?? '';
  if (appSecret.length < 16) problems.push('APP_SECRET_KEY saknas eller är kortare än 16 tecken');
  const appUrl = env.APP_URL?.trim() ?? '';
  if (!appUrl) problems.push('APP_URL saknas');
  else if (!/^https:\/\/[^/\s]+/i.test(appUrl)) problems.push('APP_URL måste börja med https://');
  // Spärren gäller bara när värdet är exakt "true". Ett uttryckligt val krävs, så att ett skrivfel aldrig öppnar för utskick.
  if (env.EMAIL_ALLOWLIST_ONLY !== 'true' && env.EMAIL_ALLOWLIST_ONLY !== 'false') {
    problems.push('EMAIL_ALLOWLIST_ONLY måste vara "true" (bara tillåtna adresser får e-post) eller "false" (alla får e-post)');
  }
  return problems;
}

/** Avbryter starten med en tydlig förklaring om inställningar saknas. */
export function assertStartupConfig(env: NodeJS.ProcessEnv = process.env): void {
  const problems = startupProblems(env);
  if (!problems.length) return;
  console.error(
    ['API:et startar inte. Följande inställningar behövs i en driftsatt miljö:', ...problems.map((p) => `  - ${p}`),
      'Lägg in dem under Environment hos värden (se deploy/TESTMILJO.md) och starta om.'].join('\n'),
  );
  process.exit(1);
}

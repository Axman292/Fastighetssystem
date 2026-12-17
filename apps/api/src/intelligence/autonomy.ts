import { ForbiddenException } from '@nestjs/common';

/**
 * Autonominivåer för TerraMetry Intelligence. Nivån sätts per bolag och per
 * automation eller AI-funktion och kontrolleras här i backend, aldrig i en prompt.
 */
export const AUTONOMY = {
  OFF: 0,
  OBSERVE: 1,
  RECOMMEND: 2,
  PREPARE: 3,
  EXECUTE_AFTER_APPROVAL: 4,
  AUTO_INTERNAL: 5,
} as const;

export type AutonomyLevel = (typeof AUTONOMY)[keyof typeof AUTONOMY];

export const AUTONOMY_LABELS: Record<AutonomyLevel, string> = {
  0: 'Avstängd',
  1: 'Läsning och övervakning',
  2: 'Rekommendationer',
  3: 'Förberedelse av arbetsuppgifter',
  4: 'Utförande efter mänskligt godkännande',
  5: 'Kontrollerad automatisering av interna uppgifter',
};

/**
 * Riskklass för en åtgärd.
 *  - read: läser och sammanställer, ändrar inget.
 *  - internal: skapar interna uppgifter, påminnelser och rapporter. Får köras
 *    automatiskt på nivå 5 om automationen är uttryckligen påslagen.
 *  - financial: flyttar pengar, bokför, krediterar, ändrar avtal, hyror eller bankuppgifter.
 *    Kräver alltid att en människa godkänner.
 *  - external: når någon utanför koncernen (e-post, sms, inkasso). Kräver alltid en människa.
 *  - forbidden: får aldrig göras av automation eller AI, inte ens efter godkännande
 *    (radera data, ändra behörigheter).
 */
export type RiskClass = 'read' | 'internal' | 'financial' | 'external' | 'forbidden';

export interface ActionDef {
  key: string;
  label: string;
  risk: RiskClass;
}

/** Alla åtgärder som automation och AI känner till. En okänd åtgärd nekas alltid. */
export const ACTIONS: Record<string, ActionDef> = {
  'digest.compile': { key: 'digest.compile', label: 'Sammanställa morgonrunda och rapporter', risk: 'read' },
  'flag.anomaly': { key: 'flag.anomaly', label: 'Flagga avvikelser och misslyckade integrationer', risk: 'read' },
  'suggestion.create': { key: 'suggestion.create', label: 'Lägga fram ett förslag', risk: 'read' },
  'task.create': { key: 'task.create', label: 'Skapa intern uppgift', risk: 'internal' },
  'reminder.create': { key: 'reminder.create', label: 'Skapa intern påminnelse', risk: 'internal' },
  'draft.prepare': { key: 'draft.prepare', label: 'Förbereda utkast eller underlag', risk: 'internal' },
  'payment.match': { key: 'payment.match', label: 'Matcha och bokföra inbetalning', risk: 'financial' },
  'supplier_invoice.register': { key: 'supplier_invoice.register', label: 'Registrera leverantörsfaktura', risk: 'financial' },
  'payment.execute': { key: 'payment.execute', label: 'Genomföra betalning', risk: 'financial' },
  'ledger.post': { key: 'ledger.post', label: 'Bokföra', risk: 'financial' },
  'invoice.credit': { key: 'invoice.credit', label: 'Kreditera faktura', risk: 'financial' },
  'contract.change': { key: 'contract.change', label: 'Ändra avtal', risk: 'financial' },
  'rent.change': { key: 'rent.change', label: 'Ändra hyra', risk: 'financial' },
  'bank_details.change': { key: 'bank_details.change', label: 'Ändra bankuppgifter', risk: 'financial' },
  'collection.start': { key: 'collection.start', label: 'Initiera inkasso', risk: 'external' },
  'message.send': { key: 'message.send', label: 'Skicka meddelande utanför koncernen', risk: 'external' },
  'data.delete': { key: 'data.delete', label: 'Radera data', risk: 'forbidden' },
  'permission.change': { key: 'permission.change', label: 'Ändra behörigheter', risk: 'forbidden' },
};

/** Lägsta nivå som krävs för varje riskklass när ingen människa godkänner. */
const AUTOMATIC_MIN: Record<RiskClass, number | null> = {
  read: AUTONOMY.OBSERVE,
  internal: AUTONOMY.AUTO_INTERNAL,
  financial: null,
  external: null,
  forbidden: null,
};

export interface ActionCheck {
  /** Automationens nivå i bolaget. */
  level: number;
  /** Har en människa med rätt behörighet godkänt just den här åtgärden? */
  humanApproved: boolean;
  /** Kräver automationen godkännande även för interna uppgifter? */
  requireApproval?: boolean;
}

/** Får åtgärden utföras? Ger skälet om svaret är nej. */
export function actionDecision(actionKey: string, check: ActionCheck): { allowed: boolean; reason?: string } {
  const action = ACTIONS[actionKey];
  if (!action) return { allowed: false, reason: `Okänd åtgärd: ${actionKey}` };
  if (action.risk === 'forbidden') return { allowed: false, reason: `${action.label} får aldrig göras av automation eller AI` };
  if (check.level <= AUTONOMY.OFF) return { allowed: false, reason: 'Funktionen är avstängd' };
  if (check.humanApproved) {
    if (action.risk === 'read') return { allowed: true };
    if (action.risk === 'internal') return check.level >= AUTONOMY.PREPARE ? { allowed: true } : { allowed: false, reason: 'Nivån tillåter bara förslag' };
    // Ekonomiska och externa åtgärder: bara på nivå 4 eller 5 och efter godkännande
    return check.level >= AUTONOMY.EXECUTE_AFTER_APPROVAL
      ? { allowed: true }
      : { allowed: false, reason: 'Nivån tillåter inte att förslaget genomförs' };
  }
  const min = AUTOMATIC_MIN[action.risk];
  if (min === null) return { allowed: false, reason: `${action.label} kräver alltid mänskligt godkännande` };
  if (action.risk === 'internal' && check.requireApproval) return { allowed: false, reason: 'Automationen kräver godkännande' };
  return check.level >= min ? { allowed: true } : { allowed: false, reason: 'Nivån är för låg för att göra detta automatiskt' };
}

export function assertAction(actionKey: string, check: ActionCheck): void {
  const d = actionDecision(actionKey, check);
  if (!d.allowed) throw new ForbiddenException(d.reason);
}

/**
 * Färdiga mallar för myndighetskrav och egenkontroller. En mall fyller i namn,
 * typ, intervall och checklista när ett krav skapas, och allt kan ändras på
 * kravet efteråt. Intervallen är vanliga standardvärden; kontrollera dem mot
 * fastighetens egna förutsättningar (till exempel ventilationstyp för OVK).
 */

export const CATEGORY = [
  'ventilation',
  'fire',
  'elevator',
  'tank',
  'electric',
  'radon',
  'energy',
  'playground',
  'refrigerant',
  'water',
  'doors',
  'waste',
  'other',
] as const;
export type Category = (typeof CATEGORY)[number];

export const CATEGORY_LABEL: Record<Category, string> = {
  ventilation: 'Ventilation',
  fire: 'Brandskydd',
  elevator: 'Hissar',
  tank: 'Cisterner och avskiljare',
  electric: 'Elinstallation',
  radon: 'Radon',
  energy: 'Energi',
  playground: 'Lekplats',
  refrigerant: 'Köldmedier',
  water: 'Vatten och legionella',
  doors: 'Portar och dörrar',
  waste: 'Avfall',
  other: 'Övrigt',
};

export const KIND = ['external', 'self'] as const;
export type Kind = (typeof KIND)[number];
export const KIND_LABEL: Record<Kind, string> = {
  external: 'Besiktning (extern kontrollant)',
  self: 'Egenkontroll',
};

export interface Template {
  key: string;
  name: string;
  category: Category;
  kind: Kind;
  intervalMonths: number | null;
  leadDays: number;
  description: string;
  checklist: string[];
  /** Fältet i Teknik och underhåll som säger när det senast gjordes. */
  lastDoneFrom?: 'ovk_date' | 'energy_declaration_date';
}

export const TEMPLATES: Template[] = [
  {
    key: 'ovk',
    name: 'OVK, obligatorisk ventilationskontroll',
    category: 'ventilation',
    kind: 'external',
    intervalMonths: 36,
    leadDays: 120,
    lastDoneFrom: 'ovk_date',
    description:
      'Plan- och byggförordningen och Boverkets föreskrifter (BFS 2011:16). Görs av certifierad funktionskontrollant. ' +
      'Intervallet är 3 år för flerbostadshus och lokaler med FT- och FTX-ventilation och 6 år för F- och självdragsventilation i bostäder.',
    checklist: [
      'Certifierad funktionskontrollant anlitad',
      'Kontrollen utförd i alla lägenheter och lokaler',
      'Protokoll mottaget',
      'Protokollet skickat till kommunens byggnadsnämnd',
      'Intyget uppsatt väl synligt i byggnaden',
      'Anmärkningar åtgärdade',
    ],
  },
  {
    key: 'sba',
    name: 'Systematiskt brandskyddsarbete (SBA)',
    category: 'fire',
    kind: 'self',
    intervalMonths: 12,
    leadDays: 30,
    description:
      'Lagen om skydd mot olyckor (LSO 2 kap. 2 §): ägaren ska ha ett skäligt brandskydd och kunna visa det. ' +
      'Årlig genomgång av brandskyddet, dokumenterad. Vissa byggnader ska även ha en brandskyddsredogörelse.',
    checklist: [
      'Brandskyddsansvarig utsedd',
      'Utrymningsvägar fria och skyltade',
      'Trapphus fria från brännbart material',
      'Nödbelysning och vägledande markering fungerar',
      'Branddörrar stänger och går i lås',
      'Brandsläckare och brandposter kontrollerade',
      'Brandvarnare finns i alla lägenheter',
      'Rökluckor och brandgasventilation provade',
      'Information om brandskydd till hyresgästerna',
      'Brandskyddsdokumentationen uppdaterad',
    ],
  },
  {
    key: 'brandlarm',
    name: 'Automatiskt brandlarm, revision',
    category: 'fire',
    kind: 'external',
    intervalMonths: 12,
    leadDays: 60,
    description: 'Årlig revisionsbesiktning av brandlarmanläggningen enligt SBF 110, utöver anläggarens provning och skötsel.',
    checklist: ['Revision utförd av certifierad besiktningsman', 'Kvartalsprov dokumenterade under året', 'Protokoll mottaget', 'Anmärkningar åtgärdade'],
  },
  {
    key: 'hiss',
    name: 'Hiss, periodisk besiktning',
    category: 'elevator',
    kind: 'external',
    intervalMonths: 12,
    leadDays: 60,
    description:
      'Plan- och byggförordningen och Boverkets föreskrifter om hissar (BFS 2011:12 H 11). Besiktas av ackrediterat kontrollorgan, ' +
      'normalt var 12:e månad (vissa hissar var 24:e). Hissen får inte användas vid nyttjandeförbud.',
    checklist: [
      'Besiktning av ackrediterat kontrollorgan',
      'Besiktningsintyg uppsatt i hissen',
      'Nödtelefon/larm provat',
      'Serviceavtal finns',
      'Anmärkningar åtgärdade inom angiven tid',
    ],
  },
  {
    key: 'portar',
    name: 'Motordrivna portar och dörrar, besiktning',
    category: 'doors',
    kind: 'external',
    intervalMonths: 12,
    leadDays: 60,
    description: 'Garageportar, entréportar och automatiska dörrar. Besiktning av kontrollorgan där Boverkets föreskrifter kräver det, annars årlig service och kontroll.',
    checklist: ['Klämskydd och stoppfunktion provade', 'Skyltning finns', 'Besiktningsintyg uppsatt', 'Anmärkningar åtgärdade'],
  },
  {
    key: 'cistern',
    name: 'Cistern, återkommande kontroll',
    category: 'tank',
    kind: 'external',
    intervalMonths: 72,
    leadDays: 120,
    description:
      'Naturvårdsverkets föreskrifter (NFS 2017:5) för cisterner med brandfarliga vätskor, till exempel eldningsolja. ' +
      'Intervallet är 3, 6 eller 12 år beroende på cisternens typ och placering. Görs av ackrediterat kontrollorgan.',
    checklist: ['Kontroll av ackrediterat kontrollorgan', 'Överfyllnadsskydd fungerar', 'Inget läckage eller korrosion', 'Protokoll mottaget', 'Anmärkningar åtgärdade'],
  },
  {
    key: 'oljeavskiljare',
    name: 'Oljeavskiljare, tömning och kontroll',
    category: 'tank',
    kind: 'external',
    intervalMonths: 12,
    leadDays: 60,
    description: 'Tömning och kontroll enligt kommunens krav (ofta årligen), och fullständig kontroll vart femte år enligt SS-EN 858-2.',
    checklist: ['Avskiljaren tömd', 'Larm för oljenivå provat', 'Kvitto/journal från entreprenören sparat'],
  },
  {
    key: 'elrevision',
    name: 'Elrevision',
    category: 'electric',
    kind: 'external',
    intervalMonths: 60,
    leadDays: 90,
    description:
      'Elsäkerhetslagen kräver att anläggningen hålls i säkert skick. Försäkringsbolag kräver ofta en elrevision vart 3–5 år, ' +
      'tätare i lokaler och äldre anläggningar. Utförs av auktoriserat elinstallationsföretag.',
    checklist: ['Elrevision utförd av auktoriserat företag', 'Jordfelsbrytare provade', 'Elcentraler märkta och låsta', 'Termografering vid behov', 'Protokoll mottaget', 'Anmärkningar åtgärdade'],
  },
  {
    key: 'radon',
    name: 'Radonmätning',
    category: 'radon',
    kind: 'external',
    intervalMonths: 120,
    leadDays: 120,
    description:
      'Strålskyddslagen och Folkhälsomyndighetens referensnivå 200 Bq/m³ för bostäder och allmänna lokaler. ' +
      'Långtidsmätning under eldningssäsongen (1 oktober–30 april, minst två månader). Mät igen efter ombyggnad eller ändrad ventilation, och ungefär vart tionde år.',
    checklist: ['Mätdosor utplacerade under eldningssäsongen', 'Mätningen pågått minst två månader', 'Mätrapport mottagen', 'Värdet under 200 Bq/m³', 'Åtgärdsplan om värdet är för högt'],
  },
  {
    key: 'energideklaration',
    name: 'Energideklaration',
    category: 'energy',
    kind: 'external',
    intervalMonths: 120,
    leadDays: 180,
    lastDoneFrom: 'energy_declaration_date',
    description: 'Lag (2006:985) om energideklaration för byggnader. Gäller i tio år och görs av certifierad energiexpert.',
    checklist: ['Certifierad energiexpert anlitad', 'Deklarationen registrerad hos Boverket', 'Första sidan uppsatt väl synligt i byggnaden', 'Åtgärdsförslagen genomgångna'],
  },
  {
    key: 'koldmedia',
    name: 'Köldmedier, läckagekontroll',
    category: 'refrigerant',
    kind: 'external',
    intervalMonths: 12,
    leadDays: 60,
    description:
      'F-gasförordningen och svensk förordning (2016:1128). Aggregat med 5 ton CO₂-ekvivalenter eller mer läckagekontrolleras minst var 12:e månad ' +
      '(oftare för större). Från 14 ton lämnas en årsrapport till kommunen senast 31 mars.',
    checklist: ['Läckagekontroll av certifierat företag', 'Kontrollrapport mottagen', 'Årsrapport till kommunen (vid 14 ton CO₂e eller mer)'],
  },
  {
    key: 'legionella',
    name: 'Varmvatten och legionella',
    category: 'water',
    kind: 'self',
    intervalMonths: 12,
    leadDays: 30,
    description:
      'Egenkontroll enligt miljöbalken och Boverkets byggregler: minst 60 °C i varmvattenberedaren och minst 50 °C vid tappstället, ' +
      'cirkulationen fungerar och inga stillastående ledningar.',
    checklist: ['Temperatur i beredare minst 60 °C', 'Temperatur vid tappställen minst 50 °C', 'VVC-cirkulationen injusterad', 'Outnyttjade ledningar spolade eller borttagna', 'Mätvärden dokumenterade'],
  },
  {
    key: 'lekplats',
    name: 'Lekplats, årlig huvudbesiktning',
    category: 'playground',
    kind: 'external',
    intervalMonths: 12,
    leadDays: 60,
    description: 'Plan- och bygglagen kräver att lekplatser hålls i säkert skick. Årlig huvudbesiktning enligt SS-EN 1176-7 och löpande egenkontroll.',
    checklist: ['Huvudbesiktning av certifierad besiktningsman', 'Fallskyddsunderlag kontrollerat', 'Löpande tillsyn dokumenterad', 'Anmärkningar åtgärdade'],
  },
  {
    key: 'avfall',
    name: 'Avfallsutrymmen och sortering',
    category: 'waste',
    kind: 'self',
    intervalMonths: 12,
    leadDays: 30,
    description: 'Egenkontroll av soprum och miljörum: plats för utsortering av förpackningar och matavfall, städning, skadedjur och brandskydd.',
    checklist: ['Sortering av förpackningar och matavfall finns', 'Utrymmet rent och fritt från skadedjur', 'Belysning och dörrstängare fungerar', 'Skyltning för hyresgästerna'],
  },
];

export const TEMPLATE_BY_KEY = new Map(TEMPLATES.map((t) => [t.key, t]));

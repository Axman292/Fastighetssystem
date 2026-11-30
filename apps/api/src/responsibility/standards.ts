/**
 * Inbyggda gränsdragningslistor att utgå från. De kopieras till bolagets egna
 * mallar eller direkt till ett avtal och kan sedan ändras fritt. Fördelningen är
 * en vanlig utgångspunkt och bör stämmas av mot avtalet och lokalens skick.
 */

export const PARTY = ['landlord', 'tenant'] as const;
export type Party = (typeof PARTY)[number];
export const PARTY_LABEL: Record<Party, string> = { landlord: 'Hyresvärd', tenant: 'Hyresgäst' };

export interface ResponsibilityItem {
  category: string;
  item: string;
  operation: Party | null;
  maintenance: Party | null;
  note: string | null;
}

export interface StandardTemplate {
  key: string;
  name: string;
  contractType: 'commercial' | 'residential';
  description: string;
  items: ResponsibilityItem[];
}

const H: Party = 'landlord';
const G: Party = 'tenant';

/** Rubrik följd av rader: [del, drift och skötsel, underhåll och byte, kommentar]. */
function group(category: string, rows: [string, Party | null, Party | null, string?][]): ResponsibilityItem[] {
  return rows.map(([item, operation, maintenance, note]) => ({ category, item, operation, maintenance, note: note ?? null }));
}

export const STANDARDS: StandardTemplate[] = [
  {
    key: 'commercial',
    name: 'Standard lokal',
    contractType: 'commercial',
    description: 'Vanlig fördelning för butik, kontor och liknande lokaler.',
    items: [
      ...group('Byggnad och ytskikt', [
        ['Yttertak, fasad och bärande stomme', H, H],
        ['Fönster, karmar och ytterdörrar', H, H],
        ['Fönsterputsning in- och utvändigt', G, null],
        ['Innerväggar, innertak och golv i lokalen (ytskikt)', G, G],
        ['Innerdörrar, lås och beslag i lokalen', G, G],
        ['Låscylinder i entrédörr', H, H, 'Extra nycklar och låsbyte på hyresgästens begäran betalas av hyresgästen.'],
        ['Skyltar och reklam på fasad', G, G, 'Kräver hyresvärdens godkännande och ibland bygglov.'],
        ['Solskydd och markiser', G, G],
        ['Hyresgästens egen inredning och installationer', G, G],
      ]),
      ...group('Vatten, avlopp och värme', [
        ['Vatten- och avloppsledningar fram till lokalen', H, H],
        ['Rensning av avlopp och golvbrunnar i lokalen', G, H, 'Stopp som orsakats av verksamheten betalas av hyresgästen.'],
        ['Blandare, toalettstol och tvättställ', G, H],
        ['Varmvattenberedare', H, H],
        ['Värmesystem, radiatorer och termostater', H, H],
        ['Fettavskiljare som verksamheten kräver', G, G],
      ]),
      ...group('Ventilation och kyla', [
        ['Fastighetens ventilationsaggregat', H, H],
        ['Filterbyte i fastighetens aggregat', H, H],
        ['Obligatorisk ventilationskontroll (OVK)', H, H],
        ['Komfortkyla och ventilation för verksamhetens behov', G, G],
      ]),
      ...group('El', [
        ['Elcentral och el fram till lokalens elmätare', H, H],
        ['Elinstallationer i lokalen efter elmätaren', G, G],
        ['Belysning, armaturer och ljuskällor i lokalen', G, G],
        ['Elabonnemang för lokalen', G, null],
        ['Belysning i trapphus, entré och utomhus', H, H],
      ]),
      ...group('Brand och säkerhet', [
        ['Systematiskt brandskyddsarbete för verksamheten', G, null],
        ['Brandsläckare och brandfilt i lokalen', G, G],
        ['Fastighetens brandlarm, nödbelysning och utrymningsskyltar', H, H],
        ['Inbrottslarm i lokalen', G, G],
      ]),
      ...group('Gemensamma utrymmen och utemiljö', [
        ['Städning av trapphus och gemensamma utrymmen', H, null],
        ['Snöröjning och halkbekämpning', H, null],
        ['Gräsytor, planteringar och hårdgjorda ytor', H, H],
        ['Hämtning av hushållsavfall', H, null],
        ['Verksamhetsavfall och farligt avfall', G, null],
      ]),
      ...group('Övrigt', [
        ['Städning av lokalen', G, null],
        ['Skadedjursbekämpning', H, null],
        ['Försäkring av egen egendom och verksamhet', G, null],
        ['Myndighetskrav som följer av verksamheten', G, G],
      ]),
    ],
  },
  {
    key: 'residential',
    name: 'Standard bostad',
    contractType: 'residential',
    description: 'Fördelning för lägenheter enligt 12 kap. jordabalken: hyresvärden underhåller, hyresgästen vårdar.',
    items: [
      ...group('Lägenheten', [
        ['Väggar, golv och tak', G, H, 'Hyresgästen vårdar lägenheten och ersätter skador som orsakats av vårdslöshet.'],
        ['Fönster och balkongdörr', G, H, 'Hyresgästen putsar fönstren.'],
        ['Lås och låscylinder', H, H, 'Extra nycklar och låsbyte på hyresgästens begäran betalas av hyresgästen.'],
        ['Spis, kyl, frys och diskmaskin', G, H],
        ['Glödlampor och lysrör i lägenheten', G, G],
        ['Byte av säkringar i lägenhetens elcentral', G, H],
        ['Rensning av vattenlås och golvbrunn', G, H],
        ['Blandare och toalettstol', H, H, 'Hyresgästen anmäler läckage och fel så snart de upptäcks.'],
        ['Brandvarnare', G, H, 'Hyresgästen provar brandvarnaren och byter batteri.'],
        ['Hemförsäkring', G, null],
      ]),
      ...group('Fastigheten', [
        ['Värme, vatten och avlopp', H, H],
        ['Ventilation och filterbyte', H, H],
        ['Trapphus och gemensamma utrymmen', H, H],
        ['Tvättstuga', H, H],
        ['Snöröjning och halkbekämpning', H, null],
        ['Sophantering', H, null],
        ['Skadedjursbekämpning', H, null],
      ]),
    ],
  },
];

export const STANDARD_BY_KEY = new Map(STANDARDS.map((s) => [s.key, s]));

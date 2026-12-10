// Belastningstest av API:t med en realistisk blandning av anrop (QA fas 9).
// Körs BARA mot en lokal eller isolerad miljö, aldrig mot den delade testmiljön utan ägarens godkännande.
//   node apps/e2e/load/api-load.mjs http://127.0.0.1:4100 admin@example.se <lösenord> 1,5,10,25,50 20
// Argument: bas-URL, e-post, lösenord, antal samtidiga användare per steg, sekunder per steg.
const [base, email, password, stepsArg = '1,5,10,25,50', secsArg = '20'] = process.argv.slice(2);
if (/onrender\.com|terrametry\.se/.test(base) && process.env.QA_LOAD_APPROVED !== 'ja') {
  console.error('Vägrar: belastningstest mot delad miljö kräver QA_LOAD_APPROVED=ja (ägarens godkännande).');
  process.exit(1);
}
const steps = stepsArg.split(',').map(Number);
const secs = Number(secsArg);

async function session() {
  const r = await fetch(`${base}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password }) });
  if (!r.ok) throw new Error(`Inloggning ${r.status}`);
  const cookie = r.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
  const get = (p) => fetch(base + p, { headers: { cookie } });
  const me = await (await get('/auth/me')).json();
  return { cookie, get, companies: me.companies.map((c) => c.companyId) };
}

const pct = (a, p) => a[Math.min(a.length - 1, Math.floor((p / 100) * a.length))];

async function main() {
  const s0 = await session();
  // Ett användarkonto, en session per virtuell användare (som flera flikar).
  const sessions = await Promise.all(Array.from({ length: Math.max(...steps) }, () => session()));
  const qa = s0.companies;
  const props = [];
  for (const c of qa) {
    await fetch(`${base}/auth/switch-company`, { method: 'POST', headers: { 'content-type': 'application/json', cookie: s0.cookie }, body: JSON.stringify({ companyId: c }) });
    const p = await (await s0.get('/properties')).json();
    props.push(...p.map((x) => x.id));
  }
  // Realistisk blandning: översikt, listor, sök, filter, rapporter, fastighetsekonomi.
  const MIX = [
    ['Översikt', () => '/dashboard', 3],
    ['Fakturor', () => '/invoices', 3],
    ['Fakturor filter', () => '/invoices?status=unpaid', 2],
    ['Avtal', () => '/contracts', 2],
    ['Hyresgäster sök', () => `/customers?q=${['Qvist', 'Anna', 'Test', 'AB'][Math.floor(Math.random() * 4)]}`, 2],
    ['Objekt', () => '/objects', 2],
    ['Fastigheter', () => '/properties', 1],
    ['Reskontra', () => '/invoices/summary', 1],
    ['Inbetalningar', () => '/payments', 1],
    ['Rapport hyreslista', () => '/reports/hyreslista', 1],
    ['Rapport kundfordran', () => '/reports/kundfordran', 1],
    ['Fastighetsekonomi', () => `/economy/properties/${props[Math.floor(Math.random() * props.length)]}?year=2026`, 1],
    ['Ekonomi översikt', () => '/economy/overview?year=2026', 1],
  ];
  const bag = MIX.flatMap(([n, f, w]) => Array(w).fill([n, f]));
  const results = [];
  for (const users of steps) {
    const lat = [];
    const per = {};
    let errors = 0;
    let count = 0;
    const end = Date.now() + secs * 1000;
    await Promise.all(
      sessions.slice(0, users).map(async (s, i) => {
        // Varje användare arbetar i "sitt" bolag (koncernvy om fler användare än bolag).
        while (Date.now() < end) {
          const [name, f] = bag[Math.floor(Math.random() * bag.length)];
          const t = performance.now();
          let ok = false;
          try {
            const r = await s.get(f());
            await r.arrayBuffer();
            ok = r.ok;
          } catch {}
          const ms = performance.now() - t;
          lat.push(ms);
          (per[name] ??= []).push(ms);
          count++;
          if (!ok) errors++;
        }
      }),
    );
    lat.sort((a, b) => a - b);
    const row = {
      users,
      requests: count,
      rps: +(count / secs).toFixed(1),
      p50: +pct(lat, 50).toFixed(0),
      p95: +pct(lat, 95).toFixed(0),
      p99: +pct(lat, 99).toFixed(0),
      max: +lat[lat.length - 1].toFixed(0),
      errors,
      slowest: Object.entries(per)
        .map(([n, a]) => [n, +pct(a.sort((x, y) => x - y), 95).toFixed(0)])
        .sort((a, b) => b[1] - a[1])
        .slice(0, 4),
    };
    results.push(row);
    console.log(JSON.stringify(row));
  }
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});

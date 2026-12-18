// Flight price checker: runs in GitHub Actions on a schedule.
// Reads data/watches.json, queries Google Flights through SerpApi, updates
// data/state.json (prices + history) and data/alerts.json, and sends a push
// notification through ntfy when a price drops according to the watch rules.
import { readFile, writeFile } from 'node:fs/promises';

const DATA = new URL('../data/', import.meta.url);
const env = process.env;
const KEY = env.SERPAPI_KEY || '';
const NTFY_TOPIC = (env.NTFY_TOPIC || '').trim();
const NTFY_SERVER = (env.NTFY_SERVER || 'https://ntfy.sh').replace(/\/$/, '');
const ONLY = (env.ONLY_WATCH || '').trim();          // "check now" for one watch, or "all"
const APP_URL = env.APP_URL || '';
const DRY = env.DRY_RUN === '1';                      // tests: read fixtures instead of calling SerpApi
const FIXTURES = env.FIXTURES || '';

const now = Date.now();
const pad = n => String(n).padStart(2, '0');
const ymd = d => d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate());
const parse = s => { const [y, m, d] = s.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d)); };
const addDays = (s, n) => { const d = parse(s); d.setUTCDate(d.getUTCDate() + n); return ymd(d); };
// "Today" in Israel, so a flight leaving today is not skipped at 01:00 local time.
const today = new Date(now + 2 * 3600e3).toISOString().slice(0, 10);
const month = today.slice(0, 7);

const readJson = async (f, dflt) => { try { return JSON.parse(await readFile(new URL(f, DATA), 'utf8')); } catch { return dflt; } };
const writeJson = (f, v) => writeFile(new URL(f, DATA), JSON.stringify(v, null, 2) + '\n');

const CUR_SYM = { ILS: '₪', USD: '$', EUR: '€' };
const money = (v, c) => (CUR_SYM[c] || '') + Math.round(v).toLocaleString('en-US') + (CUR_SYM[c] ? '' : ' ' + c);
const SLOTS = { night: [0, 5], morning: [6, 11], noon: [12, 17], evening: [18, 23] };

function hoursParam(slots) {
  if (!slots?.length) return null;
  const r = slots.map(s => SLOTS[s]).filter(Boolean);
  return Math.min(...r.map(x => x[0])) + ',' + Math.max(...r.map(x => x[1]));
}
function inSlots(time, slots) {
  if (!slots?.length || !time) return true;
  const h = Number(String(time).split(' ').pop().split(':')[0]);
  return slots.some(s => SLOTS[s] && h >= SLOTS[s][0] && h <= SLOTS[s][1]);
}
const fmtDur = m => m ? Math.floor(m / 60) + 'h' + (m % 60 ? ' ' + (m % 60) + 'm' : '') : '';

// Every departure/return date pair the watch allows.
function combos(w) {
  if (w.mode !== 'flex') return [[w.dep, w.trip === 'rt' ? w.ret : null]];
  const out = [];
  const start = w.wFrom > today ? w.wFrom : addDays(today, 1);
  for (let d = start; d <= w.wTo; d = addDays(d, 1)) {
    if (w.dd?.length && !w.dd.includes(parse(d).getUTCDay())) continue;
    if (w.trip !== 'rt') { out.push([d, null]); continue; }
    for (let n = +w.nMin || 1; n <= (+w.nMax || +w.nMin || 1); n++) {
      const r = addDays(d, n);
      if (w.rd?.length && !w.rd.includes(parse(r).getUTCDay())) continue;
      out.push([d, r]);
    }
  }
  return out;
}
function expired(w) {
  return w.mode === 'flex' ? w.wTo < today : (w.dep || '') < today;
}

async function serp(params) {
  if (DRY) {
    const fx = JSON.parse(await readFile(FIXTURES, 'utf8'));
    return fx[params.outbound_date + '|' + (params.return_date || '')] || fx.default;
  }
  const u = new URL('https://serpapi.com/search.json');
  for (const [k, v] of Object.entries({ ...params, api_key: KEY })) if (v !== null && v !== undefined && v !== '') u.searchParams.set(k, v);
  const res = await fetch(u);
  const j = await res.json().catch(() => ({}));
  if (!res.ok || j.error) throw new Error(j.error || 'HTTP ' + res.status);
  return j;
}

async function searchCombo(w, dep, ret) {
  const pax = (+w.ad || 1) + (+w.ch || 0);
  const p = {
    engine: 'google_flights', hl: 'en', gl: 'il', currency: w.cur || 'ILS',
    departure_id: w.from.join(','), arrival_id: w.to.join(','),
    outbound_date: dep, return_date: ret, type: ret ? 1 : 2,
    travel_class: { economy: 1, premium: 2, business: 3, first: 4 }[w.cabin] || 1,
    adults: +w.ad || 1, children: +w.ch || 0,
    stops: { any: 0, 0: 1, 1: 2 }[w.stops] ?? 0,
    outbound_times: hoursParam(w.dt), return_times: ret ? hoursParam(w.rt) : null,
    max_duration: w.dur ? Math.round(w.dur * 60) : null,
    bags: w.bags === 'carry' || w.bags === 'checked' ? pax : null,
    exclude_basic: w.bags === 'checked' ? 'true' : null,
    sort_by: 2,
  };
  const codes = a => (a || []).map(x => String(x).trim().toUpperCase()).filter(x => /^[A-Z0-9]{2}$|^(STAR_ALLIANCE|SKYTEAM|ONEWORLD)$/.test(x));
  if (codes(w.air).length) p.include_airlines = codes(w.air).join(',');
  else if (codes(w.avoid).length) p.exclude_airlines = codes(w.avoid).join(',');
  const j = await serp(p);
  const all = [...(j.best_flights || []), ...(j.other_flights || [])]
    .filter(it => it.price > 0 && it.flights?.length)
    .filter(it => inSlots(it.flights[0].departure_airport?.time, w.dt))
    .filter(it => !w.dur || !it.total_duration || it.total_duration <= w.dur * 60);
  const pi = j.price_insights || {};
  if (!all.length) return { found: false, typ: pi.typical_price_range };
  const best = all.reduce((a, b) => (b.price < a.price ? b : a));
  const f = best.flights;
  return {
    found: true, price: Math.round(best.price), dep, ret,
    airline: [...new Set(f.map(s => s.airline).filter(Boolean))].join(' + '),
    out: {
      date: dep, dep: (f[0].departure_airport?.time || '').split(' ').pop(),
      arr: (f.at(-1).arrival_airport?.time || '').split(' ').pop(),
      from: f[0].departure_airport?.id, to: f.at(-1).arrival_airport?.id,
      stops: f.length - 1, duration: fmtDur(best.total_duration),
    },
    inb: ret ? { date: ret } : null,
    url: j.search_metadata?.google_flights_url || '',
    typ: pi.typical_price_range || null, level: pi.price_level || null,
  };
}

async function notify(title, message, click) {
  if (!NTFY_TOPIC) return;
  try {
    await fetch(NTFY_SERVER, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ topic: NTFY_TOPIC, title, message, tags: ['airplane', 'chart_with_downwards_trend'], priority: 4, click: click || APP_URL || undefined }),
    });
  } catch (e) { console.error('ntfy failed:', e.message); }
}

async function main() {
  const cfg = await readJson('watches.json', { settings: {}, watches: [] });
  const state = await readJson('state.json', { usage: {}, watches: {} });
  const alerts = await readJson('alerts.json', []);
  const set = { monthlyBudget: 240, flexPerRun: 2, ...(cfg.settings || {}) };
  if (state.usage?.month !== month) state.usage = { month, searches: 0 };
  state.watches ||= {};
  if (!KEY && !DRY) {
    state.lastRun = { at: now, note: 'חסר מפתח SERPAPI_KEY בהגדרות הריפו' };
    await writeJson('state.json', state);
    console.log('SERPAPI_KEY missing; nothing checked.');
    return;
  }
  const ids = new Set((cfg.watches || []).map(w => w.id));
  for (const id of Object.keys(state.watches)) if (!ids.has(id)) delete state.watches[id];
  const fresh = [];
  let used = 0, checked = 0;
  for (const w of cfg.watches || []) {
    let s = (state.watches[w.id] ||= { hist: [], combos: {}, cursor: 0 });
    // The route or filters changed in the app: start the price history again.
    if ((s.rev || 0) !== (w.rev || 0)) s = state.watches[w.id] = { hist: [], combos: {}, cursor: 0, rev: w.rev || 0 };
    const forced = ONLY === 'all' || ONLY === w.id;
    if (!forced && !w.on) continue;
    if (expired(w)) { s.note = 'כל התאריכים במעקב הזה כבר עברו'; continue; }
    const freq = +w.freq;
    if (!forced && (!freq || (s.checkedAt && now - s.checkedAt < freq * 3600e3 - 15 * 60e3))) continue;

    let list = combos(w);
    if (!list.length) { s.note = 'אין תאריכים שמתאימים לימים שבחרת'; s.checkedAt = now; continue; }
    const per = w.mode === 'flex' ? Math.max(1, +set.flexPerRun || 2) : 1;
    if (list.length > per) {
      const c = (s.cursor || 0) % list.length;
      list = [...list.slice(c), ...list.slice(0, c)].slice(0, per);
      s.cursor = (c + per) % combos(w).length;
    }
    // Keep only combo prices that still exist in the allowed range.
    const valid = new Set(combos(w).map(x => x.join('|')));
    for (const k of Object.keys(s.combos || {})) if (!valid.has(k)) delete s.combos[k];
    s.combos ||= {};

    let errors = 0;
    for (const [dep, ret] of list) {
      if (state.usage.searches + 1 > set.monthlyBudget) { s.note = 'נגמרה מכסת החיפושים החודשית'; break; }
      try {
        const r = await searchCombo(w, dep, ret);
        state.usage.searches++; used++;
        const k = dep + '|' + (ret || '');
        if (r.found) s.combos[k] = { ...r, t: now };
        else delete s.combos[k];
        if (r.typ?.length === 2) s.typ = r.typ.map(Math.round);
      } catch (e) { errors++; s.note = 'שגיאה בחיפוש: ' + e.message; console.error(w.id, dep, ret, e.message); }
    }
    if (errors === list.length) continue;
    checked++;
    s.checkedAt = now;
    // Current price = cheapest combo seen in the last 7 days.
    const live = Object.values(s.combos).filter(c => now - c.t < 7 * 864e5);
    if (!live.length) { s.note = 'לא נמצאה טיסה שמתאימה לכל התנאים'; continue; }
    const best = live.reduce((a, b) => (b.price < a.price ? b : a));
    const p = best.price, prev = s.last?.price ?? null, low = s.low ?? null;
    s.last = { price: p, airline: best.airline, out: best.out, inb: best.inb, url: best.url, level: best.level, at: now, source: 'Google Flights' };
    s.note = '';
    s.hist = [...(s.hist || []), { t: now, p }].slice(-240);
    s.low = low == null ? p : Math.min(low, p);
    s.high = Math.max(s.high ?? p, p);

    const why = [];
    if (w.target && p <= w.target && (prev == null || prev > w.target || p < prev)) why.push('מתחת למחיר היעד ' + money(w.target, w.cur));
    if (prev && w.pct && (prev - p) / prev * 100 >= w.pct) why.push('ירד ב-' + Math.round((prev - p) / prev * 100) + '% (' + money(prev - p, w.cur) + ')');
    if (w.newLow !== false && low != null && p < low) why.push('שפל מחיר חדש');
    if (why.length) {
      const name = w.name || (w.from.join('/') + '→' + w.to.join('/'));
      const a = {
        id: 'a' + now.toString(36) + Math.random().toString(36).slice(2, 6), watchId: w.id,
        title: name + ': ' + money(p, w.cur), body: why.join(' · ') + (prev ? ' · היה ' + money(prev, w.cur) : ''),
        price: p, prev, cur: w.cur, url: best.url, at: now,
      };
      alerts.unshift(a); fresh.push(a);
    }
  }
  state.lastRun = { at: now, checked, searches: used, note: '' };
  await writeJson('state.json', state);
  await writeJson('alerts.json', alerts.slice(0, 150));
  for (const a of fresh) await notify('✈️ ' + a.title, a.body, APP_URL ? APP_URL + '#' + a.watchId : a.url);
  console.log(`checked ${checked} watches, ${used} searches (${state.usage.searches}/${set.monthlyBudget} this month), ${fresh.length} alerts`);
}

main().catch(e => { console.error(e); process.exit(1); });

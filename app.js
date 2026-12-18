'use strict';
{
/* ================= helpers ================= */
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pad = n => String(n).padStart(2, '0');
const today = () => { const d = new Date(); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); };
const addDays = (s, n) => { const [y, m, d] = s.split('-').map(Number); const t = new Date(y, m - 1, d + n); return t.getFullYear() + '-' + pad(t.getMonth() + 1) + '-' + pad(t.getDate()); };
const heDate = s => { if (!s) return ''; const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d).toLocaleDateString('he-IL', { day: 'numeric', month: 'short' }); };
const money = (v, c) => { if (v == null || isNaN(v)) return '—'; try { return new Intl.NumberFormat('he-IL', { style: 'currency', currency: c || 'ILS', maximumFractionDigits: 0 }).format(v); } catch { return Math.round(v) + ' ' + c; } };
const rel = t => { if (!t) return 'טרם נבדק'; const m = Math.round((Date.now() - t) / 60000); if (m < 1) return 'עכשיו'; if (m < 60) return 'לפני ' + m + ' דק׳'; const h = Math.round(m / 60); if (h < 24) return 'לפני ' + h + ' שע׳'; return 'לפני ' + Math.round(h / 24) + ' ימים'; };
const safeUrl = u => /^https:\/\//.test(u || '') ? u : '';
const list = s => (s || '').split(/[,،;\s]+/).map(x => x.trim()).filter(Boolean);
const ls = { get: (k, d = '') => { try { return localStorage.getItem(k) ?? d; } catch { return d; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch { } } };
const DAYS = ['א׳', 'ב׳', 'ג׳', 'ד׳', 'ה׳', 'ו׳', 'ש׳'];
const SLOTS = [['night', 'לילה', '00–06'], ['morning', 'בוקר', '06–12'], ['noon', 'צהריים', '12–18'], ['evening', 'ערב', '18–24']];
const SLOT = Object.fromEntries(SLOTS.map(s => [s[0], s[1]]));
const CAB = { economy: 'תיירים', premium: 'פרימיום', business: 'עסקים', first: 'ראשונה' };

/* ================= GitHub storage ================= */
const gh = {
  owner: ls.get('ft.owner') || (location.hostname.endsWith('.github.io') ? location.hostname.split('.')[0] : ''),
  repo: ls.get('ft.repo') || (location.hostname.endsWith('.github.io') ? location.pathname.split('/')[1] : ''),
  token: ls.get('ft.token'),
  branch: 'main',
  get ok() { return !!(this.owner && this.repo); },
  get canWrite() { return this.ok && !!this.token; },
  async api(path, opt = {}) {
    const r = await fetch('https://api.github.com/repos/' + this.owner + '/' + this.repo + path, {
      ...opt, cache: 'no-store',
      headers: { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', ...(this.token ? { Authorization: 'Bearer ' + this.token } : {}), ...(opt.headers || {}) },
    });
    if (!r.ok && r.status !== 204) { const j = await r.json().catch(() => ({})); const e = new Error(j.message || 'HTTP ' + r.status); e.status = r.status; throw e; }
    return r.status === 204 ? null : r.json();
  },
  async read(name) {
    if (this.canWrite) {
      const j = await this.api('/contents/data/' + name + '?ref=' + this.branch);
      const bytes = Uint8Array.from(atob(j.content.replace(/\n/g, '')), c => c.charCodeAt(0));
      return { data: JSON.parse(new TextDecoder().decode(bytes)), sha: j.sha };
    }
    const url = this.ok ? 'https://raw.githubusercontent.com/' + this.owner + '/' + this.repo + '/' + this.branch + '/data/' + name + '?t=' + Date.now() : 'data/' + name;
    const r = await fetch(url, { cache: 'no-store' });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return { data: await r.json(), sha: null };
  },
  async write(name, data, sha, message) {
    const bytes = new TextEncoder().encode(JSON.stringify(data, null, 2) + '\n');
    let bin = ''; bytes.forEach(b => bin += String.fromCharCode(b));
    return this.api('/contents/data/' + name, { method: 'PUT', body: JSON.stringify({ message, content: btoa(bin), sha, branch: this.branch }) });
  },
  // Re-reads watches.json, applies the change, and writes it, so edits never overwrite newer data.
  async change(fn, message) {
    for (let i = 0; i < 3; i++) {
      const { data, sha } = await this.read('watches.json');
      fn(data);
      try { await this.write('watches.json', data, sha, message); return data; }
      catch (e) { if (e.status !== 409 && e.status !== 422) throw e; }
    }
    throw new Error('השמירה התנגשה בעדכון אחר, נסו שוב');
  },
  dispatch(watch) { return this.api('/actions/workflows/check-prices.yml/dispatches', { method: 'POST', body: JSON.stringify({ ref: this.branch, inputs: { watch } }) }); },
};

/* ================= state ================= */
let CFG = { settings: {}, watches: [] }, ST = { usage: {}, watches: {} }, AL = [];
let selId = location.hash.slice(1) || null, view = 'all', loaded = false, loadErr = '';
const checking = new Map(); // watch id -> started at

const S = w => ST.watches?.[w.id] || {};
const routeTxt = w => (w.from || []).join('/') + ' → ' + (w.to || []).join('/');
const datesTxt = w => w.mode === 'flex'
  ? heDate(w.wFrom) + ' – ' + heDate(w.wTo) + (w.trip === 'rt' ? ' · ' + (w.nMin === w.nMax ? w.nMin : w.nMin + '–' + w.nMax) + ' לילות' : '')
  : heDate(w.dep) + (w.trip === 'rt' && w.ret ? ' – ' + heDate(w.ret) : ' · כיוון אחד');
function tags(w) {
  const t = [];
  if (w.mode === 'flex') t.push('תאריכים גמישים');
  if (w.stops === '0') t.push('ישיר'); else if (w.stops === '1') t.push('עד עצירה');
  if (w.dd?.length) t.push('יציאה ' + w.dd.map(d => DAYS[d]).join(' '));
  if (w.trip === 'rt' && w.rd?.length) t.push('חזרה ' + w.rd.map(d => DAYS[d]).join(' '));
  if (w.dt?.length) t.push('הלוך ' + w.dt.map(s => SLOT[s]).join('/'));
  if (w.trip === 'rt' && w.rt?.length) t.push('חזור ' + w.rt.map(s => SLOT[s]).join('/'));
  if (w.bags === 'carry') t.push('טרולי'); if (w.bags === 'checked') t.push('מזוודה');
  if (w.cabin && w.cabin !== 'economy') t.push(CAB[w.cabin]);
  if (w.dur) t.push('עד ' + w.dur + ' שע׳');
  if (w.air?.length) t.push(w.air.map(c => ALMAP[c]?.he || c).join(', '));
  if (w.avoid?.length) t.push('בלי ' + w.avoid.map(c => ALMAP[c]?.he || c).join(', '));
  const p = (+w.ad || 1) + (+w.ch || 0); if (p > 1) t.push(p + ' נוסעים');
  if (w.target) t.push('יעד ' + money(w.target, w.cur));
  return t;
}
function verdict(w) {
  const s = S(w), p = s.last?.price; if (p == null) return null;
  if (s.typ?.length === 2) { if (p < s.typ[0]) return 'low'; if (p > s.typ[1]) return 'hi'; return 'mid'; }
  const h = (s.hist || []).map(x => x.p); if (h.length < 4) return null;
  const so = [...h].sort((a, b) => a - b), med = so[Math.floor(so.length / 2)];
  return p <= so[0] * 1.03 ? 'low' : p >= med * 1.1 ? 'hi' : 'mid';
}
const VTXT = { low: 'מחיר נמוך', mid: 'מחיר רגיל', hi: 'מחיר גבוה' };
const change = w => { const h = S(w).hist || []; return h.length < 2 ? null : h.at(-1).p - h.at(-2).p; };
const isDeal = w => verdict(w) === 'low' || (w.target && S(w).last?.price <= w.target);

/* ================= loading ================= */
async function load(quiet) {
  try {
    const [c, s, a] = await Promise.all(['watches.json', 'state.json', 'alerts.json'].map(n => gh.read(n).then(r => r.data).catch(e => { if (n === 'watches.json') throw e; return null; })));
    CFG = c || CFG; ST = s || { usage: {}, watches: {} }; AL = Array.isArray(a) ? a : [];
    loadErr = ''; loaded = true;
    for (const [id, t0] of checking) if ((ST.watches?.[id]?.checkedAt || 0) > t0 || Date.now() - t0 > 8 * 60e3) { checking.delete(id); toastCheckDone(id); }
    notifyNew();
  } catch (e) {
    loadErr = e.status === 401 ? 'הטוקן לא תקין. עדכנו אותו בהגדרות.' : e.status === 404 ? 'לא מצאתי את הנתונים בריפו. בדקו את שם המשתמש והריפו בהגדרות.' : 'לא הצלחתי לטעון את הנתונים (' + e.message + ')';
    loaded = true;
  }
  render();
}
function toastCheckDone(id) {
  const w = CFG.watches.find(x => x.id === id); if (!w) return;
  const s = S(w);
  toast(s.last?.price != null && (s.checkedAt || 0) > Date.now() - 10 * 60e3 ? (w.name || routeTxt(w)) + ': ' + money(s.last.price, w.cur) : 'הבדיקה של ' + (w.name || routeTxt(w)) + ' עוד לא הסתיימה. נסו לרענן עוד מעט.');
}

/* ================= rendering ================= */
function banners() {
  const b = [];
  if (loadErr) b.push(['warn', loadErr, 'הגדרות', 'settings']);
  else if (!gh.canWrite && CFG.watches.length) b.push(['', 'רוצים להוסיף או לערוך מעקבים מהמכשיר הזה? מחברים אותו פעם אחת, וזהו.', 'חיבור המכשיר', 'connect']);
  if (ST.lastRun?.note) b.push(['warn', ST.lastRun.note, 'איך מגדירים', 'settings']);
  const u = ST.usage, bud = CFG.settings?.monthlyBudget || 240;
  if (u?.searches >= bud) b.push(['warn', 'נגמרה מכסת החיפושים של החודש (' + u.searches + '/' + bud + '). הבדיקות יחזרו בתחילת החודש.', 'הגדרות', 'settings']);
  $('banners').innerHTML = b.map(([c, t, a, act]) => '<div class="banner ' + c + '"><span>' + esc(t) + '</span><button type="button" class="ghost" data-a="' + act + '">' + esc(a) + '</button></div>').join('');
}
function visible() {
  const q = $('q').value.trim().toLowerCase();
  return CFG.watches.filter(w => {
    if (q && !((w.name || '') + ' ' + w.from.join(' ') + ' ' + w.to.join(' ')).toLowerCase().includes(q)) return false;
    if (view === 'on') return w.on; if (view === 'off') return !w.on; if (view === 'deal') return isDeal(w); return true;
  }).sort((a, b) => (isDeal(b) - isDeal(a)) || ((S(a).last?.price ?? 1e12) - (S(b).last?.price ?? 1e12)));
}
function spark(w) {
  const h = (S(w).hist || []).slice(-30); if (h.length < 2) return '<svg class="spark" aria-hidden="true"></svg>';
  const ps = h.map(x => x.p), mn = Math.min(...ps), mx = Math.max(...ps), r = mx - mn || 1;
  const pts = ps.map((p, i) => (i / (ps.length - 1) * 100).toFixed(1) + ',' + (36 - (p - mn) / r * 30).toFixed(1));
  return '<svg class="spark" viewBox="0 0 100 40" preserveAspectRatio="none" aria-hidden="true"><polyline points="' + pts.join(' ') + '" fill="none" stroke="var(--pri)" stroke-width="1.8" vector-effect="non-scaling-stroke" stroke-linejoin="round"/></svg>';
}
function render() {
  banners();
  const g = $('grid'), a = visible();
  g.innerHTML = !loaded ? '<div class="empty"><span class="spin"></span></div>' : a.length ? a.map(w => {
    const s = S(w), c = change(w), vd = verdict(w), busy = checking.has(w.id);
    return '<article class="card' + (w.id === selId ? ' sel' : '') + (w.on ? '' : ' off') + '" data-id="' + esc(w.id) + '" tabindex="0">' +
      '<div class="hd"><div><h3>' + esc(w.name || [...new Set(w.to.map(cityOf))].join(' / ')) + '</h3><div class="sub">' + (w.name ? '<span class="ltr">' + esc(routeTxt(w)) + '</span> · ' : '') + esc(datesTxt(w)) + '</div></div>' +
      (vd ? '<span class="chip' + (vd === 'low' ? ' deal' : '') + '">' + VTXT[vd] + '</span>' : w.on ? '' : '<span class="chip">מושהה</span>') + '</div>' +
      '<div class="tags">' + tags(w).map(t => '<span>' + esc(t) + '</span>').join('') + '</div>' +
      '<div class="pr"><span class="num">' + money(s.last?.price, w.cur) + '</span>' +
      (c ? '<span class="chip' + (c < 0 ? ' down' : '') + '">' + (c < 0 ? '↓ ' : '↑ ') + money(Math.abs(c), w.cur) + '</span>' : '') + '</div>' +
      spark(w) +
      '<footer><span>' + (busy ? '<span class="spin"></span> בודק עכשיו…' : esc(s.note || rel(s.checkedAt))) + '</span>' +
      '<button type="button" data-a="check"' + (busy ? ' disabled' : '') + '>בדוק</button><button type="button" data-a="edit">ערוך</button><button type="button" data-a="toggle">' + (w.on ? 'השהה' : 'הפעל') + '</button><button type="button" data-a="del">מחק</button></footer></article>';
  }).join('') : '<div class="empty">' + (CFG.watches.length ? 'אין מעקבים שמתאימים לסינון.' : 'עוד אין מעקבים.') + '</div>';
  renderHero(); renderAlerts();
}
function pathSvg() {
  return '<svg class="path" viewBox="0 0 400 96" aria-hidden="true"><g transform="translate(400 0) scale(-1 1)"><path d="M12 80 Q200 -10 388 80" fill="none" stroke="var(--pri)" stroke-width="2" stroke-dasharray="2 7" stroke-linecap="round" opacity=".55"/>' +
    '<circle cx="12" cy="80" r="6" fill="var(--card)" stroke="var(--pri)" stroke-width="2.5"/><circle cx="388" cy="80" r="6" fill="var(--pri)"/>' +
    '<g transform="translate(236 26) rotate(18) scale(-1 1)"><path d="M12 -2h-4l-5-7h-2l2 7h-5l-2-3h-1.5l1 4-1 4h1.5l2-3h5l-2 7h2l5-7h4a2 2 0 0 0 0-4z" fill="var(--pri)" transform="scale(1.6) translate(-4 -2)"/></g></g></svg>';
}
function renderHero() {
  const h = $('hero');
  const w = CFG.watches.find(x => x.id === selId) || visible()[0] || CFG.watches[0];
  if (!loaded) return;
  if (!w) {
    h.innerHTML = '<div class="empty-hero">' + pathSvg() + '<h1>לאן טסים? אני אשמור לכם על המחיר</h1><p>בוחרים יעד, תאריכים (קבועים או גמישים), ימים ושעות, עצירות, כבודה ומחיר יעד. המחירים נבדקים אוטומטית כמה פעמים ביום, וכשמחיר יורד מגיעה התראה לטלפון.</p><button class="btn" type="button" data-a="new">יצירת מעקב ראשון</button></div>';
    return;
  }
  selId = w.id;
  const s = S(w), L = s.last || {}, c = change(w), o = L.out || {}, url = safeUrl(L.url), vd = verdict(w), busy = checking.has(w.id);
  const hist = (s.hist || []);
  h.innerHTML = '<div class="hero"><div>' +
    '<div class="trip-name">' + esc(w.name || 'מעקב') + '</div>' +
    '<div class="codes"><div>' + esc(w.from.join('/')) + '<small>' + esc([...new Set(w.from.map(cityOf))].join(' / ')) + '</small></div><div>' + esc(w.to.join('/')) + '<small>' + esc([...new Set(w.to.map(cityOf))].join(' / ')) + '</small></div></div>' +
    pathSvg() +
    '<div class="when">' + esc(datesTxt(w)) + '</div>' +
    '<div class="priceline"><span class="price num">' + money(L.price, w.cur) + '</span>' +
    (c ? '<span class="chip' + (c < 0 ? ' down' : '') + '">' + (c < 0 ? '↓ ירד ב-' : '↑ עלה ב-') + money(Math.abs(c), w.cur) + '</span>' : '') +
    (vd ? '<span class="chip' + (vd === 'low' ? ' deal' : '') + '">' + VTXT[vd] + '</span>' : '') + '</div>' +
    '<dl class="facts">' +
    (L.airline ? '<div><dt>חברה</dt><dd>' + esc(L.airline) + '</dd></div>' : '') +
    (o.date ? '<div><dt>הלוך</dt><dd>' + esc(heDate(o.date)) + ' · <span class="ltr">' + esc([o.dep, o.arr].filter(Boolean).join('–')) + '</span>' + (o.stops != null ? ' · ' + (o.stops == 0 ? 'ישיר' : esc(o.stops) + ' עצירות') : '') + '</dd></div>' : '') +
    (L.inb?.date ? '<div><dt>חזור</dt><dd>' + esc(heDate(L.inb.date)) + '</dd></div>' : '') +
    '<div><dt>נבדק</dt><dd>' + esc(s.note || rel(s.checkedAt)) + '</dd></div></dl>' +
    '<div class="acts"><button class="btn" type="button" data-a="check" data-id="' + esc(w.id) + '"' + (busy ? ' disabled' : '') + '>' + (busy ? '<span class="spin"></span> בודק…' : 'בדוק עכשיו') + '</button>' +
    (url ? '<a href="' + esc(url) + '" target="_blank" rel="noopener">להזמנה ב-Google Flights</a>' : '') +
    '<button class="ghost" type="button" data-a="edit" data-id="' + esc(w.id) + '">ערוך</button></div></div>' +
    '<div class="chart-card"><header><b>היסטוריית מחיר</b><span>' + hist.length + ' בדיקות</span></header><svg id="chart" role="img" aria-label="גרף מחירים"></svg>' +
    '<div class="range"><span>הכי זול <b>' + money(s.low, w.cur) + '</b></span><span>הכי יקר <b>' + money(s.high, w.cur) + '</b></span>' +
    (s.typ?.length === 2 ? '<span>טווח רגיל <b>' + money(s.typ[0], w.cur) + '–' + money(s.typ[1], w.cur) + '</b></span>' : '') + '</div></div></div>';
  drawChart(w);
}
let ro;
function drawChart(w) {
  const svg = $('chart'); if (!svg) return;
  const draw = () => {
    const W = svg.clientWidth || 500, H = svg.clientHeight || 250, h = (S(w).hist || []).slice(-60);
    const mute = getComputedStyle(document.body).getPropertyValue('--mute');
    if (h.length < 2) { svg.innerHTML = '<text x="' + W / 2 + '" y="' + H / 2 + '" fill="' + mute + '" text-anchor="middle" font-size="14" direction="rtl">' + (h.length ? 'אחרי הבדיקה הבאה יופיע כאן גרף' : 'הגרף יופיע אחרי הבדיקה הראשונה') + '</text>'; return; }
    const ps = h.map(x => x.p), tg = w.target || null;
    const mn = Math.min(...ps, tg ?? Infinity) * .96, mx = Math.max(...ps, tg ?? 0) * 1.04, r = mx - mn || 1;
    const L = 8, R = W - 64, T = 14, B = H - 24, X = i => L + i / (h.length - 1) * (R - L), Y = p => B - (p - mn) / r * (B - T);
    const pts = h.map((x, i) => X(i).toFixed(1) + ',' + Y(x.p).toFixed(1)).join(' ');
    let s = '<defs><linearGradient id="gf" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#2f6bff" stop-opacity=".18"/><stop offset="1" stop-color="#2f6bff" stop-opacity="0"/></linearGradient></defs>';
    for (let k = 0; k <= 3; k++) { const v = mn + r * k / 3, y = Y(v); s += '<line x1="' + L + '" x2="' + R + '" y1="' + y + '" y2="' + y + '" stroke="var(--line)"/><text x="' + (W - 4) + '" y="' + (y + 4) + '" fill="' + mute + '" font-size="11" text-anchor="end">' + esc(money(v, w.cur)) + '</text>'; }
    if (tg) { const y = Y(tg); s += '<line x1="' + L + '" x2="' + R + '" y1="' + y + '" y2="' + y + '" stroke="#ff6a45" stroke-dasharray="4 5"/><text x="' + (L + 4) + '" y="' + (y - 6) + '" fill="#ff6a45" font-size="11">יעד</text>'; }
    s += '<polygon points="' + X(0) + ',' + B + ' ' + pts + ' ' + X(h.length - 1) + ',' + B + '" fill="url(#gf)"/><polyline points="' + pts + '" fill="none" stroke="#2f6bff" stroke-width="2.2" stroke-linejoin="round" stroke-linecap="round"/>';
    const lo = ps.indexOf(Math.min(...ps));
    s += '<circle cx="' + X(lo) + '" cy="' + Y(ps[lo]) + '" r="5" fill="#ff6a45" stroke="var(--card)" stroke-width="2"/>';
    s += '<circle cx="' + X(h.length - 1) + '" cy="' + Y(ps.at(-1)) + '" r="5" fill="#2f6bff" stroke="var(--card)" stroke-width="2"/>';
    const fd = t => new Date(t).toLocaleDateString('he-IL', { day: 'numeric', month: 'numeric' });
    s += '<text x="' + L + '" y="' + (H - 4) + '" fill="' + mute + '" font-size="11">' + fd(h[0].t) + '</text><text x="' + R + '" y="' + (H - 4) + '" fill="' + mute + '" font-size="11" text-anchor="end">' + fd(h.at(-1).t) + '</text>';
    svg.innerHTML = s;
  };
  ro?.disconnect(); ro = new ResizeObserver(draw); ro.observe(svg);
}
function renderAlerts() {
  const seen = +ls.get('ft.seen', '0'), n = AL.filter(a => a.at > seen).length;
  $('unread').textContent = n > 9 ? '9+' : n; $('unread').classList.toggle('hidden', !n);
  $('alist').innerHTML = AL.length ? AL.slice(0, 80).map(a => '<div class="al' + (a.at > seen ? ' new' : '') + '"><b>' + esc(a.title) + '</b><span>' + esc(a.body) + '</span><small>' + esc(rel(a.at)) + (safeUrl(a.url) ? ' · <a href="' + esc(a.url) + '" target="_blank" rel="noopener">לטיסה</a>' : '') + '</small></div>').join('')
    : '<p class="hint" style="margin:0">אין עדיין התראות. כשמחיר יירד לפי הכללים שהגדרתם, ההתראה תופיע כאן ותישלח לטלפון.</p>';
}

/* ================= notifications ================= */
function toast(msg, o = {}) {
  const t = document.createElement('div'); t.className = 'toast' + (o.hot ? ' hot' : '');
  const s = document.createElement('span'); s.textContent = msg; t.append(s);
  if (o.action) { const b = document.createElement('button'); b.type = 'button'; b.textContent = o.action; b.onclick = () => { o.fn(); t.remove(); }; t.append(b); }
  $('toasts').append(t); setTimeout(() => t.remove(), o.ms || 6000);
}
let swReg = null;
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').then(r => swReg = r).catch(() => { });
function notifyNew() {
  const last = +ls.get('ft.notified', '0');
  const fresh = AL.filter(a => a.at > last);
  if (!last) { ls.set('ft.notified', String(AL[0]?.at || Date.now())); return; }
  if (!fresh.length) return;
  ls.set('ft.notified', String(fresh[0].at));
  for (const a of fresh.slice(0, 3)) {
    toast(a.title + ' · ' + a.body, { hot: true, ms: 12000 });
    if ('Notification' in window && Notification.permission === 'granted') {
      const opt = { body: a.body, icon: 'icon-192.png', tag: a.id, data: { url: location.href.split('#')[0] + '#' + a.watchId } };
      (swReg ? swReg.showNotification('✈️ ' + a.title, opt) : Promise.reject()).catch(() => { try { new Notification('✈️ ' + a.title, opt); } catch { } });
    }
  }
}

/* ================= actions ================= */
async function checkNow(id) {
  if (!gh.canWrite && !(await connect('כדי להפעיל בדיקה מהמכשיר הזה צריך לחבר אותו פעם אחת.'))) return;
  try {
    await gh.dispatch(id);
    checking.set(id, Date.now()); render();
    toast('הבדיקה התחילה. התוצאה תופיע כאן בעוד דקה או שתיים.');
  } catch (e) { toast('לא הצלחתי להפעיל בדיקה: ' + e.message); }
}
async function saveWatch(w, isNew) {
  await gh.change(d => {
    d.watches ||= [];
    const i = d.watches.findIndex(x => x.id === w.id);
    if (i >= 0) d.watches[i] = w; else d.watches.push(w);
  }, (isNew ? 'Add' : 'Update') + ' watch ' + (w.name || routeTxt(w)));
}


/* ================= pickers (airports, airlines) ================= */
const norm = s => String(s || '').toLowerCase().replace(/[׳'"״\-–.,()]/g, ' ').replace(/\s+/g, ' ').trim();
const AP = (window.AIRPORTS || []).map(([code, he, en, country, name]) => ({ code, he, en, country, name, key: norm([code, he, en, country, name].join(' ')) }));
const APMAP = Object.fromEntries(AP.map(a => [a.code, a]));
const GROUPS = (window.AIRPORT_GROUPS || []).map(([he, en, codes]) => ({ he, en, codes, key: norm(he + ' ' + en) }));
const AL_ = (window.AIRLINES || []).map(([code, he, en]) => ({ code, he, en, key: norm(code + ' ' + he + ' ' + en) }));
const ALMAP = Object.fromEntries(AL_.map(a => [a.code, a]));
const cityOf = c => APMAP[c]?.he || c;
const POPULAR = ['TLV', 'ATH', 'LCA', 'FCO', 'BCN', 'LHR', 'CDG', 'AMS', 'BUD', 'PRG', 'DXB', 'BKK'];
function Picker(id, kind) {
  const old = $(id), wrap = document.createElement('div'), chipsEl = document.createElement('span'), q = document.createElement('input'), box = document.createElement('div');
  wrap.className = 'pick'; box.className = 'plist hidden'; box.setAttribute('role', 'listbox');
  q.id = id; q.autocomplete = 'off'; q.placeholder = old.placeholder; q.setAttribute('role', 'combobox'); q.setAttribute('aria-autocomplete', 'list');
  chipsEl.className = 'pchips'; wrap.append(chipsEl, q, box); old.replaceWith(wrap);
  let vals = [], opts = [], act = 0;
  const label = c => kind === 'airport' ? (APMAP[c]?.he || c) : (ALMAP[c]?.he || c);
  const drawChips = () => { chipsEl.innerHTML = vals.map(c => '<span class="pchip">' + esc(label(c)) + ' <b class="ltr">' + esc(c.length > 3 ? '' : c) + '</b><button type="button" data-rm="' + esc(c) + '" aria-label="הסר ' + esc(label(c)) + '">×</button></span>').join(''); q.placeholder = vals.length ? '' : old.placeholder; };
  function search() {
    const t = norm(q.value), out = [];
    if (kind === 'airport') {
      if (!t) POPULAR.forEach(c => APMAP[c] && out.push({ codes: [c], a: APMAP[c] }));
      else {
        GROUPS.filter(g => g.key.includes(t)).forEach(g => out.push({ codes: g.codes, group: g }));
        const up = t.toUpperCase();
        const hits = AP.filter(a => a.key.includes(t)).sort((x, y) => (y.code === up) - (x.code === up) || (y.key.startsWith(t)) - (x.key.startsWith(t)));
        hits.forEach(a => out.push({ codes: [a.code], a }));
        if (/^[a-z]{3}$/.test(t) && !APMAP[up]) out.push({ codes: [up], free: true });
      }
    } else {
      const list = t ? AL_.filter(a => a.key.includes(t)) : AL_;
      list.forEach(a => out.push({ codes: [a.code], l: a }));
      if (/^[a-z0-9]{2}$/.test(t) && !ALMAP[t.toUpperCase()]) out.push({ codes: [t.toUpperCase()], free: true });
    }
    opts = out.filter(o => !o.codes.every(c => vals.includes(c))).slice(0, 40); act = 0; drawList();
  }
  function drawList() {
    if (!opts.length) { box.innerHTML = '<div class="opt none">' + (q.value ? 'לא נמצא. אפשר להקליד קוד באנגלית' : 'אין עוד אפשרויות') + '</div>'; }
    else box.innerHTML = opts.map((o, i) => '<div class="opt" role="option" data-i="' + i + '" aria-selected="' + (i === act) + '">' +
      (o.group ? '<span><b>' + esc(o.group.he) + '</b> · כל שדות התעופה</span><small class="ltr">' + esc(o.codes.join(' ')) + '</small>'
        : o.a ? '<span><b>' + esc(o.a.he) + '</b>' + (o.a.name ? ' · ' + esc(o.a.name) : '') + ' <small>' + esc(o.a.country) + '</small></span><small class="ltr">' + esc(o.a.code) + '</small>'
        : o.l ? '<span><b>' + esc(o.l.he) + '</b> <small class="ltr">' + esc(o.l.en) + '</small></span><small class="ltr">' + esc(o.l.code.length < 4 ? o.l.code : '') + '</small>'
        : '<span>להוסיף את הקוד</span><small class="ltr">' + esc(o.codes[0]) + '</small>') + '</div>').join('');
    box.classList.remove('hidden'); q.setAttribute('aria-expanded', 'true');
    box.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' });
  }
  const close = () => { box.classList.add('hidden'); q.setAttribute('aria-expanded', 'false'); };
  function pick(i) { const o = opts[i]; if (!o) return; o.codes.forEach(c => { if (!vals.includes(c)) vals.push(c); }); q.value = ''; drawChips(); search(); q.focus(); wrap.dispatchEvent(new Event('change', { bubbles: true })); }
  q.addEventListener('focus', search); q.addEventListener('input', search);
  q.addEventListener('blur', () => setTimeout(close, 150));
  q.addEventListener('keydown', e => {
    if (e.key === 'ArrowDown') { e.preventDefault(); act = Math.min(act + 1, opts.length - 1); drawList(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); act = Math.max(act - 1, 0); drawList(); }
    else if (e.key === 'Enter') { e.preventDefault(); if (q.value || !box.classList.contains('hidden')) pick(act); }
    else if (e.key === 'Escape' && !box.classList.contains('hidden')) { e.preventDefault(); e.stopPropagation(); close(); }
    else if (e.key === 'Backspace' && !q.value && vals.length) { vals.pop(); drawChips(); search(); }
  });
  box.addEventListener('mousedown', e => { e.preventDefault(); const o = e.target.closest('[data-i]'); if (o) pick(+o.dataset.i); });
  wrap.addEventListener('click', e => { const rm = e.target.closest('[data-rm]'); if (rm) { vals = vals.filter(v => v !== rm.dataset.rm); drawChips(); } q.focus(); });
  return { get: () => [...vals], set: v => { vals = [...(v || [])]; q.value = ''; drawChips(); close(); } };
}
const P = { from: Picker('f-from', 'airport'), to: Picker('f-to', 'airport'), air: Picker('f-air', 'airline'), avoid: Picker('f-avoid', 'airline') };

/* ================= editor ================= */
function chips(box, name, items) { $(box).innerHTML = items.map(([v, t], i) => '<label><input type="checkbox" name="' + name + '" id="' + name + i + '" value="' + v + '"><span>' + t + '</span></label>').join(''); }
chips('ddBox', 'dd', DAYS.map((d, i) => [i, d])); chips('rdBox', 'rd', DAYS.map((d, i) => [i, d]));
chips('dtBox', 'dt', SLOTS.map(s => [s[0], s[1] + ' ' + s[2]])); chips('rtBox', 'rtm', SLOTS.map(s => [s[0], s[1] + ' ' + s[2]]));
const radio = (n, v) => { const e = document.querySelector('input[name=' + n + '][value="' + v + '"]'); if (e) e.checked = true; };
const rv = n => document.querySelector('input[name=' + n + ']:checked')?.value;
const boxes = (n, v) => document.querySelectorAll('input[name=' + n + ']').forEach(e => e.checked = (v || []).map(String).includes(e.value));
const bv = n => [...document.querySelectorAll('input[name=' + n + ']:checked')].map(e => e.value);
let editId = null;
function syncForm() {
  const rt = rv('trip') === 'rt', flex = rv('mode') === 'flex';
  document.querySelectorAll('.rtOnly').forEach(e => e.classList.toggle('hidden', !rt));
  $('fixRow').classList.toggle('hidden', flex); $('flexRow').classList.toggle('hidden', !flex);
}
function openEditor(id) {
  const w = id ? CFG.watches.find(x => x.id === id) : null; editId = w?.id || null;
  $('dlgT').textContent = w ? 'עריכת מעקב' : 'מעקב חדש'; $('ferr').textContent = '';
  P.from.set(w ? w.from : ['TLV']); P.to.set(w ? w.to : []); $('f-name').value = w?.name || '';
  radio('trip', w?.trip || 'rt'); radio('mode', w?.mode || 'fixed');
  $('f-dep').value = w?.dep || ''; $('f-ret').value = w?.ret || '';
  $('f-wfrom').value = w?.wFrom || addDays(today(), 14); $('f-wto').value = w?.wTo || addDays(today(), 90);
  $('f-nmin').value = w?.nMin || 3; $('f-nmax').value = w?.nMax || 5;
  boxes('dd', w?.dd); boxes('rd', w?.rd); boxes('dt', w?.dt); boxes('rtm', w?.rt);
  radio('stops', w?.stops || 'any'); $('f-dur').value = w?.dur || '';
  P.air.set(w?.air); P.avoid.set(w?.avoid);
  radio('bags', w?.bags || 'none'); $('f-cabin').value = w?.cabin || 'economy';
  $('f-ad').value = w?.ad || 1; $('f-ch').value = w?.ch || 0; $('f-cur').value = w?.cur || 'ILS';
  $('f-target').value = w?.target || ''; $('f-pct').value = w?.pct ?? 5; $('f-low').checked = w ? w.newLow !== false : true;
  $('f-freq').value = String(w?.freq ?? 12); $('f-on').checked = w ? w.on : true;
  syncForm(); $('dlg').showModal();
}
function readForm() {
  const err = m => { $('ferr').textContent = m; return null; };
  const from = P.from.get(), to = P.to.get();
  if (!from.length) return err('חסר שדה מוצא');
  if (!to.length) return err('חסר יעד');
  if (from.some(x => to.includes(x))) return err('אותו שדה תעופה מופיע גם במוצא וגם ביעד');
  const trip = rv('trip'), mode = rv('mode');
  const o = {
    from, to, name: $('f-name').value.trim(), trip, mode,
    dd: bv('dd').map(Number), rd: bv('rd').map(Number), dt: bv('dt'), rt: bv('rtm'),
    stops: rv('stops'), dur: +$('f-dur').value || null, air: P.air.get(), avoid: P.avoid.get(),
    bags: rv('bags'), cabin: $('f-cabin').value, ad: Math.max(1, +$('f-ad').value || 1), ch: Math.max(0, +$('f-ch').value || 0), cur: $('f-cur').value,
    target: +$('f-target').value || null, pct: +$('f-pct').value || null, newLow: $('f-low').checked, freq: +$('f-freq').value, on: $('f-on').checked,
  };
  if (o.air.length && o.avoid.length) return err('אפשר לבחור רק חברות מסוימות או רק חברות להימנע מהן, לא את שניהם');
  if (mode === 'fixed') {
    o.dep = $('f-dep').value; o.ret = trip === 'rt' ? $('f-ret').value : '';
    if (!o.dep) return err('בחרו תאריך יציאה'); if (o.dep < today()) return err('תאריך היציאה כבר עבר');
    if (trip === 'rt' && !o.ret) return err('בחרו תאריך חזרה'); if (o.ret && o.ret < o.dep) return err('החזרה לפני היציאה');
  } else {
    o.wFrom = $('f-wfrom').value; o.wTo = $('f-wto').value;
    o.nMin = Math.max(1, +$('f-nmin').value || 1); o.nMax = Math.max(o.nMin, +$('f-nmax').value || o.nMin);
    if (!o.wFrom || !o.wTo) return err('בחרו טווח תאריכים'); if (o.wTo < o.wFrom) return err('סוף הטווח לפני ההתחלה'); if (o.wTo < today()) return err('הטווח כבר עבר');
  }
  return o;
}
const PRE = {
  direct: () => radio('stops', '0'),
  weekend: () => { radio('trip', 'rt'); radio('mode', 'flex'); boxes('dd', ['4']); boxes('rd', ['0']); $('f-nmin').value = 3; $('f-nmax').value = 3; },
  mornEve: () => { boxes('dt', ['morning']); boxes('rtm', ['evening']); },
  bag: () => radio('bags', 'checked'),
  flex3: () => { radio('mode', 'flex'); $('f-wfrom').value = addDays(today(), 7); $('f-wto').value = addDays(today(), 90); },
};
const CORE = ['from', 'to', 'trip', 'mode', 'dep', 'ret', 'wFrom', 'wTo', 'nMin', 'nMax', 'dd', 'rd', 'dt', 'rt', 'stops', 'dur', 'air', 'avoid', 'bags', 'cabin', 'ad', 'ch', 'cur'];
$('form').addEventListener('submit', async e => {
  e.preventDefault(); const o = readForm(); if (!o) return;
  const old = editId ? CFG.watches.find(x => x.id === editId) : null;
  const w = { ...(old || { id: 'w' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5), created: Date.now() }), ...o };
  const changed = !old || CORE.some(k => JSON.stringify(old[k] ?? null) !== JSON.stringify(w[k] ?? null));
  if (old && changed) w.rev = Date.now();
  if (!old) delete w.rev;
  pendingEdit = !gh.canWrite;
  if (!gh.canWrite && !(await connect('המעקב מוכן. נשאר רק לחבר את המכשיר הזה, פעם אחת, כדי לשמור אותו.'))) return;
  pendingEdit = false; if (!$('dlg').open) $('dlg').showModal();
  $('save').disabled = true; $('save').innerHTML = '<span class="spin"></span> שומר…';
  try {
    await saveWatch(w, !old);
    const i = CFG.watches.findIndex(x => x.id === w.id); if (i >= 0) CFG.watches[i] = w; else CFG.watches.push(w);
    selId = w.id; history.replaceState(null, '', '#' + w.id); $('dlg').close(); render(); scrollTo({ top: 0, behavior: 'smooth' });
    if (w.on && changed) { await new Promise(r => setTimeout(r, 1500)); checkNow(w.id); } else toast('נשמר');
  } catch (err) { $('ferr').textContent = 'השמירה נכשלה: ' + err.message; }
  finally { $('save').disabled = false; $('save').textContent = 'שמור'; }
});
document.querySelector('.presets').addEventListener('click', e => { const p = e.target.closest('[data-p]')?.dataset.p; if (p) { PRE[p](); syncForm(); toast('הוחל: ' + e.target.textContent, { ms: 2000 }); } });
$('form').addEventListener('change', syncForm);

/* ================= one-time device connection ================= */
// Saving needs a GitHub token on this device. The dialog opens GitHub's token page already
// filled in (name, repo owner, permissions), so connecting is: create, copy, paste. Once per device.
let connResolve = null;
function connect(why) {
  const owner = gh.owner || 'shayfass';
  const q = new URLSearchParams({ name: 'מעקב טיסות ' + new Date().toLocaleDateString('he-IL'), description: 'Flight tracker web app: save watches and run price checks', target_name: owner, expires_in: '366', contents: 'write', actions: 'write' });
  $('connLink').href = 'https://github.com/settings/personal-access-tokens/new?' + q;
  $('connRepo').textContent = gh.repo || 'flight-tracker';
  $('connWhy').textContent = why || 'מחברים את המכשיר פעם אחת, ואחר כך מוסיפים, עורכים ובודקים מחירים ישירות מכאן.';
  $('connTok').value = ''; $('connErr').textContent = '';
  if ($('dlg').open) $('dlg').close();
  $('conn').showModal();
  return new Promise(r => { connResolve = r; });
}
function connDone(ok) { const r = connResolve; connResolve = null; if (r) r(ok); }
$('conn').addEventListener('close', () => { if (connResolve) connDone(false); if (pendingEdit) { $('dlg').showModal(); pendingEdit = false; } });
let pendingEdit = false;
$('connForm').addEventListener('submit', async e => {
  e.preventDefault();
  const t = $('connTok').value.trim();
  if (!/^(github_pat_|ghp_)/.test(t)) { $('connErr').textContent = 'זה לא נראה כמו מפתח של GitHub. הוא מתחיל ב-github_pat_'; return; }
  const btn = $('connGo'); btn.disabled = true; btn.innerHTML = '<span class="spin"></span> בודק…';
  const prev = gh.token; gh.token = t;
  try {
    await gh.read('watches.json');
    ls.set('ft.token', t); ls.set('ft.owner', gh.owner); ls.set('ft.repo', gh.repo);
    const r = connResolve; connResolve = null; $('conn').close();
    toast('המכשיר מחובר ✓'); render(); if (r) r(true);
  } catch (err) {
    gh.token = prev;
    $('connErr').textContent = err.status === 401 ? 'המפתח לא תקין או שפג תוקפו.' : err.status === 404 || err.status === 403 ? 'למפתח אין גישה לריפו ' + gh.repo + '. בעמוד של GitHub צריך לבחור Only select repositories ואז ' + gh.repo + '.' : 'החיבור נכשל: ' + err.message;
  } finally { btn.disabled = false; btn.textContent = 'חבר'; }
});

/* ================= settings ================= */
function openSettings() {
  $('s-owner').value = gh.owner; $('s-repo').value = gh.repo; $('s-token').value = gh.token;
  $('s-budget').value = CFG.settings?.monthlyBudget || 240; $('s-flex').value = CFG.settings?.flexPerRun || 2;
  $('s-ntfy').value = ls.get('ft.ntfy'); updNtfy();
  const base = 'https://github.com/' + (gh.owner || '<user>') + '/' + (gh.repo || '<repo>');
  document.querySelectorAll('.secLink').forEach(a => a.href = base + '/settings/secrets/actions/new');
  const u = ST.usage || {}, lr = ST.lastRun;
  $('usage').innerHTML = '<span>' + (u.searches || 0) + ' מתוך ' + (CFG.settings?.monthlyBudget || 240) + ' חיפושים החודש · בדיקה אוטומטית אחרונה: ' + esc(lr?.at ? rel(lr.at) : 'עוד לא רצה') + '</span>' + (gh.ok ? '<a href="' + esc(base) + '/actions" target="_blank" rel="noopener">היסטוריית ריצות</a>' : '');
  $('askNotif').textContent = !('Notification' in window) ? 'הדפדפן לא תומך בהתראות' : Notification.permission === 'granted' ? 'התראות בדפדפן פעילות ✓' : 'הפעל התראות במכשיר הזה';
  $('set').showModal();
}
function updNtfy() {
  const t = $('s-ntfy').value.trim();
  $('ntfyLink').innerHTML = t ? 'קישור להרשמה: <a href="https://ntfy.sh/' + encodeURIComponent(t) + '" target="_blank" rel="noopener">ntfy.sh/' + esc(t) + '</a>' : 'רעיון לשם: <code>flights-' + Math.random().toString(36).slice(2, 10) + '</code>';
}
$('s-ntfy').addEventListener('input', updNtfy);
$('setForm').addEventListener('submit', async e => {
  e.preventDefault();
  gh.owner = $('s-owner').value.trim(); gh.repo = $('s-repo').value.trim(); gh.token = $('s-token').value.trim();
  ls.set('ft.owner', gh.owner); ls.set('ft.repo', gh.repo); ls.set('ft.token', gh.token); ls.set('ft.ntfy', $('s-ntfy').value.trim());
  const b = Math.max(10, +$('s-budget').value || 240), f = Math.max(1, +$('s-flex').value || 2);
  $('set').close();
  await load();
  if (gh.canWrite && !loadErr && (b !== (CFG.settings?.monthlyBudget || 240) || f !== (CFG.settings?.flexPerRun || 2))) {
    try { CFG = await gh.change(d => { d.settings = { ...(d.settings || {}), monthlyBudget: b, flexPerRun: f }; }, 'Update settings'); toast('ההגדרות נשמרו'); }
    catch (err) { toast('לא הצלחתי לשמור את המכסה: ' + err.message); }
  } else toast(loadErr ? 'נשמר, אבל ' + loadErr : 'ההגדרות נשמרו');
});
$('askNotif').onclick = async () => {
  if (!('Notification' in window)) return;
  const p = await Notification.requestPermission();
  $('askNotif').textContent = p === 'granted' ? 'התראות בדפדפן פעילות ✓' : 'ההרשאה לא ניתנה';
};

/* ================= events ================= */
document.querySelectorAll('[data-close]').forEach(b => b.onclick = () => b.closest('dialog').close());
$('btnNew').onclick = () => openEditor();
$('btnSettings').onclick = openSettings;
const drawer = $('drawer');
$('btnAlerts').onclick = () => { drawer.classList.add('open'); drawer.setAttribute('aria-hidden', 'false'); };
$('closeD').onclick = () => { drawer.classList.remove('open'); drawer.setAttribute('aria-hidden', 'true'); ls.set('ft.seen', String(Date.now())); renderAlerts(); };
$('q').addEventListener('input', render);
$('tabs').addEventListener('click', e => { const b = e.target.closest('[data-v]'); if (!b) return; view = b.dataset.v; $('tabs').querySelectorAll('button').forEach(x => x.setAttribute('aria-pressed', x === b)); render(); });
document.addEventListener('click', async e => {
  const b = e.target.closest('[data-a]'), card = e.target.closest('.card');
  if (!b) { if (card) { selId = card.dataset.id; history.replaceState(null, '', '#' + selId); render(); scrollTo({ top: 0, behavior: 'smooth' }); } return; }
  const a = b.dataset.a, id = b.dataset.id || card?.dataset.id, w = CFG.watches.find(x => x.id === id);
  if (a === 'new') return openEditor();
  if (a === 'settings') return openSettings();
  if (a === 'connect') return connect();
  if (a === 'check') return checkNow(id);
  if (a === 'edit') return openEditor(id);
  if ((a === 'toggle' || a === 'del') && !gh.canWrite && !(await connect('כדי לשנות מעקבים מהמכשיר הזה צריך לחבר אותו פעם אחת.'))) return;
  if (a === 'toggle' && w) {
    try { await gh.change(d => { const x = d.watches.find(y => y.id === id); if (x) x.on = !x.on; }, (w.on ? 'Pause ' : 'Resume ') + id); w.on = !w.on; render(); }
    catch (err) { toast('נכשל: ' + err.message); }
  }
  if (a === 'del' && w) {
    try {
      await gh.change(d => { d.watches = d.watches.filter(y => y.id !== id); }, 'Delete watch ' + id);
      CFG.watches = CFG.watches.filter(y => y.id !== id); if (selId === id) selId = null; render();
      toast('המעקב נמחק', { action: 'ביטול', ms: 9000, fn: async () => { await saveWatch(w, true); CFG.watches.push(w); render(); } });
    } catch (err) { toast('המחיקה נכשלה: ' + err.message); }
  }
});
document.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.classList?.contains('card')) e.target.click(); if (e.key === 'Escape') $('closeD').click(); });
addEventListener('hashchange', () => { selId = location.hash.slice(1) || selId; render(); });
document.addEventListener('visibilitychange', () => { if (!document.hidden) load(true); });

/* ================= boot ================= */
load();
setInterval(() => load(true), 5 * 60e3);
setInterval(() => { if (checking.size) load(true); }, 20e3);
setInterval(() => { if (!document.hidden) render(); }, 60e3);
}

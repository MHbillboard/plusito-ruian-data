// Vlastní kopie registru adres (RÚIAN, ČÚZK) – hledání adres jen v telefonu (Michal 8. 11. 2026, varianta B).
// Čistá logika bez závislostí: používá ji skript scripts/ruian-build.mjs (výroba souborů) i aplikace (hledání v telefonu).
//
// Soukromí: telefon si stáhne registr celé ČR (stejné soubory pro každého, bez cookies), takže ze staženého nejde poznat ani okres.
// Písmena, která člověk píše, nikam neodcházejí. Formát (f: 2), stahování a hledání v celé ČR jsou v shared/adresy-cr.js;
// tady zůstávají společné pomůcky (normalizace, obce, text adresy) a hledání v jedné obci pro úvodního průvodce na webu.
// Seznam obcí (součást slovníku): { okresy:[[kód, název]], o:[[kód obce, název, okres, PSČ, adres, [[část, PSČ]…]]] }

export const FORMAT = 2;
export const MAX_SLOV = 8;

/** Malá písmena bez diakritiky, jen písmena, číslice a lomítko. */
export function norm(s) {
  return String(s == null ? '' : s).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^0-9a-z/]+/g, ' ').trim();
}
export const words = s => norm(s).split(' ').filter(Boolean);
export function pscFmt(p) { const s = String(p || '').replace(/\D/g, ''); return s.length === 5 ? s.slice(0, 3) + ' ' + s.slice(3) : s; }

// ---------- výroba (scripts/ruian-build.mjs) ----------

/** Porovnání s předchozí verzí: počet obcí a adres se smí změnit nejvýš o `tol` (1 %). */
export function checkCounts(prev, next, tol = 0.01) {
  const errors = [];
  if (!prev || !prev.pocty) return { ok: true, errors, first: true };
  for (const k of ['obce', 'adresy']) {
    const a = prev.pocty[k], b = next.pocty[k];
    if (!(a > 0) || !(b > 0)) { errors.push(`${k}: chybí počet (${a} → ${b})`); continue; }
    const dev = Math.abs(b - a) / a;
    if (dev > tol) errors.push(`${k}: ${a} → ${b} (${(dev * 100).toFixed(2)} %, povoleno ${(tol * 100).toFixed(0)} %)`);
  }
  if (next.verze <= prev.verze) errors.push(`verze ${next.verze} není novější než ${prev.verze}`);
  return { ok: errors.length === 0, errors };
}

// ---------- hledání v telefonu ----------

/** Seznam obcí → položky pro našeptávání (obec i její části). Část obce zná i slova své obce („Praha-Libuš“, „Ostrava Poruba“). */
export function prepareObce(list) {
  const ok = list.okresy || [], out = [];
  for (const r of list.o || []) {
    const [kod, nazev, oi, psc, n, casti] = r, okres = ok[oi] || ['', ''];
    out.push({ kod, obec: nazev, cast: null, okres: okres[0], okresNazev: okres[1], psc, n, w: words(nazev), k: norm(nazev) });
    for (const [c, p] of casti || []) out.push({ kod, obec: nazev, cast: c, okres: okres[0], okresNazev: okres[1], psc: p, n: 0, w: words(c + ' ' + nazev), k: norm(c) });
  }
  return out;
}
const prefixAll = (toks, ws) => toks.every(t => ws.some(w => w.startsWith(t)));

/** Našeptávání obce: „klad“ → Kladno; i části obce (Rozdělov, Kladno). Číslo obvodu („Praha 6“, „Plzeň 3“) se vynechá. */
export function searchObce(items, q, limit = 6) {
  let toks = words(q); const txt = toks.filter(t => !/^\d+$/.test(t)); if (txt.length) toks = txt;
  if (!toks.length || toks.join('').length < 2) return [];
  const qk = toks.join(' '), hit = [];
  for (const it of items) {
    if (!prefixAll(toks, it.w)) continue;
    // část obce jako „Praha-Libuš“ nebo „Libuš Praha“ sedí přesně; samotné „Praha“ ale nechá obce před částmi Prahy
    const ok = norm(it.obec), alt = it.cast ? ok + ' ' + it.k : it.k, full = it.cast ? it.k + ' ' + ok : it.k;
    const s = (it.k === qk || alt === qk || full === qk ? 0 : it.k.startsWith(qk) || (it.cast && qk.length > ok.length && alt.startsWith(qk)) ? 1 : 2) * 2 + (it.cast ? 1 : 0);
    hit.push([s, it]);
  }
  hit.sort((a, b) => a[0] - b[0] || b[1].n - a[1].n || (a[1].k < b[1].k ? -1 : a[1].k > b[1].k ? 1 : 0));
  return hit.slice(0, limit).map(h => h[1]);
}
/** Popisek obce v našeptávání: „Kladno“ + „okres Kladno“, část: „Rozdělov“ + „Kladno, okres Kladno“. */
export function obecLabel(it) {
  const okr = it.okres === 'CZ0100' ? 'hlavní město' : 'okres ' + it.okresNazev;
  return it.cast ? { main: it.cast, sub: it.obec + ', ' + okr } : { main: it.obec, sub: okr };
}

/** Dokončí obec pro hledání v ní (štítky ulic a částí, slova). Vstup: sloupce adm, cd, co, psc, c, m, casti, obvody, labels (hotové seznamy řádků). */
export function dokonciObec(ob) {
  ob.labels = ob.labels.filter(L => L.list.length);
  for (const L of ob.labels) {
    L.k = norm(L.name); L.w = L.k.split(' ').filter(Boolean);
    L.ab = L.name.indexOf('.') < 0 ? null : new Set((L.name.match(/[\p{L}]{2,}(?=\.)/gu) || []).map(norm)); // zkratky v názvu („Rud.“, „nám.“), ne iniciály („I. P.“)
  }
  ob.labels.sort((a, b) => (a.k < b.k ? -1 : a.k > b.k ? 1 : 0));
  ob.streets = ob.labels.some(L => L.street);
  ob.w = words(ob.nazev); ob.cw = ob.casti.map(words); ob.mw = ob.obvody.map(words);
  return ob;
}

/** Text adresy: „Polní 5, 272 01 Kladno“, „Polní 1016/5, Břevnov, 162 00 Praha 6“, „Drnek 13, 273 77 Drnek“. */
export function formatAdresa(obecNazev, a) {
  const num = (a.ev ? 'č. ev. ' : '') + a.cd + (a.co ? '/' + a.co : '');
  const out = [(a.u || a.c) + ' ' + num];
  if (a.u && a.c !== obecNazev) out.push(a.c); // bez ulice je část obce už v prvním řádku
  out.push(pscFmt(a.psc) + ' ' + (a.m || obecNazev));
  return out.join(', ');
}
function adresa(ob, L, j) {
  const t = ob.cd[j];
  return { adm: ob.adm[j], u: L.street ? L.name : '', c: ob.casti[ob.c[j]], ev: t < 0, cd: Math.abs(t), co: ob.co[j] ? String(ob.co[j]) : '', psc: ob.psc[j], m: ob.m[j] >= 0 ? ob.obvody[ob.m[j]] : '' };
}

/**
 * Rozdělí dotaz na slova a číslo domu. Číslo domu = první číslo až po slově ulice („Vinohradská 12 Praha 2“ → 12).
 * Číslo na začátku („17 listopadu“, „28. října 5“) patří ulici. Bez slov je číslo číslem domu (obec bez ulic).
 */
export function parseQuery(q) {
  const raw = String(q || '').trim().split(/[\s,]+/).map(t => t.replace(/\/+$/, '')).filter(Boolean); // „12/“ (lomítko na konci, píše se dál) = 12
  let num = null, at = -1, seenText = false;
  for (let i = 0; i < raw.length; i++) {
    const isNum = /^\d+[a-zA-Z]?(\/\d*[a-zA-Z]?)?$/.test(raw[i]);
    if (isNum && (seenText || raw.length === 1)) { num = raw[i].toLowerCase(); at = i; break; }
    if (!isNum) seenText = true;
  }
  const toks = [];
  raw.forEach((t, i) => { if (i === at || (at >= 0 && i > at && /^\d+$/.test(t))) return; toks.push(...words(t)); }); // „Praha 2“ za číslem domu: číslo obvodu se vynechá
  return { toks: toks.slice(0, MAX_SLOV), num }; // bitová maska slov v searchAdresy: nejvýš 8 slov
}
function numMatch(ob, j, num) {
  if (!num) return 1;
  const [x, y] = num.split('/'), cd = String(Math.abs(ob.cd[j])), co = ob.co[j] ? String(ob.co[j]).toLowerCase() : '';
  if (y !== undefined) return cd === x && co.startsWith(y) ? (co === y ? 3 : 2) : 0;
  if (cd === x || co === x) return 3;
  if (cd.startsWith(x) || co.startsWith(x)) return 1;
  return 0;
}
// slovo dotazu sedí na slovo názvu: začátek slova, nebo plné slovo místo zkratky v názvu („rudolfa“ ~ „Rud.“)
const wordHit = (t, w, ab) => w.startsWith(t) || (!!ab && ab.has(w) && t.startsWith(w));
const maskOf = (toks, ws, ab) => { let m = 0; for (let i = 0; i < toks.length; i++) if (ws.some(w => wordHit(toks[i], w, ab))) m |= 1 << i; return m; };

/**
 * Hledání ulice a čísla v jedné obci (jen v telefonu). Od 2 znaků, u obce bez ulic stačí číslo.
 * Prochází jen ulice, které sedí na první slovo, adresy v nich jsou už seřazené; výsledků nejvýš `limit` v každé třídě.
 */
export function searchAdresy(ob, q, { cast = null, limit = 8 } = {}) {
  if (!ob) return [];
  const { toks, num } = parseQuery(q);
  if (!toks.length && (!num || ob.streets && !cast)) return [];
  if (toks.length && toks.join('').length < 2 && !num) return [];
  const full = (1 << toks.length) - 1, castIx = cast == null ? -1 : ob.casti.indexOf(cast);
  const cm = ob.cw.map(ws => maskOf(toks, ws)), mm = ob.mw.map(ws => maskOf(toks, ws)), om = maskOf(toks, ob.w), qk = toks.join(' ');
  const buckets = Array.from({ length: 9 }, () => []);
  for (const L of ob.labels) {
    if (!toks.length && L.street) continue; // jen číslo: adresy bez ulice
    const lm = toks.length ? maskOf(toks, L.w, L.ab) : 0;
    if (toks.length && !(lm & 1)) continue; // první slovo patří ulici (nebo části obce bez ulic)
    const ls = !toks.length ? 1 : L.k === qk ? 0 : L.k.startsWith(qk) ? 1 : 2;
    if (!L.sorted) { const cd = ob.cd, co = ob.co; L.list.sort((x, y) => Math.abs(cd[x]) - Math.abs(cd[y]) || (parseInt(co[x]) || 0) - (parseInt(co[y]) || 0)); L.sorted = true; } // řadí se až při prvním hledání
    for (const j of L.list) {
      if (castIx >= 0 && ob.c[j] !== castIx) continue;
      if (toks.length && ((lm | cm[ob.c[j]] | (ob.m[j] >= 0 ? mm[ob.m[j]] : 0) | om) & full) !== full) continue;
      const nm = numMatch(ob, j, num); if (!nm) continue;
      const b = buckets[(3 - nm) * 3 + ls]; if (b.length < limit) b.push([L, j]);
    }
  }
  const out = []; for (const b of buckets) for (const x of b) { if (out.length >= limit) break; out.push(x); }
  return out.map(([L, j]) => { const a = adresa(ob, L, j); return { adm: a.adm, text: formatAdresa(ob.nazev, a), psc: pscFmt(a.psc) }; });
}
/** Rada pro obec bez ulic: číslo domu, které v obci opravdu je. */
export function prvniCislo(ob) { const L = ob && ob.labels.find(x => !x.street); return L && L.list.length ? Math.min(...L.list.map(j => Math.abs(ob.cd[j]))) : null; }

/** Uložená adresa („Polní 5, 272 01 Kladno“) → obec ze seznamu (jen když je jednoznačná), ať jde adresu znovu najít. */
export function obecFromText(items, text) {
  const segs = String(text || '').split(',').map(s => s.trim()).filter(Boolean); if (segs.length < 2) return null;
  const m = /^(\d{3}) ?(\d{2}) (.+)$/.exec(segs[segs.length - 1]); if (!m) return null;
  const psc = +(m[1] + m[2]), k = norm(m[3].replace(/^Praha \d+$/, 'Praha'));
  const c = items.filter(it => !it.cast && it.k === k);
  const byPsc = c.filter(it => it.psc === psc || items.some(p => p.cast && p.kod === it.kod && p.psc === psc));
  const pick = byPsc.length ? byPsc : c;
  return pick.length === 1 ? pick[0] : null;
}

// ---------- stahování a uložení v telefonu ----------
// Stahování registru celé ČR, díly v Cache API a hledání ve všech dílech jsou v shared/adresy-cr.js.
// makeRegistr (rozhraní pro úvodního průvodce na webu: seznam obcí a jedna obec) je tam taky.
export { makeRegistr } from './adresy-cr.js';

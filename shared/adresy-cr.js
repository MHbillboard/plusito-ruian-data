// Registr adres celé ČR v telefonu (formát 2, Michal 10. 12. 2026): jedno pole „Začni psát adresu“, hledá se v ulici, čísle domu,
// obci i části obce, v libovolném pořadí a bez diakritiky. Telefon si jednou stáhne adresy celé ČR (stejné soubory pro každého,
// bez cookies), uloží je do vlastní mezipaměti (Cache API) a hledá jen v sobě. Server se nedozví nic, ani okres.
//
// Soubory (vše gzip, otisk sha256 je z rozbalených dat, aby šlo ověřit i po jiné kompresi):
//   verze.json          malý ukazatel na aktuální verzi: názvy souborů, velikosti, otisky (stahuje se vždy znovu, pár KB)
//   slovnik.json.gz     seznam obcí s částmi, slovníky ulic, částí obcí, PSČ a obvodů
//   adresy-N.bin.gz     díl adres: skupiny (obec, část, ulice) a řádky v typovaných polích (viz pack níže)
//   adm-N.bin.gz        kódy adresních míst k řádkům dílu (jen pro úvodního průvodce; nové pole je nestahuje)
// Díl obsahuje celé obce (obce podle kódu). Řádky v dílu: č. p. (u č. ev. záporně) rozdílem, č. or. s písmenem, PSČ rozdílem.
//
// Nahoře je výroba (skript), dál rozbalení a hledání (běží ve Web Workeru, nic nemrzne), dole stahování po dílech
// s pokračováním (hotové díly zůstávají v mezipaměti, otisk se ověřuje) a rozhraní pro úvodního průvodce.
import { FORMAT, norm, words, pscFmt, parseQuery, prepareObce, searchObce, obecLabel, dokonciObec } from './adresy.js';

// ---------- pomůcky: varint, balení ----------
function writer() {
  let b = new Uint8Array(1 << 16), n = 0;
  const need = k => { if (n + k > b.length) { const c = new Uint8Array(Math.max(b.length * 2, n + k)); c.set(b.subarray(0, n)); b = c; } };
  return {
    v(x) { x >>>= 0; need(5); while (x >= 128) { b[n++] = (x & 127) | 128; x >>>= 7; } b[n++] = x; },
    z(x) { this.v(((x << 1) ^ (x >> 31)) >>> 0); },
    bytes() { return b.subarray(0, n); },
  };
}
const dec = new TextDecoder(), enc = new TextEncoder();
/** Balíček: 4 bajty délka hlavičky (LE), hlavička JSON (meta + s: [[název, délka]…]), pak sekce za sebou. */
export function pack(meta, sections) {
  const head = enc.encode(JSON.stringify({ ...meta, s: sections.map(([k, u]) => [k, u.length]) }));
  let len = 4 + head.length; for (const [, u] of sections) len += u.length;
  const out = new Uint8Array(len); new DataView(out.buffer).setUint32(0, head.length, true); out.set(head, 4);
  let p = 4 + head.length; for (const [, u] of sections) { out.set(u, p); p += u.length; }
  return out;
}
export function unpack(u8) {
  const hl = new DataView(u8.buffer, u8.byteOffset, u8.byteLength).getUint32(0, true), meta = JSON.parse(dec.decode(u8.subarray(4, 4 + hl)));
  const sec = Object.create(null); let p = 4 + hl; for (const [k, l] of meta.s) { sec[k] = u8.subarray(p, p + l); p += l; }
  return { meta, sec };
}
function reader(u8) { let p = 0; return { v() { let x = 0, s = 0, c; do { c = u8[p++]; x += (c & 127) * 2 ** s; s += 7; } while (c & 128); return x; }, z() { const u = this.v(); return (u >>> 1) ^ -(u & 1); } }; }

// ---------- výroba (scripts/ruian-build.mjs) ----------
const CO_MAX = 65535, ZNAKY = 27; // č. or. s písmenem: číslo × 27 + písmeno (0 = bez písmene, 1 = a …)
const cmpStr = (a, b) => (a < b ? -1 : a > b ? 1 : 0); // bez locale: výsledek musí být u všech stejný (otisky)

/**
 * Obce a jejich řádky → slovník a díly. `obce`: [{ kod, nazev, okres (index do okresy), rows:[{adm, obvod, castName, ulice, ev, cd, co, znak, psc}] }].
 * `odhad(bytes)` = velikost po zabalení (výroba dává gzip), podle ní se určí počet dílů (`maxKb` = největší díl adres po zabalení).
 * Vrátí { dict, dily: [{ search, adm, od, do, g, r }] } (bajty ještě nezabalené).
 */
export function encodeCR({ obce, okresy, verze, licence, maxKb = 700, odhad = b => b.length }) {
  obce = obce.slice().sort((a, b) => a.kod - b.kod);
  const casti = new Set(), ulice = new Set(), psc = new Set(), obvody = new Set(['']);
  for (const o of obce) for (const r of o.rows) { casti.add(r.castName); if (r.ulice) ulice.add(r.ulice); psc.add(r.psc); obvody.add(r.obvod || ''); }
  const D = { casti: [...casti].sort(cmpStr), ulice: [...ulice].sort(cmpStr), psc: [...psc].sort((a, b) => a - b), obvody: [...obvody].sort(cmpStr) };
  const ix = a => new Map(a.map((v, i) => [v, i])), CI = ix(D.casti), UI = ix(D.ulice), PI = ix(D.psc), MI = ix(D.obvody);
  const top = rows => { const m = new Map(); for (const r of rows) m.set(r.psc, (m.get(r.psc) || 0) + 1); return [...m].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0][0]; };
  const seznam = obce.map(o => {
    const cm = new Map(); for (const r of o.rows) { if (!cm.has(r.castName)) cm.set(r.castName, []); cm.get(r.castName).push(r); }
    return [o.kod, o.nazev, o.okres, top(o.rows), o.rows.length, [...cm].filter(([c]) => c !== o.nazev).sort((a, b) => cmpStr(a[0], b[0])).map(([c, rs]) => [c, top(rs)])];
  });
  // skupiny (obec, část, ulice) obce a jejich řádky (řádky v skupině: č. p. před č. ev., pak podle čísel)
  const skupiny = obce.map(o => {
    const gm = new Map();
    for (const r of o.rows) { const k = (r.ulice ? UI.get(r.ulice) + 1 : 0) * D.casti.length + CI.get(r.castName); let g = gm.get(k); if (!g) { g = { s: r.ulice ? UI.get(r.ulice) + 1 : 0, c: CI.get(r.castName), rows: [] }; gm.set(k, g); } g.rows.push(r); }
    const gs = [...gm.values()].sort((a, b) => a.s - b.s || a.c - b.c);
    for (const g of gs) g.rows.sort((a, b) => (a.ev ? 1 : 0) - (b.ev ? 1 : 0) || a.cd - b.cd || a.co - b.co || cmpStr(a.znak || '', b.znak || '') || a.adm - b.adm);
    return gs;
  });
  const dil = (from, to) => {
    const g = { obec: writer(), cast: writer(), ul: writer(), n: writer() }, r = { cd: writer(), co: writer(), psc: writer(), m: writer() }, adm = writer();
    let poG = 0, poR = 0, pObec = from, pPsc = 0, pAdm = 0, mFlag = 0;
    for (let i = from; i < to; i++) for (const s of skupiny[i]) {
      g.obec.v(i - pObec); pObec = i; g.cast.v(s.c); g.ul.v(s.s); g.n.v(s.rows.length); poG++;
      let pCd = 0;
      for (const w of s.rows) {
        const cd = w.ev ? -w.cd : w.cd; r.cd.z(cd - pCd); pCd = cd;
        const z = w.znak ? w.znak.charCodeAt(0) - 96 : 0, co = w.co * ZNAKY + z;
        if (!(z >= 0 && z < ZNAKY) || co > CO_MAX) throw new Error('číslo orientační mimo rozsah: ' + w.co + w.znak);
        r.co.v(co);
        const p = PI.get(w.psc); r.psc.z(p - pPsc); pPsc = p;
        const m = MI.get(w.obvod || ''); r.m.v(m); if (m) mFlag = 1;
        adm.z(w.adm - pAdm); pAdm = w.adm; poR++;
      }
    }
    const meta = { f: FORMAT, od: from, do: to, g: poG, r: poR, m: mFlag };
    const sec = [['gObec', g.obec.bytes()], ['gCast', g.cast.bytes()], ['gUl', g.ul.bytes()], ['gN', g.n.bytes()], ['cd', r.cd.bytes()], ['co', r.co.bytes()], ['psc', r.psc.bytes()]];
    if (mFlag) sec.push(['m', r.m.bytes()]);
    return { search: pack(meta, sec), adm: pack({ f: FORMAT, od: from, do: to, r: poR }, [['adm', adm.bytes()]]), od: from, do: to, g: poG, r: poR };
  };
  // počet dílů: celek jako jeden díl → odhad velikosti po zabalení → rozdělení po obcích podle počtu řádků
  const celek = dil(0, obce.length), n = Math.max(1, Math.min(64, Math.ceil(odhad(celek.search) / (maxKb * 1024))));
  let dily;
  if (n === 1) dily = [celek]; else {
    const total = obce.reduce((a, o) => a + o.rows.length, 0); dily = []; let from = 0, acc = 0;
    for (let i = 0; i < obce.length; i++) { acc += obce[i].rows.length; if (dily.length < n - 1 && acc >= total * (dily.length + 1) / n) { dily.push(dil(from, i + 1)); from = i + 1; } }
    if (from < obce.length) dily.push(dil(from, obce.length));
  }
  const dict = { f: FORMAT, verze, licence, okresy, o: seznam, casti: D.casti, ulice: D.ulice, psc: D.psc, obvody: D.obvody, dily: dily.map(d => ({ od: d.od, do: d.do, g: d.g, r: d.r })) };
  return { dict, dily, pocty: { obce: obce.length, adresy: obce.reduce((a, o) => a + o.rows.length, 0), skupiny: dily.reduce((a, d) => a + d.g, 0), casti: D.casti.length, ulice: D.ulice.length } };
}

// ---------- rozbalení dílu ----------
/** Díl adres → typovaná pole (žádné objekty pro řádky). Skupina g má řádky gStart[g] … gStart[g + 1]. */
export function decodeDil(raw) {
  const { meta, sec } = unpack(raw), g = meta.g, r = meta.r;
  const gObec = new Uint16Array(g), gCast = new Uint16Array(g), gUl = new Uint32Array(g), gStart = new Uint32Array(g + 1);
  { const a = reader(sec.gObec), b = reader(sec.gCast), c = reader(sec.gUl), d = reader(sec.gN); let o = meta.od, p = 0;
    for (let i = 0; i < g; i++) { o += a.v(); gObec[i] = o; gCast[i] = b.v(); gUl[i] = c.v(); gStart[i] = p; p += d.v(); } gStart[g] = p; if (p !== r) throw new Error('poškozený díl: počet řádků'); }
  const rCd = new Int32Array(r), rCo = new Uint16Array(r), rPsc = new Uint16Array(r), rM = meta.m ? new Uint8Array(r) : null;
  { const a = reader(sec.cd), b = reader(sec.co), c = reader(sec.psc), d = meta.m ? reader(sec.m) : null; let pPsc = 0;
    for (let i = 0; i < g; i++) { let pCd = 0; for (let j = gStart[i]; j < gStart[i + 1]; j++) { pCd += a.z(); rCd[j] = pCd; rCo[j] = b.v(); pPsc += c.z(); rPsc[j] = pPsc; if (d) rM[j] = d.v(); } } }
  return { od: meta.od, do: meta.do, g, r, gObec, gCast, gUl, gStart, rCd, rCo, rPsc, rM };
}
export function decodeAdm(raw) {
  const { meta, sec } = unpack(raw), a = reader(sec.adm), out = new Float64Array(meta.r); let p = 0;
  for (let i = 0; i < meta.r; i++) { p += a.z(); out[i] = p; }
  return out;
}
const coText = v => (v ? String(Math.floor(v / ZNAKY)) + (v % ZNAKY ? String.fromCharCode(96 + v % ZNAKY) : '') : '');

// ---------- rejstřík pro hledání ----------
/** Nad slovníkem (dict) postaví rejstřík slov. Díly se přidávají postupně (`pridej`), hledat jde už v tom, co je načtené. */
export function makeIndex(dict) {
  const nameWords = list => list.map(n => words(n)), U = nameWords(dict.ulice), C = nameWords(dict.casti), O = dict.o.map(r => words(r[1]));
  const set = new Set(); for (const L of [U, C, O]) for (const ws of L) for (const w of ws) set.add(w);
  const vocab = [...set].sort(cmpStr), vid = new Map(vocab.map((w, i) => [w, i]));
  const flat = L => { const off = new Uint32Array(L.length + 1); let n = 0; for (let i = 0; i < L.length; i++) { off[i] = n; n += L[i].length; } off[L.length] = n; const ids = new Int32Array(n); let k = 0; for (const ws of L) for (const w of ws) ids[k++] = vid.get(w); return { off, ids }; };
  const FU = flat(U), FC = flat(C), FO = flat(O);
  const abr = new Uint8Array(vocab.length); let abrIds = [];
  const abbrOf = list => { for (const n of list) if (n.indexOf('.') >= 0) for (const m of n.matchAll(/[\p{L}]{2,}(?=\.)/gu)) { const id = vid.get(norm(m[0])); if (id !== undefined && !abr[id]) { abr[id] = 1; abrIds.push(id); } } };
  abbrOf(dict.ulice); abbrOf(dict.casti);
  const uK = dict.ulice.map(norm), cK = dict.casti.map(norm), oK = dict.o.map(r => norm(r[1])), oN = Uint32Array.from(dict.o, r => r[4]);
  const items = prepareObce({ okresy: dict.okresy, o: dict.o });
  const idx = { dict, chunks: [], items, vocab, uplne: false, bytes: 0 };
  idx.pridej = chunk => { idx.chunks.push(chunk); idx.uplne = idx.chunks.length === (dict.dily || []).length; idx.bytes += chunk.gObec.byteLength + chunk.gCast.byteLength + chunk.gUl.byteLength + chunk.gStart.byteLength + chunk.rCd.byteLength + chunk.rCo.byteLength + chunk.rPsc.byteLength + (chunk.rM ? chunk.rM.byteLength : 0); };
  idx.hledej = (q, o = {}) => hledej(idx, q, o);
  // vnitřní věci pro hledání
  idx._ = { U, C, O, FU, FC, FO, abr, abrIds, uK, cK, oK, oN };
  return idx;
}
const lower = (vocab, t) => { let lo = 0, hi = vocab.length; while (lo < hi) { const m = (lo + hi) >> 1; if (vocab[m] < t) lo = m + 1; else hi = m; } return lo; };

/** Číslo domu v dotazu → rychlé porovnání s řádkem (č. p. a č. or. s písmenem). Stejná pravidla jako numMatch v adresy.js. */
export function cisloDotaz(num) {
  if (!num) return null;
  const [x, y] = num.split('/'), m = /^(\d+)([a-z]?)$/.exec(x), ok = !!m && String(+m[1]) === m[1]; // bez nul na začátku
  return { x, y, xi: ok && !m[2] ? +m[1] : -1, xd: ok ? +m[1] : -1, xl: ok && m[2] ? m[2].charCodeAt(0) - 96 : 0 };
}
/** Desítkový zápis `v` začíná číslicemi `d` a má další (3 → 30, 358). */
const zacina = (v, d) => { for (let p = 10; p <= 100000; p *= 10) { const lo = d * p; if (v >= lo && v < lo + p) return true; if (lo > v) return false; } return false; };
/** 0 = nesedí, 1 = začátek čísla, 2 = č. p. a začátek č. or., 3 = přesně. */
export function shodaCisla(q, cd, co) {
  const a = cd < 0 ? -cd : cd;
  if (q.y !== undefined) {
    if (!(q.xi >= 0 && a === q.xi)) return 0;
    const cs = coText(co); return cs.startsWith(q.y) ? (cs === q.y ? 3 : 2) : 0;
  }
  if (q.xi >= 0 && a === q.xi) return 3;
  const c = co ? Math.floor(co / ZNAKY) : 0, z = co % ZNAKY;
  if (co) { if (q.xi >= 0 && c === q.xi && z === 0) return 3; if (q.xl && q.xd >= 0 && c === q.xd && z === q.xl) return 3; }
  if (q.xi > 0 && (zacina(a, q.xi) || (c && (zacina(c, q.xi) || (c === q.xi && z))))) return 1;
  return 0;
}

/**
 * Hledání v celé ČR. Vrátí [{ k: 'a' | 'o', main, sub, ul, ob, psc, kod, okres, text, cast }] (nejvýš `limit`):
 * celé adresy (ulice, číslo domu, obec, část obce v libovolném pořadí) a obce (i části obcí). Bez diakritiky, od 2 znaků.
 */
export function hledej(idx, q, { limit = 12 } = {}) {
  const { toks, num } = parseQuery(q);
  if (!toks.length || (toks.join('').length < 2 && !num)) return [];
  const { dict, vocab } = idx, X = idx._, nt = toks.length, full = (1 << nt) - 1, cq = cisloDotaz(num);
  const lo = [], hi = [], abTok = []; // zkratka v názvu ulice platí od 3 písmen („Rud.“ ~ rudolfa), ne „Pr.“ ~ praha
  for (const t of toks) { const a = lower(vocab, t); lo.push(a); hi.push(lower(vocab, t + '￿')); const s = new Set(); for (const id of X.abrIds) if (vocab[id].length >= 3 && t.length > vocab[id].length && t.startsWith(vocab[id])) s.add(id); abTok.push(s); }
  const masks = (F, n) => { const m = new Uint8Array(n); for (let i = 0; i < n; i++) { let b = 0; for (let k = F.off[i]; k < F.off[i + 1]; k++) { const w = F.ids[k]; for (let j = 0; j < nt; j++) if ((w >= lo[j] && w < hi[j]) || (abTok[j].size && abTok[j].has(w))) b |= 1 << j; } m[i] = b; } return m; };
  const sm = masks(X.FU, dict.ulice.length), cm = masks(X.FC, dict.casti.length), om = masks(X.FO, dict.o.length);
  const J = new Array(256); const spoj = m => J[m] || (J[m] = toks.filter((_, j) => m & (1 << j)).join(' '));
  const best = []; // [skóre, díl, skupina, řádek]
  const vloz = (s, c, g, row) => {
    if (best.length >= limit * 2 && s <= best[best.length - 1][0]) return;
    let i = best.length; while (i > 0 && best[i - 1][0] < s) i--; best.splice(i, 0, [s, c, g, row]); if (best.length > limit * 2) best.pop();
  };
  for (let ci = 0; ci < idx.chunks.length; ci++) {
    const c = idx.chunks[ci];
    for (let g = 0; g < c.g; g++) {
      const u = c.gUl[g], ob = c.gObec[g], ca = c.gCast[g];
      const lm = u ? sm[u - 1] : cm[ca], all = lm | cm[ca] | om[ob] | (u ? sm[u - 1] : 0);
      if ((all & full) !== full) continue;
      if (!lm && !cq) continue; // bez čísla musí aspoň jedno slovo sedět na ulici (nebo část obce bez ulic), jinak je to jen obec
      const lk = u ? X.uK[u - 1] : X.cK[ca], J1 = lm ? spoj(lm) : '', cls = !lm ? 0 : lk === J1 ? 2 : lk.startsWith(J1) ? 1 : 0, obHit = (om[ob] & full) ? 1 : 0;
      const a = c.gStart[g], b = c.gStart[g + 1];
      let nm = 1, first = a, count = 1;
      if (cq) {
        nm = 0; for (let r = a; r < b; r++) { const s = shodaCisla(cq, c.rCd[r], c.rCo[r]); if (s > nm) { nm = s; first = r; count = 1; } else if (s === nm && s > 0) count++; }
        if (!nm) continue;
      }
      const sk = (((((nm * 3 + cls) * 2 + (lm ? 1 : 0)) * 2 + obHit) * 2 + (c.rCd[first] > 0 ? 1 : 0)) * 1e7) + Math.min(X.oN[ob], 9999999);
      if (!cq || count === 1) vloz(sk, ci, g, first);
      else { let k = 0; for (let r = a; r < b && k < 3; r++) if (shodaCisla(cq, c.rCd[r], c.rCo[r]) === nm) { vloz(sk, ci, g, r); k++; } }
    }
  }
  const adr = best.slice(0, limit).map(([, ci, g, r]) => adresaZ(idx, idx.chunks[ci], g, r));
  const qk = norm(q), ob = searchObce(idx.items, q, 8).map(it => { const L = obecLabel(it); return { k: 'o', main: L.main, sub: L.sub + ' · ' + pscFmt(it.psc), ul: '', ob: it.obec, psc: pscFmt(it.psc), kod: it.kod, okres: it.okres, cast: it.cast || '', text: it.cast ? it.cast + ', ' + it.obec : it.obec, presna: !it.cast && it.k === qk }; });
  const out = [];
  if (!cq) { const presne = ob.filter(x => x.presna).slice(0, 2); out.push(...presne, ...adr, ...ob.filter(x => !presne.includes(x)).slice(0, 2)); }
  else out.push(...adr); if (cq && !adr.length) out.push(...ob.slice(0, 3));
  return out.slice(0, limit);
}
function adresaZ(idx, c, g, r) {
  const { dict } = idx, ob = dict.o[c.gObec[g]], u = c.gUl[g], cast = dict.casti[c.gCast[g]], cd = c.rCd[r], co = coText(c.rCo[r]);
  const mi = c.rM ? c.rM[r] : 0, obvod = mi ? dict.obvody[mi] : '', obecTxt = obvod || ob[1], p = pscFmt(dict.psc[c.rPsc[r]]);
  const ul = (u ? dict.ulice[u - 1] : cast) + ' ' + (cd < 0 ? 'č. ev. ' + -cd : cd) + (co ? '/' + co : '');
  const sub = [(u && cast !== ob[1] ? cast : ''), p + ' ' + obecTxt].filter(Boolean).join(', ');
  return { k: 'a', main: ul, sub, ul, ob: obecTxt, psc: p, kod: ob[0], okres: dict.okresy[ob[2]][0], cast: u ? cast : '', text: ul + ', ' + sub, dil: c.od, skupina: g, radek: r };
}

// ---------- stahování po dílech ----------
/** Strop rozbalené velikosti jednoho souboru (ochrana před „bombou“ ze zmanipulovaného souboru): 64 MB, nebo deklarovaná velikost, když je menší. */
export const MAX_ROZBALENO = 64 * 1048576;
async function gunzip(bytes, strop = MAX_ROZBALENO) {
  if (typeof DecompressionStream === 'undefined') throw new Error('prohlížeč neumí rozbalit data');
  const rd = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip')).getReader(), casti = []; let n = 0;
  for (;;) { const { done, value } = await rd.read(); if (done) break; n += value.length; if (n > strop) { await rd.cancel().catch(() => {}); throw new Error('rozbalené je víc, než se čeká'); } casti.push(value); }
  const out = new Uint8Array(n); let p = 0; for (const c of casti) { out.set(c, p); p += c.length; }
  return out;
}
export { gunzip as rozbal };
async function sha256(u8) { const d = await globalThis.crypto.subtle.digest('SHA-256', u8); return [...new Uint8Array(d)].map(x => x.toString(16).padStart(2, '0')).join(''); }

/** Tvar verze.json: název souboru, otisk a velikost každého souboru se kontrolují, než se podle nich něco stáhne nebo uloží. */
export function kontrolaVerze(v) {
  if (!v || v.f !== FORMAT || !/^\d{8}$/.test(v.verze) || !Array.isArray(v.dily) || !v.slovnik) throw new Error('verze');
  for (const s of vsechnySoubory(v)) if (!s || typeof s.soubor !== 'string' || !/^[a-z0-9.-]+\.gz$/.test(s.soubor) || !/^[0-9a-f]{64}$/.test(String(s.sha256)) || !Number.isFinite(s.bajty) || s.bajty < 0) throw new Error('verze: neplatný soubor');
  return v;
}
/**
 * Stahování registru v telefonu. `fetch` a `caches` z prohlížeče (v testech náhrada). Díly se ukládají po jednom do Cache API
 * „plusito-adresy“ pod klíčem podle otisku (ne do mezipaměti prohlížeče: `no-store`, bez cookies), takže přerušené stahování
 * pokračuje od dílu, na kterém skončilo, a nová verze stáhne jen díly, které se změnily. Každý díl se po stažení rozbalí a ověří
 * podle otisku sha256 z verze.json; špatný díl se zahodí a jednou se zkusí znovu. Na státní registr se nepřepíná.
 * `alive()` = false (třeba po odhlášení): nic se už do mezipaměti nezapíše.
 */
export function makeStahovani({ fetch: f, caches: cs, base = '/ruian/', cacheName = 'plusito-adresy', alive = () => true } = {}) {
  let verzeP = null;
  const open = () => (cs && alive() ? cs.open(cacheName).catch(() => null) : Promise.resolve(null));
  async function cteni(url, { fresh }) {
    const c = await open(); let last;
    if (c && !fresh) { const hit = await c.match(url).catch(() => null); if (hit) return hit; }
    for (let i = 0; i < 2; i++) {
      try { const r = await f(url, { credentials: 'omit', cache: 'no-store' }); if (!r.ok) throw new Error('http ' + r.status); return r; } catch (e) { last = e; }
    }
    return { err: last };
  }
  /** verze.json: vždy ze sítě; bez internetu poslední uložená. */
  function verze() {
    if (!verzeP) verzeP = (async () => {
      const url = base + 'verze.json', r = await cteni(url, { fresh: true });
      if (r.err) { const c = await open(), hit = c && await c.match(url).catch(() => null); if (hit) return kontrolaVerze(await hit.json()); throw r.err; }
      const txt = await r.clone().text(), v = kontrolaVerze(JSON.parse(txt));
      const c = await open(); if (c && alive()) await c.put(url, new Response(txt, { headers: { 'content-type': 'application/json' } })).catch(() => {});
      return v;
    })().catch(e => { verzeP = null; throw e; });
    return verzeP;
  }
  const klic = s => base + 'd/' + s.sha256;
  const strop = s => Math.min(MAX_ROZBALENO, Number.isFinite(s.rozbaleno) ? s.rozbaleno : MAX_ROZBALENO);
  /** Jeden soubor: z mezipaměti, jinak ze sítě (průběh po bajtech). Vrátí rozbalené bajty ověřené podle otisku. */
  async function soubor(v, s, naBajty = () => {}) {
    const c = await open(), key = klic(s);
    if (c) { const hit = await c.match(key).catch(() => null); if (hit) { try { const raw = await gunzip(new Uint8Array(await hit.arrayBuffer()), strop(s)); if (await sha256(raw) === s.sha256) { naBajty(s.bajty, true); return raw; } } catch { /* poškozené: stáhne se znovu */ } await c.delete(key).catch(() => {}); } }
    let last, hotovo = 0;
    for (let i = 0; i < 2; i++) {
      try {
        naBajty(-hotovo, false); hotovo = 0;
        const r = await f(base + v.verze + '/' + s.soubor, { credentials: 'omit', cache: 'no-store' });
        if (!r.ok) throw new Error('http ' + r.status);
        const casti = []; let n = 0;
        if (r.body && r.body.getReader) { const rd = r.body.getReader(); for (;;) { const { done, value } = await rd.read(); if (done) break; casti.push(value); n += value.length; hotovo = n; naBajty(value.length, false); } } else { const b = new Uint8Array(await r.arrayBuffer()); casti.push(b); n = b.length; hotovo = n; naBajty(n, false); }
        const gz = new Uint8Array(n); let p = 0; for (const k of casti) { gz.set(k, p); p += k.length; }
        const raw = await gunzip(gz, strop(s));
        if (await sha256(raw) !== s.sha256) throw new Error('otisk dílu nesedí');
        const c2 = await open(); if (c2 && alive()) await c2.put(key, new Response(gz, { headers: { 'content-type': 'application/gzip' } })).catch(() => {});
        return raw;
      } catch (e) { last = e; }
    }
    naBajty(-hotovo, false); throw last;
  }
  /** Starší díly a verze z mezipaměti pryč (jen soubory registru). */
  async function uklid(v) {
    const c = await open(); if (!c) return;
    const dr = new Set(); for (const s of vsechnySoubory(v)) dr.add(base + 'd/' + s.sha256);
    try { for (const req of await c.keys()) { const u = new URL(req.url, 'http://x').pathname; if (u === base + 'verze.json' || dr.has(u)) continue; if (u.startsWith(base)) await c.delete(req); } } catch { /* nic */ }
  }
  return { verze, soubor, uklid };
}
/** Soubory, které telefon potřebuje pro hledání: slovník a díly adres (bez kódů adresních míst). */
export function seznamSouboru(v) { return [v.slovnik, ...v.dily.map(d => d.s)]; }
const vsechnySoubory = v => [v.slovnik, ...v.dily.flatMap(d => [d.s, d.a].filter(Boolean))];

/**
 * Motor hledání: stáhne (nebo vezme z mezipaměti) slovník a díly po jednom, každý rozbalí a přidá do rejstříku.
 * `start(naPrubeh)` skončí, až je vše; `hledej` jde použít už během stahování (výsledek má `uplne: false`).
 * Stav: { faze: 'novy'|'bezi'|'hotovo'|'chyba', hotovo, celkem } (bajty zabalených souborů).
 */
export function makeEngine(o = {}) {
  const S = makeStahovani(o); let idx = null, run = null, zruseno = false;
  const stav = { faze: 'novy', hotovo: 0, celkem: 0, dilu: 0, dilyHotovo: 0, sit: 0, verze: '', zdrojText: '' };
  async function beh(naPrubeh = () => {}) {
    stav.faze = 'bezi';
    try {
      const v = await S.verze(); stav.verze = v.verze; stav.zdrojText = v.zdrojText || '';
      const sez = seznamSouboru(v); stav.celkem = sez.reduce((a, s) => a + s.bajty, 0); stav.dilu = v.dily.length; naPrubeh({ ...stav });
      const bajty = (n, z) => { stav.hotovo = Math.max(0, stav.hotovo + n); if (z === false) stav.sit = Math.max(0, stav.sit + n); naPrubeh({ ...stav }); };
      const dict = JSON.parse(dec.decode(await S.soubor(v, v.slovnik, bajty)));
      if (zruseno) return;
      idx = makeIndex(dict);
      for (const d of v.dily) { const raw = await S.soubor(v, d.s, bajty); if (zruseno) return; idx.pridej(decodeDil(raw)); stav.dilyHotovo++; naPrubeh({ ...stav }); }
      await S.uklid(v); stav.faze = 'hotovo'; stav.hotovo = stav.celkem; naPrubeh({ ...stav });
    } catch (e) { stav.faze = 'chyba'; stav.chyba = String(e && e.message || e); naPrubeh({ ...stav }); throw e; }
  }
  return {
    start(naPrubeh) { if (!run || stav.faze === 'chyba') { stav.hotovo = 0; stav.dilyHotovo = 0; stav.sit = 0; run = beh(naPrubeh); run.catch(() => {}); } return run; },
    hledej(q, opt) { return { rows: idx ? idx.hledej(q, opt) : [], uplne: !!idx && idx.uplne, pripraveno: !!idx }; },
    obce() { return idx ? idx.items : null; },
    stav: () => ({ ...stav }),
    zrus() { zruseno = true; },
    _idx: () => idx,
  };
}

// ---------- rozhraní pro úvodního průvodce na webu (jedna obec) ----------
/**
 * Seznam obcí a jedna obec (rozbalená pro hledání v ní, `searchAdresy` z adresy.js). Stáhne vždy jen slovník a díl té obce
 * (s kódy adresních míst); server tak z požadavku pozná číslo dílu (hrubou čtvrtinu země), ne okres ani obec. Úvodní průvodce tak zůstává při stejném rozhraní (`obce()`, `obec(okres, kod)`, `zdroj()`).
 */
export function makeRegistr(o = {}) {
  const S = makeStahovani(o); let dictP = null, obceP = null; const obceDec = new Map();
  const dict = () => { if (!dictP) dictP = S.verze().then(async v => ({ v, d: JSON.parse(dec.decode(await S.soubor(v, v.slovnik))) })).then(x => { S.uklid(x.v); return x; }).catch(e => { dictP = null; throw e; }); return dictP; };
  return {
    manifest: () => S.verze(),
    async obce() { if (!obceP) obceP = dict().then(x => prepareObce({ okresy: x.d.okresy, o: x.d.o })).catch(e => { obceP = null; throw e; }); return obceP; },
    async obec(okresKod, kod) {
      const key = String(kod);
      if (!obceDec.has(key)) obceDec.set(key, dict().then(async ({ v, d }) => {
        const oi = d.o.findIndex(r => r[0] === kod); if (oi < 0) return null;
        const di = d.dily.findIndex(x => oi >= x.od && oi < x.do), dv = v.dily[di];
        const ch = decodeDil(await S.soubor(v, dv.s)), adm = decodeAdm(await S.soubor(v, dv.a));
        return obecZDilu(d, ch, adm, oi);
      }).catch(e => { obceDec.delete(key); throw e; }));
      return obceDec.get(key);
    },
    async zdroj() { const v = await S.verze(); return v.zdrojText; },
  };
}
/** Řádky jedné obce z dílu → objekt pro `searchAdresy` (sloupce a štítky ulic; stejný tvar jako dřív). */
export function obecZDilu(dict, c, adm, oi) {
  let g0 = -1, g1 = -1; for (let g = 0; g < c.g; g++) if (c.gObec[g] === oi) { if (g0 < 0) g0 = g; g1 = g + 1; }
  if (g0 < 0) return null;
  const a0 = c.gStart[g0], n = c.gStart[g1] - a0, r = dict.o[oi];
  const ob = { kod: r[0], nazev: r[1], n, adm: new Float64Array(n), cd: new Int32Array(n), co: new Array(n), psc: new Int32Array(n), c: new Int32Array(n), m: new Int32Array(n), casti: [], obvody: [], labels: [] };
  const C = new Map(), M = new Map(), U = new Map(), id = (map, arr, v) => { let i = map.get(v); if (i === undefined) { i = arr.length; map.set(v, i); arr.push(v); } return i; };
  const label = (key, name, street) => { let L = U.get(key); if (!L) { L = { name, street, list: [] }; U.set(key, L); ob.labels.push(L); } return L; };
  let j = 0;
  for (let g = g0; g < g1; g++) {
    const u = c.gUl[g], cn = dict.casti[c.gCast[g]], ci = id(C, ob.casti, cn), L = u ? label(dict.ulice[u - 1], dict.ulice[u - 1], true) : label('\u0000' + cn, cn, false);
    for (let k = c.gStart[g]; k < c.gStart[g + 1]; k++, j++) {
      ob.adm[j] = adm[k]; ob.cd[j] = c.rCd[k]; ob.co[j] = c.rCo[k] ? coText(c.rCo[k]) : 0; ob.psc[j] = dict.psc[c.rPsc[k]]; ob.c[j] = ci;
      const mi = c.rM ? c.rM[k] : 0; ob.m[j] = mi ? id(M, ob.obvody, dict.obvody[mi]) : -1; L.list.push(j);
    }
  }
  return dokonciObec(ob);
}

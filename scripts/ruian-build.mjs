// Vlastní kopie registru adres (RÚIAN, ČÚZK) pro hledání adres jen v telefonu (Michal 8. 11. 2026, varianta B; od 10. 12. 2026 celá ČR v jednom celku).
//
//   node scripts/ruian-build.mjs --download [--date 20261031]          stáhne CSV adres a číselník obcí z vdp.cuzk.gov.cz
//   node scripts/ruian-build.mjs --adr adr.zip --st ST_UZSZ.xml.zip    z už stažených souborů (zip, nebo rozbalená složka / xml)
//   --out public/ruian   kam (výchozí app/public/ruian), vznikne <out>/<YYYYMMDD>/… a <out>/verze.json
//   --check              porovná počty obcí a adres s předchozí verzí (app/ruian-manifest.json, nebo --prev soubor);
//                        odchylka nad 1 % = chyba, nová verze se nepoužije (verze.json se nepřepíše, kód 2)
//   --verify             místo kontroly: vyrobená data musí mít přesně stejné otisky (sha256 rozbalených dat) jako app/ruian-manifest.json
//                        (pro výrobu při nasazení ze stejného exportu ČÚZK; jinak kód 3)
//   --deploy             pro nasazení: verze z app/ruian-manifest.json, stáhne jen z vdp.cuzk.gov.cz a ověří otisky (= --download --verify);
//                        když už data jsou a sedí, nic nestahuje; při chybě skončí chybou (wrangler pak nenasadí)
//   --save-manifest      po úspěšné kontrole zapíše nový manifest do app/ruian-manifest.json (měsíční PR)
//   --max-kb 700         největší díl adres po zabalení (gzip); podle toho se určí počet dílů (telefon stáhne všechny, po jednom)
//
// Výstup: slovnik.json.gz (obce, části, ulice, PSČ), adresy-N.bin.gz (díly adres v typovaných polích), adm-N.bin.gz (kódy adresních míst
// jen pro úvodního průvodce) a verze.json. Formát je popsán v shared/adresy-cr.js. Žádné dělení po okresech: z toho, co si telefon stáhne,
// nejde poznat nic (ani okres).
// Bez závislostí: zip čte vlastní malá čtečka (node:zlib), CSV je v kódování windows-1250.
import { readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync, statSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { gzipSync, gunzipSync, inflateRawSync, brotliCompressSync, constants as zc } from 'node:zlib';
import { createHash } from 'node:crypto';
import { zapisVerzi } from './verze-zapis.mjs';
import { checkCounts, FORMAT } from '../shared/adresy.js';
import { encodeCR } from '../shared/adresy-cr.js';

export const SOURCE = { nazev: 'Registr územní identifikace, adres a nemovitostí (RÚIAN)', spravce: 'Český úřad zeměměřický a katastrální (ČÚZK)', web: 'https://vdp.cuzk.gov.cz/', licence: 'CC BY 4.0' };
export const urls = d => ({ adr: `https://vdp.cuzk.gov.cz/vymenny_format/csv/${d}_OB_ADR_csv.zip`, st: `https://vdp.cuzk.gov.cz/vymenny_format/soucasna/${d}_ST_UZSZ.xml.zip` });
const PRAHA = 'CZ0100';
/** Kód okresu NUTS (LAU 1): CZ0100 až CZ0806, Praha-západ a další mají na konci písmeno (CZ020A). */
export const OKRES_RE = /^CZ0\d{2}[0-9A-Z]$/;

/** Poslední den předchozího měsíce (ČÚZK vydává export k poslednímu dni měsíce). */
export function lastExportDate(now = new Date()) { const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 0)); return d.toISOString().slice(0, 10).replace(/-/g, ''); }

/** Malá čtečka zipu (bez zip64, stačí na exporty ČÚZK): [{name, data()}]. */
export function readZip(buf) {
  let e = buf.length - 22; while (e >= 0 && buf.readUInt32LE(e) !== 0x06054b50) e--;
  if (e < 0) throw new Error('není zip');
  const n = buf.readUInt16LE(e + 10); if (buf.readUInt32LE(e + 12) === 0xffffffff || n === 0xffff) throw new Error('zip64 neumíme'); let p = buf.readUInt32LE(e + 16); const out = [];
  for (let i = 0; i < n; i++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('poškozený zip');
    const method = buf.readUInt16LE(p + 10), csize = buf.readUInt32LE(p + 20), usize = buf.readUInt32LE(p + 24), nl = buf.readUInt16LE(p + 28), xl = buf.readUInt16LE(p + 30), cl = buf.readUInt16LE(p + 32), off = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nl); p += 46 + nl + xl + cl;
    out.push({ name, data() { const s = off + 30 + buf.readUInt16LE(off + 26) + buf.readUInt16LE(off + 28), raw = buf.subarray(s, s + csize);
      if (method === 0) { if (raw.length !== usize) throw new Error('poškozený zip: ' + name); return raw; }
      if (method !== 8) throw new Error('nepodporovaná komprese v zipu: ' + name);
      const out = inflateRawSync(raw, { maxOutputLength: usize }); // víc, než slibuje centrální adresář, se nerozbalí
      if (out.length !== usize) throw new Error('poškozený zip: ' + name); return out; } });
  }
  return out;
}
const dec1250 = new TextDecoder('windows-1250');
const xmlText = s => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');

/** Číselník státu (ST_UZSZ): okresy (kód, název, NUTS LAU) a obce → okres. Praha okres nemá, dostane CZ0100. */
export function parseStat(xml) {
  const okresy = new Map(), obce = new Map();
  for (const m of xml.matchAll(/<vf:Okres gml:id="OK\.(\d+)">([\s\S]*?)<\/vf:Okres>/g)) {
    const nazev = /<oki:Nazev>([^<]*)</.exec(m[2]), lau = /<oki:NutsLau>([^<]*)</.exec(m[2]);
    if (!lau || !OKRES_RE.test(lau[1])) throw new Error('okres ' + m[1] + ': nečekaný kód NUTS ' + (lau && lau[1])); // jde do názvu souboru
    okresy.set(m[1], { lau: lau[1], nazev: xmlText(nazev ? nazev[1] : '') });
  }
  for (const m of xml.matchAll(/<vf:Obec gml:id="OB\.(\d+)">([\s\S]*?)<\/vf:Obec>/g)) {
    const nazev = /<obi:Nazev>([^<]*)</.exec(m[2]), ok = /<obi:Okres><oki:Kod>(\d+)</.exec(m[2]);
    if (ok && !okresy.has(ok[1])) throw new Error('obec ' + m[1] + ': neznámý okres ' + ok[1]);
    obce.set(+m[1], { nazev: xmlText(nazev ? nazev[1] : ''), okres: ok ? okresy.get(ok[1]).lau : PRAHA });
  }
  return { okresy: [...okresy.values()].concat([{ lau: PRAHA, nazev: 'Hlavní město Praha' }]), obce };
}

/** Jeden soubor CSV obce → řádky adres. */
export function parseObecCsv(text) {
  const lines = text.split(/\r?\n/); const head = lines.shift().split(';');
  if (head[0] !== 'Kód ADM' || head[15] !== 'PSČ') throw new Error('nečekané sloupce CSV: ' + head.slice(0, 3).join(';'));
  const rows = [];
  for (const l of lines) {
    if (!l) continue; const c = l.split(';');
    if (!/^\d{1,9}$/.test(c[0]) || !/^\d{6}$/.test(c[1]) || !/^\d{5}$/.test(c[15]) || !/^\d{1,5}$/.test(c[12])) throw new Error('nečekaný řádek CSV: ' + l.slice(0, 60));
    rows.push({ adm: +c[0], obec: +c[1], obecName: c[2], obvod: c[6] || '', castName: c[8], ulice: c[10] || '', ev: c[11] === 'č.ev.', cd: +c[12], co: c[13] ? +c[13] : 0, znak: c[14] || '', psc: +c[15] });
  }
  return rows;
}
function sha(buf) { return createHash('sha256').update(buf).digest('hex'); }
function gz(buf) { return gzipSync(buf, { level: 9 }); }

/** Hlavní výroba. `csv`: iterátor [jméno, text]; `stat`: výsledek parseStat. Vrátí manifest a soubory {cesta: Buffer (gzip)}. */
export function build({ csv, stat, verze, maxKb = 700 }) {
  const byObec = new Map();
  for (const [, text] of csv) {
    const rows = parseObecCsv(text); if (!rows.length) continue;
    const kod = rows[0].obec, info = stat.obce.get(kod);
    if (!info) throw new Error('obec ' + kod + ' chybí v číselníku');
    byObec.set(kod, { kod, nazev: rows[0].obecName, lau: info.okres, rows });
  }
  const lauSet = new Set([...byObec.values()].map(o => o.lau));
  const okresy = stat.okresy.filter(o => lauSet.has(o.lau)).sort((a, b) => a.lau.localeCompare(b.lau));
  const oi = new Map(okresy.map((o, i) => [o.lau, i]));
  const obce = [...byObec.values()].map(o => ({ kod: o.kod, nazev: o.nazev, okres: oi.get(o.lau), rows: o.rows }));
  return sestav({ obce, okresy: okresy.map(o => [o.lau, o.nazev]), verze, maxKb });
}
/** Obce a řádky → soubory a manifest (společné pro výrobu z CSV a pro testy výkonu na vyrobených datech). */
export function sestav({ obce, okresy, verze, maxKb = 700 }) {
  const { dict, dily, pocty } = encodeCR({ obce, okresy, verze, licence: licenceText(verze), maxKb, odhad: b => gz(b).length });
  const raw = { 'slovnik.json': Buffer.from(JSON.stringify(dict)) };
  dily.forEach((d, i) => { raw['adresy-' + (i + 1) + '.bin'] = Buffer.from(d.search); raw['adm-' + (i + 1) + '.bin'] = Buffer.from(d.adm); });
  const files = {}, soubory = {};
  for (const [p, b] of Object.entries(raw)) { const z = gz(b); files[p + '.gz'] = z; soubory[p + '.gz'] = { bajty: z.length, rozbaleno: b.length, sha256: sha(b) }; }
  const man = { f: FORMAT, verze, datumDat: verze.slice(0, 4) + '-' + verze.slice(4, 6) + '-' + verze.slice(6), zdroj: SOURCE, zdrojText: zdrojText(verze), licence: licenceText(verze), pocty: { okresy: okresy.length, obce: pocty.obce, adresy: pocty.adresy, skupiny: pocty.skupiny, ulice: pocty.ulice, casti: pocty.casti }, soubory };
  man.slovnik = { soubor: 'slovnik.json.gz', ...pick(soubory['slovnik.json.gz']) };
  man.dily = dily.map((d, i) => ({ od: d.od, do: d.do, g: d.g, r: d.r, s: { soubor: 'adresy-' + (i + 1) + '.bin.gz', ...pick(soubory['adresy-' + (i + 1) + '.bin.gz']) }, a: { soubor: 'adm-' + (i + 1) + '.bin.gz', ...pick(soubory['adm-' + (i + 1) + '.bin.gz']) } }));
  return { manifest: man, files };
}
const pick = f => ({ bajty: f.bajty, sha256: f.sha256 });
/** Velikosti formátu pro hlášení: rozbalené / gzip / brotli (brotli jen pro srovnání, telefon stahuje gzip) a počet souborů. */
export function velikosti(files, manifest) {
  let raw = 0, g = 0, br = 0, hledani = { raw: 0, gzip: 0, brotli: 0 };
  for (const [p, z] of Object.entries(files)) {
    const r = gunzipSync(z), b = brotliCompressSync(r, { params: { [zc.BROTLI_PARAM_QUALITY]: 11, [zc.BROTLI_PARAM_LGWIN]: 24, [zc.BROTLI_PARAM_SIZE_HINT]: r.length } }).length;
    raw += r.length; g += z.length; br += b;
    if (!p.startsWith('adm-')) { hledani.raw += r.length; hledani.gzip += z.length; hledani.brotli += b; }
  }
  return { soubory: Object.keys(files).length, raw, gzip: g, brotli: br, hledani };
}
const NB = '\u00a0';
/** Krátce pod hledáním (licence CC BY 4.0: autor, rok, licence, úprava), nezlomitelné mezery. */
export function zdrojText(verze) { return `Ze státního registru adres RÚIAN (ČÚZK, ${verze.slice(0, 4)}, CC${NB}BY${NB}4.0, upraveno), k${NB}${+verze.slice(6)}.${NB}${+verze.slice(4, 6)}.${NB}${verze.slice(0, 4)}`; }
/** Úplné uvedení licence v souborech dat. */
export function licenceText(verze) { return `ČÚZK, ${verze.slice(0, 4)}, CC BY 4.0, upraveno (převedeno do úsporného formátu pro hledání v telefonu)`; }

export function* csvFrom(src) {
  if (statSync(src).isDirectory()) { for (const f of readdirSync(src).filter(f => /_ADR\.csv$/i.test(f)).sort()) yield [f, dec1250.decode(readFileSync(join(src, f)))]; return; }
  for (const e of readZip(readFileSync(src)).filter(e => /_ADR\.csv$/i.test(e.name)).sort((a, b) => a.name.localeCompare(b.name))) yield [e.name, dec1250.decode(e.data())];
}
export function statFrom(src) {
  if (/\.xml$/i.test(src)) return parseStat(readFileSync(src, 'utf8'));
  const e = readZip(readFileSync(src)).find(x => /\.xml$/i.test(x.name)); if (!e) throw new Error('v zipu chybí XML číselníku');
  return parseStat(e.data().toString('utf8'));
}
export const ZDROJ_HOST = 'vdp.cuzk.gov.cz';
/** Stažení s časovým limitem, opakováním a pokračováním přes Range (server ČÚZK bývá pomalý a občas přeruší spojení).
 *  Stažená data ověřuje až volající otisky sha256 z app/ruian-manifest.json (`--verify`), takže i po složení z více pokusů
 *  musí sedět každý bajt. Přesměrování jinam a jiná doména než ZDROJ_HOST jsou chyba. */
export const STAZENI = { pokusy: 4, limitMs: 300000, prodlevy: [5000, 20000, 60000] };
export async function download(url, to, { fetchFn = fetch, pokusy = STAZENI.pokusy, limitMs = STAZENI.limitMs, prodlevy = STAZENI.prodlevy, spi = ms => new Promise(r => setTimeout(r, ms)), log = console.log } = {}) {
  if (new URL(url).hostname !== ZDROJ_HOST) throw new Error('stahovat jen z ' + ZDROJ_HOST + ': ' + url);
  const dily = []; let mam = 0, celkem = null, etag = null, chyba = null;
  for (let i = 0; i < pokusy; i++) {
    try {
      const hlavicky = { 'Accept-Encoding': 'identity', ...(mam ? { Range: 'bytes=' + mam + '-', ...(etag ? { 'If-Range': etag } : {}) } : {}) };
      const r = await fetchFn(url, { redirect: 'error', headers: hlavicky, signal: AbortSignal.timeout(limitMs) }); // přesměrování jinam = chyba
      if (r.status === 416 && mam && celkem === mam) { chyba = null; break; } // už je všechno
      if (!(r.status === 200 || (r.status === 206 && mam))) { const e = new Error('stažení ' + url + ': HTTP ' + r.status); if ([400, 403, 404].includes(r.status)) e.trvala = true; throw e; }
      if (r.status === 200) { dily.length = 0; mam = 0; celkem = Number(r.headers.get('content-length')) || null; etag = r.headers.get('etag'); } // server Range nevzal, začíná se znovu
      else if (celkem === null) { const m = /\/(\d+)$/.exec(r.headers.get('content-range') || ''); celkem = m ? Number(m[1]) : null; }
      for await (const kus of r.body) { dily.push(Buffer.from(kus)); mam += kus.length; }
      if (celkem !== null && mam !== celkem) throw new Error('stažení ' + url + ': přišlo ' + mam + ' z ' + celkem + ' bajtů');
      chyba = null; break;
    } catch (e) {
      chyba = e;
      if (e && e.trvala) break; // trvalá chyba, opakování nepomůže
      if (i < pokusy - 1) { const cekej = prodlevy[Math.min(i, prodlevy.length - 1)] || 0; log('stažení ' + url + ' se nepovedlo (' + (e && e.message || e) + '), pokus ' + (i + 2) + ' z ' + pokusy + ' za ' + Math.round(cekej / 1000) + ' s, mám ' + mam + ' bajtů'); await spi(cekej); }
    }
  }
  if (chyba) throw chyba;
  writeFileSync(to, Buffer.concat(dily)); return to;
}

/** Zapíše verzi na disk. `check`: předchozí manifest (nebo null). Vrátí {ok, errors, dir}. */
export function writeVersion({ out, manifest, files, prev = null, check = false }) {
  const res = check ? checkCounts(prev, manifest) : { ok: true, errors: [] };
  const dir = join(out, manifest.verze);
  if (!res.ok) return { ...res, dir };
  rmSync(dir, { recursive: true, force: true }); mkdirSync(dir, { recursive: true });
  for (const [p, b] of Object.entries(files)) writeFileSync(join(dir, p), b);
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest, null, 1));
  // ukazatel na aktuální verzi pro aplikaci: názvy souborů, velikosti zabalených souborů a otisky rozbalených dat (nic víc)
  const verze = { f: FORMAT, verze: manifest.verze, zdrojText: manifest.zdrojText, licence: manifest.licence, pocty: { obce: manifest.pocty.obce, adresy: manifest.pocty.adresy }, slovnik: manifest.slovnik, dily: manifest.dily };
  writeFileSync(join(out, 'verze.json'), JSON.stringify(verze));
  return { ...res, dir };
}

if (process.argv[1] && process.argv[1].endsWith('ruian-build.mjs')) {
  const args = process.argv.slice(2), arg = (k, d = null) => { const i = args.indexOf('--' + k); return i >= 0 ? args[i + 1] : d; }, has = k => args.includes('--' + k);
  const app = new URL('../', import.meta.url).pathname;
  const out = resolve(arg('out', join(app, 'public/ruian'))), prevPath = arg('prev', join(app, 'ruian-manifest.json'));
  let adr = arg('adr'), st = arg('st'), verze = arg('date');
  if (verze !== null && !/^\d{8}$/.test(verze)) { console.error('--date musí být YYYYMMDD.'); process.exit(1); } // jde do cesty a adresy ke stažení
  // nasazení (wrangler.toml [build]): verze z manifestu v gitu, hotová data se jen ověří; jinak stáhnout, vyrobit a ověřit.
  // Když cokoli selže, skript skončí chybou a wrangler nic nenasadí (žádné nasazení bez dat ani s jinými daty).
  if (has('deploy')) {
    console.log('verze nasazení: ' + zapisVerzi()); // zkrácený SHA commitu do src/lib/verze.js (bez proměnné „dev“)
    const prevM = existsSync(prevPath) ? JSON.parse(readFileSync(prevPath, 'utf8')) : null;
    if (!prevM || !/^\d{8}$/.test(prevM.verze || '')) { console.error('Chybí app/ruian-manifest.json s verzí.'); process.exit(3); }
    verze = prevM.verze; args.push('--verify', '--download');
    let ok = false; try { const v = JSON.parse(readFileSync(join(out, 'verze.json'), 'utf8')); ok = v.verze === verze && Object.entries(prevM.soubory).every(([p, f]) => { const fp = join(out, verze, p); return existsSync(fp) && sha(gunzipSync(readFileSync(fp))) === f.sha256; }); } catch { ok = false; }
    if (ok) { console.log('registr adres ' + verze + ': data už jsou a sedí s manifestem'); process.exit(0); }
  }
  if (has('download')) {
    verze = verze || lastExportDate(); const tmp = resolve(arg('tmp', join(app, '.ruian-tmp'))); mkdirSync(tmp, { recursive: true });
    const u = urls(verze); console.log('stahuji ' + u.adr + ' a ' + u.st);
    adr = await download(u.adr, join(tmp, verze + '_adr.zip')); st = await download(u.st, join(tmp, verze + '_st.zip'));
  }
  if (!adr || !st) { console.error('Chybí --adr a --st, nebo --download.'); process.exit(1); }
  if (!verze) { // datum dat z názvů souborů v exportu (20261031_OB_500011_ADR.csv)
    const names = statSync(adr).isDirectory() ? readdirSync(adr) : readZip(readFileSync(adr)).map(e => e.name);
    const m = names.map(n => /(\d{8})_OB_\d+_ADR\.csv$/i.exec(n)).find(Boolean); verze = m ? m[1] : null;
  }
  if (!/^\d{8}$/.test(verze || '')) { console.error('Neznám datum dat, zadej --date YYYYMMDD.'); process.exit(1); }
  const t0 = Date.now();
  const { manifest, files } = build({ csv: csvFrom(adr), stat: statFrom(st), verze, maxKb: +arg('max-kb', 700) });
  const prev = existsSync(prevPath) ? JSON.parse(readFileSync(prevPath, 'utf8')) : null;
  if (has('verify')) { // nasazení: data se vyrobí znovu ze stejného exportu ČÚZK a musí sedět s manifestem v gitu (prošel kontrolou ±1 %)
    const bad = !prev || prev.verze !== manifest.verze ? ['verze ' + manifest.verze + ' není v app/ruian-manifest.json'] : Object.entries(manifest.soubory).filter(([p, f]) => !prev.soubory[p] || prev.soubory[p].sha256 !== f.sha256).map(([p]) => p + ': jiný obsah než v manifestu');
    if (Object.keys(prev && prev.soubory || {}).length !== Object.keys(manifest.soubory).length) bad.push('jiný počet souborů než v manifestu');
    if (bad.length) { console.error('OVĚŘENÍ NEPROŠLO, data se nepoužijí:\n- ' + bad.join('\n- ')); process.exit(3); }
  }
  const r = writeVersion({ out, manifest, files, prev, check: has('check') });
  const mb = n => (n / 1048576).toFixed(2) + ' MB', V = velikosti(files, manifest);
  console.log(`verze ${verze}: ${manifest.pocty.okresy} okresů, ${manifest.pocty.obce} obcí, ${manifest.pocty.adresy} adres, ${V.soubory} souborů, ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  console.log(`celkem rozbaleno ${mb(V.raw)}, gzip ${mb(V.gzip)}, brotli ${mb(V.brotli)}; jen to, co stahuje pole adresy (bez kódů adresních míst): rozbaleno ${mb(V.hledani.raw)}, gzip ${mb(V.hledani.gzip)}, brotli ${mb(V.hledani.brotli)}`);
  if (!r.ok) { console.error('KONTROLA NEPROŠLA, nová verze se nepoužije:\n- ' + r.errors.join('\n- ')); process.exit(2); }
  if (has('save-manifest')) writeFileSync(prevPath, JSON.stringify(manifest, null, 1) + '\n');
  console.log('zapsáno do ' + r.dir);
  if (has('download') && !arg('tmp')) rmSync(join(app, '.ruian-tmp'), { recursive: true, force: true }); // stažené zipy pryč
}

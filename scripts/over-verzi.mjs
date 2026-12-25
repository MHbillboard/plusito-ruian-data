// Nezávislá kontrola hotové verze: každý soubor ve složce <verze>/ se rozbalí a jeho sha256 musí sedět s manifestem té verze
// (<verze>/manifest.json) i s kořenovým ruian-manifest.json; verze.json musí ukazovat na tuto verzi. Při chybě skončí kódem 1 a nic se nepublikuje.
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';

const verze = process.argv[2];
if (!/^\d{8}$/.test(verze || '')) { console.error('Použití: node scripts/over-verzi.mjs RRRRMMDD'); process.exit(1); }
const sha = b => createHash('sha256').update(b).digest('hex');
const chyby = [];
const slozka = join(process.cwd(), verze);
const man = JSON.parse(readFileSync(join(slozka, 'manifest.json'), 'utf8'));
const koren = JSON.parse(readFileSync(join(process.cwd(), 'ruian-manifest.json'), 'utf8'));
const vz = JSON.parse(readFileSync(join(process.cwd(), 'verze.json'), 'utf8'));
if (man.verze !== verze) chyby.push('manifest.json ve složce má verzi ' + man.verze);
if (koren.verze !== verze) chyby.push('ruian-manifest.json má verzi ' + koren.verze);
if (vz.verze !== verze) chyby.push('verze.json má verzi ' + vz.verze);
const ocekavane = Object.keys(man.soubory).sort(), mame = readdirSync(slozka).filter(f => f !== 'manifest.json').sort();
if (JSON.stringify(ocekavane) !== JSON.stringify(mame)) chyby.push('seznam souborů ve složce neodpovídá manifestu');
for (const [p, f] of Object.entries(man.soubory)) {
  const fp = join(slozka, p);
  if (!existsSync(fp)) { chyby.push(p + ': chybí'); continue; }
  const raw = gunzipSync(readFileSync(fp));
  if (sha(raw) !== f.sha256) chyby.push(p + ': otisk neodpovídá manifestu ve složce');
  if (!koren.soubory[p] || koren.soubory[p].sha256 !== f.sha256) chyby.push(p + ': otisk neodpovídá ruian-manifest.json');
}
if (chyby.length) { console.error('KONTROLA VERZE ' + verze + ' NEPROŠLA:\n- ' + chyby.join('\n- ')); process.exit(1); }
console.log('Verze ' + verze + ' je v pořádku: ' + ocekavane.length + ' souborů, všechny otisky sedí.');

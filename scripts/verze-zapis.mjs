// Zapíše zkrácený SHA commitu (8 znaků) do src/lib/verze.js. Volá ho krok sestavení (ruian-build.mjs --deploy).
// Bez proměnné WORKERS_CI_COMMIT_SHA, nebo když nevypadá jako SHA, zůstává „dev“ (nikdy se nezapíše nic jiného).
import { writeFileSync } from 'node:fs';

export function verzeZ(env = process.env) {
  const s = String(env.WORKERS_CI_COMMIT_SHA || '').trim().toLowerCase();
  return /^[0-9a-f]{40}$/.test(s) ? s.slice(0, 8) : 'dev';
}
export const obsahVerze = v => `// Verze nasazení (zkrácený SHA commitu, 8 znaků). V repozitáři je „dev“; při sestavení na Cloudflare ji přepíše
// scripts/verze-zapis.mjs z proměnné WORKERS_CI_COMMIT_SHA. SHA commitu je neosobní údaj, ne tajemství (repozitář je soukromý); nic jiného se neukládá.
export const VERZE = '${v}';
`;
export function zapisVerzi(env = process.env, cil = new URL('../src/lib/verze.js', import.meta.url)) {
  const v = verzeZ(env); writeFileSync(cil, obsahVerze(v)); return v;
}
if (process.argv[1] && process.argv[1].endsWith('verze-zapis.mjs')) console.log('verze nasazení: ' + zapisVerzi());

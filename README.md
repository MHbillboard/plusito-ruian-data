# Data adres RÚIAN pro Plusito

Upravená kopie státního registru adres RÚIAN, který vede Český úřad zeměměřický a katastrální (ČÚZK).

- **Zdroj:** [vdp.cuzk.gov.cz](https://vdp.cuzk.gov.cz/) (výměnný formát: CSV adres a číselník obcí)
- **Licence dat:** [CC BY 4.0](LICENSE) ([text licence](https://creativecommons.org/licenses/by/4.0/)); autor zdroje ČÚZK, 2026; údaje upravil Plusito
- **Podmínky ČÚZK:** [Podmínky poskytování prostorových dat](https://cuzk.gov.cz/Predpisy/Podminky-poskytovani-prostor-dat-a-sitovych-sluzeb/Podminky-poskytovani-prostorovych-dat-CUZK.aspx)
- **Úprava:** převedeno do úsporného formátu pro hledání adres v telefonu (soubory `.gz` ve složkách podle data exportu)
- **Obsah:** jen adresní místa (obec, část obce, ulice, čísla, PSČ). Žádná jména vlastníků ani jiné osobní údaje.
- **Verze:** každá ve složce `RRRRMMDD/` a se značkou `vRRRRMMDD`. Ve složce je `manifest.json` s otisky sha256 všech souborů (otisk rozbalených dat), v kořeni je `verze.json` (ukazatel na nejnovější verzi) a `ruian-manifest.json` (manifest nejnovější verze).

Požadované uvedení zdroje: „Ze státního registru adres RÚIAN (ČÚZK, 2026, CC BY 4.0, upraveno)“.

ČÚZK tuto upravenou kopii nevytvořil, neschvaluje ji ani nedoporučuje. Data jsou poskytována tak, jak jsou, bez záruky správnosti a úplnosti; závazný je vždy původní registr RÚIAN.

## Jak data vznikají

Workflow [Obnova dat RÚIAN](.github/workflows/obnova-dat.yml) se spouští ručně a jednou měsíčně (3. dne v měsíci). Postup:

1. Stáhne export ČÚZK k poslednímu dni předchozího měsíce (nebo k zadanému datu).
2. Skriptem `scripts/ruian-build.mjs` vyrobí data. Nová verze musí mít počty obcí a adres do 1 % od předchozí; jinak se nepublikuje.
3. Skript `scripts/over-verzi.mjs` nezávisle znovu rozbalí všechny soubory a porovná otisky s manifesty.
4. Teprve pak uloží verzi do složky `RRRRMMDD/` a přidá značku `vRRRRMMDD`.

Při obnově se vždy ručně zkontroluje, že ve výstupu jsou jen adresní místa (obec, část obce, ulice, čísla, PSČ) a žádné osobní údaje.

První spuštění: ručně ze `main` s datem `20261031` (data se pak musí shodovat s `ruian-manifest.json` do posledního otisku); bez zadaného data workflow použije verzi z `ruian-manifest.json`, dokud pro ni není značka.

Workflow nepoužívá žádná tajná data, jen `GITHUB_TOKEN` s právem zápisu do obsahu tohoto repozitáře.

## Kdo data používá

Služba Plusito si při sestavení stáhne hotové soubory z této značky a ověří je otisky sha256 z vlastního manifestu. Když se stažení nebo ověření nepovede, vezme data přímo z ČÚZK. Podvržená ani poškozená data se tak nepoužijí.

## Skripty

`scripts/` a `shared/` jsou kopie skriptů projektu Plusito (stav k 25. 12. 2026, bez části pro nasazení Plusita), aby data vznikala stejně a se stejnými otisky. **Licence:** data jsou pod [CC BY 4.0](LICENSE), skripty (`scripts/`, `shared/`, workflow) pod licencí [MIT](LICENSE-KOD), stejně jako Plusito Open. Formát souborů je popsán v `shared/adresy-cr.js`. Spuštění na vlastním počítači (Node 22):

```bash
node scripts/ruian-build.mjs --download --out . --check
```

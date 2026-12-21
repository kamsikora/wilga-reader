import { URL } from 'node:url';
import { equal, match, ok } from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { test } from 'node:test';

const root = new URL('../', import.meta.url);
const readme = readFileSync(new URL('README.md', root), 'utf8');
const readLicense = () => readFileSync(new URL('LICENSE', root), 'utf8');

test('LICENSE kończy się pełnym MIT z podpisem autora integracji', () => {
  const license = readLicense();
  const start = license.search(/^MIT License\r?$/m);
  ok(start > 0);
  const mit = license.slice(start).trim().replace(/\s+/g, ' ');
  match(mit, /^MIT License Copyright \(c\) 2026 Kamil Sikora Permission/);
  // Wzorzec MIT z node_modules/esbuild/LICENSE.md po zmianie podpisu i normalizacji odstępów.
  equal(
    createHash('sha256').update(mit).digest('hex'),
    '860ac7c1b725600b0e9743605cae055099c4f93c0114b597a5cd9c9c93fa3dd7',
  );
});

test('oba dokumenty wyłączają z MIT integracji cudze składniki', () => {
  for (const document of [readme, readLicense()]) {
    const scope = document.replace(/\s+/g, ' ');
    match(scope, /MIT obejmuje wyłącznie własny kod integracji Kamila Sikory/);
    match(
      scope,
      /Nie obejmuje cudzego wkładu, w tym materiałów Wilgi, adaptacji kodu.*?zasobów głosu ani zależności/,
    );
  }
});

test('odsyłacze README wskazują pliki w katalogu głównym', () => {
  for (const name of ['LICENSE', 'NOTICE']) {
    ok(readme.includes(`[${name}](${name})`));
    ok(statSync(new URL(name, root)).isFile());
  }
});

test('README przypisuje warunek niekomercyjny materiałom Wilgi objętym CC', () => {
  match(
    readme,
    /Licencja CC BY-NC 4\.0 zezwala na korzystanie z objętych nią materiałów Wilgi wyłącznie w celach niekomercyjnych\./,
  );
});

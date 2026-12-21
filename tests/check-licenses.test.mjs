import { execPath } from 'node:process';
import { deepEqual, equal, ifError, match, ok } from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { licenseFiles } from '../scripts/license-files.mjs';

function fixture(t) {
  const root = mkdtempSync(resolve('.license-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const dir of [root, join(root, 'dist')]) {
    mkdirSync(join(dir, 'licenses'), { recursive: true });
    for (const file of licenseFiles) copyFileSync(file, join(dir, file));
  }
  return root;
}

function check(cwd) {
  const result = spawnSync(execPath, [resolve('scripts/check-licenses.mjs')], {
    cwd,
    encoding: 'utf8',
  });
  ifError(result.error);
  return result;
}

function expectFailure(root, file, reason) {
  const { status, stderr } = check(root);
  equal(status, 1, stderr);
  ok(stderr.includes(file), stderr);
  match(stderr, reason);
}

test('wykaz obejmuje oba dokumenty i lokalne teksty z NOTICE', () => {
  const links = readFileSync('NOTICE', 'utf8').match(/licenses\/[\w.-]+\.txt/g);
  deepEqual(
    [...licenseFiles].sort(),
    [...new Set(['LICENSE', 'NOTICE', ...links])].sort(),
  );
});

test('zgodne kopie dają potwierdzenie bez zapisu', (t) => {
  const root = fixture(t);
  const times = () =>
    licenseFiles.flatMap((file) =>
      [root, join(root, 'dist')].map(
        (dir) => statSync(join(dir, file), { bigint: true }).mtimeNs,
      ),
    );
  const before = times();
  const result = check(root);
  equal(result.status, 0, result.stderr);
  match(result.stdout, /zgodne/);
  deepEqual(times(), before);
});

test('brak źródła przerywa kontrolę', (t) => {
  const root = fixture(t);
  rmSync(join(root, 'LICENSE'));
  expectFailure(root, 'LICENSE', /Brak pliku źródłowego/);
});

test('brak kopii przerywa kontrolę bez odtworzenia pliku', (t) => {
  const root = fixture(t);
  const copy = join(root, 'dist/NOTICE');
  rmSync(copy);
  expectFailure(root, 'NOTICE', /Brak kopii/);
  equal(existsSync(copy), false);
});

test('katalog zamiast kopii powoduje błąd odczytu', (t) => {
  const root = fixture(t);
  const copy = join(root, 'dist/licenses/cc.txt');
  rmSync(copy);
  mkdirSync(copy);
  expectFailure(root, 'licenses/cc.txt', /Nie można odczytać kopii/);
});

test('różnica jednego bajtu przerywa kontrolę bez naprawy', (t) => {
  const root = fixture(t);
  const copy = join(root, 'dist/licenses/utf8.txt');
  const bytes = readFileSync(copy);
  bytes[0] ^= 1;
  writeFileSync(copy, bytes);
  expectFailure(root, 'licenses/utf8.txt', /różni się/);
  deepEqual(readFileSync(copy), bytes);
});

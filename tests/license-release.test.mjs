import { Buffer } from 'node:buffer';
import { deepEqual, ok } from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { build } from 'vite';

test('NOTICE wymienia wszystkie kopiowane warianty ORT', () => {
  const notice = readFileSync('NOTICE', 'utf8');
  const files = readdirSync('node_modules/onnxruntime-web/dist').filter(
    (name) => /\.(mjs|wasm)$/.test(name),
  );
  for (const file of files) ok(notice.includes(file), file);
});

test('Vite udostępnia lokalne teksty z wydanego NOTICE bez zmiany bajtów', async () => {
  // Małe wejście pozwala sprawdzić emisję bez pobierania kodu Wilgi.
  const { output } = await build({
    logLevel: 'silent',
    build: {
      write: false,
      rollupOptions: { input: { sidepanel: resolve('public/background.js') } },
    },
  });
  const assets = new Map(
    output.map(({ fileName, source }) => [fileName, source]),
  );
  const notice = Buffer.from(assets.get('NOTICE')).toString();
  for (const file of [
    'LICENSE',
    'NOTICE',
    ...notice.match(/licenses\/[\w.-]+\.txt/g),
  ]) {
    ok(assets.has(file), file);
    deepEqual(Buffer.from(assets.get(file)), readFileSync(file), file);
  }
});

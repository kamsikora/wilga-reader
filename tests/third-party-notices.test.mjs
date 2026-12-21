import { URL } from 'node:url';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { match, ok } from 'node:assert/strict';

const read = (path) =>
  readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const notice = read('NOTICE');

test('Wilga ma przypisanie, źródło, rewizję i warunki', () => {
  match(notice, /Autorzy Wilgi: lion-ai/);
  match(
    notice,
    /https:\/\/huggingface.co\/lion-ai\/wilga\/tree\/21dc156d4550354d88b2d47da02da6f18b86a87c/,
  );
  match(notice, /creativecommons.org\/licenses\/by-nc\/4.0/);
});

test('Opis adaptacji obejmuje działanie offline', () => {
  for (const term of [
    'web/wilga.js',
    'lokalny ORT',
    'jeden wątek',
    'strumieniowanie zdań',
    'walidacja',
    'pamięć offline',
  ])
    ok(notice.includes(term), term);
});

test('Osobne pobrania wskazują gałąź i wykonywany moduł', () => {
  match(
    notice,
    /main[^]*pl\/model.onnx[^]*pl\/config.json[^]*web\/wilga_pl.wasm[^]*wykonywan/,
  );
});

test('Zachowano przypisania i lokalne warunki Wilgi', () => {
  match(
    read('licenses/wilga-notice.txt'),
    /Muhammed Nazeem[^]*CMUdict[^]*PoliMorf[^]*VoxCPM2/,
  );
  match(read('licenses/CMUdict.txt'), /CONSEQUENTIAL DAMAGES/i);
  match(
    read('licenses/PoliMorf.txt'),
    /Instytut Podstaw Informatyki PAN[^]*OSTRZEŻONO[^]*CONSEQUENTIAL DAMAGES/i,
  );
  match(read('licenses/apache.txt'), /END OF TERMS AND CONDITIONS/);
  match(read('licenses/cc.txt'), /Section 8/i);
});

test('MIT zachowuje podpis Microsoft i wyłączenie odpowiedzialności', () => {
  match(
    read('licenses/ort.txt'),
    /Copyright.*Microsoft[^]*Permission is hereby granted[^]*DEALINGS IN THE\s+SOFTWARE/i,
  );
});

test('Warianty silnika wskazują lokalne noty', () => {
  for (const term of [
    '1.20.1',
    'vendor/ort',
    'assets/',
    'ort-wasm-simd-threaded.jsep.wasm',
    'ort-wasm-simd-threaded.wasm',
    '@protobufjs/inquire',
    'licenses/ort-third-party.txt',
  ])
    ok(notice.includes(term), term);
  for (const [path] of notice.matchAll(/licenses\/[\w.-]+\.txt/g))
    ok(read(path).trim(), path);
});

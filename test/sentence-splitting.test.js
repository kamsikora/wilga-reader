import { deepEqual } from 'node:assert/strict';
import { test } from 'node:test';
import { finished, sentences } from '../src/vendor/wilga.js';

test('dzieli polski tekst po kropce, pytajniku, wykrzykniku i wielokropku', () => {
  const text =
    'To jest pierwsze zdanie. Czy to działa? Tak! Oto koniec... Jeszcze jedno.';

  deepEqual(sentences(finished(text), 'pl'), [
    'To jest pierwsze zdanie.',
    'Czy to działa?',
    'Tak!',
    'Oto koniec...',
    'Jeszcze jedno.',
  ]);
});

test('zachowuje skróty i inicjał przed wielką literą', () => {
  const text = 'Spotkałem dr. Jana na ul. Długiej. A. Kowalski wrócił.';

  deepEqual(sentences(finished(text), 'pl'), [
    'Spotkałem dr. Jana na ul. Długiej.',
    'A. Kowalski wrócił.',
  ]);
});

test('normalizuje nadmiarowe odstępy i domyka zdanie bez znaku', () => {
  const text = '  Pierwsze   zdanie.\tDrugie\nzdanie bez znaku  ';

  deepEqual(sentences(finished(text), 'pl'), [
    'Pierwsze zdanie.',
    'Drugie zdanie bez znaku.',
  ]);
});

test('zwraca pustą listę dla białych znaków i interpunkcji bez liter ani cyfr', () => {
  const text = ' ... !!!   ?!? ';

  deepEqual(sentences(finished(text), 'pl'), []);
});

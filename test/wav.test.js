import { deepStrictEqual, ok, strictEqual } from 'node:assert/strict';
import { test } from 'node:test';
import { toWav } from '../src/vendor/wilga.js';
import { samplesToWav } from '../src/wav.js';

const sampleRate = 16000;
const headerSize = 44;
const samples = new Float32Array([0, 0.25, -0.5, 1, -1, 2, -2]);
const expectedPcm = [0, 8192, -16383, 32767, -32767, 32767, -32767];

function readTag(view, offset) {
  return String.fromCharCode(
    view.getUint8(offset),
    view.getUint8(offset + 1),
    view.getUint8(offset + 2),
    view.getUint8(offset + 3),
  );
}

async function assertWavHeader(wav, expectedDataSize) {
  ok(wav instanceof Blob);
  strictEqual(wav.type, 'audio/wav');
  strictEqual(wav.size, headerSize + expectedDataSize);

  const view = new DataView(await wav.arrayBuffer());
  strictEqual(readTag(view, 0), 'RIFF');
  strictEqual(view.getUint32(4, true), wav.size - 8);
  strictEqual(readTag(view, 8), 'WAVE');
  strictEqual(readTag(view, 12), 'fmt ');
  strictEqual(view.getUint32(16, true), 16);
  strictEqual(view.getUint16(20, true), 1);
  strictEqual(view.getUint16(22, true), 1);
  strictEqual(view.getUint32(24, true), sampleRate);
  strictEqual(view.getUint32(28, true), 32000);
  strictEqual(view.getUint16(32, true), 2);
  strictEqual(view.getUint16(34, true), 16);
  strictEqual(readTag(view, 36), 'data');
  strictEqual(view.getUint32(40, true), expectedDataSize);
}

for (const [name, encode] of [
  ['samplesToWav', samplesToWav],
  ['toWav', toWav],
]) {
  test(`${name} zapisuje nagłówek WAV PCM16 mono z podaną częstotliwością`, async () => {
    await assertWavHeader(encode(samples, sampleRate), samples.length * 2);
  });

  test(`${name} zapisuje próbki PCM16 w kolejności i ogranicza amplitudę`, async () => {
    const wav = encode(samples, sampleRate);
    const view = new DataView(await wav.arrayBuffer(), headerSize);
    const pcm = Array.from({ length: view.byteLength / 2 }, (_, index) =>
      view.getInt16(index * 2, true),
    );

    deepStrictEqual(pcm, expectedPcm);
  });

  test(`${name} zapisuje pełny nagłówek WAV przy pustym wejściu`, async () => {
    await assertWavHeader(encode(new Float32Array(), sampleRate), 0);
  });
}

test('toWav domyślnie zapisuje 24 000 Hz i 48 000 bajtów na sekundę', async () => {
  const wav = toWav(samples);
  const view = new DataView(await wav.arrayBuffer());

  strictEqual(view.getUint32(24, true), 24000);
  strictEqual(view.getUint32(28, true), 48000);
});

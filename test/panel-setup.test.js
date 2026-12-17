import { deepEqual, equal, match, ok } from 'node:assert/strict';
import { test } from 'node:test';

test('ponowienie przygotowania zachowuje edytowalny tekst i odblokowuje odczyt dopiero po weryfikacji', async (t) => {
  const elements = new Map([
    [
      'voice',
      { value: 'dorota', options: [{ value: 'dorota' }, { value: 'marta' }] },
    ],
    ['speed', { value: '1', min: '0.75', max: '1.35' }],
  ]);
  const messages = [];
  let worker;
  globalThis.document = {
    getElementById(id) {
      if (!elements.has(id)) elements.set(id, { value: '', textContent: '' });
      const element = elements.get(id);
      element.classList ??= { toggle() {} };
      element.style ??= {};
      element.addEventListener ??= (type, listener) => {
        element[type] = listener;
      };
      element.setAttribute ??= (attribute, value) => {
        element[attribute] = value;
      };
      element.removeAttribute ??= (attribute) => {
        delete element[attribute];
      };
      return element;
    },
  };
  globalThis.chrome = {
    storage: {
      local: {
        get: async () => ({ wilgaSettings: { voice: 'marta', speed: 1.15 } }),
      },
      session: { get: async () => ({}) },
      onChanged: { addListener() {} },
    },
  };
  globalThis.Worker = class {
    constructor() {
      worker = this;
    }
    postMessage(data) {
      messages.push(data);
    }
  };
  t.after(() => {
    delete globalThis.document;
    delete globalThis.chrome;
    delete globalThis.Worker;
  });

  await import('../src/main.js');
  const textInput = elements.get('textInput');
  const prepare = elements.get('preparePack');
  const play = elements.get('play');
  const progress = elements.get('packProgress');
  const progressLabel = elements.get('packProgressLabel');
  const respond = (request, type, fields = {}) => {
    worker.onmessage({
      data: { requestId: request.requestId, type, ...fields },
    });
  };

  deepEqual(
    messages.map(({ type }) => type),
    ['CHECK_PACK'],
  );
  equal(progress.hidden, false);
  equal(progressLabel.hidden, false);
  match(progressLabel.textContent, /Sprawdzanie/u);
  respond(messages[0], 'PACK_MISSING');
  equal(progress.hidden, true);
  equal(progressLabel.hidden, true);
  equal(prepare.textContent, 'Pobierz polskie głosy · 24 MB');
  match(elements.get('packStatus').textContent, /połączenia z internetem/u);
  equal(play.disabled, true);

  prepare.click();
  const firstAttempt = messages[1];
  equal(firstAttempt.type, 'PREPARE_PACK');
  equal(prepare['aria-disabled'], 'true');
  respond(firstAttempt, 'PACK_DOWNLOAD', { stage: 'config', fraction: null });
  equal(progress.hidden, false);
  equal(progress.value, undefined);
  respond(firstAttempt, 'PACK_DOWNLOAD', { stage: 'model', fraction: 0.5 });
  equal(progress.value, 50);
  match(progressLabel.textContent, /modelu/u);

  textInput.value = 'Prywatna notatka';
  textInput.input();
  equal(play.disabled, true);
  await play.click();
  equal(messages.length, 2);

  respond(firstAttempt, 'PACK_ERROR', {
    code: 'quota',
    text: 'Brakuje miejsca na zapisanie polskich głosów w przeglądarce.',
    retryable: true,
  });
  match(elements.get('packError').textContent, /Brakuje miejsca/u);
  equal(progress.hidden, true);
  equal(progressLabel.hidden, true);
  equal(prepare.textContent, 'Spróbuj ponownie');
  equal(prepare['aria-disabled'], 'false');
  equal(play.disabled, true);
  equal(textInput.value, 'Prywatna notatka');

  prepare.click();
  const retry = messages[2];
  equal(retry.type, 'PREPARE_PACK');
  respond(firstAttempt, 'PACK_READY');
  equal(play.disabled, true);
  respond(retry, 'PACK_VALIDATING');
  match(elements.get('packStatus').textContent, /Sprawdzanie/u);
  equal(progress.hidden, false);
  equal(progressLabel.hidden, false);
  equal(progress.value, undefined);
  respond(retry, 'PACK_READY');
  equal(elements.get('packStatus').textContent, 'Gotowe offline');
  equal(progress.hidden, true);
  equal(progressLabel.hidden, true);
  equal(play.disabled, false);
  equal(textInput.value, 'Prywatna notatka');
  equal(messages.length, 3);

  textInput.value = '   ';
  textInput.input();
  equal(play.disabled, true);
  await play.click();
  equal(messages.length, 3);

  textInput.value = 'Zmieniona notatka';
  textInput.input();
  await play.click();
  const { jobId, ...speech } = messages[3];
  ok(Number.isSafeInteger(jobId) && jobId > 0);
  deepEqual(speech, {
    type: 'SPEAK',
    text: 'Zmieniona notatka',
    voice: 'marta',
    speed: 1.15,
  });
});

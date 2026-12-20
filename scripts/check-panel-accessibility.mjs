import { equal, match } from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const html = readFileSync(
  new URL('../sidepanel.html', import.meta.url),
  'utf8',
);
let opening = 0;

async function openPanel(speed) {
  const elements = {};
  const document = { getElementById: (id) => elements[id] };
  for (const [, id, attrs] of html.matchAll(/id="([^"]+)"([^>]*)>/gu)) {
    elements[id] = Object.assign(new EventTarget(), {
      value: '',
      ...Object.fromEntries(
        [...attrs.matchAll(/([\w-]+)="([^"]*)"/gu)].map(([, k, v]) => [k, v]),
      ),
      classList: { toggle() {} },
      setAttribute(key, value) {
        this[key] = value;
      },
      removeAttribute(key) {
        delete this[key];
      },
      focus() {
        if (!this.disabled) document.activeElement = this;
      },
    });
    Object.defineProperty(elements[id], 'disabled', {
      get() {
        return this.blocked;
      },
      set(value) {
        this.blocked = value;
        if (value && document.activeElement === this)
          document.activeElement = null;
      },
    });
  }
  let worker, audio;
  globalThis.document = document;
  globalThis.chrome =
    speed === undefined
      ? undefined
      : {
          storage: {
            local: { get: async () => ({ wilgaSettings: { speed } }) },
          },
        };
  globalThis.Worker = class {
    postMessage(data) {
      worker = this;
      this.request = data;
    }
    terminate() {}
  };
  globalThis.Audio = class extends EventTarget {
    async play() {
      audio = this;
      this.dispatchEvent(new Event('playing'));
    }
    pause() {}
    removeAttribute() {}
    load() {}
  };
  await import(`../src/main.js?accessibility=${++opening}`);
  function send(type, details = {}) {
    worker.onmessage({
      data: {
        ...worker.request,
        type,
        samples: [0],
        sampleRate: 24000,
        ...details,
      },
    });
  }
  send('PACK_READY');
  return {
    ...elements,
    document,
    send,
    async enqueue() {
      elements.play.dispatchEvent(new Event('click'));
      await Promise.resolve();
    },
    finish() {
      send('DONE');
      audio.ended = true;
      audio.dispatchEvent(new Event('ended'));
    },
  };
}

async function playback(action) {
  for (const id of ['pause', 'stop']) {
    const panel = await openPanel();
    panel.textInput.value = 'Tekst';
    panel.textInput.dispatchEvent(new Event('input'));
    await panel.enqueue();
    panel.send('AUDIO');
    panel[id].focus();
    equal(panel.document.activeElement, panel[id]);
    await action(panel, id);
  }
}

test('Stop oddaje fokus do Czytaj', () =>
  playback((panel) => {
    panel.stop.dispatchEvent(new Event('click'));
    equal(panel.document.activeElement, panel.play);
  }));

test('Błąd syntezy przy pustym polu kieruje do edytora', () =>
  playback((panel, id) => {
    panel.textInput.value = id === 'pause' ? '' : '  \n';
    panel.textInput.dispatchEvent(new Event('input'));
    panel.send('ERROR');
    equal(panel.document.activeElement, panel.textInput);
  }));

test('Utrata pakietu kieruje fokus z przycisków odtwarzania do edytora', () =>
  playback((panel, id) => {
    panel.send('ERROR', { packState: id === 'pause' ? 'missing' : 'error' });
    equal(panel.play.disabled, true);
    equal(panel.document.activeElement, panel.textInput);
  }));

test('Utrata pakietu zachowuje fokus na suwaku', () =>
  playback((panel) => {
    panel.speed.focus();
    panel.send('ERROR', { packState: 'missing' });
    equal(panel.document.activeElement, panel.speed);
  }));

test('Koniec kolejki oddaje fokus do Czytaj', () =>
  playback((panel) => {
    panel.finish();
    equal(panel.document.activeElement, panel.play);
  }));

test('Następny tekst zachowuje fokus', () =>
  playback(async (panel, id) => {
    await panel.enqueue();
    panel.finish();
    equal(panel.document.activeElement, panel[id]);
    equal(panel.stop.disabled, false);
  }));

test('Koniec odsłuchu nie przerywa edycji ani regulacji', () =>
  playback((panel, id) => {
    const target = id === 'pause' ? panel.textInput : panel.speed;
    target.focus();
    panel.textInput.selectionStart = 2;
    panel.finish();
    equal(panel.document.activeElement, target);
    equal(panel.textInput.selectionStart, 2);
  }));

function checkSpeed(panel, value) {
  equal(panel.speedValue.textContent, `${value}×`);
  equal(panel.speed['aria-valuetext'], `${value} razy`);
}

test('Stała etykieta i domyślne tempo', async () => {
  match(
    html,
    /for="speed"\s*>Prędkość:\s*<strong id="speedValue" aria-hidden="true">/u,
  );
  checkSpeed(await openPanel(), '1,00');
});

test('Przywrócone tempo', async () => {
  checkSpeed(await openPanel(1.15), '1,15');
});

test('Zmiany tempa o krok suwaka do obu granic', async () => {
  const panel = await openPanel();
  const { min, max, step } = panel.speed;
  equal(`${min} ${max} ${step}`, '0.75 1.35 0.05');
  for (let i = 75; i <= 135; i += 5) {
    panel.speed.value = String(i / 100);
    panel.speed.dispatchEvent(new Event('input'));
    checkSpeed(panel, (i / 100).toFixed(2).replace('.', ','));
  }
});

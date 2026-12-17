import {
  deepEqual,
  doesNotMatch,
  equal,
  match,
  notEqual,
  ok,
} from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

const markup = await readFile(
  new URL('../sidepanel.html', import.meta.url),
  'utf8',
);
const progressMarkup = markup.match(
  /<progress\b[^>]*\bid="progress"[^>]*>/u,
)?.[0];
let opening = 0;

async function openPanel(t, { ready = true, deferPlay = false } = {}) {
  const lifecycle = new EventTarget();
  const media = [];
  const workers = [];
  const revoked = [];
  const liveUrls = new Set();
  const storageListeners = new Set();
  const elements = new Map();
  let urlId = 0;

  function element(id) {
    if (!elements.has(id)) {
      const callbacks = new Map();
      elements.set(id, {
        value: '',
        textContent: '',
        style: {},
        classList: { toggle() {} },
        addEventListener(type, handler, { signal } = {}) {
          callbacks.set(type, handler);
          signal?.addEventListener('abort', () => callbacks.delete(type), {
            once: true,
          });
        },
        setAttribute(name, value) {
          this[name] = value;
        },
        removeAttribute(name) {
          delete this[name];
        },
        press(type = 'click') {
          return callbacks.get(type)?.({ target: this });
        },
      });
    }
    return elements.get(id);
  }
  Object.assign(element('voice'), {
    value: 'dorota',
    options: [{ value: 'marta' }],
  });
  Object.assign(element('speed'), { value: '1', min: '0.75', max: '1.35' });
  element('progress').value = Number(
    progressMarkup?.match(/\bvalue="([^"]*)"/u)?.[1],
  );

  class Media extends EventTarget {
    currentTime = 0;
    paused = true;
    ended = false;
    plays = 0;
    constructor() {
      super();
      media.push(this);
    }
    play() {
      this.plays++;
      this.ended = false;
      this.paused = false;
      if (deferPlay)
        return new Promise((resolve, reject) => {
          this.rejectPlay = reject;
        });
      this.dispatchEvent(new Event('playing'));
      return Promise.resolve();
    }
    pause() {
      this.paused = true;
    }
    removeAttribute(name) {
      delete this[name];
    }
    load() {}
    advance(time) {
      this.currentTime = time;
      this.dispatchEvent(new Event('timeupdate'));
    }
    finish() {
      this.ended = true;
      this.paused = true;
      this.dispatchEvent(new Event('ended'));
    }
  }

  const createUrl = t.mock.method(URL, 'createObjectURL', () => {
    const url = `blob:test-${++urlId}`;
    liveUrls.add(url);
    return url;
  });
  const revokeUrl = t.mock.method(URL, 'revokeObjectURL', (url) => {
    ok(liveUrls.delete(url));
    revoked.push(url);
  });
  const bindings = {
    document: {
      getElementById: (id) => (id === 'audio' ? oldAudio : element(id)),
    },
    addEventListener: lifecycle.addEventListener.bind(lifecycle),
    removeEventListener: lifecycle.removeEventListener.bind(lifecycle),
    chrome: {
      storage: {
        local: {
          get: async () => ({ wilgaSettings: { voice: 'marta', speed: 1.15 } }),
        },
        session: { get: async () => ({}) },
        onChanged: {
          addListener: (listener) => storageListeners.add(listener),
          removeListener: (listener) => storageListeners.delete(listener),
        },
      },
    },
    Audio: Media,
    Worker: class {
      messages = [];
      constructor() {
        workers.push(this);
      }
      postMessage(message) {
        this.messages.push(message);
      }
      get speech() {
        return this.messages.filter(({ type }) => type === 'SPEAK');
      }
      emit(type, payload) {
        this.onmessage?.({ data: { ...payload, type } });
      }
      terminate() {
        this.terminated = true;
      }
    },
  };
  const oldAudio = new Media();
  media.length = 0;
  const originals = new Map();
  for (const [key, value] of Object.entries(bindings)) {
    originals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, {
      configurable: true,
      writable: true,
      value,
    });
  }
  function dispose() {
    if (!originals.size) return;
    for (const [key, original] of originals) {
      if (original) Object.defineProperty(globalThis, key, original);
      else delete globalThis[key];
    }
    originals.clear();
    createUrl.mock.restore();
    revokeUrl.mock.restore();
  }
  t.after(dispose);

  await import(`../src/main.js?playback=${++opening}`);
  const firstWorker = workers[0];
  if (ready) firstWorker.emit('PACK_READY', firstWorker.messages[0]);
  return {
    element,
    workers,
    media,
    revoked,
    liveUrls,
    storageListeners,
    dispose,
    status: () => element('status').textContent,
    progress: () => element('progress').value,
    sentence: () => element('playbackSentence').textContent,
    close: () => lifecycle.dispatchEvent(new Event('pagehide')),
    async read(text) {
      element('textInput').value = text;
      element('textInput').press('input');
      await element('play').press();
      return workers.at(-1).speech.at(-1);
    },
  };
}

function audio(
  worker,
  job,
  sentence,
  { index = 0, count = 1, offsetSamples = 0, sentenceSamples = 4 } = {},
) {
  worker.emit('AUDIO', {
    jobId: job.jobId,
    index,
    count,
    sentence,
    offsetSamples,
    sentenceSamples,
    sampleRate: 4,
    samples: new Float32Array(4).buffer,
  });
}

test('odtwarza fragmenty po kolei i kończy po ostatnim słyszalnym fragmencie', async (t) => {
  const panel = await openPanel(t);
  const job = await panel.read('Pierwsze zdanie. Drugie zdanie.');
  ok(Number.isSafeInteger(job.jobId));
  const [worker] = panel.workers;
  audio(worker, job, 'Pierwsze zdanie.', { count: 2 });
  audio(worker, job, 'Drugie zdanie.', { index: 1, count: 2 });
  worker.emit('DONE', { jobId: job.jobId });

  equal(panel.sentence(), 'Pierwsze zdanie.');
  equal(panel.progress(), 0);
  equal(panel.media.length, 1);
  doesNotMatch(panel.status(), /Zakończono/u);
  const firstUrl = panel.media[0].src;
  panel.media[0].finish();
  equal(panel.sentence(), 'Drugie zdanie.');
  equal(panel.progress(), 50);
  deepEqual(panel.revoked, [firstUrl]);
  doesNotMatch(panel.status(), /Zakończono/u);
  panel.media[1].finish();
  equal(panel.status(), 'Zakończono');
  equal(panel.progress(), 100);
  equal(panel.liveUrls.size, 0);
});

test('pauza zachowuje zdanie, plik i pozycję wewnątrz jego kolejnego fragmentu', async (t) => {
  const panel = await openPanel(t);
  match(progressMarkup, /aria-label="Postęp odsłuchu"/u);
  match(
    markup,
    /<button\s+id="pause"[^>]*>[^<]*<\/button>\s*<button\s+id="play"[^>]*>[^<]*<\/button>\s*<button\s+id="stop"/u,
  );
  const job = await panel.read('Długie zdanie.');
  const [worker] = panel.workers;
  audio(worker, job, 'Długie zdanie.', { sentenceSamples: 8 });
  panel.media[0].advance(0.5);
  equal(panel.progress(), 25);
  panel.media[0].finish();
  match(panel.status(), /Przygotowywanie/u);
  audio(worker, job, 'Długie zdanie.', {
    offsetSamples: 4,
    sentenceSamples: 8,
  });
  const part = panel.media[1];
  part.advance(0.25);
  const url = part.src;
  equal(panel.progress(), 62.5);
  panel.element('pause').press();
  worker.emit('DONE', { jobId: job.jobId });
  equal(part.paused, true);
  equal(panel.status(), 'Pauza · Zdanie 1 z 1');
  equal(panel.sentence(), 'Długie zdanie.');
  equal(panel.element('pause').textContent, 'Wznów');
  equal(panel.element('play').textContent, 'Dodaj do kolejki');
  equal(panel.element('stop').disabled, false);
  equal(panel.progress(), 62.5);
  equal(part.src, url);
  panel.element('pause').press();
  equal(part.currentTime, 0.25);
  equal(part.plays, 2);
  equal(part.src, url);
});

test('Stop odrzuca spóźnione zdarzenia workera, audio i odrzuconą obietnicę odtwarzania', async (t) => {
  const panel = await openPanel(t, { deferPlay: true });
  const oldJob = await panel.read('Zatrzymany tekst.');
  const [oldWorker] = panel.workers;
  audio(oldWorker, oldJob, 'Zatrzymany tekst.');
  const [oldPart] = panel.media;
  const lateWorker = oldWorker.onmessage;
  await panel.read('Porzucona kolejka.');
  panel.element('stop').press();
  equal(oldWorker.terminated, true);
  equal(oldPart.paused, true);
  equal(panel.liveUrls.size, 0);
  equal(panel.progress(), 0);
  const newJob = await panel.read('Nowy tekst.');
  notEqual(newJob.jobId, oldJob.jobId);
  const freshWorker = panel.workers.at(-1);
  audio(freshWorker, newJob, 'Nowy tekst.');
  equal(panel.media.length, 2);
  const currentStatus = panel.status();
  lateWorker({
    data: {
      type: 'AUDIO',
      jobId: oldJob.jobId,
      samples: new Float32Array(4).buffer,
    },
  });
  lateWorker({ data: { type: 'DONE', jobId: oldJob.jobId } });
  freshWorker.emit('ERROR', { jobId: oldJob.jobId, text: 'Spóźniony błąd' });
  oldPart.rejectPlay(new Error('Spóźniona obietnica'));
  oldPart.finish();
  await Promise.resolve();
  equal(panel.progress(), 0);
  equal(panel.status(), currentStatus);
  equal(panel.media.length, 2);
  deepEqual(
    freshWorker.speech.map(({ text }) => text),
    ['Nowy tekst.'],
  );
});

test('zamknięcie podczas przygotowania, odtwarzania lub pauzy usuwa sesję i przywraca gotowość oraz ustawienia', async (t) => {
  for (const phase of ['przygotowanie głosów', 'odtwarzanie', 'pauza']) {
    const playing = phase !== 'przygotowanie głosów';
    const panel = await openPanel(t, { ready: playing });
    const [worker] = panel.workers;
    const lateWorker = worker.onmessage;
    let job;
    if (playing) {
      job = await panel.read('Prywatny tekst.');
      audio(worker, job, 'Prywatny tekst.');
      panel.media[0].advance(0.25);
      if (phase === 'pauza') panel.element('pause').press();
    } else {
      worker.emit('PACK_MISSING', worker.messages[0]);
      panel.element('preparePack').press();
      await panel.read('Prywatny tekst.');
    }

    panel.close();
    equal(worker.terminated, true, phase);
    equal(panel.liveUrls.size, 0, phase);
    equal(panel.storageListeners.size, 0, phase);
    equal(panel.progress(), 0, phase);
    equal(panel.sentence(), '', phase);
    equal(panel.element('textInput').value, '', phase);
    equal(panel.element('play').disabled, true, phase);
    if (playing) equal(panel.media[0].paused, true, phase);
    lateWorker({
      data: job
        ? { type: 'DONE', jobId: job.jobId }
        : { type: 'PACK_READY', requestId: worker.messages.at(-1).requestId },
    });
    if (playing) panel.media[0].finish();
    equal(panel.element('textInput').value, '', phase);
    equal(panel.element('play').disabled, true, phase);
    equal(panel.progress(), 0, phase);
    panel.dispose();

    const reopened = await openPanel(t);
    equal(reopened.element('textInput').value, '', phase);
    equal(reopened.element('packStatus').textContent, 'Gotowe offline', phase);
    equal(reopened.element('voice').value, 'marta', phase);
    equal(reopened.element('speed').value, '1.15', phase);
    equal(reopened.progress(), 0, phase);
    equal(reopened.media.length, 0, phase);
    equal(reopened.workers[0].speech.length, 0, phase);
    reopened.close();
    reopened.dispose();
  }
});

test('manualna kolejka zachowuje kolejność i kończy po końcu ostatniego tekstu', async (t) => {
  const panel = await openPanel(t);
  const first = await panel.read('Najpierw.');
  const [worker] = panel.workers;
  await panel.read('Potem.');
  await panel.read('Na końcu.');
  equal(panel.element('play').textContent, 'Dodaj do kolejki');
  for (const [index, sentence] of [
    'Najpierw.',
    'Potem.',
    'Na końcu.',
  ].entries()) {
    const queued = worker.speech[index];
    equal(queued.text, sentence);
    if (index) notEqual(queued.jobId, first.jobId);
    audio(worker, queued, sentence);
    worker.emit('DONE', { jobId: queued.jobId });
    equal(panel.sentence(), sentence);
    doesNotMatch(panel.status(), /Zakończono/u);
    panel.media[index].finish();
  }
  deepEqual(
    worker.speech.map(({ text }) => text),
    ['Najpierw.', 'Potem.', 'Na końcu.'],
  );
  equal(panel.status(), 'Zakończono');
});

for (const [packState, fields, action, message] of [
  ['missing', {}, 'Pobierz polskie głosy · 24 MB', ''],
  [
    'error',
    { code: 'invalid', retryable: true },
    'Spróbuj ponownie',
    'Nie udało się sprawdzić plików polskich głosów. Ponów pobieranie.',
  ],
]) {
  test(`utrata pakietu po zatrzymaniu pokazuje akcję „${action}” i zachowuje tekst`, async (t) => {
    const panel = await openPanel(t);
    await panel.read('Zatrzymany tekst.');
    panel.element('stop').press();
    const draft = 'Prywatny szkic do ponownego odczytu.';
    const job = await panel.read(draft);
    const [oldWorker, worker] = panel.workers;
    equal(oldWorker.terminated, true);
    worker.emit('ERROR', { jobId: job.jobId, packState, ...fields });

    equal(panel.element('textInput').value, draft);
    equal(panel.element('play').disabled, true);
    equal(panel.element('stop').disabled, true);
    equal(panel.element('packError').textContent, message);
    doesNotMatch(panel.element('packStatus').textContent, /Gotowe offline/u);
    const prepare = panel.element('preparePack');
    equal(prepare.hidden, false);
    equal(prepare.textContent, action);
    prepare.press();
    const retryWorker = panel.workers.at(-1);
    const retry = retryWorker.messages.at(-1);
    equal(retry.type, 'PREPARE_PACK');
    retryWorker.emit('PACK_READY', retry);
    equal(panel.element('play').disabled, false);
    equal(panel.element('textInput').value, draft);
    await panel.element('play').press();
    equal(retryWorker.speech.at(-1).text, draft);
  });
}

test('błąd syntezy zwalnia dźwięk bieżącego tekstu i czyta pozostałe teksty z kolejki', async (t) => {
  const panel = await openPanel(t);
  const failed = await panel.read('Tekst z błędem syntezy.');
  const [worker] = panel.workers;
  audio(worker, failed, 'Pierwsze zdanie.', { count: 2 });
  audio(worker, failed, 'Porzucone zdanie.', { index: 1, count: 2 });
  const [failedPart] = panel.media;
  const failedUrl = failedPart.src;
  await panel.read('Następny tekst.');
  await panel.read('Ostatni tekst.');

  worker.emit('ERROR', {
    jobId: failed.jobId,
    text: 'Nie udało się wygenerować mowy.',
  });
  match(
    panel.status(),
    /Błąd generowania mowy: Nie udało się wygenerować mowy\./u,
  );
  equal(panel.element('packStatus').textContent, 'Gotowe offline');
  equal(failedPart.paused, true);
  deepEqual(panel.revoked, [failedUrl]);
  equal(panel.liveUrls.size, 0);
  equal(panel.progress(), 0);
  equal(panel.sentence(), '');

  const next = worker.speech[1];
  equal(next.text, 'Następny tekst.');
  audio(worker, failed, 'Spóźnione zdanie.');
  equal(panel.media.length, 1);
  audio(worker, next, next.text);
  worker.emit('DONE', { jobId: next.jobId });
  equal(panel.sentence(), 'Następny tekst.');
  panel.media[1].finish();
  const last = worker.speech[2];
  equal(last.text, 'Ostatni tekst.');
  audio(worker, last, last.text);
  worker.emit('DONE', { jobId: last.jobId });
  panel.media[2].finish();
  equal(panel.status(), 'Zakończono');
  equal(panel.liveUrls.size, 0);
  deepEqual(
    worker.speech.map(({ text }) => text),
    ['Tekst z błędem syntezy.', 'Następny tekst.', 'Ostatni tekst.'],
  );
});

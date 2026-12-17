import assert from 'node:assert/strict';
import { test } from 'node:test';

const assetUrls = {
  config: 'https://huggingface.co/lion-ai/wilga/resolve/main/pl/config.json',
  frontend:
    'https://huggingface.co/lion-ai/wilga/resolve/main/web/wilga_pl.wasm',
  model: 'https://huggingface.co/lion-ai/wilga/resolve/main/pl/model.onnx',
};
const voices = ['dorota', 'marta', 'zosia', 'nela', 'tomasz', 'kuba', 'jerzy'];
const config = {
  voices,
  default_voice: 'dorota',
  sample_rate: 24000,
  max_tokens: 80,
  max_frames: 500,
};
let workerNumber = 0;

async function fixture(t) {
  const stores = new Map();
  const requests = [];
  const assetResponses = {
    [assetUrls.config]: () => Response.json(config),
    [assetUrls.frontend]: () => new Response(Uint8Array.of(1)),
    [assetUrls.model]: () => new Response(Uint8Array.of(2)),
  };
  const state = {
    offline: false,
    quota: false,
    cacheDenied: false,
    validations: 0,
    spokenVoices: [],
    failingVoice: null,
  };
  function replace(object, key, value) {
    const previous = Object.getOwnPropertyDescriptor(object, key);
    Object.defineProperty(object, key, { configurable: true, value });
    t.after(() =>
      previous
        ? Object.defineProperty(object, key, previous)
        : delete object[key],
    );
  }
  replace(globalThis, 'caches', {
    async open(name) {
      if (!stores.has(name)) stores.set(name, new Map());
      const entries = stores.get(name);
      return {
        async match(url) {
          return entries.get(url)?.clone();
        },
        async put(url, response) {
          if (state.quota)
            throw new DOMException('Limit', 'QuotaExceededError');
          if (state.cacheDenied)
            throw new DOMException(
              'Entry already exists.',
              'InvalidAccessError',
            );
          const bytes = await response.arrayBuffer();
          entries.set(url, new Response(bytes, { headers: response.headers }));
        },
      };
    },
    async match(url, { cacheName }) {
      return stores.get(cacheName)?.get(url)?.clone();
    },
  });
  let savedPack;
  const NativeResponse = Response;
  replace(
    globalThis,
    'Response',
    class extends NativeResponse {
      async blob() {
        const contentType = this.headers.get('content-type');
        if (!contentType?.startsWith('multipart/form-data;'))
          return super.blob();
        // Chromium uses a mixed-case boundary and Blob normalizes the MIME type.
        const boundary = contentType.split('boundary=')[1];
        const chromeBoundary = '----WebKitFormBoundaryWilgaTest';
        return new Blob(
          [(await this.text()).replaceAll(boundary, chromeBoundary)],
          {
            type: contentType.replace(boundary, chromeBoundary),
          },
        );
      }
    },
  );
  replace(globalThis, 'indexedDB', {
    open() {
      const request = {};
      queueMicrotask(() => {
        request.result = {
          close() {},
          transaction() {
            const transaction = {
              objectStore() {
                return {
                  get: () => ({ result: structuredClone(savedPack) }),
                  put(pack) {
                    savedPack = structuredClone(pack);
                    return {};
                  },
                };
              },
            };
            queueMicrotask(() => transaction.oncomplete());
            return transaction;
          },
        };
        request.onsuccess();
      });
      return request;
    },
  });
  const locks = new Map();
  replace(navigator, 'locks', {
    request(name, callback) {
      const pending = (locks.get(name) ?? Promise.resolve()).then(callback);
      locks.set(
        name,
        pending.catch(() => {}),
      );
      return pending;
    },
  });
  replace(globalThis, 'fetch', async (url) => {
    requests.push(url);
    if (state.offline) throw new TypeError('Offline');
    assert.ok(assetResponses[url], `Nieoczekiwany adres: ${url}`);
    return assetResponses[url]();
  });
  replace(WebAssembly, 'instantiate', async (bytes) => {
    assert.deepEqual([...bytes], [1]);
    const memory = new WebAssembly.Memory({ initial: 1 });
    const encoder = new TextEncoder();
    const result = (value) => {
      const bytes = new Uint8Array(memory.buffer, 1024);
      bytes.fill(0);
      bytes.set(encoder.encode(JSON.stringify(value)));
      return 1024;
    };
    return {
      instance: {
        exports: {
          memory,
          alloc: () => 0,
          free_string() {},
          phonemize: () => result({ ids: [1], stress: [0] }),
          normalize: () => result({ text: 'Dzień dobry.' }),
        },
      },
    };
  });
  const wasmEnvironment = {};
  replace(globalThis, 'ort', {
    env: { wasm: wasmEnvironment },
    Tensor: class {
      constructor(type, data) {
        this.data = data;
      }
    },
    InferenceSession: {
      async create(bytes) {
        assert.deepEqual([...bytes], [2]);
        assert.equal(
          wasmEnvironment.wasmPaths,
          'chrome-extension://fixture/vendor/ort/',
        );
        assert.equal(wasmEnvironment.numThreads, 1);
        state.validations++;
        return {
          inputNames: [
            'tokens',
            'stress',
            'voice',
            'speed',
            'pitch_shift',
            'pitch_range',
          ],
          outputNames: ['durations', 'audio'],
          async run(input) {
            const voice = Number(input.voice.data[0]);
            state.spokenVoices.push(voice);
            if (voice === state.failingVoice)
              throw new Error('Nieobsługiwany indeks głosu.');
            return {
              durations: { data: [1] },
              audio: { data: new Float32Array([0.25]) },
            };
          },
          async release() {},
        };
      },
    },
  });
  replace(globalThis, 'self', undefined);

  async function startWorker() {
    const messages = [];
    const worker = {
      location: new URL('chrome-extension://fixture/assets/tts.worker.js'),
      postMessage: (message, transfer) => messages.push({ message, transfer }),
    };
    Object.defineProperty(globalThis, 'self', {
      configurable: true,
      value: worker,
    });
    await import(`../src/tts.worker.js?fixture=${++workerNumber}`);
    return {
      async send(type, requestId, payload) {
        const start = messages.length;
        await worker.onmessage({ data: { type, requestId, ...payload } });
        return messages
          .slice(start)
          .filter(({ message }) => message.requestId === requestId);
      },
    };
  }
  return { state, requests, stores, assetResponses, startWorker };
}

function types(results, requestId) {
  for (const { message } of results) assert.equal(message.requestId, requestId);
  return results.map(({ message }) => message.type);
}

function retryable(results, requestId, code) {
  assert.equal(types(results, requestId).at(-1), 'PACK_ERROR');
  assert.equal(results.at(-1).message.code, code);
  assert.equal(results.at(-1).message.retryable, true);
  assert.ok(results.at(-1).message.text);
}

function deferred() {
  let resolve;
  const promise = new Promise((release) => {
    resolve = release;
  });
  return { promise, resolve };
}

test('czyta z zapisu zapasowego po restarcie, gdy Cache Storage odrzuca poprawny pakiet', async (t) => {
  const { state, requests, startWorker } = await fixture(t);
  state.cacheDenied = true;
  const initial = await startWorker();
  assert.equal(
    types(await initial.send('PREPARE_PACK', 1), 1).at(-1),
    'PACK_READY',
  );

  state.offline = true;
  requests.length = 0;
  const restarted = await startWorker();
  assert.deepEqual(types(await restarted.send('CHECK_PACK', 2), 2), [
    'PACK_VALIDATING',
    'PACK_READY',
  ]);
  const speech = await restarted.send('SPEAK', undefined, {
    text: 'Nowa próba.',
    voice: 'marta',
  });
  assert.equal(speech.at(-1).message.type, 'DONE');
  assert.deepEqual(requests, []);
});

test('sprawdza pełny zapis i czyta nowy tekst siedmioma głosami po restarcie offline', async (t) => {
  const { state, requests, startWorker } = await fixture(t);
  const initial = await startWorker();
  const prepared = types(await initial.send('PREPARE_PACK', 1), 1);
  assert.ok(prepared.includes('PACK_DOWNLOAD'));
  assert.deepEqual(prepared.slice(-2), ['PACK_VALIDATING', 'PACK_READY']);
  assert.deepEqual(requests.toSorted(), Object.values(assetUrls).toSorted());

  state.offline = true;
  requests.length = 0;
  const restarted = await startWorker();
  assert.deepEqual(types(await restarted.send('CHECK_PACK', 2), 2), [
    'PACK_VALIDATING',
    'PACK_READY',
  ]);
  assert.equal(state.validations, 2);
  state.spokenVoices.length = 0;
  for (const voice of voices) {
    const events = await restarted.send('SPEAK', undefined, {
      text: 'Nowy tekst po restarcie.',
      voice,
    });
    const audio = events.find(({ message }) => message.type === 'AUDIO');
    assert.deepEqual([...new Float32Array(audio.message.samples)], [0.25]);
    assert.deepEqual(audio.transfer, [audio.message.samples]);
    assert.equal(events.at(-1).message.type, 'DONE');
  }
  assert.deepEqual(state.spokenVoices, [0, 1, 2, 3, 4, 5, 6]);
  assert.deepEqual(requests, []);
});

test('nie używa sieci do sprawdzenia częściowego zapisu ani uruchomienia syntezy', async (t) => {
  const { requests, stores, startWorker } = await fixture(t);
  stores.set(
    'wilga-pl-pack-v1',
    new Map([[assetUrls.model, new Response(Uint8Array.of(2))]]),
  );
  const worker = await startWorker();
  assert.deepEqual(types(await worker.send('CHECK_PACK', 1), 1), [
    'PACK_MISSING',
  ]);
  const speech = await worker.send('SPEAK', undefined, {
    text: 'Nieprzygotowana synteza.',
  });
  assert.deepEqual(
    speech.map(({ message }) => message.type),
    ['ERROR'],
  );
  assert.equal(speech[0].message.packState, 'missing');
  assert.deepEqual(requests, []);
});

test('nie zapisuje pobranego pakietu, jeśli głos inny niż domyślny nie działa', async (t) => {
  const { state, requests, startWorker } = await fixture(t);
  state.failingVoice = voices.indexOf('jerzy');
  const worker = await startWorker();
  const events = await worker.send('PREPARE_PACK', 1);
  retryable(events, 1, 'invalid');
  assert.ok(!types(events, 1).includes('PACK_READY'));

  state.offline = true;
  requests.length = 0;
  const restarted = await startWorker();
  assert.deepEqual(types(await restarted.send('CHECK_PACK', 2), 2), [
    'PACK_MISSING',
  ]);
  assert.deepEqual(requests, []);
});

test('odrzuca zapisany pakiet bez dostępu do sieci, jeśli głos inny niż domyślny nie działa', async (t) => {
  const { state, requests, startWorker } = await fixture(t);
  const worker = await startWorker();
  assert.deepEqual(types(await worker.send('PREPARE_PACK', 1), 1).slice(-2), [
    'PACK_VALIDATING',
    'PACK_READY',
  ]);

  state.failingVoice = voices.indexOf('jerzy');
  state.offline = true;
  requests.length = 0;
  const restarted = await startWorker();
  const events = await restarted.send('CHECK_PACK', 2);
  retryable(events, 2, 'invalid');
  assert.deepEqual(types(events, 2), ['PACK_VALIDATING', 'PACK_ERROR']);
  assert.deepEqual(requests, []);
});

test('przerwany strumień nie publikuje gotowości ani częściowego pakietu', async (t) => {
  const { assetResponses, requests, startWorker } = await fixture(t);
  let deliveredChunk = false;
  assetResponses[assetUrls.model] = () =>
    new Response(
      new ReadableStream(
        {
          pull(controller) {
            if (deliveredChunk) {
              controller.error(new TypeError('Przerwany strumień'));
              return;
            }
            deliveredChunk = true;
            controller.enqueue(Uint8Array.of(2));
          },
        },
        { highWaterMark: 0 },
      ),
      { headers: { 'content-length': '2' } },
    );
  const worker = await startWorker();
  const events = await worker.send('PREPARE_PACK', 1);
  retryable(events, 1, 'download');
  assert.ok(
    events.some(
      ({ message }) =>
        message.type === 'PACK_DOWNLOAD' &&
        message.stage === 'model' &&
        message.fraction === 0.5,
    ),
  );
  assert.ok(!types(events, 1).includes('PACK_READY'));
  requests.length = 0;
  const restarted = await startWorker();
  assert.deepEqual(types(await restarted.send('CHECK_PACK', 2), 2), [
    'PACK_MISSING',
  ]);
  assert.deepEqual(requests, []);
});

test('odrzucony zapis z powodu limitu nie pozostawia gotowego pakietu', async (t) => {
  const { state, requests, startWorker } = await fixture(t);
  state.quota = true;
  const worker = await startWorker();
  const events = await worker.send('PREPARE_PACK', 1);
  retryable(events, 1, 'quota');
  assert.equal(state.validations, 1);
  assert.ok(!types(events, 1).includes('PACK_READY'));
  requests.length = 0;
  const restarted = await startWorker();
  assert.deepEqual(types(await restarted.send('CHECK_PACK', 2), 2), [
    'PACK_MISSING',
  ]);
  assert.deepEqual(requests, []);
});

test('odrzuca uszkodzone dane i współdzieli ponowienie podczas równoległego przygotowania', async (t) => {
  const { assetResponses, requests, startWorker } = await fixture(t);
  assetResponses[assetUrls.config] = () =>
    Response.json({ ...config, voices: voices.slice(1) });
  const worker = await startWorker();
  retryable(await worker.send('PREPARE_PACK', 1), 1, 'invalid');
  assert.deepEqual(types(await worker.send('CHECK_PACK', 2), 2), [
    'PACK_MISSING',
  ]);
  assetResponses[assetUrls.config] = () => Response.json(config);
  const modelRequested = deferred();
  const transferReleased = deferred();
  assetResponses[assetUrls.model] = async () => {
    modelRequested.resolve();
    await transferReleased.promise;
    return new Response(Uint8Array.of(2));
  };
  const peer = await startWorker();
  requests.length = 0;
  const first = worker.send('PREPARE_PACK', 3);
  const second = worker.send('PREPARE_PACK', 4);
  await modelRequested.promise;
  const check = await peer.send('CHECK_PACK', 5);
  const parallel = peer.send('PREPARE_PACK', 6);
  transferReleased.resolve();
  assert.deepEqual(types(check, 5), ['PACK_MISSING']);
  const results = await Promise.all([first, second, parallel]);
  for (const [index, id] of [3, 4, 6].entries()) {
    assert.deepEqual(types(results[index], id).slice(-2), [
      'PACK_VALIDATING',
      'PACK_READY',
    ]);
  }
  assert.deepEqual(requests.toSorted(), Object.values(assetUrls).toSorted());
});

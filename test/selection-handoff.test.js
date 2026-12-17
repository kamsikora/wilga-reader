import { deepEqual, equal, match } from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { samplesToWav } from '../src/wav.js';

const backgroundCode = readFileSync(
  new URL('../public/background.js', import.meta.url),
  'utf8',
);
const panelURL = new URL('../src/main.js', import.meta.url).href;
// VM wykonuje panel jako skrypt, więc koder trafia bezpośrednio do kontekstu.
const panelCode = readFileSync(new URL(panelURL), 'utf8')
  .replace("import { samplesToWav } from './wav.js';", '')
  .replace('import.meta.url', JSON.stringify(panelURL));
const flushEvents = () => new Promise((resolve) => setImmediate(resolve));

function event() {
  const listeners = new Set();
  return {
    addListener(listener) {
      listeners.add(listener);
    },
    removeListener(listener) {
      listeners.delete(listener);
    },
    emit(...args) {
      for (const listener of listeners) listener(...args);
    },
  };
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((success, failure) => {
    resolve = success;
    reject = failure;
  });
  return { promise, resolve, reject };
}

function createBrowser(t, reportsClose = true) {
  const clicked = event();
  const connected = event();
  const closed = event();
  const shown = event();
  const openings = [];
  const menuItems = [];
  const panels = [];
  const sessionWrites = [];
  const sessionChanged = event();
  let stored;
  let nextId = 0;
  let now = 100;
  const sidePanel = {
    onClosed: reportsClose ? closed : undefined,
    onOpened: reportsClose ? shown : undefined,
    open({ windowId }) {
      const request = deferred();
      openings.push({ windowId, ...request });
      return request.promise;
    },
  };
  const storage = {
    local: { get: async () => ({}) },
    session: {
      async set(value) {
        sessionWrites.push(value);
        stored = value.pendingText;
        sessionChanged.emit({ pendingText: { newValue: stored } }, 'session');
      },
      async get() {
        return { pendingText: stored };
      },
      async remove() {
        stored = undefined;
      },
    },
    onChanged: sessionChanged,
  };
  const panelURL = 'chrome-extension://wilga/sidepanel.html';
  const runtime = {
    getURL: () => panelURL,
    id: 'wilga',
    onInstalled: event(),
    onConnect: connected,
    async sendMessage(message) {
      for (const panel of panels) panel.messages.emit(message);
    },
  };
  t.mock.method(console, 'error', () => {});

  runInNewContext(backgroundCode, {
    chrome: {
      contextMenus: {
        onClicked: clicked,
        create: (item) => menuItems.push(item),
      },
      runtime,
      sidePanel,
      storage,
    },
    console,
    setTimeout,
    clearTimeout,
    crypto: { randomUUID: () => `id-${++nextId}` },
    performance: { timeOrigin: 0, now: () => now },
    Date: { now: () => now },
  });
  runtime.onInstalled.emit();

  return {
    menuItems,
    sessionWrites,
    navigate() {
      return ++now;
    },
    select(windowId, text) {
      const before = openings.length;
      clicked.emit(
        { menuItemId: 'wilga-read-selection', selectionText: text },
        { windowId },
      );
      equal(
        openings.length,
        before + 1,
        'sidePanel.open must be invoked synchronously',
      );
      return openings.at(-1);
    },
    openPanel(
      windowId,
      {
        ready = true,
        started = ++now,
        windowLookup = Promise.resolve({ id: windowId }),
      } = {},
    ) {
      const messages = event();
      const sent = [];
      const elements = new Map();
      const tabQueries = [];
      const pageHidden = event();
      let selectionText = '';
      let worker;
      const panel = { messages };
      panels.push(panel);

      function connect({ name }) {
        const panelPort = { name, onMessage: event(), onDisconnect: event() };
        const workerPort = {
          name,
          onMessage: event(),
          onDisconnect: event(),
          sender: { id: 'wilga', url: panelURL, frameId: 0 },
        };
        let live = true;
        function post(target, message) {
          if (!live) throw new Error('Port został rozłączony');
          queueMicrotask(() => {
            if (live) target.onMessage.emit(message);
          });
        }
        function disconnect(other) {
          if (!live) return;
          live = false;
          queueMicrotask(() => other.onDisconnect.emit());
        }
        panelPort.postMessage = (message) => post(workerPort, message);
        workerPort.postMessage = (message) => post(panelPort, message);
        panelPort.disconnect = () => disconnect(workerPort);
        workerPort.disconnect = () => disconnect(panelPort);
        connected.emit(workerPort);
        return panelPort;
      }

      runInNewContext(panelCode, {
        samplesToWav,
        document: {
          getElementById(id) {
            if (!elements.has(id))
              elements.set(id, {
                value: id === 'speed' ? '1' : id === 'voice' ? 'dorota' : '',
                textContent: '',
                classList: { toggle() {} },
                addEventListener(type, listener) {
                  this[type] = listener;
                },
                setAttribute() {},
                removeAttribute() {},
              });
            return elements.get(id);
          },
        },
        chrome: {
          runtime: { ...runtime, onMessage: messages, connect },
          sidePanel,
          storage,
          windows: { getCurrent: () => windowLookup },
          tabs: {
            async query(query) {
              tabQueries.push(structuredClone(query));
              return [
                {
                  id:
                    query.currentWindow || query.windowId === windowId
                      ? windowId
                      : 999,
                },
              ];
            },
          },
          scripting: {
            async executeScript({ target, func }) {
              if (target.tabId !== windowId) return [];
              const result = runInNewContext(`(${func.toString()})()`, {
                window: { getSelection: () => selectionText },
              });
              return [{ result }];
            },
          },
        },
        crypto: { randomUUID: () => `id-${++nextId}` },
        performance: { timeOrigin: started, now: () => now - started },
        Date: { now: () => now },
        AbortController,
        URL,
        console,
        addEventListener(type, fn) {
          if (type === 'pagehide') pageHidden.addListener(fn);
        },
        Worker: class {
          constructor() {
            worker = this;
          }
          postMessage(message) {
            sent.push(message);
            if (message.type === 'CHECK_PACK') {
              this.onmessage({
                data: {
                  type: ready ? 'PACK_READY' : 'PACK_MISSING',
                  requestId: message.requestId,
                },
              });
            }
          }
          terminate() {}
        },
      });

      return {
        elements,
        tabQueries,
        speech: () =>
          sent.filter(({ type }) => type === 'SPEAK').map(({ text }) => text),
        selectedText: (text) => {
          selectionText = text;
        },
        ready() {
          const request = sent.findLast(({ type }) => type === 'PREPARE_PACK');
          worker.onmessage({
            data: { type: 'PACK_READY', requestId: request.requestId },
          });
        },
        close() {
          pageHidden.emit();
        },
      };
    },
    reportShown(windowId) {
      shown.emit({ windowId, path: '/sidepanel.html' });
    },
    reportClose(windowId) {
      closed.emit({ windowId, path: '/sidepanel.html' });
    },
  };
}

test('menu uruchamia gotowy panel w oknie źródłowym po połączeniu, a przycisk źródła tworzy tylko podgląd', async (t) => {
  const browser = createBrowser(t);
  equal(browser.menuItems[0].title, 'Czytaj zaznaczenie');
  const opening = browser.select(14, 'Przeczytaj od razu');
  const started = browser.navigate();
  browser.navigate();
  opening.resolve();
  await flushEvents();
  const panel = browser.openPanel(14, { started });
  await flushEvents();
  equal(panel.elements.get('textInput').value, 'Przeczytaj od razu');
  deepEqual(panel.speech(), ['Przeczytaj od razu']);
  deepEqual(browser.sessionWrites, []);

  panel.selectedText('Edytowalne zaznaczenie');
  await panel.elements.get('pasteSelection').click();
  equal(panel.elements.get('textInput').value, 'Edytowalne zaznaczenie');
  equal(panel.elements.get('wordCount').textContent, '2 słów');
  deepEqual(panel.speech(), ['Przeczytaj od razu']);
  deepEqual(panel.tabQueries, [{ active: true, currentWindow: true }]);
  panel.selectedText('');
  await panel.elements.get('pasteSelection').click();
  match(panel.elements.get('sourceError').textContent, /Wklej tekst/u);
  equal(panel.elements.get('textInput').value, 'Edytowalne zaznaczenie');

  const delayedOpening = browser.select(15, 'Panel pokazany po otwarciu');
  delayedOpening.resolve();
  await flushEvents();
  browser.reportShown(15);
  await flushEvents();
  const laterPanel = browser.openPanel(15);
  await flushEvents();
  deepEqual(laterPanel.speech(), ['Panel pokazany po otwarciu']);
});

test('zaznaczenie czeka w panelu na przygotowanie głosów i trafia do kolejki tylko raz', async (t) => {
  const browser = createBrowser(t);
  const opening = browser.select(22, 'Tekst podczas pobierania');
  const panel = browser.openPanel(22, { ready: false });
  await flushEvents();
  equal(panel.elements.get('textInput').value, '');
  opening.resolve();
  await flushEvents();
  equal(panel.elements.get('textInput').value, 'Tekst podczas pobierania');
  equal(panel.elements.get('play').disabled, true);
  deepEqual(panel.speech(), []);
  panel.elements.get('preparePack').click();
  panel.ready();
  panel.ready();
  await flushEvents();
  deepEqual(panel.speech(), ['Tekst podczas pobierania']);
});

test('przeplatane polecenia w dwóch oknach trafiają wyłącznie do właściwych paneli', async (t) => {
  const browser = createBrowser(t);
  const first = browser.select(31, 'Z pierwszego okna');
  const second = browser.select(32, 'Z drugiego okna');
  const panelB = browser.openPanel(32);
  const panelA = browser.openPanel(31);
  await flushEvents();
  second.resolve();
  await flushEvents();
  deepEqual(panelB.speech(), ['Z drugiego okna']);
  deepEqual(panelA.speech(), []);
  first.resolve();
  await flushEvents();
  deepEqual(panelA.speech(), ['Z pierwszego okna']);
  deepEqual(panelB.speech(), ['Z drugiego okna']);
});

test('zamknięcie przed potwierdzeniem i spóźniona odmowa nie wznawiają starego zaznaczenia', async (t) => {
  for (const reportsClose of [true, false]) {
    const browser = createBrowser(t, reportsClose);
    const old = browser.select(40, 'Porzucony tekst');
    const windowLookup = deferred();
    const closingPanel = browser.openPanel(40, {
      windowLookup: windowLookup.promise,
    });
    old.resolve();
    await flushEvents();
    closingPanel.close();
    if (reportsClose) browser.reportClose(40);
    windowLookup.resolve({ id: 40 });
    await flushEvents();
    const reopened = browser.openPanel(40);
    await flushEvents();
    equal(reopened.elements.get('textInput').value, '');
    deepEqual(reopened.speech(), []);

    const failed = browser.select(40, 'Odmowa');
    const newer = browser.select(40, 'Nowsze zaznaczenie');
    newer.resolve();
    failed.reject(new Error('Brak dostępu'));
    await flushEvents();
    deepEqual(reopened.speech(), ['Nowsze zaznaczenie']);
    reopened.close();
    const after = browser.openPanel(40);
    await flushEvents();
    equal(after.elements.get('textInput').value, '');
    deepEqual(after.speech(), []);

    const disconnected = browser.select(40, 'Rozłączony panel');
    after.close();
    await flushEvents();
    disconnected.resolve();
    await flushEvents();
    const afterDisconnect = browser.openPanel(40);
    await flushEvents();
    equal(afterDisconnect.elements.get('textInput').value, '');
    deepEqual(afterDisconnect.speech(), []);
  }
});

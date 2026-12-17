import { equal, match, doesNotMatch } from 'node:assert/strict';
import { test } from 'node:test';

async function openPanel(t, id) {
  const elements = new Map();
  let articleText = '';
  let pageDenied = false;
  const messages = [];

  globalThis.document = {
    title: 'Artykuł testowy',
    getElementById(id) {
      if (!elements.has(id)) {
        elements.set(id, {
          value: '',
          textContent: '',
          classList: { toggle() {} },
          setAttribute() {},
          removeAttribute() {},
          addEventListener(type, listener) {
            this[type] = listener;
          },
        });
      }
      return elements.get(id);
    },
    querySelectorAll(selector) {
      return selector === 'article' ? [{ innerText: articleText }] : [];
    },
  };
  globalThis.chrome = {
    tabs: { query: async () => [{ id: 1 }] },
    scripting: {
      async executeScript({ func }) {
        if (pageDenied) throw new Error('Dostęp do karty został zabroniony');
        return [{ result: func() }];
      },
    },
    storage: {
      local: { get: async () => ({}) },
      session: { get: async () => ({}) },
      onChanged: { addListener() {} },
    },
  };
  globalThis.Worker = class {
    postMessage(message) {
      messages.push(message);
      if (message.type === 'CHECK_PACK') {
        this.onmessage({
          data: { type: 'PACK_READY', requestId: message.requestId },
        });
      }
    }
  };
  t.after(() => {
    delete globalThis.document;
    delete globalThis.chrome;
    delete globalThis.Worker;
  });

  await import(`../src/main.js?article=${id}`);
  return {
    elements,
    messages,
    setArticleText(value) {
      articleText = value;
    },
    denyAccess() {
      pageDenied = true;
    },
    panelText: () =>
      [...elements.values()].map(({ textContent }) => textContent).join('\n'),
  };
}

test('panel ostrzega, gdy wczytał tylko część artykułu', async (t) => {
  const { elements, messages, setArticleText, panelText } = await openPanel(
    t,
    'clipped',
  );
  const keptText = 'a'.repeat(100_000);
  setArticleText(keptText + 'b');
  await elements.get('readPage').click();

  equal(elements.get('textInput').value, keptText);
  match(panelText(), /Wczytano część artykułu/u);
  match(panelText(), /Czytaj fragment/u);
  equal(
    messages.some((message) => message.type === 'SPEAK'),
    false,
  );

  const textInput = elements.get('textInput');
  textInput.value = 'Cały artykuł';
  textInput.input();
  equal(elements.get('charCount').textContent, '12 znaków');
  equal(elements.get('wordCount').textContent, '2 słów');
  doesNotMatch(panelText(), /Wczytano część artykułu/u);
  equal(elements.get('play').textContent, 'Czytaj');
});

test('tytuł i pełny podgląd tekstu o długości dokładnie 100 000 znaków', async (t) => {
  const { elements, setArticleText, panelText, messages } = await openPanel(
    t,
    'limit',
  );
  const text = 'za '.repeat(33_333) + 'x';
  setArticleText(text);
  await elements.get('readPage').click();

  equal(elements.get('textInput').value, text);
  equal(
    elements.get('charCount').textContent,
    `${text.length.toLocaleString('pl-PL')} znaków`,
  );
  equal(
    elements.get('wordCount').textContent,
    `${(33_334).toLocaleString('pl-PL')} słów`,
  );
  match(panelText(), /Wczytano: Artykuł testowy/u);
  doesNotMatch(panelText(), /Wczytano część artykułu|Czytaj fragment/u);
  equal(elements.get('play').textContent, 'Czytaj');
  equal(elements.get('play').disabled, false);
  equal(
    messages.some((message) => message.type === 'SPEAK'),
    false,
  );
});

test('pusta albo niedostępna strona wskazuje wklejenie i zachowuje treść pola', async (t) => {
  const { elements, messages, denyAccess, panelText } = await openPanel(
    t,
    'unavailable',
  );
  const textInput = elements.get('textInput');
  for (const existingText of ['', 'Moja notatka']) {
    if (existingText) denyAccess();
    textInput.value = existingText;
    textInput.input();
    await elements.get('readPage').click();

    match(
      panelText(),
      /Nie udało się wczytać strony\. Wklej tekst, aby go odsłuchać/u,
    );
    equal(textInput.value, existingText);
    equal(elements.get('play').disabled, !existingText);
    equal(
      messages.some((message) => message.type === 'SPEAK'),
      false,
    );
  }
});

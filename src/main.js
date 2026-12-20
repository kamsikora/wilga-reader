import { samplesToWav } from './wav.js';

const $ = (id) => document.getElementById(id);
const textInput = $('textInput');
const clippedNotice = 'Wczytano część artykułu. Możesz wkleić całość.';
const panelListeners = new AbortController();
const extension = globalThis.chrome;
const settingsStorage = extension?.storage?.local;
const canReadActiveTab = Boolean(
  extension?.tabs?.query && extension?.scripting?.executeScript,
);
let selectionPort;
let worker;
const queue = [];
const speechJobs = [];
let currentJob = null;
let activePart = null;
let generation = 0;
let nextJobId = 0;
let closed = false;
let settingsLoaded = false;
let packState = 'checking';
let packRequestId = 0;
let packRequest = null;
let clippedPreview = false;
let sourceRevision = 0;

function listen(id, type, listener) {
  $(id).addEventListener(type, listener, { signal: panelListeners.signal });
}

function setStatus(text, active = false) {
  if ($('status').textContent !== text) $('status').textContent = text;
  $('statusDot').hidden = !text;
  $('statusDot').classList.toggle('active', active);
}
function setSourceStatus(text = '', error = '') {
  $('sourceStatus').textContent = text;
  $('sourceError').textContent = error;
}
function updateCounts() {
  const value = textInput.value;
  $('charCount').textContent = `${value.length.toLocaleString('pl-PL')} znaków`;
  const words = value.trim() ? value.trim().split(/\s+/u).length : 0;
  $('wordCount').textContent = `${words.toLocaleString('pl-PL')} słów`;
}
function updateControls() {
  const ready = !closed && packState === 'ready';
  const busy = currentJob !== null || speechJobs.length > 0;
  const paused = activePart?.paused === true;
  const pause = $('pause');
  const stop = $('stop');
  const returnFocus =
    !closed &&
    !busy &&
    (document.activeElement === pause || document.activeElement === stop);
  const canPause = ready && activePart?.started === true;
  $('play').disabled = !ready || !textInput.value.trim();
  $('play').textContent =
    ready && busy
      ? 'Dodaj do kolejki'
      : clippedPreview
        ? 'Czytaj fragment'
        : 'Czytaj';
  // Zachowaj fokus na pauzie podczas krótkiej przerwy między fragmentami.
  pause.disabled =
    !canPause && (!ready || !currentJob || document.activeElement !== pause);
  pause.setAttribute('aria-disabled', String(!canPause));
  pause.textContent = paused ? 'Wznów' : 'Pauza';
  $('playbackActions').classList.toggle('playback-paused', paused);
  stop.disabled = !ready || !busy;
  if (returnFocus) ($('play').disabled ? textInput : $('play')).focus();
}

function showPlaybackPosition(value, sentence = '') {
  $('progress').value = value;
  $('playbackSentence').hidden = !sentence;
  if ($('playbackSentence').textContent !== sentence)
    $('playbackSentence').textContent = sentence;
}

function releasePart() {
  if (!activePart) return;
  const { audio, url, listeners } = activePart;
  activePart = null;
  listeners.abort();
  audio.pause();
  audio.removeAttribute('src');
  audio.load();
  URL.revokeObjectURL(url);
}

function updateAudiblePosition(part, ended = false) {
  const {
    audio,
    index,
    count,
    sentence,
    offsetSamples,
    sentenceSamples,
    sampleRate,
    partSamples,
  } = part;
  const heard = ended
    ? partSamples
    : Math.min(partSamples, audio.currentTime * sampleRate);
  const position =
    ((index + (offsetSamples + heard) / sentenceSamples) / count) * 100;
  showPlaybackPosition(position, sentence);
}

function playMedia(part) {
  const attempt = ++part.attempt;
  part.audio.play().catch((error) => {
    if (activePart === part && part.attempt === attempt) {
      stopPlayback(`Nie można odtworzyć audio: ${error.message}`);
    }
  });
}

function playPart({
  samples,
  sampleRate,
  index,
  count,
  sentence,
  offsetSamples,
  sentenceSamples,
}) {
  // Każdy fragment ma własny element, aby opóźnione zdarzenie nie dotyczyło nowego źródła.
  const audio = new Audio();
  const pcm = new Float32Array(samples);
  const url = URL.createObjectURL(samplesToWav(pcm, sampleRate));
  const listeners = new AbortController();
  const part = {
    audio,
    url,
    listeners,
    index,
    count,
    sentence,
    offsetSamples,
    sentenceSamples,
    sampleRate,
    partSamples: pcm.length,
    started: false,
    paused: false,
    attempt: 0,
  };
  activePart = part;
  const position = `Zdanie ${index + 1} z ${count}`;
  const options = { signal: listeners.signal };
  audio.addEventListener(
    'playing',
    () => {
      if (activePart !== part || part.paused || audio.paused) return;
      part.started = true;
      updateAudiblePosition(part);
      setStatus(`Odtwarzanie · ${position}`, true);
      updateControls();
    },
    options,
  );
  audio.addEventListener(
    'timeupdate',
    () => {
      if (activePart === part && part.started && !part.paused)
        updateAudiblePosition(part);
    },
    options,
  );
  audio.addEventListener(
    'waiting',
    () => {
      if (activePart === part && !part.paused)
        setStatus('Przygotowywanie dźwięku…', true);
    },
    options,
  );
  audio.addEventListener(
    'ended',
    () => {
      if (activePart !== part || !audio.ended) return;
      updateAudiblePosition(part, true);
      releasePart();
      advancePlayback();
    },
    options,
  );
  audio.addEventListener(
    'error',
    () => {
      if (activePart === part) {
        stopPlayback(
          `Nie można odtworzyć audio: ${audio.error?.message || 'Błąd odczytu dźwięku.'}`,
        );
      }
    },
    options,
  );
  audio.src = url;
  setStatus('Przygotowywanie dźwięku…', true);
  updateControls();
  playMedia(part);
}

function advancePlayback() {
  if (activePart) return;
  if (queue.length) {
    playPart(queue.shift());
  } else if (currentJob.done) {
    currentJob = null;
    if (speechJobs.length) startNextJob();
    else {
      showPlaybackPosition(100);
      setStatus('Zakończono');
      updateControls();
    }
  } else {
    setStatus('Przygotowywanie dźwięku…', true);
    updateControls();
  }
}
function ensureWorker() {
  if (worker) return;
  const instance = (worker = new Worker(
    new URL('./tts.worker.js', import.meta.url),
    { type: 'module' },
  ));
  instance.onmessage = ({ data }) => {
    if (closed || worker !== instance) return;
    if (data?.type?.startsWith('PACK_')) {
      handlePackMessage(data);
      return;
    }
    if (data?.jobId !== currentJob?.id || !currentJob || currentJob.done)
      return;
    if (data.type === 'AUDIO') {
      queue.push(data);
      advancePlayback();
    }
    if (data.type === 'DONE') {
      currentJob.done = true;
      advancePlayback();
    }
    if (data.type === 'ERROR') {
      if (data.packState === 'missing' || data.packState === 'error') {
        packState = data.packState;
        stopPlayback('');
        showPackUnavailable(data.packState, data);
      } else {
        clearCurrentJob();
        const status = `Błąd generowania mowy: ${data.text}`;
        if (speechJobs.length) startNextJob(status);
        else {
          setStatus(status);
          updateControls();
        }
      }
    }
  };
  instance.onerror = (error) => {
    if (closed || worker !== instance) return;
    if (packRequest) {
      releaseWorker();
      handlePackMessage({
        type: 'PACK_ERROR',
        requestId: packRequest.id,
        retryable: true,
      });
      return;
    }
    stopPlayback(`Błąd workera: ${error.message}`);
  };
}

function releaseWorker() {
  if (!worker) return;
  const instance = worker;
  worker = null;
  instance.onmessage = null;
  instance.onerror = null;
  instance.terminate();
}

function showPackState(
  state,
  {
    status = '',
    error = '',
    progressLabel = '',
    fraction = null,
    retryable = false,
  } = {},
) {
  packState = state;
  const ready = state === 'ready';
  const statusElement = $('packStatus');
  if (statusElement.textContent !== status) statusElement.textContent = status;
  $('packError').textContent = error;
  $('packStatusDot').hidden = !ready;
  $('packStatusDot').classList.toggle('active', ready);
  $('packCard').classList.toggle('pack-card-ready', ready);
  $('packFooter').hidden = ready;

  const label = $('packProgressLabel');
  const progress = $('packProgress');
  label.hidden = progress.hidden = !progressLabel;
  if (label.textContent !== progressLabel) label.textContent = progressLabel;
  if (Number.isFinite(fraction) && fraction >= 0 && fraction <= 1) {
    progress.value = Math.round(fraction * 100);
  } else {
    progress.removeAttribute('value');
  }

  const prepare = $('preparePack');
  const preparing = packRequest?.type === 'PREPARE_PACK';
  if (state === 'missing')
    prepare.textContent = 'Pobierz polskie głosy · 24 MB';
  if (state === 'error') prepare.textContent = 'Spróbuj ponownie';
  prepare.setAttribute('aria-disabled', String(preparing));
  if (ready && document.activeElement === prepare) {
    (canReadActiveTab ? $('readPage') : textInput).focus();
  }
  prepare.hidden = state !== 'missing' && !retryable && !preparing;

  setStatus(
    state === 'missing' || state === 'error' ? 'Głosy do pobrania' : '',
  );
  updateControls();
}

function requestPack(type) {
  if (closed || packRequest) return;
  const requestId = ++packRequestId;
  packRequest = { type, id: requestId };
  const status =
    type === 'CHECK_PACK'
      ? 'Sprawdzanie polskich głosów'
      : 'Przygotowywanie pobierania polskich głosów';
  showPackState('checking', { status: `${status}…`, progressLabel: status });
  try {
    ensureWorker();
    worker.postMessage({ type, requestId });
  } catch {
    releaseWorker();
    handlePackMessage({ type: 'PACK_ERROR', requestId, retryable: true });
  }
}

function handlePackMessage(data) {
  if (!packRequest || data.requestId !== packRequest.id) return;
  if (data.type === 'PACK_DOWNLOAD') {
    const stages = {
      config: 'konfiguracji głosów',
      frontend: 'modułu językowego',
      model: 'modelu głosów',
    };
    const progressLabel = `Pobieranie ${stages[data.stage] ?? 'plików głosów'}`;
    showPackState('downloading', {
      status: 'Pobieranie…',
      progressLabel,
      fraction: data.fraction,
    });
  } else if (data.type === 'PACK_VALIDATING') {
    showPackState('validating', {
      status: 'Sprawdzanie…',
      progressLabel: 'Sprawdzanie polskich głosów',
    });
  } else if (data.type === 'PACK_MISSING' || data.type === 'PACK_ERROR') {
    packRequest = null;
    showPackUnavailable(
      data.type === 'PACK_MISSING' ? 'missing' : 'error',
      data,
    );
  } else if (data.type === 'PACK_READY') {
    packRequest = null;
    showPackState('ready', { status: 'Gotowe offline' });
    if (speechJobs.length > 0) startNextJob();
  }
}

function showPackUnavailable(state, { code, retryable }) {
  if (state === 'missing') {
    showPackState(state, {
      status:
        'Pobierz polskie głosy do odsłuchu bez internetu. Pierwsze pobranie wymaga połączenia z internetem.',
    });
    return;
  }
  const errors = {
    download:
      'Pobieranie głosów nie powiodło się. Sprawdź połączenie z internetem.',
    quota:
      'Brakuje miejsca na zapisanie polskich głosów. Zwolnij miejsce w pamięci przeglądarki.',
    storage:
      'Nie udało się odczytać lub zapisać danych głosów w pamięci przeglądarki.',
    invalid:
      'Nie udało się sprawdzić plików polskich głosów. Ponów pobieranie.',
  };
  showPackState(state, {
    error:
      errors[code] ?? 'Nie udało się uruchomić przygotowania polskich głosów.',
    retryable,
  });
}

function startNextJob(status = 'Generowanie mowy…') {
  if (closed || packState !== 'ready' || currentJob || !speechJobs.length)
    return;
  const job = speechJobs.shift();
  const jobId = ++nextJobId;
  currentJob = { id: jobId, done: false };
  showPlaybackPosition(0);
  setStatus(status, true);
  updateControls();
  try {
    ensureWorker();
    worker.postMessage({ type: 'SPEAK', jobId, ...job });
  } catch (error) {
    stopPlayback(`Nie można uruchomić syntezy: ${error.message}`);
  }
}

async function enqueueText(text, waitForPack = false) {
  const requestedGeneration = generation;
  await settingsReady;
  if (
    closed ||
    requestedGeneration !== generation ||
    !text.trim() ||
    (!waitForPack && packState !== 'ready')
  )
    return;
  speechJobs.push({
    text,
    voice: $('voice').value,
    speed: Number($('speed').value),
  });
  startNextJob();
  updateControls();
}

listen('preparePack', 'click', () => {
  if (
    !$('preparePack').hidden &&
    (packState === 'missing' || packState === 'error')
  )
    requestPack('PREPARE_PACK');
});
listen('textInput', 'input', () => {
  sourceRevision++;
  clippedPreview = false;
  setSourceStatus();
  updateCounts();
  updateControls();
});
function updateSpeed() {
  const speed = $('speed');
  const value = Number(speed.value).toFixed(2).replace('.', ',');
  $('speedValue').textContent = `${value}×`;
  speed.setAttribute('aria-valuetext', `${value} razy`);
}
listen('speed', 'input', updateSpeed);
listen('speed', 'change', saveSettings);
listen('voice', 'change', saveSettings);
listen('play', 'click', () => {
  const text = textInput.value.trim();
  if (!text || packState !== 'ready') return;
  return enqueueText(text);
});
listen('pause', 'click', () => {
  const part = activePart;
  if (!part?.started || part.audio.ended) return;
  if (part.paused) {
    part.paused = false;
    setStatus('Przygotowywanie dźwięku…', true);
    playMedia(part);
  } else {
    part.paused = true;
    part.attempt++;
    part.audio.pause();
    updateAudiblePosition(part);
    setStatus(`Pauza · Zdanie ${part.index + 1} z ${part.count}`, true);
  }
  updateControls();
});
listen('stop', 'click', () => {
  if (!$('stop').disabled) stopPlayback('Odtwarzanie zatrzymane');
});
function clearCurrentJob() {
  currentJob = null;
  queue.length = 0;
  releasePart();
  showPlaybackPosition(0);
}

function stopPlayback(status) {
  generation++;
  speechJobs.length = 0;
  releaseWorker();
  clearCurrentJob();
  setStatus(status);
  updateControls();
}

function closePanel() {
  if (closed) return;
  closed = true;
  panelListeners.abort();
  selectionPort?.disconnect();
  selectionPort = null;
  packRequest = null;
  sourceRevision++;
  clippedPreview = false;
  textInput.value = '';
  setSourceStatus();
  updateCounts();
  stopPlayback('');
}

globalThis.addEventListener?.('pagehide', closePanel, {
  signal: panelListeners.signal,
});

listen('readPage', 'click', async () => {
  const revision = ++sourceRevision;
  setSourceStatus('Wczytywanie treści strony…');
  try {
    const result = await readActiveTab(extractReadableText, revision);
    if (revision !== sourceRevision) return;
    if (typeof result?.text !== 'string' || !result.text.trim())
      throw new Error('Nie znaleziono tekstu.');
    clippedPreview = result.clipped === true;
    textInput.value = result.text;
    updateCounts();
    updateControls();
    setSourceStatus(
      clippedPreview
        ? clippedNotice
        : `Wczytano: ${result.title || 'treść strony'}`,
    );
  } catch {
    if (revision === sourceRevision) {
      setSourceStatus(
        clippedPreview ? clippedNotice : '',
        'Nie udało się wczytać strony. Wklej tekst, aby go odsłuchać',
      );
    }
  }
});
listen('pasteSelection', 'click', async () => {
  const revision = ++sourceRevision;
  setSourceStatus('Wczytywanie zaznaczenia…');
  try {
    const text = await readActiveTab(extractSelectedText, revision);
    if (revision !== sourceRevision) return;
    if (typeof text !== 'string' || !text.trim())
      throw new Error('Nie znaleziono zaznaczenia.');
    showSelection(text);
  } catch {
    if (revision === sourceRevision) {
      setSourceStatus(
        clippedPreview ? clippedNotice : '',
        'Nie udało się wczytać zaznaczenia. Wklej tekst lub zaznacz go na stronie i użyj menu kontekstowego.',
      );
    }
  }
});

async function readActiveTab(func, revision) {
  const [tab] = await extension.tabs.query({
    active: true,
    currentWindow: true,
  });
  if (closed || revision !== sourceRevision) return;
  if (tab?.id == null) throw new Error('Nie znaleziono aktywnej karty.');
  const [frame] = await extension.scripting.executeScript({
    target: { tabId: tab.id },
    func,
  });
  return frame?.result;
}

function showSelection(text) {
  sourceRevision++;
  clippedPreview = false;
  textInput.value = text;
  updateCounts();
  updateControls();
  setSourceStatus('Wczytano zaznaczony tekst');
}

async function connectSelection() {
  if (!extension?.runtime?.connect || !extension?.windows?.getCurrent) return;
  try {
    const { id: windowId } = await extension.windows.getCurrent();
    if (closed || !Number.isSafeInteger(windowId) || windowId < 0) return;
    const sessionId = crypto.randomUUID();
    const connect = () => {
      if (closed || selectionPort) return;
      try {
        const port = extension.runtime.connect({ name: 'wilga-selection' });
        selectionPort = port;
        port.onDisconnect.addListener(() => {
          if (selectionPort === port) selectionPort = null;
        });
        port.onMessage.addListener((message) => {
          if (
            closed ||
            selectionPort !== port ||
            message?.type !== 'SELECTION_TEXT' ||
            message.windowId !== windowId ||
            message.sessionId !== sessionId ||
            typeof message.selectionId !== 'string' ||
            !message.selectionId ||
            typeof message.text !== 'string' ||
            !message.text.trim()
          )
            return;
          showSelection(message.text);
          void enqueueText(message.text, true);
          try {
            port.postMessage({
              type: 'SELECTION_ACK',
              windowId,
              sessionId,
              selectionId: message.selectionId,
            });
          } catch {
            // Rozłączenie portu usuwa próbę po stronie workera.
          }
        });
        port.postMessage({
          type: 'SELECTION_REGISTER',
          windowId,
          sessionId,
          started: performance.timeOrigin,
        });
      } catch {
        selectionPort?.disconnect();
        selectionPort = null;
      }
    };
    const reconnect = (message) => {
      if (
        message?.type === 'SELECTION_CONNECT' &&
        message.windowId === windowId
      )
        connect();
    };
    extension.runtime.onMessage.addListener(reconnect);
    panelListeners.signal.addEventListener('abort', () =>
      extension.runtime.onMessage.removeListener(reconnect),
    );
    connect();
  } catch {
    // Ręczne wczytanie i wklejenie tekstu nie wymagają połączenia z workerem rozszerzenia.
  }
}

function extractSelectedText() {
  return window.getSelection()?.toString().trim() ?? '';
}

function extractReadableText() {
  const selectors = ['article', 'main', '[role="main"]'];
  let best = '';
  for (const selector of selectors) {
    for (const node of document.querySelectorAll(selector)) {
      const value = node.innerText?.trim() || '';
      if (value.length > best.length) best = value;
    }
  }
  if (best.length < 300) best = document.body?.innerText || '';
  const text = best.replace(/\n{3,}/g, '\n\n').trim();
  const limit = 100_000;
  return {
    title: document.title,
    text: text.slice(0, limit),
    clipped: text.length > limit,
  };
}
updateCounts();
if (!canReadActiveTab) {
  $('readPage').disabled = $('pasteSelection').disabled = true;
  textInput.placeholder = 'Wklej tutaj tekst do przeczytania.';
}

updateSpeed();
const settingsReady = restoreSettings();
void connectSelection();
requestPack('CHECK_PACK');

async function restoreSettings() {
  try {
    if (!settingsStorage) return;
    const { wilgaSettings } = await settingsStorage.get('wilgaSettings');
    if (closed) return;
    if (
      wilgaSettings?.voice &&
      [...$('voice').options].some(
        (option) => option.value === wilgaSettings.voice,
      )
    ) {
      $('voice').value = wilgaSettings.voice;
    }
    if (Number.isFinite(wilgaSettings?.speed)) {
      const min = Number($('speed').min);
      const max = Number($('speed').max);
      $('speed').value = String(
        Math.min(max, Math.max(min, wilgaSettings.speed)),
      );
    }
    updateSpeed();
  } catch (error) {
    if (!closed) setStatus(`Nie można wczytać ustawień: ${error.message}`);
  } finally {
    settingsLoaded = true;
  }
}

function saveSettings() {
  if (!settingsLoaded || !settingsStorage) return;
  void settingsStorage
    .set({
      wilgaSettings: {
        voice: $('voice').value,
        speed: Number($('speed').value),
      },
    })
    .catch((error) => {
      if (!closed) setStatus(`Nie można zapisać ustawień: ${error.message}`);
    });
}

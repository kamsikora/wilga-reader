import {
  mkdir,
  readFile,
  writeFile,
  readdir,
  copyFile,
} from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const vendorDir = join(root, 'src', 'vendor');
const ortDist = join(root, 'node_modules', 'onnxruntime-web', 'dist');
await mkdir(vendorDir, { recursive: true });
await mkdir(join(root, 'public', 'vendor', 'ort'), { recursive: true });

const sourceUrl =
  'https://huggingface.co/lion-ai/wilga/resolve/21dc156d4550354d88b2d47da02da6f18b86a87c/web/wilga.js';
const response = await fetch(sourceUrl, {
  signal: AbortSignal.timeout(30_000),
});
if (!response.ok)
  throw new Error(`Nie udało się pobrać Wilga.js: HTTP ${response.status}`);
let source = (await response.text()).replaceAll('\r\n', '\n');

function uniqueIndex(needle) {
  const index = source.indexOf(needle);
  if (index < 0 || source.indexOf(needle, index + needle.length) !== -1) {
    throw new Error(
      `Nie rozpoznano aktualnej wersji web/wilga.js przy znaczniku: ${needle}`,
    );
  }
  return index;
}

function replaceOnce(needle, replacement) {
  uniqueIndex(needle);
  source = source.replace(needle, () => replacement);
}

function replaceBlock(start, end, replacement) {
  const first = uniqueIndex(start);
  const last = uniqueIndex(end);
  if (last <= first)
    throw new Error(
      `Nieprawidłowa kolejność znaczników web/wilga.js: ${start}`,
    );
  source = source.slice(0, first) + replacement + '\n\n' + source.slice(last);
}

replaceOnce(
  'export const REPO = "lion-ai/wilga";',
  'import * as bundledOrt from "onnxruntime-web";\n\nexport const REPO = "lion-ai/wilga";',
);
source = source
  .replace(
    'await loadWilga("pl");                          // downloads the model (24 MB) and front end once',
    'await loadWilga("pl", { prepare: true });     // przygotowuje pakiet głosów do pracy offline',
  )
  .replace(
    "// Files are fetched from the Hugging Face repository (or `base`) and kept in the browser's cache storage.",
    '// Rozszerzenie zapisuje cały pakiet polskich głosów w lokalnej pamięci przeglądarki.',
  )
  .replace(
    '// sentenceGap (seconds of silence between sentences), onSentence(audio, index, count) as each sentence is ready.',
    '// sentenceGap to odstęp między zdaniami w sekundach. W trybie stream wywołanie onSentence(audio, index, count, position) przekazuje fragment zdania bez składania całego nagrania.',
  )
  .replace(
    /^\/\/ Load one language: loadWilga\([^\n]*\n(?:\/\/[^\n]*\n)*(?=\n*export async function loadWilga\()/m,
    '',
  );
replaceOnce(
  'sentenceGap = 0, onSentence } = {}) {',
  'sentenceGap = 0, onSentence, stream = false } = {}) {',
);
replaceOnce(
  '    const list = sentences(finished(text), this.language);\n    for (let i = 0; i < list.length; i++) {',
  '    const list = sentences(finished(text), this.language);\n    let spoken = false;\n    for (let i = 0; i < list.length; i++) {',
);
replaceOnce(
  '      if (onSentence) for (let k = before; k < waves.length; k++) onSentence(limitPeak(waves[k].slice()), i, list.length);',
  `      if (stream) {
        const silence = gaps.map((gap, part) => spoken || part ? Math.round(gap * this.sampleRate) : 0);
        const sentenceSamples = waves.reduce((total, wave, part) => total + wave.length + silence[part], 0);
        let offsetSamples = 0;
        for (let part = 0; part < waves.length; part++) {
          const length = waves[part].length + silence[part];
          const samples = new Float32Array(length);
          samples.set(waves[part], silence[part]);
          onSentence(limitPeak(samples), i, list.length, { sentence: list[i], offsetSamples, sentenceSamples });
          offsetSamples += length;
          spoken = true;
        }
        waves.length = gaps.length = 0;
      } else if (onSentence) {
        for (let k = before; k < waves.length; k++) onSentence(limitPeak(waves[k].slice()), i, list.length);
      }`,
);
replaceOnce(
  '    if (!waves.length) throw new Error("nothing in the text could be read");',
  '    if (stream && spoken) return;\n    if (!waves.length) throw new Error("nothing in the text could be read");',
);
replaceBlock(
  'const ORT_CDN = ',
  'const PEAK = ',
  `const PACK_CACHE = "wilga-pl-pack-v1";
const ASSET_URLS = {
  config: DEFAULT_BASE + "pl/config.json",
  frontend: DEFAULT_BASE + "web/wilga_pl.wasm",
  model: DEFAULT_BASE + "pl/model.onnx",
};
const POLISH_VOICES = ["dorota", "marta", "zosia", "nela", "tomasz", "kuba", "jerzy"];`,
);
replaceBlock(
  'let ortModule = null;',
  'class TextFrontend {',
  `function onnxRuntime() {
  const ort = globalThis.ort ?? bundledOrt;
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.wasmPaths = new URL("../vendor/ort/", self.location.href).href;
  return ort;
}

function packError(code, text, cause) {
  return Object.assign(new Error(text, { cause }), { code });
}

async function download(url, onProgress) {
  const response = await fetch(url, { signal: AbortSignal.timeout(300_000) });
  if (!response.ok) throw new Error("HTTP " + response.status);
  const total = Number(response.headers.get("content-length"));
  if (!response.body || !total || !onProgress) return response.blob();

  const reader = response.body.getReader();
  const parts = [];
  let received = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      parts.push(value);
      received += value.byteLength;
      onProgress(Math.min(1, received / total));
    }
    return new Blob(parts);
  } finally {
    reader.releaseLock();
  }
}

async function downloadPack(onProgress) {
  const pack = new FormData();
  for (const [stage, url] of Object.entries(ASSET_URLS)) {
    onProgress?.(stage, null);
    try {
      pack.set(stage, await download(url, (fraction) => onProgress?.(stage, fraction)));
    } catch (error) {
      throw packError("download", "Pobieranie głosów nie powiodło się. Sprawdź połączenie z internetem. (" + error.message + ")", error);
    }
    onProgress?.(stage, 1);
  }
  return pack;
}`,
);
replaceBlock(
  'export async function loadWilga(',
  'export function toWav(',
  `function validateConfig(config) {
  if (!Array.isArray(config?.voices) || config.voices.length !== POLISH_VOICES.length ||
      !POLISH_VOICES.every((voice) => config.voices.includes(voice)) || !config.voices.includes(config.default_voice) ||
      config.sample_rate !== 24000 || !Number.isSafeInteger(config.max_tokens) || config.max_tokens <= 12 ||
      !Number.isSafeInteger(config.max_frames) || config.max_frames <= 0) {
    throw new Error("Nieprawidłowa konfiguracja polskich głosów.");
  }
}

async function initializePack(pack) {
  let session;
  try {
    const configFile = pack.get("config");
    const frontendFile = pack.get("frontend");
    const modelFile = pack.get("model");
    if (![configFile, frontendFile, modelFile].every((file) => file instanceof Blob && file.size > 0)) {
      throw new Error("Pakiet głosów jest niepełny.");
    }
    const config = JSON.parse(await configFile.text());
    validateConfig(config);
    const { instance } = await WebAssembly.instantiate(new Uint8Array(await frontendFile.arrayBuffer()), {});
    const frontend = new TextFrontend(instance);
    const normalized = frontend.normalize("Dzień dobry.");
    if (typeof normalized !== "string") throw new Error("Nieprawidłowy wynik polskiego modułu językowego.");
    const phones = frontend.phonemize(normalized);
    if (!Array.isArray(phones?.ids) || !phones.ids.length || !phones.ids.every(Number.isSafeInteger) ||
        !Array.isArray(phones.stress) || phones.ids.length !== phones.stress.length || !phones.stress.every(Number.isSafeInteger)) {
      throw new Error("Nie można uruchomić polskiego modułu językowego.");
    }
    const ort = onnxRuntime();
    session = await ort.InferenceSession.create(new Uint8Array(await modelFile.arrayBuffer()), { executionProviders: ["wasm"] });
    const tts = new Wilga("pl", config, frontend, session, ort);
    for (let index = 0; index < config.voices.length; index++) {
      const audio = await tts.utterance(phones, index, 1, 0, 1);
      if (!(audio instanceof Float32Array) || !audio.length || !audio.every(Number.isFinite)) {
        throw new Error("Model nie wygenerował prawidłowej próbki głosu: " + config.voices[index] + ".");
      }
    }
    return tts;
  } catch (error) {
    await session?.release();
    throw packError("invalid", "Nie można sprawdzić pakietu polskich głosów. (" + error.message + ")", error);
  }
}

async function accessFallbackPack(pack) {
  if (typeof indexedDB === "undefined") return null;
  const database = await new Promise((resolve, reject) => {
    const request = indexedDB.open(PACK_CACHE, 1);
    request.onupgradeneeded = () => request.result.createObjectStore("pack");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  try {
    return await new Promise((resolve, reject) => {
      const transaction = database.transaction("pack", pack ? "readwrite" : "readonly");
      const store = transaction.objectStore("pack");
      const request = pack ? store.put(pack, "current") : store.get("current");
      transaction.oncomplete = () => resolve(request.result);
      transaction.onabort = () => reject(transaction.error);
    });
  } finally {
    database.close();
  }
}

async function validateCachedResponse(response, onValidate) {
  onValidate?.();
  let pack;
  try {
    pack = await response.formData();
  } catch (error) {
    throw packError("invalid", "Zapisany pakiet głosów jest uszkodzony.", error);
  }
  return initializePack(pack);
}

async function loadCachedPack(onValidate) {
  let failure;
  try {
    const response = await caches.match(ASSET_URLS.config, { cacheName: PACK_CACHE });
    if (response) return await validateCachedResponse(response, onValidate);
  } catch (error) {
    failure = error;
  }
  try {
    const pack = await accessFallbackPack();
    if (pack instanceof Blob) return await validateCachedResponse(new Response(pack), onValidate);
    if (pack) {
      onValidate?.();
      return await initializePack(pack);
    }
  } catch (error) {
    failure ??= error;
  }
  if (failure?.code === "invalid") throw failure;
  if (failure) throw packError("storage", "Nie można odczytać danych głosów z pamięci przeglądarki.", failure);
  return null;
}

export async function loadWilga(language = "pl", { prepare = false, onProgress, onValidate } = {}) {
  if (language !== "pl") throw new Error("Dostępny jest tylko polski pakiet głosów.");
  if (!prepare) return loadCachedPack(onValidate);

  return navigator.locks.request(PACK_CACHE, async () => {
    try {
      const cached = await loadCachedPack(onValidate);
      if (cached) return cached;
    } catch (error) {
      if (error.code !== "invalid") throw error;
    }

    // Jedna odpowiedź jest zatwierdzana atomowo. Próba trzyma dane robocze wyłącznie w pamięci workera.
    const pack = await downloadPack(onProgress);
    onValidate?.();
    const tts = await initializePack(pack);
    try {
      const cache = await caches.open(PACK_CACHE);
      try {
        await cache.put(ASSET_URLS.config, new Response(pack));
      } catch (error) {
        // Chrome może odrzucić poprawny wpis Cache Storage w głęboko zagnieżdżonym profilu.
        if (error.name !== "InvalidAccessError" || typeof indexedDB === "undefined") throw error;
        // Store the parts directly. Blob.type lowercases mixed-case multipart boundaries.
        await accessFallbackPack(new Map(pack));
      }
    } catch (error) {
      await tts.session.release();
      if (error.name === "QuotaExceededError") {
        throw packError("quota", "Brakuje miejsca na zapisanie polskich głosów w przeglądarce.", error);
      }
      throw packError("storage", "Nie można zapisać polskich głosów w pamięci przeglądarki.", error);
    }
    return tts;
  });
}`,
);

if (
  source.includes('ORT_CDN') ||
  source.includes('chrome.runtime') ||
  source.match(/\bfetch\s*\(/g)?.length !== 1
) {
  throw new Error(
    'Nie można bezpiecznie przygotować modułu Wilgi. Sprawdź źródło przed aktualizacją.',
  );
}

const files = await readdir(ortDist);
const runtimeFiles = files.filter((name) => /\.wasm$|\.mjs$/.test(name));
const requiredFiles = [
  'ort-wasm-simd-threaded',
  'ort-wasm-simd-threaded.jsep',
].flatMap((name) => [`${name}.wasm`, `${name}.mjs`]);
if (!requiredFiles.every((name) => runtimeFiles.includes(name)))
  throw new Error('Brakuje plików pakietu ONNX Runtime.');
for (const name of runtimeFiles) {
  const from = join(ortDist, name);
  const to = join(root, 'public', 'vendor', 'ort', name);
  const existing = await readFile(to).catch((error) => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  });
  if (!existing || !(await readFile(from)).equals(existing))
    await copyFile(from, to);
}
await writeFile(join(vendorDir, 'wilga.js'), source, 'utf8');
console.log(
  `Wilga.js przygotowany. Zweryfikowano ${runtimeFiles.length} plików ONNX Runtime.`,
);

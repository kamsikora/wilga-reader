import { loadWilga } from './vendor/wilga.js';

const worker = self;
let tts;
let packAttempt;

async function getVoicePack(prepare, send) {
  if (tts) return tts;
  if (prepare && packAttempt && !packAttempt.prepare) {
    try {
      await packAttempt.promise;
    } catch (error) {
      if (error.code !== 'invalid') throw error;
    }
    return getVoicePack(prepare, send);
  }

  if (!packAttempt) {
    const attempt = { prepare, listeners: new Set(), latest: null };
    const report = (progress) => {
      attempt.latest = progress;
      for (const listener of attempt.listeners) listener(progress);
    };
    packAttempt = attempt;
    attempt.promise = loadWilga('pl', {
      prepare,
      onProgress: (stage, fraction) =>
        report({ type: 'PACK_DOWNLOAD', stage, fraction }),
      onValidate: () => report({ type: 'PACK_VALIDATING' }),
    })
      .then((model) => {
        tts = model;
        return model;
      })
      .finally(() => {
        packAttempt = null;
      });
  }

  const attempt = packAttempt;
  if (send) {
    attempt.listeners.add(send);
    if (attempt.latest) send(attempt.latest);
  }
  try {
    return await attempt.promise;
  } finally {
    attempt.listeners.delete(send);
  }
}

worker.onmessage = async (event) => {
  const message = event.data;
  if (message?.type === 'CHECK_PACK' || message?.type === 'PREPARE_PACK') {
    const send = (payload) =>
      worker.postMessage({ ...payload, requestId: message.requestId });
    try {
      const model = await getVoicePack(message.type === 'PREPARE_PACK', send);
      send({ type: model ? 'PACK_READY' : 'PACK_MISSING' });
    } catch (error) {
      send({
        type: 'PACK_ERROR',
        code: error.code ?? 'storage',
        text: error.message || String(error),
        retryable: true,
      });
    }
    return;
  }
  if (message?.type !== 'SPEAK') return;
  const send = (payload, transfer = []) => {
    if (message.jobId !== undefined) payload.jobId = message.jobId;
    worker.postMessage(payload, transfer);
  };
  let model;
  try {
    model = await getVoicePack(false);
  } catch (error) {
    send({
      type: 'ERROR',
      packState: 'error',
      code: error.code ?? 'storage',
      text: error.message || String(error),
      retryable: true,
    });
    return;
  }
  if (!model) {
    send({
      type: 'ERROR',
      packState: 'missing',
      text: 'Najpierw pobierz polskie głosy.',
    });
    return;
  }
  try {
    await model.speak(message.text, {
      voice: message.voice,
      speed: message.speed,
      sentenceGap: 0.16,
      stream: true,
      onSentence(samples, index, count, position) {
        send(
          {
            type: 'AUDIO',
            samples: samples.buffer,
            sampleRate: model.sampleRate,
            index,
            count,
            ...position,
          },
          [samples.buffer],
        );
      },
    });
    send({ type: 'DONE' });
  } catch (error) {
    send({ type: 'ERROR', text: error?.message || String(error) });
  }
};

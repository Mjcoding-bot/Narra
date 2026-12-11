import { File } from './web/files';
import type { Cue } from './importedAudiobook';

export type LiveRecognition = {
  cues: Cue[];
  processingSeconds: number;
  windowStart: number;
  windowEnd: number;
  busy?: boolean;
};

function ask(worker: Worker, message: object, transfer: Transferable[] = []) {
  return new Promise<any>((resolve, reject) => {
    const timer = setTimeout(() => { worker.onmessage = worker.onerror = null; reject(new Error('Live recognition timed out.')); }, 45_000);
    worker.onmessage = event => {
      if (event.data.progress) return;
      clearTimeout(timer); worker.onmessage = worker.onerror = null;
      event.data.error ? reject(new Error(event.data.error)) : resolve(event.data);
    };
    worker.onerror = () => { clearTimeout(timer); worker.onmessage = worker.onerror = null; reject(new Error('Live recognition failed.')); };
    worker.postMessage(message, transfer);
  });
}

export async function createLiveSync(path: string) {
  const decoder = new Worker('/sync-test/decode.js');
  const speech = new Worker('/sync-test/worker.mjs', { type: 'module' });
  try {
    await ask(decoder, { action: 'open', file: await new File(path).blob() });
  } catch (error) { decoder.terminate(); speech.terminate(); throw error; }
  let busy = false;
  const cache = new Map<string, LiveRecognition>();
  return {
    async recognize(currentTime: number, options?: { duration?: number; lookBehind?: number }): Promise<LiveRecognition> {
      const lookBehind = options?.lookBehind ?? 1.5;
      const duration = Math.min(16, Math.max(8, Math.round(options?.duration ?? 10)));
      const start = Math.max(0, Math.floor(currentTime - lookBehind));
      const key = `${start}:${duration}`;
      if (cache.has(key)) return cache.get(key)!;
      if (busy) return { cues: [], processingSeconds: 0, windowStart: 0, windowEnd: 0, busy: true };
      busy = true;
      try {
        const decoded = await ask(decoder, { action: 'read', start, duration });
        const pcm = decoded.pcm as ArrayBuffer;
        const actualSeconds = pcm.byteLength / 4 / 16000;
        if (actualSeconds < 0.8) {
          return { cues: [], processingSeconds: 0, windowStart: start, windowEnd: start + actualSeconds };
        }
        const heard = await ask(speech, { action: 'run', pcm, seconds: actualSeconds }, [pcm]);
        const cues = (heard.cues ?? []).map((cue: Cue) => ({ ...cue, start: cue.start + start, end: cue.end + start }));
        const result: LiveRecognition = {
          cues,
          processingSeconds: heard.processingSeconds ?? 0,
          windowStart: start,
          windowEnd: start + actualSeconds,
        };
        cache.set(key, result);
        while (cache.size > 16) cache.delete(cache.keys().next().value!);
        return result;
      } finally { busy = false; }
    },
    close() { decoder.terminate(); speech.terminate(); },
  };
}

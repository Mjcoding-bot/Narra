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
  const file = await new File(path).blob();
  const decoder = new Worker('/sync-test/decode.js');
  const speech = new Worker('/sync-test/worker.mjs', { type: 'module' });
  try {
    await ask(decoder, { action: 'open', file });
  } catch (error) { decoder.terminate(); speech.terminate(); throw error; }
  let busy = false;
  const cache = new Map<string, LiveRecognition>();
  return {
    duration() {
      return new Promise<number | undefined>(resolve => {
        const media = new Audio();
        const url = URL.createObjectURL(file);
        const timer = setTimeout(() => finish(), 5_000);
        function finish(duration?: number) {
          clearTimeout(timer);
          media.onloadedmetadata = media.onerror = null;
          media.removeAttribute('src');
          URL.revokeObjectURL(url);
          resolve(duration);
        }
        media.preload = 'metadata';
        media.onloadedmetadata = () => finish(Number.isFinite(media.duration) ? media.duration : undefined);
        media.onerror = () => finish();
        media.src = url;
      });
    },
    async recognize(currentTime: number, options?: { duration?: number; lookBehind?: number }): Promise<LiveRecognition> {
      const lookBehind = options?.lookBehind ?? 1.5;
      const duration = Math.min(36, Math.max(8, Math.round(options?.duration ?? 10)));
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

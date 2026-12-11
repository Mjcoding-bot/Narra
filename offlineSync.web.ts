import { openSyncPcm } from './syncPcm';
import { File } from './web/files';
import { locatePdfPassage, type SyncTextPage } from './audiobookAlignment';
import { cuesInWindow, type Cue, type SyncWindow } from './importedAudiobook';

export const supportsSyncTest = typeof window !== 'undefined' && window.isSecureContext &&
  typeof WebAssembly !== 'undefined' && typeof Worker !== 'undefined' && typeof caches !== 'undefined';
type WorkerReply = {
  installed?: boolean; cues?: Cue[]; processingSeconds?: number; error?: string; progress?: string;
  opened?: boolean; pcm?: ArrayBuffer; fallback?: boolean; pdfCursor?: number;
  confidence?: number; method?: SyncWindow['method']; indexed?: number;
};
type WorkerAction = { action: string; pcm?: ArrayBuffer; seconds?: number; file?: Blob; start?: number; pages?: SyncTextPage[]; pdfCursor?: number; cues?: Cue[]; transfer?: boolean };

function request(data: WorkerAction, progress?: (message: string) => void,
  signal?: AbortSignal, existingWorker?: Worker) {
  return new Promise<WorkerReply>((resolve, reject) => {
    if (signal?.aborted) return reject(new Error('Sync stopped.'));
    const worker = existingWorker ?? new Worker('/sync-test/worker.mjs', { type: 'module' });
    const timer = setTimeout(() => finish(new Error('The speech engine did not finish within 10 minutes.')), 600_000);
    const abort = () => finish(new Error('Sync stopped.'));
    function finish(result: WorkerReply | Error) {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      worker.onmessage = worker.onerror = null;
      if (!existingWorker) worker.terminate();
      if (result instanceof Error) reject(result);
      else resolve(result);
    }
    signal?.addEventListener('abort', abort, { once: true });
    worker.onmessage = ({ data: reply }: MessageEvent<WorkerReply>) => {
      if (reply.progress) progress?.(reply.progress);
      else finish(reply.error ? new Error(reply.error) : reply);
    };
    worker.onerror = () => finish(new Error('This browser could not start the offline sync engine.'));
    const { transfer, ...message } = data;
    worker.postMessage(message, data.pcm && transfer !== false ? [data.pcm] : []);
  });
}

function decoderSetup(action: 'check' | 'install', signal?: AbortSignal) {
  const worker = new Worker('/sync-test/decode.js');
  return request({ action }, undefined, signal, worker).finally(() => worker.terminate());
}

function charsiuSetup(action: 'check' | 'install', progress?: (message: string) => void, signal?: AbortSignal) {
  const worker = new Worker('/sync-test/align.worker.mjs', { type: 'module' });
  return request({ action }, progress, signal, worker).finally(() => worker.terminate());
}

function whisperSetup(action: 'check' | 'install', progress?: (message: string) => void, signal?: AbortSignal) {
  const worker = new Worker('/sync-test/worker.mjs', { type: 'module' });
  return request({ action }, progress, signal, worker).finally(() => worker.terminate());
}

export async function hasSyncModel() {
  const [decoder, alignment, fallback] = await Promise.all([
    decoderSetup('check'), charsiuSetup('check'), whisperSetup('check'),
  ]);
  return Boolean(decoder.installed && alignment.installed && fallback.installed);
}

export async function downloadSyncModel(progress: (message: string) => void, signal: AbortSignal) {
  progress('Downloading the offline audio decoder…');
  await decoderSetup('install', signal);
  if (signal.aborted) return;
  await charsiuSetup('install', progress, signal);
  if (signal.aborted) return;
  await whisperSetup('install', progress, signal);
}

export async function preparePartRecognition(progress: (message: string) => void, signal: AbortSignal) {
  progress('Preparing the local audio decoder…');
  await decoderSetup('install', signal);
  await whisperSetup('install', progress, signal);
}

async function processAudio(
  parts: { path: string; start: number; pdfCursor?: number }[], pages: SyncTextPage[], singleWindow: boolean,
  progress: (message: string) => void, signal: AbortSignal,
  checkpoint: (path: string, window: SyncWindow, processingSeconds: number) => Promise<void>,
) {
  if (!parts.length || signal.aborted) return;
  let decoder: Worker | undefined;
  let alignment: Worker | undefined;
  let whisper: Worker | undefined;
  try {
    async function ensureAlignment() {
      alignment ??= new Worker('/sync-test/align.worker.mjs', { type: 'module' });
      if (!(alignment as Worker & { __narraIndexed?: boolean }).__narraIndexed) {
        await request({ action: 'index', pages }, undefined, signal, alignment);
        (alignment as Worker & { __narraIndexed?: boolean }).__narraIndexed = true;
      }
    }
    for (const [index, part] of parts.entries()) {
      const blob = new File(part.path).blob();
      const pcmWav = /\.wav$/i.test(part.path) ? await openSyncPcm(blob).catch(() => undefined) : undefined;
      if (!pcmWav) {
        decoder ??= new Worker('/sync-test/decode.js');
        await request({ action: 'open', file: blob }, undefined, signal, decoder);
      }
      let start = part.start;
      let pdfCursor = part.pdfCursor ?? 0;
      const label = 'Part ' + (index + 1) + ' of ' + parts.length;
      while (!signal.aborted) {
        const overlap = singleWindow ? 0 : 3;
        const captureStart = Math.max(0, start - overlap);
        progress(label + ' · Decoding audio at ' + Math.floor(start / 60) + ' min');
        const pcm = pcmWav ? (await pcmWav.read(captureStart, 60)).slice().buffer
          : (await request({ action: 'read', start: captureStart }, undefined, signal, decoder)).pcm;
        if (!pcm || signal.aborted) return;
        const seconds = pcm.byteLength / 4 / 16000;
        const done = seconds < 59.99 || (pcmWav !== undefined && captureStart + seconds >= pcmWav.duration - 0.01);
        const end = Math.max(start, captureStart + seconds - (done ? 0 : overlap));
        let result: WorkerReply = {};
        let transcript: Cue[] | undefined;
        if (end > start && seconds >= 1) {
          await ensureAlignment();
          try {
            result = await request({ action: 'run', pcm, seconds, pdfCursor, transfer: false },
              message => progress(label + ' · ' + message), signal, alignment);
          } catch {
            alignment?.terminate();
            alignment = undefined;
            result = { fallback: true };
          }
          if (result.fallback) {
            progress(label + ' · Matching this passage to the PDF…');
            whisper ??= new Worker('/sync-test/worker.mjs', { type: 'module' });
            const heard = await request({ action: 'run', pcm: pcm.slice(0), seconds },
              message => progress(label + ' · ' + message), signal, whisper);
            transcript = cuesInWindow(heard.cues ?? [], captureStart, start, end);
            if (signal.aborted) return;
            await ensureAlignment();
            try {
              result = await request({ action: 'fallback', pcm, seconds, cues: heard.cues ?? [] },
                message => progress(label + ' · ' + message), signal, alignment);
            } catch {
              alignment?.terminate();
              alignment = undefined;
              const match = locatePdfPassage(pages, heard.cues ?? []);
              result = match
                ? { cues: heard.cues, pdfCursor: match.end, method: 'whisper-fallback' }
                : { cues: [], method: 'unmatched' };
            }
          }
        }
        if (signal.aborted) return;
        const cues = cuesInWindow(result.cues ?? [], captureStart, start, end);
        pdfCursor = result.pdfCursor ?? pdfCursor;
        await checkpoint(part.path, {
          start, end, duration: pcmWav?.duration ?? (done ? end : undefined), done, cues, transcript,
          pdfCursor, method: result.method, confidence: result.confidence,
        }, result.processingSeconds ?? 0);
        if (singleWindow || done) break;
        if (end <= start) throw new Error('Audio decoding stopped advancing. Resume sync to retry.');
        start = end;
      }
      if (singleWindow) break;
    }
  } finally {
    decoder?.terminate();
    alignment?.terminate();
    whisper?.terminate();
  }
}

export async function runFullSync(parts: { path: string; start: number; pdfCursor?: number }[], pages: SyncTextPage[], progress: (message: string) => void, signal: AbortSignal,
  checkpoint: (path: string, window: SyncWindow) => Promise<void>) {
  await processAudio(parts, pages, false, progress, signal, async (path, window) => checkpoint(path, window));
}

export async function runSyncTest(path: string, pages: SyncTextPage[], progress: (message: string) => void, signal: AbortSignal) {
  let result = { cues: [] as Cue[], audioSeconds: 0, processingSeconds: 0 };
  await processAudio([{ path, start: 0, pdfCursor: 0 }], pages, true, progress, signal, async (_path, window, processingSeconds) => {
    result = { cues: window.cues, audioSeconds: window.end, processingSeconds };
  });
  if (!result.cues.length) throw new Error('This minute could not be matched safely to the PDF, so Narra saved no highlights.');
  return result;
}

import type { Cue, SyncWindow } from './importedAudiobook';
import type { SyncTextPage } from './audiobookAlignment';
export async function runFullSync(_parts: { path: string; start: number; pdfCursor?: number }[], _pages: SyncTextPage[], _progress: (message: string) => void,
  _signal: AbortSignal, _checkpoint: (path: string, window: SyncWindow) => Promise<void>) {
  throw new Error('Open Narra in Safari to sync an audiobook.');
}

// The test uses Web Audio and is exposed only in the PWA.
export const supportsSyncTest = false;
export async function hasSyncModel() { return false; }
export async function downloadSyncModel(_progress: (message: string) => void, _signal: AbortSignal) {}
export const preparePartRecognition = downloadSyncModel;
export async function runSyncTest(_path: string, _pages: SyncTextPage[], _progress: (message: string) => void, _signal: AbortSignal):
  Promise<{ cues: Cue[]; audioSeconds: number; processingSeconds: number }> {
  throw new Error('Open the Narra web preview to run this test.');
}

import { getDocumentAsync } from 'expo-document-picker';
import { Directory, File, Paths } from 'expo-file-system';

export type Cue = { start: number; end: number; text: string; pdfPage?: number; pdfStart?: number; pdfEnd?: number };
const folder = (book: File) => new Directory(Paths.document, 'audiobooks', book.name);
export type PartMatch = { page: number; start: number; confidence: number; audioStart?: number; audioEnd?: number };
export type AudioPart = { name: string; label?: string; match?: PartMatch | null };

export function audiobookFiles(book: File) {
  const location = folder(book);
  const metadata = new File(location, 'audio.json');
  const transcript = new File(location, 'transcript.json');
  const sync = new File(location, 'sync-test.json');
  let parts: AudioPart[] = [];
  let manualOrder = false;
  let transcriptPart: string | undefined;
  try {
    const value = metadata.textSync();
    const stored = /^[\[{]/.test(value) ? JSON.parse(value) : [value];
    const entries = Array.isArray(stored) ? stored.map(name => ({ name })) : stored.parts;
    parts = entries.filter((entry: AudioPart) => typeof entry?.name === 'string' &&
      /^audio-\d+(?:-\d+)?\.(mp3|m4a|m4b|wav)$/i.test(entry.name) && new File(location, entry.name).exists);
    manualOrder = stored.manualOrder === true;
    transcriptPart = Array.isArray(stored) ? parts[0]?.name : stored.transcriptPart;
  } catch { /* The book has no attachments. */ }
  const tracks = parts.map(part => new File(location, part.name));
  const audio = tracks[0];
  let cues: Cue[] = [];
  if (audio && transcript.exists) {
    try { cues = JSON.parse(transcript.textSync()); } catch { /* Audio remains playable. */ }
  }
  let test: { cues: Cue[]; audioSeconds: number; processingSeconds: number } | undefined;
  if (audio && sync.exists) {
    try {
      const saved = JSON.parse(sync.textSync());
      if (saved.audioUri === audio.uri && Array.isArray(saved.cues)) test = saved;
    } catch { /* Audio remains playable. */ }
  }
  return { audio, tracks, parts, manualOrder, transcriptPart, cues, test };
}

export async function saveAudiobookOrder(book: File, parts: AudioPart[], manualOrder: boolean) {
  const { transcriptPart } = audiobookFiles(book);
  await new File(folder(book), 'audio.json').write(JSON.stringify({ parts, manualOrder, transcriptPart }));
}

export function sortAudiobookParts(parts: AudioPart[]) {
  if (parts.some(part => !part.match)) return;
  const sorted = [...parts].sort((a, b) => a.match!.page - b.match!.page || a.match!.start - b.match!.start);
  if (sorted.some(({ match }, i) => i > 0 && match!.page === sorted[i - 1].match!.page &&
    match!.start === sorted[i - 1].match!.start)) return;
  return sorted;
}

export async function saveAudiobookSyncTest(book: File, audio: File, result: { cues: Cue[]; audioSeconds: number; processingSeconds: number }) {
  if (audiobookFiles(book).audio?.uri !== audio.uri) throw new Error('The audiobook was replaced during the test.');
  await new File(folder(book), 'sync-test.json').write(JSON.stringify({ audioUri: audio.uri, ...result }));
}

export async function attachAudiobook(book: File) {
  const picked = await getDocumentAsync({ type: ['audio/*', 'application/octet-stream'], copyToCacheDirectory: true, multiple: true });
  if (picked.canceled) return;
  const assets = [...picked.assets].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  const extensions = assets.map(asset => /\.(mp3|m4a|m4b|wav)$/i.exec(asset.name)?.[0].toLowerCase());
  if (extensions.some(extension => !extension)) throw new Error('Choose MP3, M4A, M4B, or WAV files.');
  const location = folder(book);
  location.create({ intermediates: true, idempotent: true });
  const existing = audiobookFiles(book);
  const added: File[] = [];
  const batch = Date.now();
  try {
    for (const [index, asset] of assets.entries()) {
      const destination = new File(location, 'audio-' + batch + '-' + index + extensions[index]);
      await new File(asset.uri).move(destination);
      added.push(destination);
    }
    await saveAudiobookOrder(book, [...existing.parts, ...added.map((file, index) => ({
      name: file.name, label: assets[index].name,
    }))], existing.manualOrder);
  } catch (error) {
    for (const file of added) if (file.exists) file.delete();
    throw error;
  }
  return true;
}
export type SyncWindow = { start: number; end: number; duration?: number; done: boolean; cues: Cue[]; transcript?: Cue[]; pdfCursor?: number; method?: 'charsiu' | 'whisper-fallback' | 'unmatched'; confidence?: number };

export function audiobookTranscript(book: File, audio: File, legacy?: Cue[]) {
  const file = new File(folder(book), audio.name + '-transcript.json');
  try { if (file.exists) return JSON.parse(file.textSync()) as Cue[]; } catch { /* Try the legacy attachment. */ }
  return legacy ?? [];
}

export function paragraphSyncFiles(book: File, audio: File) {
  const location = syncFolder(book, audio);
  return {
    read<T>(name: string): T | undefined {
      try { return JSON.parse(new File(location, name).textSync()) as T; } catch { return undefined; }
    },
    async write(name: string, data: unknown) {
      location.create({ idempotent: true, intermediates: true });
      await new File(location, name).write(JSON.stringify(data));
    },
    live() {
      return location.exists ? location.list().flatMap(entry =>
        entry instanceof File && /^paragraph-live-\d+\.json$/.test(entry.name) ? [entry.name] : []) : [];
    },
  };
}

export function cuesInWindow(cues: Cue[], captureStart: number, start: number, end: number) {
  return cues.flatMap(cue => {
    const from = captureStart + cue.start;
    const to = captureStart + cue.end;
    const center = (from + to) / 2;
    return center >= start && center < end ? [{ ...cue, start: Math.max(start, from), end: Math.min(end, to) }] : [];
  });
}

export function audiobookCues(windows: SyncWindow[]) {
  const result: Cue[] = [];
  for (const [index, window] of windows.entries()) {
    for (const [cueIndex, cue] of window.cues.entries()) {
      const previous = result.at(-1);
      if (index > 0 && cueIndex === 0 && previous && Math.abs(previous.end - window.start) < 0.001 &&
        Math.abs(cue.start - window.start) < 0.001 && previous.text.trim().toLowerCase() === cue.text.trim().toLowerCase()) {
        result[result.length - 1] = { ...previous, end: Math.max(previous.end, cue.end) };
      } else result.push(cue);
    }
  }
  return result;
}
const syncFolder = (book: File, audio: File) => new Directory(folder(book), audio.name + '-sync');

export function audiobookSync(book: File, audio: File) {
  const location = syncFolder(book, audio);
  if (!location.exists) return [];
  return location.list().flatMap(entry => {
    if (!(entry instanceof File) || !/^\d+\.json$/.test(entry.name)) return [];
    try { return [JSON.parse(entry.textSync()) as SyncWindow]; } catch { return []; }
  }).sort((a, b) => a.start - b.start);
}

export function latestAudiobookSync(book: File, audio: File) {
  const location = syncFolder(book, audio);
  if (!location.exists) return;
  const files = location.list().filter((entry): entry is File => entry instanceof File && /^\d+\.json$/.test(entry.name));
  files.sort((a, b) => Number.parseInt(b.name, 10) - Number.parseInt(a.name, 10));
  for (const file of files) {
    try { return JSON.parse(file.textSync()) as SyncWindow; } catch { /* Recover the preceding checkpoint. */ }
  }
}
export async function saveSyncWindow(book: File, audio: File, window: SyncWindow) {
  const location = syncFolder(book, audio);
  location.create({ idempotent: true, intermediates: true });
  await new File(location, Math.round(window.start * 1000) + '.json').write(JSON.stringify(window));
}

const stamp = '(?:\\d+:)?[0-5]\\d:[0-5]\\d[.,]\\d{3}';
const timing = new RegExp('^(' + stamp + ')\\s+-->\\s+(' + stamp + ')(?:\\s.*)?$');
const toSeconds = (stamp: string) => stamp.replace(',', '.').split(':').reduce((value, unit) => value * 60 + Number(unit), 0);

export function parseTranscript(source: string) {
  const cues: Cue[] = [];
  for (const block of source.replace(/\r\n?/g, '\n').split(/\n[ \t]*\n/)) {
    const rows = block.split('\n');
    const index = rows.findIndex(row => timing.test(row.trim()));
    if (index < 0) continue;
    const match = timing.exec(rows[index].trim())!;
    const start = toSeconds(match[1]), end = toSeconds(match[2]);
    const text = rows.slice(index + 1).join(' ').replace(/<[^>]*>/g, '').trim();
    if (text && Number.isFinite(end) && end > start) cues.push({ start, end, text });
  }
  return cues.sort((a, b) => a.start - b.start);
}

export async function attachTranscript(book: File, part?: string) {
  const files = audiobookFiles(book);
  const track = part ? files.tracks.find(track => track.name === part) : files.audio;
  if (!track) throw new Error('Attach an audiobook first.');
  const picked = await getDocumentAsync({ type: '*/*', copyToCacheDirectory: true });
  if (picked.canceled) return;
  const asset = picked.assets[0];
  if (!/\.(vtt|srt)$/i.test(asset.name)) throw new Error('Choose a VTT or SRT transcript.');
  const source = new File(asset.uri);
  if (source.size > 16_000_000) throw new Error('The transcript is too large.');
  const cues = parseTranscript(await source.text());
  if (!cues.length) throw new Error('No timed passages were found in that transcript.');
  if (part) {
    await new File(folder(book), track.name + '-transcript.json').write(JSON.stringify(cues));
    return true;
  }
  await new File(folder(book), 'transcript.json').write(JSON.stringify(cues));
  const { audio, parts, manualOrder } = audiobookFiles(book);
  await new File(folder(book), 'audio.json').write(JSON.stringify({ parts, manualOrder, transcriptPart: audio?.name }));
  return true;
}

export function removeAudiobook(book: File) {
  const location = folder(book);
  if (location.exists) location.delete();
}

export function textWords(text: string) {
  return Array.from(text.matchAll(/[\p{L}\p{N}]+(?:(?:['’\u00ad]|-[ \t]*\r?\n[ \t]*)[\p{L}\p{N}]+)*/gu), match => ({
    word: match[0].normalize('NFKC').toLowerCase().replace(/’/g, "'").replace(/\u00ad|-[ \t]*\r?\n[ \t]*/g, ''),
    start: match.index, end: match.index + match[0].length,
  }));
}

export function cueAt(cues: Cue[], seconds: number) {
  let left = 0, right = cues.length;
  while (left < right) {
    const mid = (left + right) >>> 1;
    if (cues[mid].start <= seconds) left = mid + 1;
    else right = mid;
  }
  return left > 0 && seconds < cues[left - 1].end ? left - 1 : -1;
}

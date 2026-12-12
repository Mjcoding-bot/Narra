import { Directory, File, FileMode, Paths } from 'expo-file-system';
import { strFromU8, strToU8, Zip, ZipPassThrough, Unzip, UnzipInflate, UnzipPassThrough } from 'fflate';
import { loadAnnotations, type Annotation } from './annotations';
import { collectionIcons, loadCollections, type Collection } from './collections';
import { listBooks } from './library';
import type { Appearance } from './appPreferences';
import type { NarrationPreferences } from './narrationPreferences';
import { getListeningActivity, replaceListeningActivity, type ListeningSession } from './listeningActivity';

const format = 'narra-local-backup';
const version = 1;
const manifestName = 'manifest.json';
const maxEntries = 5000;
const maxManifestBytes = 2_000_000;
const progressDir = new Directory(Paths.document, 'reading-progress');
const infoDir = new Directory(Paths.document, 'book-info');
const annotationsDir = new Directory(Paths.document, 'annotations');
const archiveDir = new Directory(Paths.cache, 'narra-backups');

type Entry = { path: string; size: number; crc32: number };
type Manifest = { format: string; version: number; createdAt: number; entries: Entry[] };
export type OperationProgress = { label: string; fraction: number };
export type RestoreResult = { booksAdded: number; preferencesRestored: boolean; appearance?: Appearance };

function crcTable() {
  return Uint32Array.from({ length: 256 }, (_, n) => {
    let value = n;
    for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    return value >>> 0;
  });
}
const crcLookup = crcTable();
const crcUpdate = (crc: number, bytes: Uint8Array) => {
  for (const byte of bytes) crc = crcLookup[(crc ^ byte) & 255] ^ (crc >>> 8);
  return crc >>> 0;
};
const crcFinish = (crc: number) => (crc ^ 0xffffffff) >>> 0;
const encodedName = (name: string) => encodeURIComponent(name);
const validName = (name: string) => !!name && !/[\\/\u0000-\u001f]/.test(name) && name !== '.' && name !== '..';

function metadataSources() {
  const result: { path: string; file: File }[] = [];
  const addDirectory = (directory: Directory, root: string) => {
    if (!directory.exists) return;
    for (const entry of directory.list()) {
      if (entry instanceof File && validName(entry.name)) result.push({ path: `${root}/${encodedName(entry.name)}`, file: entry });
    }
  };
  addDirectory(infoDir, 'data/book-info');
  addDirectory(progressDir, 'data/reading-progress');
  addDirectory(annotationsDir, 'data/annotations');
  for (const name of ['collections.json', 'narration-preferences.json', 'listening-activity.json', 'app-preferences.json']) {
    const file = new File(Paths.document, name);
    if (file.exists) result.push({ path: `data/${name}`, file });
  }
  return result;
}

function backupSources() {
  const books = listBooks().map(file => ({ path: `books/${encodedName(file.name)}`, file }));
  return [...books, ...metadataSources()];
}

function clearStaleBackupFiles() {
  if (archiveDir.exists) for (const entry of archiveDir.list()) {
    if (entry instanceof File && entry.name.startsWith('Narra-Backup-')) entry.delete();
  }
}

function clearStaleRestoreFolders() {
  for (const entry of Paths.cache.list()) {
    if (entry instanceof Directory && entry.name.startsWith('narra-restore-')) {
      try { entry.delete(); } catch { /* A previous interrupted extraction can be cleaned up on a later attempt. */ }
    }
  }
}

export function estimateBackupSize() {
  return backupSources().reduce((total, source) => total + source.file.size, 0);
}

async function inspectFile(file: File, onChunk?: (size: number) => void) {
  const handle = file.open(FileMode.ReadOnly);
  let crc = 0xffffffff;
  let size = 0;
  try {
    const length = handle.size ?? file.size;
    while (size < length) {
      const chunk = await handle.readBytes(Math.min(64 * 1024, length - size));
      if (!chunk.length) break;
      crc = crcUpdate(crc, chunk);
      size += chunk.length;
      onChunk?.(chunk.length);
    }
  } finally {
    handle.close();
  }
  return { size, crc32: crcFinish(crc) };
}

async function addFile(zip: Zip, path: string, file: File, progress: (size: number) => void) {
  const input = new ZipPassThrough(path);
  zip.add(input);
  const handle = file.open(FileMode.ReadOnly);
  try {
    const length = handle.size ?? file.size;
    let size = 0;
    while (size < length) {
      const chunk = await handle.readBytes(Math.min(64 * 1024, length - size));
      if (!chunk.length) break;
      input.push(chunk);
      size += chunk.length;
      progress(chunk.length);
    }
    input.push(new Uint8Array(0), true);
  } finally {
    handle.close();
  }
}

export async function createBackup(onProgress: (value: OperationProgress) => void) {
  const sources = backupSources();
  if (sources.length > maxEntries) throw new Error('This library has too many files for one backup.');
  const totalBytes = sources.reduce((sum, source) => sum + source.file.size, 0);
  if (totalBytes + 2_000_000 > Paths.availableDiskSpace) throw new Error('There is not enough free storage to create this backup.');
  clearStaleBackupFiles();
  const manifestEntries: Entry[] = [];
  let inspectedBytes = 0;
  for (const source of sources) {
    const result = await inspectFile(source.file, count => {
      inspectedBytes += count;
      onProgress({ label: 'Checking backup files…', fraction: totalBytes ? inspectedBytes / totalBytes * 0.2 : 0.2 });
    });
    manifestEntries.push({ path: source.path, ...result });
  }
  const manifest: Manifest = { format, version, createdAt: Date.now(), entries: manifestEntries };
  const manifestBytes = strToU8(JSON.stringify(manifest));
  const name = `Narra-Backup-${new Date().toISOString().slice(0, 10)}.zip`;
  archiveDir.create({ idempotent: true });
  const target = new File(archiveDir, name);
  target.create({ overwrite: true });
  const writer = target.writableStream().getWriter();
  let writeQueue = Promise.resolve();
  let writeError: unknown;
  let finish!: () => void;
  let fail!: (error: unknown) => void;
  const finished = new Promise<void>((resolve, reject) => { finish = resolve; fail = reject; });
  const zip = new Zip((error, chunk, final) => {
    if (error) { writeError = error; fail(error); return; }
    if (chunk?.length) writeQueue = writeQueue.then(() => writer.write(chunk)).catch(error => { writeError = error; });
    if (final) finish();
  });
  try {
    const manifestFile = new ZipPassThrough(manifestName);
    zip.add(manifestFile);
    manifestFile.push(manifestBytes, true);
    let written = 0;
    for (const source of sources) {
      await addFile(zip, source.path, source.file, count => {
        written += count;
        onProgress({ label: 'Creating backup…', fraction: 0.2 + (totalBytes ? written / totalBytes * 0.78 : 0.78) });
      });
    }
    zip.end();
    await finished;
    await writeQueue;
    if (writeError) throw writeError;
    await writer.close();
    onProgress({ label: 'Backup ready', fraction: 1 });
    return target;
  } catch (error) {
    zip.terminate();
    try { await writer.abort(error); } catch { /* The partial archive is removed below. */ }
    if (target.exists) target.delete();
    throw error;
  }
}

function safeArchivePath(path: string) {
  if (path === manifestName) return path;
  const match = /^(books|data\/book-info|data\/reading-progress)\/([^/]+)$/.exec(path) ??
    /^(data\/annotations)\/([^/]+)$/.exec(path);
  if (match) {
    let name: string;
    try { name = decodeURIComponent(match[2]); } catch { throw new Error('Backup contains an invalid file path.'); }
    if (!validName(name) || encodedName(name) !== match[2]) throw new Error('Backup contains an unsafe file path.');
    if ((match[1] === 'books' || match[1] === 'data/book-info' || match[1] === 'data/reading-progress') && !/\.(pdf|txt|epub)$/i.test(name)) throw new Error('Backup contains an unsupported book file.');
    if (match[1] === 'data/annotations' && !name.toLowerCase().endsWith('.json')) throw new Error('Backup contains an invalid data file.');
    return path;
  }
  if (['data/collections.json', 'data/narration-preferences.json', 'data/listening-activity.json', 'data/app-preferences.json'].includes(path)) return path;
  throw new Error('Backup contains an unsupported file path.');
}

type Extracted = { file: File; size: number; crc32: number };
async function extractArchive(archive: File, staging: Directory, onProgress: (value: OperationProgress) => void) {
  const extracted = new Map<string, Extracted>();
  const seenPaths = new Set<string>();
  const jobs: Promise<void>[] = [];
  let manifestChunks: Uint8Array[] = [];
  let manifestSize = 0;
  let manifest: Manifest | undefined;
  let extractionError: unknown;
  const unzip = new Unzip(entry => {
    try {
      const path = safeArchivePath(entry.name);
      if (seenPaths.has(path)) throw new Error('Backup contains duplicate files.');
      seenPaths.add(path);
      if (path !== manifestName && !manifest) throw new Error('The backup manifest must be the first archive entry.');
      if (path === manifestName) {
        entry.ondata = (error, chunk, final) => {
          if (error) { extractionError = error; return; }
          if (chunk) {
            manifestSize += chunk.length;
            if (manifestSize > maxManifestBytes) { extractionError = new Error('Backup manifest is too large.'); return; }
            manifestChunks.push(chunk);
          }
          if (final) {
            try {
              manifest = JSON.parse(strFromU8(concat(manifestChunks))) as Manifest;
              if (manifest.format !== format || manifest.version !== version || !Array.isArray(manifest.entries) || manifest.entries.length > maxEntries) {
                throw new Error('This Narra backup version or manifest is invalid.');
              }
              const manifestPaths = new Set<string>();
              let total = 0;
              for (const part of manifest.entries) {
                if (!part || safeArchivePath(part.path) === manifestName || !Number.isSafeInteger(part.size) || part.size < 0 ||
                  !Number.isSafeInteger(part.crc32) || part.crc32 < 0 || part.crc32 > 0xffffffff || manifestPaths.has(part.path)) {
                  throw new Error('This Narra backup manifest is invalid.');
                }
                manifestPaths.add(part.path);
                total += part.size;
                if (!Number.isSafeInteger(total)) throw new Error('The backup is too large to restore safely.');
              }
              if (total > Paths.availableDiskSpace) throw new Error('There is not enough free storage to restore this backup.');
              manifestChunks = [strToU8(JSON.stringify(manifest))];
            } catch (error) { extractionError = error; }
          }
        };
      } else {
        if (!manifest?.entries.some(part => part.path === path)) throw new Error('Backup contains an unlisted file.');
        const pathParts = path.split('/');
        const dest = new File(staging, ...pathParts);
        dest.parentDirectory.create({ idempotent: true, intermediates: true });
        dest.create({ overwrite: true });
        const writer = dest.writableStream().getWriter();
        let crc = 0xffffffff;
        let size = 0;
        let chain = Promise.resolve();
        const done = new Promise<void>((resolve, reject) => {
          entry.ondata = (error, chunk, final) => {
            if (error) { extractionError = error; reject(error); return; }
            if (chunk?.length) {
              crc = crcUpdate(crc, chunk);
              size += chunk.length;
              const expected = manifest?.entries.find(part => part.path === path);
              if (!expected || size > expected.size) { extractionError = new Error('Backup integrity check failed.'); reject(extractionError); return; }
              chain = chain.then(() => writer.write(chunk));
            }
            if (final) chain.then(() => writer.close()).then(() => {
              extracted.set(path, { file: dest, size, crc32: crcFinish(crc) });
              onProgress({ label: 'Extracting and verifying…', fraction: 0.65 });
              resolve();
            }, reject);
          };
        });
        jobs.push(done);
      }
      entry.start();
    } catch (error) {
      extractionError = error;
    }
  });
  unzip.register(UnzipPassThrough);
  unzip.register(UnzipInflate);
  const handle = archive.open(FileMode.ReadOnly);
  try {
    const length = handle.size ?? archive.size;
    let read = 0;
    while (read < length) {
      const chunk = await handle.readBytes(Math.min(64 * 1024, length - read));
      if (!chunk.length) break;
      read += chunk.length;
      unzip.push(chunk, read >= length);
      onProgress({ label: 'Opening backup…', fraction: length ? 0.05 + read / length * 0.55 : 0.6 });
      if (extractionError) throw extractionError;
    }
    if (!length) throw new Error('The selected backup is empty.');
  } finally {
    handle.close();
  }
  await Promise.all(jobs);
  if (extractionError) throw extractionError;
  if (!manifestChunks.length) throw new Error('This ZIP is not a Narra backup.');
  manifest ??= JSON.parse(strFromU8(manifestChunks[0])) as Manifest;
  if (manifest.entries.length !== extracted.size) throw new Error('Backup is incomplete or contains unlisted files.');
  const listed = new Set<string>();
  for (const entry of manifest.entries) {
    const path = safeArchivePath(entry.path);
    const actual = extracted.get(path);
    if (path === manifestName || listed.has(path) || !actual || !Number.isSafeInteger(entry.size) || entry.size < 0 ||
      actual.size !== entry.size || actual.crc32 !== entry.crc32) throw new Error('Backup integrity check failed.');
    listed.add(path);
  }
  return { manifest, extracted };
}

function concat(chunks: Uint8Array[]) {
  const size = chunks.reduce((total, chunk) => total + chunk.length, 0);
  const result = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { result.set(chunk, offset); offset += chunk.length; }
  return result;
}

function fileNameFromPath(path: string) {
  const name = path.slice(path.lastIndexOf('/') + 1);
  return decodeURIComponent(name);
}

function validateData(extracted: Map<string, Extracted>) {
  const parsed = new Map<string, unknown>();
  for (const [path, item] of extracted) {
    if (!path.startsWith('data/')) continue;
    let value: unknown;
    try { value = JSON.parse(item.file.textSync()); } catch { throw new Error(`Backup data is invalid: ${fileNameFromPath(path)}`); }
    if (path === 'data/annotations/highlights.json' && (!Array.isArray(value) || value.some(item =>
      !item || typeof item.id !== 'string' || typeof item.book !== 'string' || typeof item.fingerprint !== 'string' ||
      typeof item.title !== 'string' || typeof item.note !== 'string' || !Number.isFinite(item.createdAt) ||
      !['Yellow', 'Green', 'Blue', 'Pink'].includes(item.color) || !Array.isArray(item.passages) || !item.passages.length ||
      item.passages.some((part: any) => !Number.isSafeInteger(part.page) || part.page < 0 || !Number.isSafeInteger(part.start) ||
        !Number.isSafeInteger(part.end) || part.start < 0 || part.end < part.start || typeof part.quote !== 'string' ||
        typeof part.before !== 'string' || typeof part.after !== 'string')))) throw new Error('Backup highlights data is invalid.');
    if (path === 'data/collections.json' && (!Array.isArray(value) || value.some(item =>
      !item || !Number.isSafeInteger(item.id) || typeof item.name !== 'string' || typeof item.description !== 'string' ||
      !collectionIcons.some(([icon]) => icon === item.icon) || !Array.isArray(item.books) ||
      item.books.some((name: unknown) => typeof name !== 'string')))) throw new Error('Backup collections data is invalid.');
    if (path === 'data/listening-activity.json' && (!value || typeof value !== 'object' || !Array.isArray((value as { sessions?: unknown }).sessions) ||
      ((value as { sessions: any[] }).sessions).some(session => !Number.isSafeInteger(session.id) || typeof session.name !== 'string' ||
        typeof session.title !== 'string' || !Number.isFinite(session.startedAt) || !Number.isSafeInteger(session.firstPage) || session.firstPage < 0 ||
        !Number.isFinite(session.rate) || !session.days || typeof session.days !== 'object' ||
        Object.values(session.days).some(ms => typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) || !Array.isArray(session.chapters) ||
        session.chapters.some((chapter: any) => typeof chapter.day !== 'string' || !Number.isSafeInteger(chapter.page) || chapter.page < 0)))) throw new Error('Backup listening history is invalid.');
    if (path === 'data/narration-preferences.json' && (!value || typeof value !== 'object' || Array.isArray(value) ||
      !['narrator', 'standard'].includes((value as any).preset) || typeof (value as any).highlightWords !== 'boolean')) throw new Error('Backup narration preferences are invalid.');
    if (path === 'data/app-preferences.json' && (!value || typeof value !== 'object' ||
      !['dark', 'light'].includes((value as any).appearance))) throw new Error('Backup appearance preference is invalid.');
    if (path.startsWith('data/reading-progress/') && (!value || typeof value !== 'object' ||
      !Number.isSafeInteger((value as { page?: number }).page) || (value as { page: number }).page < 0 ||
      !Number.isFinite((value as any).scrollY) || (value as any).scrollY < 0 ||
      !Number.isSafeInteger((value as any).spokenOffset) || (value as any).spokenOffset < 0)) throw new Error('Backup reading progress is invalid.');
    if (path.startsWith('data/book-info/') && (!value || typeof value !== 'object' || Array.isArray(value))) throw new Error('Backup book information is invalid.');
    parsed.set(path, value);
  }
  return parsed;
}

function uniqueName(name: string, occupied: Set<string>) {
  if (!occupied.has(name.toLowerCase())) return name;
  const dot = name.lastIndexOf('.');
  const base = dot > 0 ? name.slice(0, dot) : name;
  const extension = dot > 0 ? name.slice(dot) : '';
  let index = 1;
  let candidate = `${base} (restored ${index})${extension}`;
  while (occupied.has(candidate.toLowerCase())) candidate = `${base} (restored ${++index})${extension}`;
  return candidate;
}

async function atomicWrite(destination: File, content: string) {
  const temp = new File(destination.parentDirectory, `${destination.name}.narra-tmp`);
  temp.create({ overwrite: true });
  await temp.write(content);
  await temp.move(destination, { overwrite: true });
}

export async function restoreBackup(archive: File, onProgress: (value: OperationProgress) => void): Promise<RestoreResult> {
  clearStaleRestoreFolders();
  const staging = new Directory(Paths.cache, `narra-restore-${Date.now()}`);
  staging.create({ idempotent: true });
  const addedFiles: File[] = [];
  const snapshots = new Map<string, string | null>();
  let restoredActivity: { goal: number; sessions: ListeningSession[] } | undefined;
  try {
    const { extracted } = await extractArchive(archive, staging, onProgress);
    const parsed = validateData(extracted);
    const booksFolder = new Directory(Paths.document, 'books');
    booksFolder.create({ idempotent: true });
    const occupied = new Set(listBooks().map(book => book.name.toLowerCase()));
    const nameMap = new Map<string, string>();
    const bookEntries = [...extracted.entries()].filter(([path]) => path.startsWith('books/'));
    for (let index = 0; index < bookEntries.length; index++) {
      const [path, item] = bookEntries[index];
      const originalName = fileNameFromPath(path);
      if (!validName(originalName)) throw new Error('Backup contains an invalid book name.');
      const restoredName = uniqueName(originalName, occupied);
      occupied.add(restoredName.toLowerCase());
      nameMap.set(originalName, restoredName);
      const header = item.file.open(FileMode.ReadOnly);
      try {
        const bytes = await header.readBytes(Math.min(1024, header.size ?? 1024));
        if (originalName.toLowerCase().endsWith('.pdf') && !String.fromCharCode(...bytes).includes('%PDF-')) throw new Error(`A PDF in the backup is invalid: ${originalName}`);
      } finally { header.close(); }
      onProgress({ label: `Restoring books (${index + 1}/${bookEntries.length})…`, fraction: 0.7 + (bookEntries.length ? index / bookEntries.length * 0.18 : 0.18) });
    }

    // Snapshot global stores for rollback if any part of the commit fails.
    const globalPaths = ['collections.json', 'narration-preferences.json', 'listening-activity.json', 'app-preferences.json'];
    for (const name of globalPaths) {
      const file = new File(Paths.document, name);
      snapshots.set(name, file.exists ? file.textSync() : null);
    }
    const annotationFile = new File(annotationsDir, 'highlights.json');
    snapshots.set('annotations/highlights.json', annotationFile.exists ? annotationFile.textSync() : null);

    for (const [path, item] of bookEntries) {
      const source = item.file;
      const destination = new File(booksFolder, nameMap.get(fileNameFromPath(path))!);
      await source.move(destination);
      addedFiles.push(destination);
    }

    // Restore per-book sidecars only to a new book name, preserving existing progress and bookmarks.
    for (const [path, value] of parsed) {
      const directoryName = path.startsWith('data/book-info/') ? 'book-info' : path.startsWith('data/reading-progress/') ? 'reading-progress' : '';
      if (!directoryName) continue;
      const originalName = fileNameFromPath(path);
      const mapped = nameMap.get(originalName) ?? originalName;
      const folder = directoryName === 'book-info' ? infoDir : progressDir;
      folder.create({ idempotent: true });
      const destination = new File(folder, mapped);
      if (destination.exists && !nameMap.has(originalName)) continue;
      const temp = new File(staging, 'prepared', directoryName, encodedName(mapped));
      temp.parentDirectory.create({ idempotent: true, intermediates: true });
      temp.writeSync(JSON.stringify(value));
      addedFiles.push(destination);
      await temp.copy(destination);
    }

    const annotationData = parsed.get('data/annotations/highlights.json') as Annotation[] | undefined;
    if (annotationData) {
      const current = loadAnnotations();
      const ids = new Set(current.map(entry => entry.id));
      const incoming = annotationData.map(item => {
        const id = ids.has(item.id) ? `${item.id}-restored-${Math.random().toString(36).slice(2, 8)}` : item.id;
        ids.add(id);
        return { ...item, id, book: nameMap.get(item.book) ?? item.book };
      });
      annotationsDir.create({ idempotent: true });
      await atomicWrite(annotationFile, JSON.stringify([...current, ...incoming]));
    }

    const importedCollections = parsed.get('data/collections.json') as Collection[] | undefined;
    if (importedCollections) {
      const current = loadCollections();
      let nextId = Math.max(0, ...current.map(item => item.id)) + 1;
      const merged = importedCollections.map(item => ({ ...item, id: nextId++, books: item.books.map(name => nameMap.get(name) ?? name) }));
      await atomicWrite(new File(Paths.document, 'collections.json'), JSON.stringify([...current, ...merged]));
    }

    const preferences = parsed.get('data/narration-preferences.json') as NarrationPreferences | undefined;
    if (preferences) await atomicWrite(new File(Paths.document, 'narration-preferences.json'), JSON.stringify(preferences));
    const appPreferences = parsed.get('data/app-preferences.json') as { appearance: Appearance } | undefined;
    if (appPreferences) await atomicWrite(new File(Paths.document, 'app-preferences.json'), JSON.stringify(appPreferences));

    const activity = parsed.get('data/listening-activity.json') as { goal?: number; sessions?: ListeningSession[] } | undefined;
    if (activity?.sessions) {
      const current = getListeningActivity();
      const goal = Number.isFinite(activity.goal) && (activity.goal ?? 0) > 0 ? activity.goal! : current.goal;
      const currentSessions = current.sessions;
      const importedSessions = activity.sessions.map(session => ({ ...session, name: nameMap.get(session.name) ?? session.name }));
      const all = [...currentSessions, ...importedSessions];
      const unique = [...new Map(all.map(session => [`${session.id}:${session.name}:${session.startedAt}`, session])).values()]
        .sort((a, b) => b.startedAt - a.startedAt).slice(0, 100);
      restoredActivity = { goal, sessions: unique };
      await replaceListeningActivity(restoredActivity);
    }
    onProgress({ label: 'Restore complete', fraction: 1 });
    return { booksAdded: bookEntries.length, preferencesRestored: !!preferences, appearance: appPreferences?.appearance };
  } catch (error) {
    for (const file of addedFiles.reverse()) {
      try { if (file.exists) file.delete(); } catch { /* Continue rolling back other newly added files. */ }
    }
    for (const [name, content] of snapshots) {
      try {
        const destination = name === 'annotations/highlights.json' ? annotationFileAtDocument() : new File(Paths.document, name);
        if (content === null) { if (destination.exists) destination.delete(); }
        else await atomicWrite(destination, content);
      } catch { /* Preserve the original failure; best-effort rollback covers I/O failures. */ }
    }
    if (restoredActivity) {
      try {
        const old = JSON.parse(snapshots.get('listening-activity.json') ?? '{"goal":30,"sessions":[]}');
        await replaceListeningActivity(old);
      } catch { /* The prior activity file remains available as a local snapshot if rollback fails. */ }
    }
    throw error;
  } finally {
    try { if (staging.exists) staging.delete(); } catch { /* Staging cleanup is best effort. */ }
  }
}

function annotationFileAtDocument() {
  return new File(new Directory(Paths.document, 'annotations'), 'highlights.json');
}

export async function shareFile(file: File, mimeType: string, dialogTitle: string) {
  const Sharing = await import('expo-sharing');
  if (!(await Sharing.isAvailableAsync())) throw new Error('The iOS share sheet is not available.');
  await Sharing.shareAsync(file.uri, { mimeType, dialogTitle });
}

export async function shareBookPdf(book: File) {
  await shareFile(book, 'application/pdf', `Export ${book.name}`);
}

export async function exportAnnotations(items: Annotation[], type: 'txt' | 'md') {
  const body = items.map(item => {
    const passage = item.passages.map(part => part.quote).join('\n\n');
    const location = `${item.title}${item.chapter ? ` — ${item.chapter}` : ` — Page ${item.passages[0].page + 1}`}`;
    const date = new Date(item.createdAt).toLocaleDateString();
    return type === 'md' ? `## ${location}\n\n> ${passage.replace(/\n/g, '\n> ')}\n\n${item.note ? `**Note:** ${item.note}\n\n` : ''}Saved ${date}` :
      `${location}\n${passage}\n${item.note ? `\nNote: ${item.note}\n` : ''}\nSaved ${date}`;
  }).join(type === 'md' ? '\n\n---\n\n' : '\n\n--------------------\n\n');
  const filename = `Narra-Notes-${new Date().toISOString().slice(0, 10)}.${type}`;
  const file = new File(Paths.cache, filename);
  try {
    file.create({ overwrite: true });
    await file.write(body || 'No highlights or notes were selected.');
    await shareFile(file, type === 'md' ? 'text/markdown' : 'text/plain', 'Export highlights and notes');
  } finally {
    if (file.exists) file.delete();
  }
}

import { Directory, File, Paths } from 'expo-file-system';
import { writeAsStringAsync } from 'expo-file-system/legacy';

export type ReadingProgress = { page: number; scrollY: number; spokenOffset: number; pageCount?: number; pageTextLength?: number; updatedAt?: number; listenedAt?: number; finished?: boolean; audioUri?: string; audioSeconds?: number; audioParts?: Record<string, number> };

export function isFinished(progress: ReadingProgress | null, totalPages = progress?.pageCount) {
  if (!progress) return false;
  return progress.finished === true || Boolean(totalPages && progress.page + 1 === totalPages &&
    progress.pageTextLength && progress.spokenOffset >= progress.pageTextLength);
}

const pending = new Map<string, { position: ReadingProgress | null; done: Promise<void> }>();
const folder = () => new Directory(Paths.document, 'reading-progress');

export function loadReadingProgress(book: File): ReadingProgress | null {
  const queued = pending.get(book.uri);
  if (queued) return queued.position;
  try {
    const file = new File(folder(), book.name);
    if (!file.exists) return null;
    const position = JSON.parse(file.textSync()) as ReadingProgress;
    if (!Number.isSafeInteger(position.page) || position.page < 0 ||
      !Number.isFinite(position.scrollY) || position.scrollY < 0 ||
      !Number.isSafeInteger(position.spokenOffset) || position.spokenOffset < 0) return null;
    return { ...position, updatedAt: position.updatedAt ?? file.modificationTime ?? undefined };
  } catch {
    return null;
  }
}

function queue(book: File, position: ReadingProgress | null, change: () => Promise<void>) {
  const key = book.uri;
  const previous = pending.get(key)?.done ?? Promise.resolve();
  const done = previous.catch(() => {}).then(change).finally(() => {
    if (pending.get(key)?.done === done) pending.delete(key);
  });
  pending.set(key, { position, done });
  return done;
}

export function saveReadingProgress(book: File, position: ReadingProgress) {
  return queue(book, position, async () => {
    const directory = folder();
    directory.create({ idempotent: true });
    // The legacy iOS writer replaces the file atomically, so an interrupted write leaves the last checkpoint intact.
    await writeAsStringAsync(new File(directory, book.name).uri, JSON.stringify(position));
  });
}

export function removeReadingProgress(book: File) {
  return queue(book, null, async () => {
    const file = new File(folder(), book.name);
    if (file.exists) file.delete();
  });
}

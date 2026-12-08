import { Directory, File, Paths } from 'expo-file-system';
import { bookTitle } from './library';
import { isFinished, type ReadingProgress } from './readingProgress';

export type Chapter = { title: string; page: number };
export type BookInfo = { title?: string; author?: string; pages?: number; chapters?: Chapter[]; cover?: string; bookmark?: number; indexed?: boolean; openedAt?: number; archived?: boolean; queuedAt?: number };
const store = () => new Directory(Paths.document, 'book-info');

export function loadBookInfo(book: File): BookInfo {
  try {
    const entry = new File(store(), book.name);
    return entry.exists ? JSON.parse(entry.textSync()) ?? {} : {};
  } catch {
    return {};
  }
}

export function saveBookInfo(book: File, info: BookInfo) {
  const folder = store();
  folder.create({ idempotent: true });
  new File(folder, book.name).writeSync(JSON.stringify(info));
}

export function removeBookInfo(book: File) {
  const entry = new File(store(), book.name);
  if (entry.exists) entry.delete();
}

export function displayTitle(book: File, info: BookInfo) {
  return info.title || bookTitle(book).replace(/_+/g, ' ').trim() || bookTitle(book);
}

export function progressPercent(progress: ReadingProgress | null, info: BookInfo) {
  const pages = info.pages ?? progress?.pageCount;
  const fraction = progress?.pageTextLength ? Math.min(1, progress.spokenOffset / progress.pageTextLength) : 0;
  if (isFinished(progress, pages)) return 100;
  return pages && pages > 0 ? Math.min(99, Math.round(((progress?.page ?? 0) + fraction) / pages * 100)) : undefined;
}

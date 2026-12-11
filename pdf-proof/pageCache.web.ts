import { File, Paths } from 'expo-file-system';
import type { PdfMessage } from './PdfWebView';

type Page = Extract<PdfMessage, { type: 'page' }>;
const cacheFile = (book: File, page: number) => new File(Paths.document, 'pdf-text-v1', book.name, book.md5 ?? 'unknown', String(page));
export function readCachedPage(book: File, page: number): Page | undefined {
  if (!book.md5) return;
  const file = cacheFile(book, page);
  if (file.exists) return JSON.parse(file.textSync());
}
export function readCachedPages(book: File, count: number) {
  const pages: Page[] = [];
  for (let number = 1; number <= count; number++) {
    const page = readCachedPage(book, number);
    if (page) pages.push(page);
  }
  return pages;
}
export function saveCachedPage(book: File, page: Page) {
  if (book.md5) void cacheFile(book, page.number).write(JSON.stringify(page)).catch(() => {});
}

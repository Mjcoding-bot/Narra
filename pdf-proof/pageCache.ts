import type { File } from 'expo-file-system';
import type { PdfMessage } from './PdfWebView';

type Page = Extract<PdfMessage, { type: 'page' }>;
export function readCachedPage(_book: File, _page: number): Page | undefined { return undefined; }
export function readCachedPages(_book: File, _count: number): Page[] { return []; }
export function saveCachedPage(_book: File, _page: Page) {}

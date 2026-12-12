import { getDocumentAsync } from 'expo-document-picker';
import { Directory, File, FileMode, Paths } from 'expo-file-system';
import { Platform } from 'react-native';
import { readEpubText } from './epub';

export const bookTitle = (file: File) => file.name.replace(/\.(pdf|txt|epub)$/i, '');
export const isEpub = (file: File) => file.extension.toLowerCase() === '.epub';
export const isTextBook = (file: File) => isEpub(file) || file.extension.toLowerCase() === '.txt';

const booksFolder = () => new Directory(Paths.document, 'books');

export function formatSize(bytes: number) {
  if (bytes === 0) return '0 KB';
  return bytes < 1_000_000 ? `${Math.max(1, Math.round(bytes / 1_000))} KB` : `${(bytes / 1_000_000).toFixed(1)} MB`;
}

export function listBooks() {
  const folder = booksFolder();
  if (!folder.exists) return [];
  return folder.list()
    .filter((entry): entry is File => entry instanceof File && /\.(pdf|txt|epub)$/i.test(entry.extension))
    .sort((a, b) => (b.modificationTime ?? 0) - (a.modificationTime ?? 0));
}

export async function importBook() {
  const result = await getDocumentAsync({ type: Platform.OS === 'web' ? ['application/pdf', 'application/epub+zip', '.epub'] : 'application/pdf', copyToCacheDirectory: true });
  if (result.canceled) return null;

  const asset = result.assets[0];
  return storeBook(new File(asset.uri), asset.name);
}

export async function storeBook(source: File, name: string) {
  if (!/^[^/\\]+\.(pdf|epub)$/i.test(name) || /[\u0000-\u001F]/.test(name)) {
    throw new Error('Choose a PDF or EPUB file.');
  }

  if (/\.epub$/i.test(name)) await readEpubText(source);
  else {
    const handle = source.open(FileMode.ReadOnly);
    try {
      const header = await handle.readBytes(Math.min(source.size, 1024));
      if (!String.fromCharCode(...header).includes('%PDF-')) {
        throw new Error('This file does not have a readable PDF header.');
      }
    } finally {
      handle.close();
    }
  }

  const folder = booksFolder();
  folder.create({ idempotent: true });
  const destination = new File(folder, name);
  if (destination.exists) throw new Error('A book with this filename is already in your library.');
  await source.move(destination);
  return destination;
}

export async function readTextPages(file: File) {
  const text = (isEpub(file) ? await readEpubText(file) : file.textSync()).replace(/\r\n?/g, '\n').trim();
  if (!text) throw new Error('This file has no text to read.');
  const pages: string[] = [];
  for (let start = 0; start < text.length;) {
    const limit = Math.min(start + 3200, text.length);
    let end = limit;
    if (limit < text.length) {
      const paragraph = text.lastIndexOf('\n\n', limit - 2);
      if (paragraph > start + 1200) end = paragraph + 2;
      else {
        const space = text.lastIndexOf(' ', limit - 1);
        if (space > start + 2400) end = space + 1;
        else if (/^[\uD800-\uDBFF]$/.test(text[limit - 1])) end -= 1;
      }
    }
    const page = text.slice(start, end).trim();
    if (page) pages.push(page);
    start = end;
  }
  return pages;
}

import { getDocumentAsync } from 'expo-document-picker';
import { Directory, File, FileMode, Paths } from 'expo-file-system';

export const bookTitle = (file: File) => file.name.replace(/\.(pdf|txt)$/i, '');
export const isTextBook = (file: File) => file.extension.toLowerCase() === '.txt';

const booksFolder = () => new Directory(Paths.document, 'books');

export function formatSize(bytes: number) {
  if (bytes === 0) return '0 KB';
  return bytes < 1_000_000 ? `${Math.max(1, Math.round(bytes / 1_000))} KB` : `${(bytes / 1_000_000).toFixed(1)} MB`;
}

export function listBooks() {
  const folder = booksFolder();
  if (!folder.exists) return [];
  return folder.list()
    .filter((entry): entry is File => entry instanceof File && /\.(pdf|txt)$/i.test(entry.extension))
    .sort((a, b) => (b.modificationTime ?? 0) - (a.modificationTime ?? 0));
}

export async function importBook() {
  const result = await getDocumentAsync({ type: 'application/pdf', copyToCacheDirectory: true });
  if (result.canceled) return null;

  const asset = result.assets[0];
  return storePdf(new File(asset.uri), asset.name);
}

async function storePdf(source: File, name: string) {
  if (!/^[^/\\]+\.pdf$/i.test(name) || /[\u0000-\u001F]/.test(name)) {
    throw new Error('Choose a file with a valid .pdf filename.');
  }

  const handle = source.open(FileMode.ReadOnly);
  try {
    const header = await handle.readBytes(Math.min(source.size, 1024));
    if (!String.fromCharCode(...header).includes('%PDF-')) {
      throw new Error('This file does not have a readable PDF header.');
    }
  } finally {
    handle.close();
  }

  const folder = booksFolder();
  folder.create({ idempotent: true });
  const destination = new File(folder, name);
  if (destination.exists) throw new Error('A PDF with this filename is already in your library.');
  await source.move(destination);
  return destination;
}

export function readTextPages(file: File) {
  const text = file.textSync().replace(/\r\n?/g, '\n').trim();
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

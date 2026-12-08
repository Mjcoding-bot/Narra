import { File, Paths } from 'expo-file-system';
import { writeAsStringAsync } from 'expo-file-system/legacy';

export const collectionIcons = [
  ['folder-open', 'Folder'], ['bookmark-border', 'Bookmark'], ['edit', 'Pencil'], ['menu-book', 'Book'], ['mic-none', 'Microphone'],
  ['headphones', 'Headphones'], ['star-border', 'Star'], ['palette', 'Art'], ['music-note', 'Music'], ['restaurant', 'Food'],
] as const;
export type CollectionIcon = (typeof collectionIcons)[number][0];
export type Collection = { id: number; name: string; description: string; icon: CollectionIcon; books: string[] };

const collectionsFile = () => new File(Paths.document, 'collections.json');
let writing: Promise<unknown> = Promise.resolve();

export function loadCollections(): Collection[] {
  const file = collectionsFile();
  if (!file.exists) return [];
  const data: unknown = JSON.parse(file.textSync());
  if (!Array.isArray(data)) throw new Error('Could not load collections.');
  return data;
}

export function changeCollections(change: (current: Collection[]) => Collection[]) {
  const result = writing.catch(() => {}).then(async () => {
    const current = loadCollections();
    const next = change(current);
    if (next !== current) await writeAsStringAsync(collectionsFile().uri, JSON.stringify(next));
    return next;
  });
  writing = result;
  return result;
}

export function removeBookFromCollections(name: string) {
  return changeCollections(current => current.some(item => item.books.includes(name)) ? current.map(item =>
    item.books.includes(name) ? { ...item, books: item.books.filter(book => book !== name) } : item) : current);
}

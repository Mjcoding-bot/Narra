import { Directory, File, Paths } from 'expo-file-system';
import { writeAsStringAsync } from 'expo-file-system/legacy';

export const highlightColors = { Yellow: '#e2bf595c', Green: '#71b99560', Blue: '#76a9e36b', Pink: '#de90bb66' };
export type HighlightColor = keyof typeof highlightColors;
export type Passage = { page: number; start: number; end: number; quote: string; before: string; after: string };
export type Annotation = {
  id: string; book: string; fingerprint: string; title: string; chapter?: string;
  passages: Passage[]; color: HighlightColor; note: string; createdAt: number;
};

const folder = () => new Directory(Paths.document, 'annotations');
const store = () => new File(folder(), 'highlights.json');
let writing = Promise.resolve();

export function loadAnnotations(): Annotation[] {
  const file = store();
  if (!file.exists) return [];
  const entries = JSON.parse(file.textSync());
  if (!Array.isArray(entries)) throw new Error('Invalid annotations file.');
  return entries;
}

export function saveAnnotation(id: string, annotation?: Annotation) {
  const job = writing.then(async () => {
    const entries = loadAnnotations().filter(entry => entry.id !== id);
    if (annotation) entries.push(annotation);
    folder().create({ idempotent: true });
    await writeAsStringAsync(store().uri, JSON.stringify(entries));
  });
  writing = job.catch(() => {});
  return job;
}

export function locatePassage(text: string, passage: Passage): number | undefined {
  if (!passage.quote) return undefined;
  const matches = (start: number) => text.slice(start, start + passage.quote.length) === passage.quote &&
    text.slice(Math.max(0, start - passage.before.length), start) === passage.before &&
    text.slice(start + passage.quote.length, start + passage.quote.length + passage.after.length) === passage.after;
  if (matches(passage.start)) return passage.start;
  let match: number | undefined;
  for (let index = text.indexOf(passage.quote); index >= 0; index = text.indexOf(passage.quote, index + 1)) {
    if (!matches(index)) continue;
    if (match !== undefined) return undefined;
    match = index;
  }
  return match;
}

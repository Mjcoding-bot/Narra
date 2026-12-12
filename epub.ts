import { strFromU8, unzipSync } from 'fflate';
import { FileMode, type File } from 'expo-file-system';

export async function readEpubText(file: File) {
  if (typeof DOMParser === 'undefined') throw new Error('EPUB reading is available in Narra Web.');
  const limit = 64 * 1024 * 1024;
  if (file.size > limit) throw new Error('This EPUB exceeds the 64 MB import limit.');
  const handle = file.open(FileMode.ReadOnly);
  let remaining = limit;
  let entries: Record<string, Uint8Array>;
  try {
    entries = unzipSync(await handle.readBytes(file.size), { filter: entry => {
      if (!/\.(xml|opf|xhtml|html|htm)$/i.test(entry.name)) return false;
      remaining -= entry.originalSize;
      if (remaining < 0) throw new Error('This EPUB contains too much uncompressed text.');
      return true;
    } });
  } finally {
    handle.close();
  }
  const parser = new DOMParser();
  function xml(path: string) {
    const bytes = Object.hasOwn(entries, path) ? entries[path] : undefined;
    if (!bytes) throw new Error('This EPUB is missing a required document.');
    const parsed = parser.parseFromString(strFromU8(bytes).replaceAll('&nbsp;', '&#160;'), 'application/xml');
    if (parsed.querySelector('parsererror')) throw new Error('This EPUB contains unreadable markup or protected content.');
    return parsed;
  }
  const packagePath = xml('META-INF/container.xml').getElementsByTagNameNS('*', 'rootfile')[0]?.getAttribute('full-path');
  if (!packagePath) throw new Error('This EPUB is missing its package manifest.');
  const manifest = xml(packagePath);
  const items = new Map(Array.from(manifest.getElementsByTagNameNS('*', 'item'), item =>
    [item.getAttribute('id'), item.getAttribute('href')]));
  const base = new URL(packagePath, 'https://epub.invalid/');
  const chapters: string[] = [];
  const blocks = new Set(['p', 'div', 'section', 'li', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote', 'tr']);
  function collect(node: Node, parts: string[]) {
    if (node.nodeType === 3) { parts.push((node.nodeValue ?? '').replace(/\s+/g, ' ')); return; }
    if (node.nodeType !== 1) return;
    const tag = (node as Element).localName.toLowerCase();
    if (['script', 'style', 'svg', 'head', 'nav'].includes(tag)) return;
    if (blocks.has(tag) || tag === 'br') parts.push('\n\n');
    node.childNodes.forEach(child => collect(child, parts));
    if (blocks.has(tag)) parts.push('\n\n');
  }
  for (const item of Array.from(manifest.getElementsByTagNameNS('*', 'itemref'))) {
    const href = items.get(item.getAttribute('idref'));
    if (!href) continue;
    const url = new URL(href, base);
    if (url.origin !== 'https://epub.invalid') continue;
    const path = decodeURIComponent(url.pathname.slice(1));
    if (!/\.(xhtml|html|htm)$/i.test(path)) continue;
    const body = xml(path).getElementsByTagNameNS('*', 'body')[0];
    if (!body) continue;
    const parts: string[] = [];
    collect(body, parts);
    const chapter = parts.join('').split(/\n\n+/).map(line => line.trim()).filter(Boolean).join('\n\n');
    if (chapter) chapters.push(chapter);
  }
  if (!chapters.length) throw new Error('This EPUB has no readable text.');
  return chapters.join('\n\n');
}

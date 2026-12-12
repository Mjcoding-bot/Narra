import { md5 } from '@noble/hashes/legacy.js';
import { bytesToHex } from '@noble/hashes/utils.js';

type Entry = { blob?: Blob; text?: string; hash?: string; time: number };
const entries = new Map<string, Entry>();
let db: IDBDatabase;
let freeSpace = Infinity;
async function refreshQuota() {
  const estimate = await navigator.storage?.estimate?.().catch(() => undefined);
  if (estimate?.quota !== undefined) freeSpace = Math.max(0, estimate.quota - (estimate.usage ?? 0));
}
export async function initializeStorage() {
  db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('narra', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('files');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  await new Promise<void>((resolve, reject) => {
    const cursor = db.transaction('files').objectStore('files').openCursor();
    cursor.onerror = () => reject(cursor.error);
    cursor.onsuccess = () => {
      const result = cursor.result;
      if (!result) return resolve();
      entries.set(String(result.key), result.value);
      result.continue();
    };
  });
  await refreshQuota();
}

function update(changes: [string, Entry | undefined][]) {
  const saved = changes.filter(([key]) => key.startsWith('document/'));
  const before = changes.map(([key]) => entries.get(key));
  const apply = (key: string, value?: Entry) => value ? entries.set(key, value) : entries.delete(key);
  for (const [key, value] of changes) apply(key, value);
  if (!saved.length) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    const tx = db.transaction('files', 'readwrite');
    for (const [key, value] of saved) {
      if (value) tx.objectStore('files').put(value, key);
      else tx.objectStore('files').delete(key);
    }
    tx.oncomplete = () => resolve();
    tx.onabort = () => {
      changes.forEach(([key, value], index) => { if (entries.get(key) === value) apply(key, before[index]); });
      reject(new Error(tx.error?.name === 'QuotaExceededError' ? 'Browser storage is full. Free space and try again.' : 'Could not save to browser storage.'));
    };
  });
}
function report(error: unknown) { window.alert(error instanceof Error ? error.message : 'Could not save Narra data.'); }
function path(parts: (string | File | Directory)[]) { return parts.map(part => typeof part === 'string' ? part : part.uri).join('/'); }
export class Directory {
  uri: string;
  constructor(...parts: (string | Directory | File)[]) { this.uri = path(parts); }
  get name() { return this.uri.split('/').pop()!; }
  get exists() { return this.uri === 'cache' || [...entries.keys()].some(key => key.startsWith(this.uri + '/')); }
  create() { /* Directories are represented by file prefixes. */ }
  list() {
    const prefix = this.uri + '/';
    const children = new Set([...entries.keys()].filter(key => key.startsWith(prefix)).map(key => key.slice(prefix.length).split('/')[0]));
    return [...children].map(name => entries.has(prefix + name) ? new File(this, name) : new Directory(this, name));
  }
  delete() { void update([...entries.keys()].filter(key => key.startsWith(this.uri + '/')).map(key => [key, undefined])); }
}
export const Paths = { document: new Directory('document'), cache: new Directory('cache'), get availableDiskSpace() { return freeSpace; } };
export const FileMode = { ReadOnly: 'r' };

async function fingerprint(blob: Blob) {
  const hash = md5.create();
  for (let start = 0; start < blob.size; start += 1024 * 1024) {
    hash.update(new Uint8Array(await blob.slice(start, start + 1024 * 1024).arrayBuffer()));
  }
  return bytesToHex(hash.digest());
}

export class File {
  uri: string;
  constructor(...parts: (string | Directory | File)[]) { this.uri = path(parts); }
  get name() { return this.uri.split('/').pop()!; }
  get extension() { return /\.[^.]+$/.exec(this.name)?.[0] ?? ''; }
  get parentDirectory() { return new Directory(this.uri.slice(0, this.uri.lastIndexOf('/'))); }
  get exists() { return entries.has(this.uri); }
  get size() { return this.blob().size; }
  get md5() { return entries.get(this.uri)?.hash ?? null; }
  get modificationTime() { return entries.get(this.uri)?.time ?? null; }
  blob() {
    const entry = entries.get(this.uri);
    if (!entry) throw new Error('File is unavailable.');
    return entry.blob ?? new Blob([entry.text ?? '']);
  }
  textSync() {
    const entry = entries.get(this.uri);
    if (!entry || entry.text === undefined) throw new Error('Text file is unavailable.');
    return entry.text;
  }
  async text() { return this.blob().text(); }
  create(options?: { overwrite?: boolean }) {
    if (this.exists && !options?.overwrite) throw new Error('File already exists.');
    this.writeSync('');
  }
  async write(content: string) { await update([[this.uri, { text: content, time: Date.now() }]]); }
  async writeBlob(blob: Blob) { await update([[this.uri, { blob, time: Date.now() }]]); }
  writeSync(content: string) { void this.write(content).catch(report); }
  delete() {
    const changes: [string, undefined][] = [[this.uri, undefined]];
    if (this.uri.startsWith('document/books/')) {
      const prefix = 'document/pdf-text-v1/' + this.name + '/';
      for (const key of entries.keys()) if (key.startsWith(prefix)) changes.push([key, undefined]);
    }
    void update(changes).catch(report);
  }
  async transfer(destination: File, remove: boolean, options?: { overwrite?: boolean }) {
    const entry = entries.get(this.uri);
    if (!entry || (destination.exists && !options?.overwrite)) throw new Error('The file could not be transferred.');
    const book = destination.uri.startsWith('document/books/');
    const restored = { ...entry };
    if (book && entry.blob) {
      restored.hash ??= await fingerprint(entry.blob);
      if (/\.txt$/i.test(destination.name)) restored.text = await entry.blob.text();
    }
    await update(remove ? [[destination.uri, restored], [this.uri, undefined]] : [[destination.uri, restored]]);
    if (remove) this.uri = destination.uri;
  }
  move(destination: File, options?: { overwrite?: boolean }) { return this.transfer(destination, true, options); }
  copy(destination: File, options?: { overwrite?: boolean }) { return this.transfer(destination, false, options); }
  open() {
    const blob = this.blob();
    return {
      offset: 0, size: blob.size, close() {},
      async readBytes(length: number) {
        const start = this.offset;
        this.offset += length;
        return new Uint8Array(await blob.slice(start, start + length).arrayBuffer());
      },
    };
  }
  writableStream() {
    const chunks: Blob[] = [];
    return new WritableStream<Uint8Array>({
      write(chunk) { chunks.push(new Blob([Uint8Array.from(chunk)])); },
      close: async () => {
        const blob = new Blob(chunks);
        const text = /^(data\/|.*\/data\/)/.test(this.uri) ? await blob.text() : undefined;
        await update([[this.uri, { blob, text, time: Date.now() }]]);
      },
    });
  }
  async preview() { download(this.uri); }
  static async pickFileAsync(options?: { mimeTypes?: string[] }) {
    const selection = await getDocumentAsync({ type: options?.mimeTypes });
    return selection.canceled ? { canceled: true, result: null } : { canceled: false, result: new File(selection.assets![0].uri) };
  }
}

export async function getDocumentAsync(options?: { type?: string | string[]; multiple?: boolean }) {
  const picked = await new Promise<globalThis.File[]>(resolve => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = Array.isArray(options?.type)
      ? options.type.join(',') + (options.type.includes('audio/*') ? ',.mp3,.m4a,.m4b,.wav' : options.type.includes('application/zip') ? ',.zip' : '')
      : options?.type === '*/*' ? '' : options?.type ?? '';
    input.multiple = options?.multiple === true;
    input.onchange = () => resolve(Array.from(input.files ?? []));
    input.oncancel = () => resolve([]);
    input.click();
  });
  if (!picked.length) return { canceled: true, assets: null };
  await refreshQuota();
  void navigator.storage?.persist?.().catch(() => {});
  for (const key of entries.keys()) if (key.startsWith('cache/picked-')) entries.delete(key);
  const batch = Date.now();
  const assets = picked.map((file, index) => {
    const uri = 'cache/picked-' + batch + '-' + index + '/' + file.name;
    entries.set(uri, { blob: file, time: file.lastModified });
    return { name: file.name, uri };
  });
  return { canceled: false, assets };
}
export const writeAsStringAsync = (uri: string, value: string) => new File(uri).write(value);
export const isAvailableAsync = async () => true;
function download(uri: string) {
  const file = new File(uri);
  const link = document.createElement('a');
  const url = URL.createObjectURL(file.blob());
  link.href = url;
  link.download = file.name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
export async function shareAsync(uri: string) { download(uri); }

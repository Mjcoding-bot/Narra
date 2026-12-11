// This runs in the WebView, under a policy that blocks network access.
const { getDocument, PDFDataRangeTransport, PDFWorker } = globalThis.pdfjsLib;
const send = message => globalThis.ReactNativeWebView.postMessage(JSON.stringify(message));
const workerSource = document.querySelector('#pdf-worker').textContent;
const classicWorker = workerSource.replace(/export\s*\{\s*WorkerMessageHandler\s*\};\s*$/, '')
  .replaceAll('import.meta.url', 'self.location.href');
const maxChunk = 32 * 1024;
let nextRange = 0;
let pdf;
const ranges = new Map();

async function startWorker() {
  let port;
  const workerURL = URL.createObjectURL(new Blob([classicWorker], { type: 'text/javascript' }));
  try {
    // The bundled worker is self-contained. A classic worker avoids module loading at an opaque origin.
    port = new Worker(workerURL);
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => finish(new Error('Worker startup timed out.')), 5000);
      function finish(error) {
        clearTimeout(timeout);
        port.removeEventListener('message', ready);
        port.removeEventListener('error', failed);
        if (error) reject(error);
        else resolve();
      }
      function ready(event) {
        if (event.data?.action === 'ready') finish();
      }
      function failed(event) { finish(new Error(event.message || 'The WebView could not start a worker.')); }
      port.addEventListener('message', ready);
      port.addEventListener('error', failed);
    });
    return PDFWorker.create({ port });
  } catch (error) {
    port?.terminate();
    console.warn(error.message);
    // Some iOS versions restrict local workers. The same worker code can run in the WebView.
    const script = document.createElement('script');
    script.textContent = classicWorker;
    document.head.append(script);
    if (!globalThis.pdfjsWorker?.WorkerMessageHandler) throw new Error('The bundled PDF.js worker could not load.');
    return PDFWorker.create();
  } finally {
    URL.revokeObjectURL(workerURL);
  }
}

function requestChunk(id, range) {
  const start = range.begin + range.offset;
  send({ type: 'range', id, start, length: Math.min(maxChunk, range.bytes.length - range.offset) });
}

class LocalPdfRanges extends PDFDataRangeTransport {
  requestDataRange(begin, end) {
    const id = ++nextRange;
    const range = { begin, offset: 0, bytes: new Uint8Array(end - begin), transport: this };
    ranges.set(id, range);
    requestChunk(id, range);
  }

  abort() {
    ranges.clear();
  }
}

function deliverChunk({ id, data }) {
  const range = ranges.get(id);
  if (!range) return;
  const decoded = atob(data);
  if (decoded.length !== Math.min(maxChunk, range.bytes.length - range.offset)) {
    throw new Error('A local PDF read returned incomplete data.');
  }
  for (let i = 0; i < decoded.length; i++) range.bytes[range.offset + i] = decoded.charCodeAt(i);
  range.offset += decoded.length;
  if (range.offset < range.bytes.length) {
    requestChunk(id, range);
  } else {
    ranges.delete(id);
    range.transport.onDataRange(range.begin, range.bytes);
  }
}

function readingLayout(items) {
  const lines = [];
  let line;
  for (const item of items) {
    if (!('str' in item)) continue;
    const [, , , height, x, y] = item.transform;
    const size = item.height || Math.abs(height) || 12;
    if (item.str.trim()) {
      if (!line || Math.abs(line.y - y) > Math.max(2, size * 0.35) || x - line.right > size * 4 || x + size < line.x) {
        line = { text: '', x, y, size, right: x };
        lines.push(line);
      }
      if (line.text && !/\s$/.test(line.text) && !/^\s/.test(item.str) && x - line.right > size * 0.13) line.text += ' ';
      line.text += item.str;
      line.right = Math.max(line.right, x + item.width);
    } else if (line && item.str) {
      line.text += ' ';
    }
    if (item.hasEOL) line = undefined;
  }
  if (!lines.length) return { readingText: '' };
  const sizes = lines.map(entry => entry.size).sort((a, b) => a - b);
  const bodySize = sizes[Math.floor(sizes.length / 2)];
  const hasHeading = lines.length >= 3 && lines[0].size > bodySize * 1.3 && lines[0].text.length <= 100
    && lines[1].size <= bodySize * 1.3;
  const heading = hasHeading ? lines.shift().text.trim() : undefined;
  const lineHeights = lines.slice(1).map((entry, i) => lines[i].y - entry.y)
    .filter(gap => gap > bodySize * 0.6 && gap < bodySize * 2).sort((a, b) => a - b);
  const leading = lineHeights[Math.floor(lineHeights.length / 2)] ?? bodySize * 1.2;
  const left = Math.min(...lines.map(entry => entry.x));
  const paragraphs = [];
  let previous;
  for (const entry of lines) {
    const content = entry.text.trim();
    const gap = previous ? previous.y - entry.y : 0;
    const paragraphBreak = !previous || gap <= 0 || gap > leading * 1.4 ||
      previous.x + bodySize * 0.65 < entry.x && previous.x < left + bodySize;
    if (paragraphBreak) paragraphs.push(content);
    else if (paragraphs.at(-1).endsWith('\u00ad')) paragraphs[paragraphs.length - 1] = paragraphs.at(-1).slice(0, -1) + content;
    else paragraphs[paragraphs.length - 1] += ' ' + content;
    previous = entry;
  }
  return { readingText: paragraphs.join('\n\n'), heading };
}

async function readPage(number) {
  const page = await pdf.getPage(number);
  try {
    const { items } = await page.getTextContent();
    let text = '';
    for (const item of items) {
      if (!('str' in item)) continue;
      if (item.str && text && !/\s$/.test(text) && !/^\s/.test(item.str)) text += ' ';
      text += item.str;
      if (item.hasEOL) text += '\n';
    }
    return { text: text.trim(), ...readingLayout(items) };
  } finally {
    page.cleanup();
  }
}

function reportError(error) {
  send({ type: 'error', message: error?.name === 'PasswordException'
    ? 'This PDF is password protected. Open an unlocked copy.'
    : error?.message || 'PDF.js could not extract this document.' });
}

globalThis.narraPdfReceive = async message => {
  try {
    if (message.type === 'range-data') {
      deliverChunk(message);
    } else if (message.type === 'open') {
      const worker = await startWorker();
      pdf = await getDocument({
        worker,
        range: new LocalPdfRanges(message.length, null),
        rangeChunkSize: 64 * 1024,
        disableStream: true,
        disableAutoFetch: true,
        useWasm: false,
        isEvalSupported: false,
        enableXfa: false,
      }).promise;
      const metadata = await pdf.getMetadata().catch(() => null);
      const title = typeof metadata?.info?.Title === 'string' ? metadata.info.Title.trim() : undefined;
      const author = typeof metadata?.info?.Author === 'string' ? metadata.info.Author.trim() : undefined;
      send({ type: 'document', pages: pdf.numPages, title, author, worker: typeof Worker !== 'undefined' && worker.port instanceof Worker });
    } else if (message.type === 'page') {
      send({ type: 'page', number: message.number, ...await readPage(message.number) });
    } else if (message.type === 'scan-all') {
      const skipped = new Set(Array.isArray(message.skipPages) ? message.skipPages : []);
      for (let number = 1; number <= pdf.numPages; number++) {
        if (skipped.has(number)) continue;
        send({ type: 'scan-progress', number, total: pdf.numPages });
        send({ type: 'page', number, ...await readPage(number) });
      }
      send({ type: 'scan-complete', pages: pdf.numPages });
    } else if (message.type === 'search') {
      const query = message.query.trim().toLocaleLowerCase();
      const matches = [];
      for (let page = 1; query && page <= pdf.numPages; page++) {
        const { text } = await readPage(page);
        const index = text.toLocaleLowerCase().indexOf(query);
        if (index >= 0) matches.push({ page, excerpt: text.slice(Math.max(0, index - 35), index + query.length + 45) });
      }
      send({ type: 'matches', matches });
    } else if (message.type === 'render') {
      const page = await pdf.getPage(message.number);
      const size = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale: Math.min(2, 1400 / Math.max(size.width, size.height)) });
      const canvas = document.createElement('canvas');
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      try {
        await page.render({ canvas, viewport }).promise;
        send({ type: 'rendered', number: message.number, uri: canvas.toDataURL('image/jpeg', 0.86), width: canvas.width, height: canvas.height });
      } finally {
        canvas.width = canvas.height = 0;
        page.cleanup();
      }
    } else if (message.type === 'contents') {
      const entries = [];
      try {
        const pending = [...await pdf.getOutline() ?? []];
        for (const item of pending) {
          if (entries.length >= 120) break;
          if (item.items?.length) pending.push(...item.items);
          if (!item.title || !item.dest) continue;
          const dest = typeof item.dest === 'string' ? await pdf.getDestination(item.dest) : item.dest;
          if (!dest?.length) continue;
          const page = typeof dest[0] === 'number' ? dest[0] : await pdf.getPageIndex(dest[0]).catch(() => -1);
          if (page >= 0 && page < pdf.numPages) entries.push({ title: item.title, page: page + 1 });
        }
      } catch {
        // A malformed outline should not prevent page navigation.
      }
      entries.sort((a, b) => a.page - b.page);
      send({ type: 'contents', entries });
    } else if (message.type === 'cover') {
      let page;
      let canvas;
      try {
        page = await pdf.getPage(1);
        const full = page.getViewport({ scale: 1 });
        const viewport = page.getViewport({ scale: 360 / Math.max(full.width, full.height) });
        canvas = document.createElement('canvas');
        canvas.width = Math.ceil(viewport.width);
        canvas.height = Math.ceil(viewport.height);
        await page.render({ canvas, viewport }).promise;
        const uri = canvas.toDataURL('image/jpeg', 0.78);
        send({ type: 'cover', uri: uri.startsWith('data:image/jpeg;') && uri.length <= 160_000 ? uri : undefined });
      } catch {
        send({ type: 'cover' });
      } finally {
        if (canvas) canvas.width = canvas.height = 0;
        page?.cleanup();
      }
    } else if (message.type === 'scan') {
      for (let number = 1; number <= pdf.numPages; number++) {
        send({ type: 'scan-progress', number });
        const result = await readPage(number);
        if (result.text) {
          send({ type: 'page', number, ...result });
          return;
        }
      }
      send({ type: 'no-text' });
    }
  } catch (error) {
    reportError(error);
  }
};

send({ type: 'ready' });

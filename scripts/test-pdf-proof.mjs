import assert from 'node:assert/strict';
import { access, mkdir, open, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { chromium } from 'playwright-core';
import './build-pdf-proof.mjs';

const require = createRequire(import.meta.url);
const output = new URL('../pdf-proof/fixtures/', import.meta.url);
await mkdir(output, { recursive: true });

const stream = (content, dictionary = '') => `<< /Length ${Buffer.byteLength(content, 'latin1')} ${dictionary} >>\nstream\n${content}\nendstream`;
const text = (value, x = 48, y = 730, size = 14) => `BT /F1 ${size} Tf ${x} ${y} Td (${value}) Tj ET\n`;

async function fixture(name, pages, { image = false, outline = false } = {}) {
  const resources = image ? '/XObject << /Scan 4 0 R >>' : '/Font << /F1 3 0 R >>';
  const firstPage = 5;
  const firstStream = firstPage + pages.length;
  const objects = [
    `<< /Type /Catalog /Pages 2 0 R ${outline ? `/Outlines ${firstStream + pages.length} 0 R` : ''} >>`,
    `<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, i) => `${firstPage + i} 0 R`).join(' ')}] >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    stream('00FF003C42665A423C00007E183C18187E0000FF0000>', '/Type /XObject /Subtype /Image /Width 16 /Height 10 /ColorSpace /DeviceGray /BitsPerComponent 1 /Filter /ASCIIHexDecode'),
  ];
  pages.forEach((_, i) => objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << ${resources} >> /Contents ${firstStream + i} 0 R >>`));
  pages.forEach(content => objects.push(stream(content)));
  if (outline) {
    const root = firstStream + pages.length;
    objects.push(`<< /Type /Outlines /First ${root + 1} 0 R /Last ${root + 1} 0 R /Count 1 >>`,
      `<< /Title (The Reading Room) /Parent ${root} 0 R /Dest [${firstPage} 0 R /Fit] >>`);
  }
  const pieces = ['%PDF-1.7\n'];
  const offsets = ['0000000000 65535 f \n'];
  let size = pieces[0].length;
  objects.forEach((body, i) => {
    const part = `${i + 1} 0 obj\n${body}\nendobj\n`;
    offsets.push(`${String(size).padStart(10, '0')} 00000 n \n`);
    pieces.push(part);
    size += part.length;
  });
  pieces.push(`xref\n0 ${offsets.length}\n${offsets.join('')}trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${size}\n%%EOF\n`);
  const url = new URL(name, output);
  await writeFile(url, pieces.join(''), 'latin1');
  return url;
}

const padding = `%${'x'.repeat(12_000)}\n`;
const normal = await fixture('normal.pdf', [text('The first page has selectable text.'), text('Narration continues on page two.')]);
const large = await fixture('large-700-pages.pdf', Array.from({ length: 700 }, (_, i) => padding + text(`Long book page ${i + 1} of 700.`)));
const columns = await fixture('two-columns.pdf', [
  text('Right column first in PDF order.', 318, 730) + text('Left column second in PDF order.', 48, 730)
    + text('Left column second line.', 48, 706) + text('Right column second line.', 318, 706),
]);
const scan = await fixture('image-only-scan.pdf', Array(2).fill('q 400 0 0 250 48 400 cm /Scan Do Q\n'), { image: true });
const reflow = await fixture('reflow.pdf', [
  text('The Reading Room', 48, 730, 28) + text('The PDF wraps this sentence', 48, 686) +
    text('across two printed lines.', 48, 669) + text('A second paragraph begins here.', 48, 630) +
    text('This line is part of it.', 48, 613),
], { outline: true });
const broken = new URL('invalid.pdf', output);
await writeFile(broken, '%PDF-1.7\nInvalid document.');
const html = require('../pdf-proof/generated/html.js');

const edge = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const executablePath = process.env.NARRA_TEST_BROWSER || (process.platform === 'win32' && await access(edge).then(() => true, () => false) ? edge : undefined);
const browser = await chromium.launch({ executablePath });

async function check(url, verify, { fallback = false } = {}) {
  const context = await browser.newContext();
  await context.route(/^https?:/i, route => route.abort());
  const page = await context.newPage();
  const file = await open(url);
  const { size } = await file.stat();
  const reads = { bytes: 0, max: 0 };
  const errors = [];
  const network = [];
  const warnings = [];
  page.on('console', event => { if (['warning', 'error'].includes(event.type())) warnings.push(event.text()); });
  page.on('request', request => { if (/^https?:/i.test(request.url())) network.push(request.url()); });
  page.on('pageerror', error => errors.push(error.message));
  try {
    const send = message => page.evaluate(data => { void window.narraPdfReceive(data); }, message);
    await page.exposeFunction('readPdfRange', async (start, length) => {
      assert(Number.isInteger(start) && start >= 0 && start + length <= size);
      assert(length > 0 && length <= 32 * 1024, `Unexpected bridge read of ${length} bytes`);
      reads.bytes += length;
      reads.max = Math.max(reads.max, length);
      const chunk = Buffer.alloc(length);
      const { bytesRead } = await file.read(chunk, 0, length, start);
      assert.equal(bytesRead, length);
      return chunk.toString('base64');
    });
    await page.evaluate(forceFallback => {
      if (forceFallback) window.Worker = class extends Worker { constructor() { throw new Error('Worker blocked for fallback test.'); } };
      window.messages = [];
      window.ReactNativeWebView = { postMessage: async value => {
        const message = JSON.parse(value);
        if (message.type === 'range') {
          const data = await window.readPdfRange(message.start, message.length);
          void window.narraPdfReceive({ type: 'range-data', id: message.id, data });
        } else {
          window.messages.push(message);
        }
      } };
    }, fallback);
    await page.setContent(html);
    async function take(type) {
      try {
        await page.waitForFunction(event => window.messages.some(message => message.type === event || message.type === 'error'), type, { timeout: 10_000 });
      } catch (error) {
        throw new Error(`Waiting for ${type}: ${errors.join('; ') || error.message}`);
      }
      const message = await page.evaluate(event => {
        const index = window.messages.findIndex(item => item.type === event || item.type === 'error');
        return window.messages.splice(index, 1)[0];
      }, type);
      if (message.type === 'error' && type !== 'error') throw new Error(message.message);
      return message;
    }
    await take('ready');
    await send({ type: 'open', length: size });
    await verify({ send, take, reads, size, warnings });
    assert.deepEqual(network, []);
    assert.deepEqual(errors, []);
    console.log(`${url.pathname.split('/').pop()}${fallback ? ' (WebView fallback)' : ''} passed · ${reads.bytes.toLocaleString()} bytes read · max bridge read ${reads.max.toLocaleString()} bytes`);
  } finally {
    await file.close();
    await context.close();
  }
}

async function extract(send, take, number) {
  await send({ type: 'page', number });
  const result = await take('page');
  assert.equal(result.number, number);
  return result.text;
}

try {
  await check(normal, async ({ send, take, warnings }) => {
    const doc = await take('document');
    assert.equal(doc.pages, 2);
    assert.equal(doc.worker, true, `Expected the bundled worker to run. ${warnings.join(' ')}`);
    assert.equal(await extract(send, take, 1), 'The first page has selectable text.');
    assert.equal(await extract(send, take, 2), 'Narration continues on page two.');
  });
  await check(normal, async ({ send, take }) => {
    assert.equal((await take('document')).worker, false);
    assert.equal(await extract(send, take, 1), 'The first page has selectable text.');
  }, { fallback: true });
  await check(large, async ({ send, take, reads, size, warnings }) => {
    assert.equal((await take('document')).pages, 700);
    const openedBytes = reads.bytes;
    const checkpoints = [];
    for (const number of [1, 2, 350, 700]) {
      assert.equal(await extract(send, take, number), `Long book page ${number} of 700.`);
      checkpoints.push(reads.bytes);
    }
    assert(reads.bytes < size / 4, `Expected demand reads, fetched ${reads.bytes} of ${size} bytes. Opened at ${openedBytes}; page checkpoints ${checkpoints.join(', ')}. ${warnings.join(' ')}`);
  });
  await check(columns, async ({ send, take }) => {
    await take('document');
    const result = await extract(send, take, 1);
    for (const line of ['Right column first in PDF order.', 'Left column second in PDF order.', 'Left column second line.', 'Right column second line.']) assert(result.includes(line));
    assert(result.indexOf('Right column first') < result.indexOf('Left column second'));
  });
  await check(scan, async ({ send, take }) => {
    assert.equal((await take('document')).pages, 2);
    assert.equal(await extract(send, take, 1), '');
    await send({ type: 'scan' });
    await take('no-text');
  });
  await check(reflow, async ({ send, take }) => {
    await take('document');
    await send({ type: 'page', number: 1 });
    const page = await take('page');
    assert.equal(page.heading, 'The Reading Room');
    assert.equal(page.readingText, 'The PDF wraps this sentence across two printed lines.\n\nA second paragraph begins here. This line is part of it.');
    await send({ type: 'contents' });
    assert.deepEqual((await take('contents')).entries, [{ title: 'The Reading Room', page: 1 }]);
  });
  await check(broken, async ({ take }) => assert.match((await take('error')).message, /PDF|invalid/i));
} finally {
  await browser.close();
}

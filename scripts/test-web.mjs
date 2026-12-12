import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';
import { strToU8, zipSync } from 'fflate';

const types = { js: 'text/javascript', html: 'text/html', webmanifest: 'application/manifest+json' };
const server = createServer(async (request, response) => {
  const path = decodeURIComponent(new URL(request.url, 'http://localhost').pathname);
  const file = path === '/' ? '/index.html' : path;
  try {
    response.setHeader('Content-Type', types[file.split('.').pop()] ?? 'application/octet-stream');
    response.end(await readFile(new URL('../dist-web' + file, import.meta.url)));
  } catch { response.writeHead(404).end(); }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
let browser;
try {
  browser = await chromium.launch({ channel: 'chrome' });
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  page.on('pageerror', error => console.error(error));
  const url = 'http://127.0.0.1:' + server.address().port;
  await page.goto(url);
  await page.getByText('Your bookshelf is waiting').waitFor();
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
  await context.setOffline(true);
  await page.reload();
  await page.getByText('Your bookshelf is waiting').waitFor();
  const chooser = page.waitForEvent('filechooser');
  await page.getByText('Import First Book').click();
  await page.getByText('Upload a file').click();
  const content = 'BT /F1 20 Tf 20 100 Td (Narra offline sample) Tj ET';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Length ' + content.length + ' >>\nstream\n' + content + '\nendstream',
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = objects.map((object, index) => {
    const offset = pdf.length;
    pdf += (index + 1) + ' 0 obj\n' + object + '\nendobj\n';
    return String(offset).padStart(10, '0') + ' 00000 n \n';
  });
  const xref = pdf.length;
  pdf += 'xref\n0 6\n0000000000 65535 f \n' + offsets.join('') + 'trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n' + xref + '\n%%EOF';
  await (await chooser).setFiles({ name: 'Offline sample.pdf', mimeType: 'application/pdf', buffer: Buffer.from(pdf) });
  await page.getByText('Narra offline sample', { exact: true }).first().waitFor();
  await page.getByRole('button', { name: 'Highlights and notes' }).click();
  await page.getByText('Select text on this page', { exact: true }).click();
  const passage = page.frameLocator('iframe[title="Select a passage"]').locator('section').first();
  await passage.evaluate(section => {
    const selection = getSelection();
    selection.selectAllChildren(section);
    document.dispatchEvent(new Event('selectionchange'));
  });
  await page.getByText('Add Note', { exact: true }).click();
  await page.getByLabel('Personal note').fill('Saved while offline');
  await page.getByText('Save', { exact: true }).click();
  await page.getByLabel('Personal note').waitFor({ state: 'hidden' });
  await page.reload();
  await page.getByText('Offline sample', { exact: true }).first().click();
  await page.getByText('Open original PDF', { exact: true }).click();
  await page.getByLabel('PDF page 1').waitFor();
  await page.getByLabel('Search in PDF').fill('offline sample');
  await page.getByText('Search', { exact: true }).click();
  await page.getByText('1 matching pages', { exact: true }).waitFor();
  await page.getByText('Done', { exact: true }).click();
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await page.getByRole('tab', { name: 'Home' }).click();
  await page.getByRole('button', { name: 'Settings' }).click();
  const download = page.waitForEvent('download');
  await page.getByText('Export Full Backup', { exact: true }).click();
  const archive = await download;
  const restore = page.waitForEvent('filechooser');
  await page.getByText('Restore Backup', { exact: true }).click();
  await (await restore).setFiles({ name: archive.suggestedFilename(), mimeType: 'application/zip', buffer: await readFile(await archive.path()) });
  await page.getByText('Backup restored', { exact: true }).waitFor();
  const notes = await page.evaluate(() => new Promise((resolve, reject) => {
    const open = indexedDB.open('narra', 1);
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const request = db.transaction('files').objectStore('files').get('document/annotations/highlights.json');
      request.onerror = () => { db.close(); reject(request.error); };
      request.onsuccess = () => { db.close(); resolve(JSON.parse(request.result.text)); };
    };
  }));
  assert.equal(notes.filter(note => note.note === 'Saved while offline').length, 2);
  assert.equal(await page.evaluate(() => navigator.onLine), false);
  const epub = zipSync({
    mimetype: strToU8('application/epub+zip'),
    'META-INF/container.xml': strToU8('<container><rootfiles><rootfile full-path="OPS/book.opf"/></rootfiles></container>'),
    'OPS/book.opf': strToU8('<package><manifest><item id="b" href="b.xhtml"/><item id="a" href="a.xhtml"/></manifest><spine><itemref idref="a"/><itemref idref="b"/></spine></package>'),
    'OPS/a.xhtml': strToU8('<html><body><p>First EPUB passage.</p></body></html>'),
    'OPS/b.xhtml': strToU8('<html><body><p>Second EPUB passage.</p></body></html>'),
  });
  await page.locator('dialog').getByRole('button', { name: 'OK' }).click();
  await page.getByRole('button', { name: 'Back to Home' }).click();
  const epubChooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Import options' }).first().click();
  await page.getByText('Upload a file').click();
  await (await epubChooser).setFiles({ name: 'Offline EPUB.epub', mimeType: 'application/epub+zip', buffer: Buffer.from(epub) });
  await page.getByText('Second EPUB passage.').waitFor();
  const order = await page.locator('body').innerText();
  assert.ok(order.indexOf('First EPUB passage.') < order.indexOf('Second EPUB passage.'));
  console.log('Chrome passed offline PDF and EPUB import, EPUB spine order, PDF rendering, search, library persistence, and ZIP export and restore.');
} finally {
  await browser?.close();
  server.close();
}

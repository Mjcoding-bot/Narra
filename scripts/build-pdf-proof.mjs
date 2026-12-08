import { mkdir, readFile, writeFile } from 'node:fs/promises';

const fromRoot = path => new URL(`../${path}`, import.meta.url);
const [main, worker, license, engine] = await Promise.all([
  'node_modules/pdfjs-dist/legacy/build/pdf.min.mjs',
  'node_modules/pdfjs-dist/legacy/build/pdf.worker.min.mjs',
  'node_modules/pdfjs-dist/LICENSE',
  'pdf-proof/engine.mjs',
].map(path => readFile(fromRoot(path), 'utf8')));

// Escape closing script tags in third-party JavaScript before embedding it in HTML.
const inline = source => source.replace(/<\/script/gi, '<\\/script');
const html = `<!doctype html><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' blob:; worker-src blob:; connect-src 'none'; base-uri 'none'">
<script type="text/plain">${inline(license)}</script>
<script type="text/plain" id="pdf-worker">${inline(worker)}</script>
<script type="module">${inline(main)}
;{
${inline(engine)}
}
</script>`;

await mkdir(fromRoot('pdf-proof/generated'), { recursive: true });
await writeFile(fromRoot('pdf-proof/generated/html.js'), `module.exports = ${JSON.stringify(html)};\n`);

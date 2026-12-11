import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';

execFileSync(process.execPath, ['scripts/build-pdf-proof.mjs'], { stdio: 'inherit' });
execFileSync(process.execPath, ['scripts/prepare-sync-test.mjs'], { stdio: 'inherit' });
execFileSync(process.execPath, ['node_modules/expo/bin/cli', 'export', '--platform', 'web', '--output-dir', 'dist-web'], { stdio: 'inherit' });
const root = 'dist-web';
const bundleDirectory = root + '/_expo/static/js/web';
const bundleFile = readdirSync(bundleDirectory).find(file => file.endsWith('.js'));
const bundlePath = bundleDirectory + '/' + bundleFile;
let bundle = readFileSync(bundlePath, 'utf8');
const fontDirectory = root + '/fonts';
mkdirSync(fontDirectory, { recursive: true });
for (const font of readdirSync(root + '/assets/node_modules', { recursive: true, withFileTypes: true })) {
  if (!font.isFile() || !font.name.endsWith('.ttf')) continue;
  const relativePath = (font.parentPath + '/' + font.name).replaceAll('\\', '/').slice((root + '/').length);
  const targetName = font.name;
  copyFileSync(root + '/' + relativePath, fontDirectory + '/' + targetName);
  bundle = bundle.replaceAll('/' + relativePath, '/fonts/' + targetName);
}
writeFileSync(bundlePath, bundle);
const html = root + '/index.html';
writeFileSync(html, readFileSync(html, 'utf8').replace(/(<meta name="viewport" content="[^"]*)"/, '$1, viewport-fit=cover"').replace('</head>', `
<link rel="manifest" href="/manifest.webmanifest">
<link rel="apple-touch-icon" href="/narra-192.png">
<meta name="theme-color" content="#121214">
<style>html,body{background:#121214} #narra-loading{position:fixed;inset:0;display:grid;place-items:center;color:white;font:24px Georgia} #narra-loading img{width:192px;height:192px}</style>
</head>`).replace('</body>', '<div id="narra-loading"><img src="/narra-192.png" alt="Loading Narra"></div></body>'));
const files = readdirSync(root, { recursive: true, withFileTypes: true })
  .filter(file => file.isFile() && !['_headers', 'sw.js'].includes(file.name))
  .map(file => (file.parentPath + '/' + file.name).replaceAll('\\', '/').slice(root.length))
  .filter(file => !file.startsWith('/sync-test/vendor/charsiu/assets/') &&
    !file.startsWith('/sync-test/vendor/whisper-ort/') &&
    !['/sync-test/vendor/ort-wasm-simd-threaded.mjs', '/sync-test/vendor/ort-wasm-simd-threaded.wasm'].includes(file))
  .sort();
const hash = createHash('sha256');
hash.update('service-worker-v2');
for (const file of files) hash.update(file).update(readFileSync(root + file));
writeFileSync(root + '/sw.js', `
const cacheName = 'narra-shell-${hash.digest('hex').slice(0, 16)}';
const assets = ${JSON.stringify(files.map(path => path === '/index.html' ? '/' : path.split('/').map(encodeURIComponent).join('/')))};
self.addEventListener('install', event => event.waitUntil(caches.open(cacheName).then(cache => cache.addAll(assets)).then(() => self.skipWaiting())));
self.addEventListener('activate', event => event.waitUntil(caches.keys().then(keys =>
  Promise.all(keys.filter(key => key.startsWith('narra-shell-') && key !== cacheName).map(key => caches.delete(key)))
).then(() => self.clients.claim())));
self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== self.location.origin) return;
  if (event.request.mode === 'navigate') {
    event.respondWith(caches.open(cacheName).then(cache => cache.match('/')).then(response => response || fetch(event.request)));
  } else if (assets.includes(url.pathname)) {
    event.respondWith(caches.open(cacheName).then(cache => cache.match(url.pathname)).then(response => response || fetch(event.request)));
  } else if (['/sync-test/vendor/ort-wasm-simd-threaded.mjs', '/sync-test/vendor/ort-wasm-simd-threaded.wasm'].includes(url.pathname)) {
    event.respondWith(caches.open('narra-charsiu-sync-v1').then(cache => cache.match(url.href))
      .then(response => response || fetch(event.request)));
  } else if (url.pathname.startsWith('/sync-test/vendor/whisper-ort/')) {
    event.respondWith(caches.open('narra-whisper-sync-v1').then(cache => cache.match(url.href))
      .then(response => response || fetch(event.request)));
  }
});
`);

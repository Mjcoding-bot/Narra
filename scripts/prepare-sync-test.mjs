import { execFileSync } from 'node:child_process';
import { mkdirSync, existsSync, readFileSync, renameSync, rmSync, writeFileSync, copyFileSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';

const output = 'public/sync-test/vendor';
const archive = '.expo/narra-transformers-3.5.1.tgz';
mkdirSync(output, { recursive: true });
const download = (url, file) => {
  execFileSync('curl', ['-fsSL', '--retry', '2', url, '-o', file + '.part'], { stdio: 'inherit' });
  renameSync(file + '.part', file);
};
if (!existsSync(output + '/transformers-bundle.mjs')) {
  mkdirSync('.expo', { recursive: true });
  if (!existsSync(archive)) download('https://registry.npmjs.org/@huggingface/transformers/-/transformers-3.5.1.tgz', archive);
  if (createHash('sha256').update(readFileSync(archive)).digest('hex') !== 'b8e9d201f92c7e2001de3601ef47d5a257985921f8f6ffc76734a5ec021bb53e') {
    throw new Error('The speech runtime failed its checksum.');
  }
  for (const [source, target] of [['dist/transformers.min.js', 'transformers-bundle.mjs'], ['LICENSE', 'LICENSE']]) {
    writeFileSync(output + '/' + target, execFileSync('tar', ['-xOf', archive, 'package/' + source], { maxBuffer: 8_000_000 }));
  }
}
rmSync(output + '/transformers.mjs', { force: true });
const whisperRuntime = output + '/whisper-ort';
mkdirSync(whisperRuntime, { recursive: true });
for (const extension of ['mjs', 'wasm']) {
  const name = 'ort-wasm-simd-threaded.' + extension;
  if (!existsSync(whisperRuntime + '/' + name)) {
    download('https://cdn.jsdelivr.net/npm/onnxruntime-web@1.22.0-dev.20250409-89f8206ba4/dist/' + name,
      whisperRuntime + '/' + name);
  }
}

const charsiu = output + '/charsiu';
mkdirSync(charsiu + '/dist', { recursive: true });
mkdirSync(charsiu + '/assets', { recursive: true });
for (const file of readdirSync('node_modules/charsiu-js/dist')) {
  if (file.endsWith('.js')) copyFileSync('node_modules/charsiu-js/dist/' + file, charsiu + '/dist/' + file);
}
for (const file of ['cmudict.json', 'homographs.json', 'g2p_gru.bin', 'g2p_gru.json', 'g2p_vocab.json', 'vocab_en.json']) {
  copyFileSync('node_modules/charsiu-js/assets/' + file, charsiu + '/assets/' + file);
}
copyFileSync('node_modules/charsiu-js/LICENSE', charsiu + '/LICENSE');
copyFileSync('node_modules/charsiu-js/ATTRIBUTION.md', charsiu + '/ATTRIBUTION.md');
copyFileSync('node_modules/onnxruntime-web/dist/ort.all.bundle.min.mjs', output + '/ort.all.bundle.min.mjs');
copyFileSync('node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.mjs', output + '/ort-wasm-simd-threaded.mjs');
copyFileSync('node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.wasm', output + '/ort-wasm-simd-threaded.wasm');
writeFileSync(output + '/ONNX-RUNTIME-LICENSE.txt', `MIT License

Copyright (c) Microsoft Corporation.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
`);

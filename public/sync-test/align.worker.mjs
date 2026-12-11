import * as ort from './vendor/ort.all.bundle.min.mjs';
import { G2p, PhonemizerEn, normalize, softmaxRows, seq2duration } from './vendor/charsiu/dist/index.js';
import { loadG2pAssets, loadPhoneVocab } from './vendor/charsiu/dist/assets-web.js';

const cacheName = 'narra-charsiu-sync-v1';
const revision = 'd22b7e9b99d5fb2bed3e10fa8014917c2a4403dd';
const modelUrl = `https://huggingface.co/mnaoizyyy/charsiu-js-models/resolve/${revision}/en_w2v2_fc_10ms/model_quantized.onnx`;
const assetNames = ['cmudict.json', 'homographs.json', 'g2p_gru.bin', 'g2p_gru.json', 'g2p_vocab.json', 'vocab_en.json'];
const assetBase = new URL('./vendor/charsiu/assets/', import.meta.url).href;
const wasmUrl = new URL('./vendor/ort-wasm-simd-threaded.wasm', import.meta.url).href;
const wasmModuleUrl = new URL('./vendor/ort-wasm-simd-threaded.mjs', import.meta.url).href;
const network = fetch.bind(self);
const cachePromise = caches.open(cacheName);
const cachedFetch = async (input, options) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  const cache = await cachePromise;
  if (url === modelUrl || url.startsWith(assetBase) || url === wasmUrl || url === wasmModuleUrl) {
    const response = await cache.match(url);
    if (response) return response;
  }
  return network(input, options);
};
self.fetch = cachedFetch;
ort.env.wasm.numThreads = 1;
ort.env.wasm.proxy = false;
ort.env.wasm.wasmPaths = { wasm: wasmUrl, mjs: wasmModuleUrl };

let session;
let phonemizer;
let referenceWords = [];
let referenceTokens = [];
let wordsPerSecond = 2.2;
let lastAcoustic;

async function download(url, cache) {
  if (await cache.match(url)) return;
  const response = await network(url);
  if (!response.ok) throw new Error('Could not download an offline alignment file (' + response.status + ').');
  await cache.put(url, response);
}

async function install() {
  const cache = await cachePromise;
  await download(wasmUrl, cache);
  await download(wasmModuleUrl, cache);
  for (const [index, name] of assetNames.entries()) {
    await download(assetBase + name, cache);
    self.postMessage({ progress: 'Saving English phonemizer files · ' + (index + 1) + '/' + assetNames.length });
  }
  if (!await cache.match(modelUrl)) {
    const response = await network(modelUrl);
    if (!response.ok) throw new Error('Could not download the English CharSIU model (' + response.status + ').');
    const expected = Number(response.headers.get('content-length'));
    if (Number.isFinite(expected) && expected > 0 && expected < 80_000_000) {
      throw new Error('The downloaded CharSIU model was incomplete. Check the connection and retry.');
    }
    const store = cache.put(modelUrl, response.clone());
    const reader = response.body?.getReader();
    if (reader && expected) {
      let received = 0;
      while (true) {
        const item = await reader.read();
        if (item.done) break;
        received += item.value.byteLength;
        self.postMessage({ progress: 'Downloading English alignment model · ' + Math.min(99, Math.floor(received / expected * 100)) + '%' });
      }
    }
    await store;
  }
  await cache.put(new URL('./ready', import.meta.url).href, new Response('ready'));
}

async function hasModel() {
  const cache = await cachePromise;
  const files = [modelUrl, wasmUrl, wasmModuleUrl, ...assetNames.map(name => assetBase + name)];
  return (await Promise.all(files.map(url => cache.match(url)))).every(Boolean);
}

async function loadEngine() {
  if (session) return;
  self.postMessage({ progress: 'Loading CharSIU and ONNX Runtime…' });
  const cache = await cachePromise;
  const response = await cache.match(modelUrl);
  if (!response) throw new Error('Download the offline alignment model first.');
  const modelBlob = URL.createObjectURL(await response.blob());
  try {
    session = await ort.InferenceSession.create(modelBlob, { executionProviders: ['wasm'], graphOptimizationLevel: 'all' });
  } finally { URL.revokeObjectURL(modelBlob); }
  phonemizer = new PhonemizerEn(new G2p(await loadG2pAssets(assetBase)), await loadPhoneVocab(assetBase));
}

const wordsOf = text => Array.from(text.matchAll(/[\p{L}\p{N}]+(?:(?:['’\u00ad]|-[ \t]*\r?\n[ \t]*)[\p{L}\p{N}]+)*/gu), match =>
  match[0].normalize('NFKC').toLowerCase().replace(/’/g, "'").replace(/\u00ad|-[ \t]*\r?\n[ \t]*/g, ''));
const tokenOf = value => value.normalize('NFKC').toLowerCase().replace(/’/g, "'").replace(/\u00ad|-[ \t]*\r?\n[ \t]*/g, '');

function indexPages(pages) {
  referenceTokens = pages.slice().sort((a, b) => a.number - b.number).flatMap(page =>
    Array.from(page.text.matchAll(/[\p{L}\p{N}]+(?:(?:['’\u00ad]|-[ \t]*\r?\n[ \t]*)[\p{L}\p{N}]+)*/gu), match => ({
      word: tokenOf(match[0]), page: page.number - 1, start: match.index, end: match.index + match[0].length,
    })));
  referenceWords = referenceTokens.map(token => token.word);
  wordsPerSecond = 2.2;
}

function cuesAtPdfWords(cues, start) {
  if (start + cues.length > referenceTokens.length) return;
  const located = [];
  for (let index = 0; index < cues.length; index++) {
    const token = referenceTokens[start + index];
    if (!token || wordsOf(cues[index].text).join(' ') !== token.word) return;
    located.push({ ...cues[index], pdfPage: token.page, pdfStart: token.start, pdfEnd: token.end });
  }
  return located;
}

function locatePassage(cues) {
  const spoken = cues.flatMap(cue => wordsOf(cue.text));
  const width = 5;
  if (referenceWords.length < width * 3 || spoken.length < width * 3) return;
  const positions = new Map();
  const repeated = new Set();
  for (let i = 0; i <= referenceWords.length - width; i++) {
    const key = referenceWords.slice(i, i + width).join(' ');
    if (positions.has(key)) repeated.add(key);
    else positions.set(key, i);
  }
  const anchors = [];
  for (let i = 0; i <= spoken.length - width; i++) {
    const key = spoken.slice(i, i + width).join(' ');
    const pdf = positions.get(key);
    if (pdf !== undefined && !repeated.has(key)) anchors.push({ audio: i, pdf });
  }
  const candidates = anchors.map(seed => {
    const center = seed.pdf - seed.audio;
    const group = anchors.filter(anchor => Math.abs(anchor.pdf - anchor.audio - center) <= 5);
    const spaced = [];
    for (const anchor of group) {
      const last = spaced.at(-1);
      if (!last || anchor.audio >= last.audio + width && anchor.pdf > last.pdf) spaced.push(anchor);
    }
    return { spaced, center: spaced.length ? spaced.reduce((sum, a) => sum + a.pdf - a.audio, 0) / spaced.length : 0 };
  }).filter(candidate => candidate.spaced.length >= 3 && candidate.spaced.at(-1).audio - candidate.spaced[0].audio >= 18 &&
    Math.max(...candidate.spaced.map(anchor => Math.abs(anchor.pdf - anchor.audio - candidate.center))) <= 5);
  candidates.sort((a, b) => b.spaced.length - a.spaced.length);
  const best = candidates[0];
  if (!best) return;
  const anotherPlace = candidates.find(candidate => Math.abs(candidate.center - best.center) > 12);
  if (anotherPlace && anotherPlace.spaced.length >= best.spaced.length - 1) return;
  const start = Math.max(0, Math.round(best.center));
  const end = Math.min(referenceWords.length, start + spoken.length);
  if (end - start < spoken.length * 0.75) return;
  return { start, end, anchors: best.spaced.length };
}

function compactPath(probabilities, vocab, phoneIds, activeFrames) {
  const frames = activeFrames.length;
  const count = phoneIds.length;
  const back = new Uint8Array(frames * count);
  let previous = new Float32Array(count).fill(Infinity);
  let current = new Float32Array(count);
  previous[0] = -probabilities[activeFrames[0] * vocab + phoneIds[0]];
  for (let frame = 1; frame < frames; frame++) {
    current.fill(Infinity);
    const max = Math.min(frame, count - 1);
    const base = activeFrames[frame] * vocab;
    const backBase = frame * count;
    for (let phone = 0; phone <= max; phone++) {
      const vertical = previous[phone];
      const diagonal = phone ? previous[phone - 1] : Infinity;
      const step = diagonal <= vertical ? diagonal : vertical;
      if (step === Infinity) continue;
      current[phone] = step - probabilities[base + phoneIds[phone]];
      back[backBase + phone] = diagonal <= vertical ? 1 : 0;
    }
    [previous, current] = [current, previous];
  }
  const path = new Int32Array(frames);
  let phone = count - 1;
  for (let frame = frames - 1; frame >= 0; frame--) {
    path[frame] = phone;
    if (frame && back[frame * count + phone] === 1) phone--;
  }
  return path;
}

async function infer(pcm) {
  const normalized = normalize(pcm);
  const input = new ort.Tensor('float32', normalized, [1, normalized.length]);
  let outputs;
  try { outputs = await session.run({ input_values: input }); }
  finally { input.dispose?.(); }
  const logits = outputs.logits;
  const [, frames, vocab] = logits.dims;
  const probabilities = softmaxRows(logits.data, frames, vocab);
  for (const value of Object.values(outputs)) value.dispose?.();
  const prediction = new Int32Array(frames);
  for (let frame = 0; frame < frames; frame++) {
    const base = frame * vocab;
    let best = 0;
    for (let id = 1; id < vocab; id++) if (probabilities[base + id] > probabilities[base + best]) best = id;
    prediction[frame] = best;
  }
  const active = [];
  for (let frame = 0; frame < frames;) {
    let end = frame + 1;
    while (end < frames && prediction[end] === prediction[frame]) end++;
    const demote = prediction[frame] === phonemizer.silIdx && end - frame < 4;
    if (prediction[frame] !== phonemizer.silIdx || demote) for (let at = frame; at < end; at++) active.push(at);
    frame = end;
  }
  return { probabilities, prediction, active, frames, vocab };
}

function alignAndScore(acoustic, text) {
  const { groups, words } = phonemizer.getPhonesAndWords(text);
  if (!words.length) return;
  const phoneIds = phonemizer.getPhoneIds(groups);
  if (phoneIds.some(id => !Number.isInteger(id)) || phoneIds.length < 3) return;
  const { probabilities, prediction, active, frames, vocab } = acoustic;
  const target = phoneIds.slice(1, -1);
  if (active.length < target.length) return;
  const path = compactPath(probabilities, vocab, target, active);
  const phones = new Array(frames).fill('[SIL]');
  let totalLogRatio = 0, exact = 0;
  for (let index = 0; index < active.length; index++) {
    const frame = active[index];
    const phone = target[path[index]];
    const base = frame * vocab;
    const selected = probabilities[base + phone];
    const top = probabilities[base + prediction[frame]];
    totalLogRatio += Math.log(Math.max(1e-7, selected / Math.max(top, 1e-7)));
    if (prediction[frame] === phone) exact++;
    phones[frame] = phonemizer.id2phone[String(phone)];
  }
  const intervals = seq2duration(phones, 0.01);
  const alignedWords = phonemizer.alignWords(intervals, groups, words)
    .filter(([start, end, label]) => label !== '[SIL]' && end > start)
    .map(([start, end, label]) => ({ start, end: Math.min(end, frames / 100), text: label }));
  return { cues: alignedWords, confidence: Math.exp(totalLogRatio / active.length), topMatch: exact / active.length };
}

function chooseCandidate(acoustic, seconds, cursor) {
  const estimate = Math.max(30, Math.min(260, Math.round(wordsPerSecond * seconds)));
  const base = Math.max(0, cursor - 8);
  const sizes = [...new Set([Math.max(24, estimate - 18), estimate, estimate + 18])];
  const candidates = [];
  for (const count of sizes) {
    const end = Math.min(referenceWords.length, base + count);
    if (end - base < 24) continue;
    const result = alignAndScore(acoustic, referenceWords.slice(base, end).join(' '));
    if (result && result.cues.length > 12) candidates.push({ ...result, start: base, end });
  }
  candidates.sort((a, b) => b.confidence - a.confidence);
  const best = candidates[0], next = candidates[1];
  if (!best || best.confidence < 0.68 || best.topMatch < 0.18 || next && best.confidence - next.confidence < 0.025) return;
  const cues = cuesAtPdfWords(best.cues, best.start);
  if (!cues) return;
  const pdfCursor = Math.min(best.end, best.start + cues.length);
  wordsPerSecond = Math.min(4.2, Math.max(0.8, (pdfCursor - cursor) / Math.max(1, seconds)));
  return { cues, pdfCursor, confidence: best.confidence, method: 'charsiu' };
}

function fallbackAlign(acoustic, seconds, whisperCues) {
  const match = locatePassage(whisperCues);
  if (!match) return { cues: [], pdfCursor: undefined, method: 'unmatched', error: 'Could not safely match this audio passage to the PDF; no highlight was saved.' };
  const result = alignAndScore(acoustic, referenceWords.slice(match.start, match.end).join(' '));
  if (result && result.confidence >= 0.68 && result.topMatch >= 0.18) {
    const cues = cuesAtPdfWords(result.cues, match.start);
    if (!cues) return { cues: whisperCues, pdfCursor: match.end, confidence: 0, method: 'whisper-fallback' };
    wordsPerSecond = Math.min(4.2, Math.max(0.8, (match.end - match.start) / Math.max(1, seconds)));
    return { cues, pdfCursor: match.end, confidence: result.confidence, method: 'charsiu' };
  }
  return { cues: whisperCues, pdfCursor: match.end, confidence: 0, method: 'whisper-fallback' };
}

self.onmessage = async ({ data }) => {
  try {
    if (data.action === 'install') { await install(); return self.postMessage({ installed: true }); }
    if (data.action === 'check') return self.postMessage({ installed: await hasModel() });
    if (data.action === 'index') { indexPages(data.pages); return self.postMessage({ indexed: referenceWords.length }); }
    if (data.action === 'run') {
      await loadEngine();
      if (!referenceWords.length) throw new Error('Extract PDF text before syncing the audiobook.');
      const cursor = Number.isSafeInteger(data.pdfCursor) ? data.pdfCursor : 0;
      const started = performance.now();
      lastAcoustic = await infer(new Float32Array(data.pcm));
      const result = chooseCandidate(lastAcoustic, data.seconds, cursor);
      self.postMessage(result ? { ...result, processingSeconds: (performance.now() - started) / 1000 } : { fallback: true });
    }
    if (data.action === 'fallback') {
      await loadEngine();
      if (!lastAcoustic) lastAcoustic = await infer(new Float32Array(data.pcm));
      self.postMessage(fallbackAlign(lastAcoustic, data.seconds, data.cues ?? []));
    }
  } catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : 'CharSIU alignment could not continue.' });
  }
};

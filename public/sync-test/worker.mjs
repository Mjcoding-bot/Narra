import { env, pipeline } from './vendor/transformers-bundle.mjs';

const cacheName = 'narra-whisper-sync-v1';
const revision = 'aeaa13760958b03fac5062f457d317d3319c3168';
const remote = 'https://huggingface.co/onnx-community/whisper-tiny.en_timestamped/resolve/' + revision + '/';
const modelPath = new URL('./model/', import.meta.url).href;
const vendor = new URL('./vendor/whisper-ort/', import.meta.url);
const wasmFiles = [new URL('ort-wasm-simd-threaded.mjs', vendor).href,
  new URL('ort-wasm-simd-threaded.wasm', vendor).href];
const dependencies = ['config.json', 'tokenizer.json', 'tokenizer_config.json', 'preprocessor_config.json',
  'generation_config.json', 'onnx/encoder_model_quantized.onnx', 'onnx/decoder_model_merged_quantized.onnx'];
const wasm = env.backends.onnx.wasm;
wasm.numThreads = 1;
wasm.wasmPaths = {
  mjs: new URL('ort-wasm-simd-threaded.mjs', vendor).href,
  wasm: new URL('ort-wasm-simd-threaded.wasm', vendor).href,
};
env.localModelPath = modelPath;
env.allowLocalModels = true;
env.allowRemoteModels = false;
env.useBrowserCache = false;
env.useFSCache = false;

const network = fetch.bind(self);
const cache = caches.open(cacheName);
self.fetch = async (input, options) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  if (url.startsWith(modelPath)) return (await (await cache).match(url)) ?? new Response(null, { status: 404 });
  if (wasmFiles.includes(url)) {
    const response = await (await cache).match(url);
    if (response) return response;
  }
  return network(input, options);
};

let transcribe;
self.onmessage = async ({ data }) => {
  try {
    const store = await cache;
    if (data.action === 'install') {
      const allFiles = [...wasmFiles, ...dependencies.map(dependency => modelPath + 'tiny-en/' + dependency)];
      for (const [index, url] of wasmFiles.entries()) {
        if (!await store.match(url)) {
          const response = await network(url);
          if (!response.ok) throw new Error('Could not download the offline Whisper runtime (' + response.status + ').');
          await store.put(url, response);
        }
        self.postMessage({ progress: 'Saving Whisper runtime · ' + (index + 1) + '/' + allFiles.length });
      }
      for (const [index, dependency] of dependencies.entries()) {
        const key = modelPath + 'tiny-en/' + dependency;
        if (!await store.match(key)) {
          const response = await network(remote + dependency);
          if (!response.ok) throw new Error('Could not download the speech model (' + response.status + ').');
          await store.put(key, response);
        }
        self.postMessage({ progress: 'Downloading fallback model files · ' + (wasmFiles.length + index + 1) + '/' + allFiles.length });
      }
      await store.put(modelPath + 'ready', new Response('ready'));
      self.postMessage({ installed: true });
    } else if (data.action === 'check') {
      self.postMessage({ installed: (await Promise.all([...wasmFiles, ...dependencies.map(name => modelPath + 'tiny-en/' + name)]
        .map(url => store.match(url)))).every(Boolean) });
    } else if (data.action === 'run') {
      self.postMessage({ progress: 'Loading the offline speech model…' });
      transcribe ??= await pipeline('automatic-speech-recognition', 'tiny-en', { dtype: 'q8', device: 'wasm' });
      self.postMessage({ progress: 'Recognizing words on this device…' });
      const startTime = performance.now();
      const result = await transcribe(new Float32Array(data.pcm), {
        return_timestamps: 'word', chunk_length_s: 20, stride_length_s: 3,
      });
      const cues = (result.chunks ?? []).flatMap(({ timestamp: [start, end], text }) =>
        Number.isFinite(start) && Number.isFinite(end) && end > start && text.trim() ?
          [{ start, end: Math.min(end, data.seconds), text: text.trim() }] : []);
      self.postMessage({ cues, processingSeconds: (performance.now() - startTime) / 1000 });
    }
  } catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : 'Offline sync could not continue.' });
  }
};

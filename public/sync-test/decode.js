const cacheName = 'narra-audio-decoder-v1';
const root = 'https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.12.10/dist/umd/';
const names = ['ffmpeg-core.js', 'ffmpeg-core.wasm'];
let core;
let mounted = false;
self.onmessage = async ({ data }) => {
  try {
    const cache = await caches.open(cacheName);
    if (data.action === 'install' || data.action === 'check') {
      for (const name of names) {
        const url = root + name;
        if (await cache.match(url)) continue;
        if (data.action === 'check') return self.postMessage({ installed: false });
        const response = await fetch(url);
        if (!response.ok) throw new Error('Could not download the offline audio decoder.');
        await cache.put(url, response);
      }
      return self.postMessage({ installed: true });
    }
    if (data.action === 'open') {
      if (!core) {
        const files = await Promise.all(names.map(async name => {
          const response = await cache.match(root + name);
          if (!response) throw new Error('Download the offline audio decoder first.');
          return response;
        }));
        const script = URL.createObjectURL(await files[0].blob());
        try {
          importScripts(script);
          core = await createFFmpegCore({ wasmBinary: await files[1].arrayBuffer() });
        } finally { URL.revokeObjectURL(script); }
        core.FS.mkdir('/input');
      }
      if (mounted) core.FS.unmount('/input');
      core.FS.mount(core.FS.filesystems.WORKERFS, { blobs: [{ name: 'audio', data: data.file }] }, '/input');
      mounted = true;
      return self.postMessage({ opened: true });
    }
    if (data.action !== 'read' || !mounted || !Number.isFinite(data.start) || data.start < 0) {
      throw new Error('Invalid audio decoder request.');
    }
    const output = '/window.pcm';
    try {
      core.exec('-ss', String(data.start), '-i', '/input/audio', '-t', String(Math.min(60, Math.max(1, data.duration ?? 60))), '-vn', '-ac', '1', '-ar', '16000',
        '-f', 'f32le', output);
      if (core.ret !== 0) throw new Error('This audio file could not be decoded. DRM-protected files cannot be synced.');
      const pcm = core.FS.readFile(output).buffer;
      self.postMessage({ pcm }, [pcm]);
    } finally {
      core.reset();
      try { core.FS.unlink(output); } catch { /* No output from a failed decode. */ }
    }
  } catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : String(error) });
  }
};

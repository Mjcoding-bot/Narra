const tag = (view: DataView, offset: number) =>
  String.fromCharCode(...Array.from({ length: 4 }, (_, index) => view.getUint8(offset + index)));

/** Read PCM WAV in bounded, seekable slices without creating a media player. */
export async function openSyncPcm(file: Blob) {
  const viewAt = async (start: number, bytes: number) => new DataView(await file.slice(start, start + bytes).arrayBuffer());
  const header = await viewAt(0, 12);
  if (header.byteLength < 12 || tag(header, 0) !== 'RIFF' || tag(header, 8) !== 'WAVE') {
    throw new Error('Direct sync decoding currently requires an uncompressed PCM WAV.');
  }
  let format: { channels: number; rate: number; bits: number; frame: number } | undefined;
  let offset = 0, size = 0;
  for (let cursor = 12; cursor + 8 <= file.size;) {
    const chunk = await viewAt(cursor, 8);
    const length = chunk.getUint32(4, true);
    const start = cursor + 8;
    if (start + length > file.size) throw new Error('The WAV file is truncated.');
    if (tag(chunk, 0) === 'fmt ' && length >= 16) {
      const fmt = await viewAt(start, 16);
      if (fmt.getUint16(0, true) !== 1) throw new Error('This WAV uses unsupported compression.');
      format = { channels: fmt.getUint16(2, true), rate: fmt.getUint32(4, true),
        frame: fmt.getUint16(12, true), bits: fmt.getUint16(14, true) };
    } else if (tag(chunk, 0) === 'data') {
      offset = start;
      size = length;
    }
    if (format && offset) break;
    cursor = start + length + (length % 2);
  }
  if (!format || !offset || !format.rate || ![1, 2].includes(format.channels) ||
      format.bits !== 16 || format.frame !== format.channels * 2) {
    throw new Error('Choose a mono or stereo 16-bit PCM WAV for direct decoding.');
  }
  const { rate, channels, frame } = format;
  const frames = Math.floor(size / frame);
  const duration = frames / rate;
  return {
    duration,
    async read(start: number, seconds: number) {
      if (!Number.isFinite(start) || !Number.isFinite(seconds) || start < 0 || seconds <= 0 || seconds > 60) {
        throw new Error('Invalid audio window.');
      }
      const first = Math.min(frames, Math.floor(start * rate));
      const last = Math.min(frames, Math.ceil((start + seconds) * rate) + 1);
      if (last <= first) return new Float32Array();
      const data = await viewAt(offset + first * frame, (last - first) * frame);
      const pcm = new Float32Array(Math.floor(Math.min(seconds, duration - first / rate) * 16_000));
      const mono = (index: number) => {
        const at = Math.min(last - first - 1, index) * frame;
        const left = data.getInt16(at, true);
        return (channels === 2 ? (left + data.getInt16(at + 2, true)) / 2 : left) / 32768;
      };
      for (let i = 0; i < pcm.length; i++) {
        const position = i * rate / 16_000;
        const lower = Math.floor(position);
        pcm[i] = mono(lower) + (mono(lower + 1) - mono(lower)) * (position - lower);
      }
      return pcm;
    },
  };
}

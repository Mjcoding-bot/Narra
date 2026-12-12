import type { ParagraphMatch } from './audiobookAlignment';
import type { Cue } from './importedAudiobook';

function words(text: string) {
  return text.normalize('NFKD').toLowerCase().replace(/\p{M}/gu, '')
    .replace(/-\s*\r?\n\s*/g, '').replace(/['’]/g, '')
    .match(/[\p{L}\p{N}]+/gu)?.map(word => /\p{L}/u.test(word) ?
      word.replace(/0/g, 'o').replace(/[1|]/g, 'l') : word) ?? [];
}

export type ParagraphLookupMatch = { start: number; end: number; match: ParagraphMatch; confidence: number };

/** Search the clicked paragraph specifically, using timestamps of matched cues. */
export function matchParagraphTranscript(page: number, text: string, offset: number, cues: Cue[]) {
  const end = text.indexOf('\n\n', offset);
  const paragraph = text.slice(offset, end < 0 ? text.length : end);
  const reference = words(paragraph);
  const before = words(text.slice(Math.max(0, offset - 180), offset)).slice(-6);
  const after = end < 0 ? [] : words(text.slice(end + 2, end + 182)).slice(0, 6);
  if (reference.length < 5) return { matches: [], hints: [], reason: 'paragraph has fewer than five words' };
  const audio = cues.filter(cue => Number.isFinite(cue.start) && cue.start >= 0 && cue.end > cue.start)
    .sort((a, b) => a.start - b.start)
    .flatMap(cue => words(cue.text).map((word, index) => ({ word, cue, atCueStart: index === 0 })));
  if (!audio.length) return { matches: [], hints: [], reason: 'no timed transcript available' };

  const seeds = new Map<string, number[]>();
  for (let i = 0; i + 3 <= Math.min(reference.length, 36); i++) {
    const key = reference.slice(i, i + 3).join(' ');
    const positions = seeds.get(key) ?? [];
    positions.push(i);
    seeds.set(key, positions);
  }
  const candidates = new Map<number, number>();
  for (let i = 0; i + 2 < audio.length; i++) {
    const positions = seeds.get(`${audio[i].word} ${audio[i + 1].word} ${audio[i + 2].word}`);
    positions?.forEach(position => {
      const start = Math.max(0, i - position);
      candidates.set(start, (candidates.get(start) ?? 0) + 1);
    });
  }
  if (!candidates.size) return { matches: [], hints: [], reason: 'no shared three-word phrase in the transcript' };
  const leading = [...candidates].filter(([, count]) => count >= (reference.length < 9 ? 1 : 2))
    .sort((a, b) => b[1] - a[1]);
  if (leading.length > 64) return { matches: [], hints: [], reason: 'too many repeated phrases for a reliable match' };
  const hints = [...candidates].sort((a, b) => b[1] - a[1]).slice(0, 2)
    .map(([seed, count]) => ({ time: audio[seed].cue.start, count }));
  const matches: ParagraphLookupMatch[] = [];
  for (const [seed] of leading) {
    const from = Math.max(0, seed - 4);
    const sample = audio.slice(from, seed + reference.length + 8);
    // Local edit distance allows substitutions and skipped words without inventing timestamps.
    const distance = Array.from({ length: reference.length + 1 }, (_, i) =>
      new Int32Array(sample.length + 1).fill(i));
    for (let i = 1; i <= reference.length; i++) {
      for (let j = 1; j <= sample.length; j++) {
        distance[i][j] = Math.min(distance[i - 1][j] + 1, distance[i][j - 1] + 1,
          distance[i - 1][j - 1] + Number(reference[i - 1] !== sample[j - 1].word));
      }
    }
    let count = reference.length;
    let j = distance[count].reduce((best, value, index, row) => value < row[best] ? index : best, 0);
    let agreement = 1 - distance[count][j] / count;
    if (agreement < (reference.length < 9 ? 0.9 : 0.78)) {
      // Accept a strong opening when the recognition window ends mid-paragraph.
      const minimum = Math.max(12, Math.ceil(reference.length / 3));
      while (count > minimum && 1 - distance[count][sample.length] / count < 0.86) count--;
      j = sample.length;
      agreement = 1 - distance[count][j] / count;
      if (count < minimum || agreement < 0.86) continue;
    }
    const pairs: { pdf: number; audio: number }[] = [];
    for (let i = count; i > 0 && j > 0;) {
      const equal = reference[i - 1] === sample[j - 1].word;
      if (distance[i][j] === distance[i - 1][j - 1] + Number(!equal)) {
        if (equal) pairs.push({ pdf: i - 1, audio: j - 1 });
        i--; j--;
      } else if (distance[i][j] === distance[i - 1][j] + 1) i--;
      else j--;
    }
    const opening = pairs.findLast(pair => pair.pdf <= 2 && sample[pair.audio].atCueStart);
    const closing = pairs[0];
    if (!opening || !closing || pairs.length < Math.min(8, reference.length)) continue;
    const spokenBefore = audio.slice(Math.max(0, from + opening.audio - before.length), from + opening.audio);
    const spokenAfter = audio.slice(from + closing.audio + 1, from + closing.audio + 1 + after.length);
    const context = spokenBefore.slice().reverse().filter((word, i) => word.word === before[before.length - 1 - i]).length +
      spokenAfter.filter((word, i) => word.word === after[i]).length;
    if (reference.length < 8 && context < 2) continue;
    const start = sample[opening.audio].cue.start;
    const finish = sample[closing.audio].cue.end;
    // Prevent matching words across an untranscribed gap or a different recording segment.
    if (sample.slice(opening.audio, closing.audio).some((word, i) => sample[opening.audio + i + 1].cue.start - word.cue.end > 5)) continue;
    if (finish <= start) continue;
    matches.push({ start, end: finish, match: { page, start: offset, length: paragraph.length },
      confidence: Math.min(1, agreement * 0.9 + Math.min(context, 4) * 0.025) });
  }
  return { matches, hints, reason: matches.length ? undefined : 'phrases found, but the opening cue, surrounding words, or timing did not agree' };
}

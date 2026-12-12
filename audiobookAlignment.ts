import { textWords, type Cue } from './importedAudiobook';

export type ParagraphMatch = { page: number; start: number; length: number };
export type SyncTextPage = { number: number; text: string; bodyOffset?: number };
export type ChapterAudioTarget = { part: number; start: number; end: number; match: ParagraphMatch };

export function findChapterAudioTarget(candidates: ChapterAudioTarget[], page: number, opening: number[]) {
  const matches = candidates.filter(candidate => candidate.match.page === page && opening.includes(candidate.match.start) &&
    Number.isFinite(candidate.start) && candidate.start >= 0 && candidate.end > candidate.start);
  if (!matches.length || matches.some(candidate => candidate.part !== matches[0].part)) return;
  return matches.reduce((first, candidate) => {
    const paragraphOrder = opening.indexOf(candidate.match.start) - opening.indexOf(first.match.start);
    return paragraphOrder < 0 || (paragraphOrder === 0 && candidate.start < first.start) ? candidate : first;
  });
}

export function preciseParagraphSegments(index: LivePdfIndex, cues: Cue[], includeContinuations = false) {
  return alignLiveCuesToParagraphs(index, cues).flatMap(segment => {
    if (segment.confidence < 0.8 || segment.anchorCount < 3) return [];
    // A subtitle can span several words. Use its real start only if it starts with the paragraph.
    const verifiedStart = !!segment.firstPdfWord && cues.some(cue => Math.abs(cue.start - segment.start) < 0.025 &&
      textWords(cue.text)[0]?.word === segment.firstPdfWord);
    const nearOpening = verifiedStart && (segment.firstWordInParagraph === 0 ||
      (segment.firstWordInParagraph ?? Infinity) <= 2 && segment.confidence >= 0.86);
    return nearOpening || includeContinuations ? [{ ...segment, estimatedEnd: undefined,
      firstWordInParagraph: nearOpening ? segment.firstWordInParagraph : undefined }] : [];
  });
}

export function hasVerifiedParagraphOpening(segment: LiveAlignmentSegment) {
  return segment.firstWordInParagraph === 0 ||
    ((segment.firstWordInParagraph ?? Infinity) <= 2 && segment.confidence >= 0.86 && segment.anchorCount >= 3);
}

export function findPreciseParagraphTarget(candidates: ChapterAudioTarget[], page: number, start: number) {
  const matches = candidates.filter(candidate => candidate.match.page === page && candidate.match.start === start &&
    Number.isFinite(candidate.start) && candidate.start >= 0 && candidate.end > candidate.start);
  const first = matches[0];
  if (!first || matches.some(candidate => candidate.part !== first.part ||
    Math.abs(candidate.start - first.start) > 2)) return;
  return matches.reduce((a, b) => a.start <= b.start ? a : b);
}

export function indexParagraphTimestamps(pages: SyncTextPage[], pdf: LivePdfIndex, located: Cue[], transcript: Cue[]) {
  const pagesByNumber = new Map(pages.map(page => [page.number - 1, page]));
  const byPage = new Map<number, { cue: Cue; index: number }[]>();
  located.forEach((cue, index) => {
    if (cue.pdfPage === undefined) return;
    const entries = byPage.get(cue.pdfPage) ?? [];
    entries.push({ cue, index });
    byPage.set(cue.pdfPage, entries);
  });
  const segments: LiveAlignmentSegment[] = [];
  for (const [number, entries] of byPage) {
    const page = pagesByNumber.get(number);
    if (!page) continue;
    const matches = paragraphMatchesAtPage(number, page.text, entries, page.bodyOffset);
    let current: LiveAlignmentSegment | undefined;
    for (const { cue, index } of entries) {
      const match = matches.get(index);
      if (!match || !Number.isFinite(cue.start) || cue.start < 0 || cue.end <= cue.start) continue;
      const startsParagraph = cue.pdfStart! + (page.bodyOffset ?? 0) === match.start;
      if (current && current.match.start === match.start && cue.start >= current.start && cue.start <= current.end + 3 && !startsParagraph) {
        current.end = Math.max(current.end, cue.end);
        current.wordCount++;
      } else {
        current = { start: cue.start, end: cue.end, match, confidence: 1, wordCount: 1, anchorCount: 3,
          firstWordInParagraph: startsParagraph ? 0 : undefined };
        segments.push(current);
      }
    }
  }
  const ordered = transcript.filter(cue => Number.isFinite(cue.start) && cue.start >= 0 && cue.end > cue.start)
    .sort((a, b) => a.start - b.start);
  for (let i = 0; i < ordered.length;) {
    const start = i;
    let end = i + 1;
    while (end < ordered.length && ordered[end].start < ordered[i].start + 60) end++;
    segments.push(...preciseParagraphSegments(pdf, ordered.slice(i, end), true));
    if (end === ordered.length) break;
    while (i < end && ordered[i].start < ordered[end].start - 15) i++;
    if (i === start) i++;
  }
  return segments.sort((a, b) => a.start - b.start);
}
export type LiveAlignmentSegment = {
  start: number;
  end: number;
  match: ParagraphMatch;
  confidence: number;
  wordCount: number;
  anchorCount: number;
  firstWordInParagraph?: number;
  firstPdfWord?: string;
  estimatedEnd?: number;
};
export type LivePdfIndex = {
  words: {
    word: string;
    page: number;
    paragraphStart: number;
    paragraphLength: number;
    wordIndexInParagraph: number;
    paragraphWordCount: number;
  }[];
  positions: Map<string, number>;
  repeated: Set<string>;
};

export function paragraphMatchesAtPage(page: number, text: string, cues: { index: number; cue: Cue }[], positionOffset = 0) {
  const matches = new Map<number, ParagraphMatch>();
  let start = 0;
  for (const paragraph of text.split('\n\n')) {
    const end = start + paragraph.length;
    for (const { index, cue } of cues) {
      if (cue.pdfPage !== page || !Number.isInteger(cue.pdfStart) || !Number.isInteger(cue.pdfEnd) ||
        cue.pdfStart! + positionOffset < start || cue.pdfEnd! + positionOffset > end) continue;
      const original = textWords(text.slice(cue.pdfStart! + positionOffset, cue.pdfEnd! + positionOffset)).map(word => word.word).join(' ');
      const aligned = textWords(cue.text).map(word => word.word).join(' ');
      if (original && original === aligned) matches.set(index, { page, start, length: paragraph.length });
    }
    start = end + 2;
  }
  return matches;
}

export function locatePdfPassage(pages: SyncTextPage[], cues: Cue[], live = false) {
  const reference = pages.flatMap(page => textWords(page.text).map(word => word.word));
  const spoken = cues.flatMap(cue => textWords(cue.text).map(word => word.word));
  const width = 5;
  if (reference.length < width * 3 || spoken.length < width * 3) return;
  const positions = new Map<string, number>();
  const repeated = new Set<string>();
  for (let i = 0; i <= reference.length - width; i++) {
    const key = reference.slice(i, i + width).join(' ');
    if (positions.has(key)) repeated.add(key);
    else positions.set(key, i);
  }
  const anchors: { audio: number; pdf: number }[] = [];
  for (let i = 0; i <= spoken.length - width; i++) {
    const key = spoken.slice(i, i + width).join(' ');
    const pdf = positions.get(key);
    if (pdf !== undefined && !repeated.has(key)) anchors.push({ audio: i, pdf });
  }
  const candidates = anchors.map(seed => {
    const group = anchors.filter(anchor => Math.abs((anchor.pdf - anchor.audio) - (seed.pdf - seed.audio)) <= 5);
    const spaced: typeof group = [];
    for (const anchor of group) {
      const last = spaced.at(-1);
      if (!last || anchor.audio >= last.audio + width && anchor.pdf > last.pdf) spaced.push(anchor);
    }
    const deltas = spaced.map(anchor => anchor.pdf - anchor.audio);
    return { spaced, center: deltas.length ? deltas.reduce((sum, delta) => sum + delta, 0) / deltas.length : 0 };
  }).filter(candidate => candidate.spaced.length >= (live ? 2 : 3) &&
    candidate.spaced.at(-1)!.audio - candidate.spaced[0].audio >= (live ? 8 : 18) &&
    Math.max(...candidate.spaced.map(anchor => Math.abs(anchor.pdf - anchor.audio - candidate.center))) <= 5);
  candidates.sort((a, b) => b.spaced.length - a.spaced.length);
  const best = candidates[0];
  if (!best) return;
  const runnerUp = candidates.find(candidate => Math.abs(candidate.center - best.center) > 12);
  if (runnerUp && runnerUp.spaced.length >= best.spaced.length - 1) return;
  const start = Math.max(0, Math.round(best.center));
  const end = Math.min(reference.length, start + spoken.length);
  if (end - start < spoken.length * 0.75) return;
  return { start, end, words: reference.slice(start, end), anchors: best.spaced.length };
}

export function locatePdfParagraph(pages: SyncTextPage[], cues: Cue[], live = false): ParagraphMatch | undefined {
  const words = pages.flatMap(page => textWords(page.text).map(word => ({ ...word, page: page.number - 1 })));
  const result = locatePdfPassage(pages, cues, live);
  const first = result && words[result.start];
  if (!first) return;
  const page = pages.find(item => item.number - 1 === first.page);
  if (!page) return;
  let start = 0;
  for (const paragraph of page.text.split('\n\n')) {
    const end = start + paragraph.length;
    if (first.start >= start && first.start < end) return { page: first.page, start, length: paragraph.length };
    start = end + 2;
  }
}

export function createParagraphMatcher(cues: Cue[]) {
  const width = 4;
  const tokens = cues.flatMap((cue, index) => textWords(cue.text).map(word => ({ word: word.word, index })));
  const anchors = new Map<string, number[]>();
  for (let i = 0; i <= tokens.length - width; i++) {
    const group = tokens.slice(i, i + width);
    if (group.some((token, n) => n > 0 && (
      cues[token.index].start < cues[group[n - 1].index].start ||
      cues[token.index].start - cues[group[n - 1].index].end > 3
    ))) continue;
    const key = group.map(token => token.word).join(' ');
    const positions = anchors.get(key);
    if (positions) positions.push(i);
    else anchors.set(key, [i]);
  }
  let cursor = 0;
  return (page: number, text: string, matches: Map<number, ParagraphMatch>) => {
    const before = matches.size;
    let start = 0;
    for (const paragraph of text.split('\n\n')) {
      const match = { page, start, length: paragraph.length };
      start += paragraph.length + 2;
      const words = textWords(paragraph);
      let first = -1, last = -1, previous = -width;
      let support = 0;
      for (let i = 0; i <= words.length - width; i++) {
        const key = words.slice(i, i + width).map(word => word.word).join(' ');
        const positions = anchors.get(key);
        const minimum = last < 0 ? cursor : last + (i - previous > 12 ? 1 : Math.max(1, i - previous - 6));
        const maximum = last < 0 ? Infinity : last + (i - previous) + 12;
        const candidates = positions?.filter(position => position >= minimum && position <= maximum);
        if (candidates?.length !== 1) continue;
        const at = candidates[0];
        if (first < 0) first = at;
        last = at;
        previous = i;
        support++;
      }
      if (first < 0 || support < (words.length >= 10 ? 2 : 1)) continue;
      const firstCue = tokens[first].index;
      const lastCue = tokens[last + width - 1].index;
      for (let cue = firstCue; cue <= lastCue; cue++) matches.set(cue, match);
      cursor = last + width;
    }
    return matches.size > before;
  };
}

const LIVE_WIDTH = 5;
const nonSpeechCue = /^(?:\[.*\]|\(.*\)|\*.*\*)$/;

/** Precomputes a 5-gram PDF word index with O(1) paragraph lookup for live sync. */
export function createLivePdfIndex(pages: SyncTextPage[]): LivePdfIndex {
  const words: LivePdfIndex['words'] = [];
  for (const page of pages) {
    const pageIndex = page.number - 1;
    let paragraphStart = 0;
    for (const paragraph of page.text.split('\n\n')) {
      const paragraphLength = paragraph.length;
      const paraWords = textWords(paragraph);
      const paragraphWordCount = paraWords.length;
      paraWords.forEach((item, wordIndexInParagraph) => {
        words.push({
          word: item.word,
          page: pageIndex,
          paragraphStart,
          paragraphLength,
          wordIndexInParagraph,
          paragraphWordCount,
        });
      });
      paragraphStart += paragraphLength + 2;
    }
  }
  const positions = new Map<string, number>();
  const repeated = new Set<string>();
  for (let i = 0; i <= words.length - LIVE_WIDTH; i++) {
    const key = words.slice(i, i + LIVE_WIDTH).map(item => item.word).join(' ');
    if (positions.has(key)) repeated.add(key);
    else positions.set(key, i);
  }
  return { words, positions, repeated };
}

export type LiveSyncAnchor = { pdfWordIndex: number; audioTime: number };

/** Maps timestamped ASR cues to PDF paragraphs, scoped to an established anchor when available. */
export function alignLiveCuesWithAnchor(
  index: LivePdfIndex,
  cues: Cue[],
  anchor?: LiveSyncAnchor,
): { segments: LiveAlignmentSegment[]; anchor?: LiveSyncAnchor } {
  const spoken: { word: string; start: number; end: number }[] = [];
  for (const cue of cues) {
    const trimmed = cue.text.trim();
    if (!trimmed || nonSpeechCue.test(trimmed) || !Number.isFinite(cue.start) || !Number.isFinite(cue.end) || cue.end <= cue.start) {
      continue;
    }
    const tokens = textWords(trimmed);
    if (!tokens.length) continue;
    const step = (cue.end - cue.start) / tokens.length;
    tokens.forEach((token, idx) => {
      spoken.push({
        word: token.word,
        start: cue.start + idx * step,
        end: cue.start + (idx + 1) * step,
      });
    });
  }
  if (index.words.length < LIVE_WIDTH * 3 || spoken.length < LIVE_WIDTH * 2) return { segments: [] };

  let minPdf = 0;
  let maxPdf = index.words.length - 1;
  if (anchor) {
    const deltaTime = spoken[0].start - anchor.audioTime;
    const expectedPdf = anchor.pdfWordIndex + deltaTime * 2.5;
    const margin = Math.max(400, Math.abs(deltaTime) * 3.5 + 400);
    minPdf = Math.max(0, Math.floor(expectedPdf - margin));
    maxPdf = Math.min(index.words.length - 1, Math.ceil(expectedPdf + margin));
  }

  const anchors: { audio: number; pdf: number }[] = [];
  for (let i = 0; i <= spoken.length - LIVE_WIDTH; i++) {
    const key = spoken.slice(i, i + LIVE_WIDTH).map(item => item.word).join(' ');
    const pdf = index.positions.get(key);
    if (pdf !== undefined && !index.repeated.has(key) && pdf >= minPdf && pdf <= maxPdf) {
      anchors.push({ audio: i, pdf });
    }
  }

  const candidates = anchors.map(seed => {
    const group = anchors.filter(anchor => Math.abs((anchor.pdf - anchor.audio) - (seed.pdf - seed.audio)) <= 5);
    const spaced: typeof group = [];
    for (const anchor of group) {
      const last = spaced.at(-1);
      if (!last || (anchor.audio >= last.audio + LIVE_WIDTH && anchor.pdf > last.pdf)) spaced.push(anchor);
    }
    const deltas = spaced.map(anchor => anchor.pdf - anchor.audio);
    const center = deltas.length ? deltas.reduce((sum, delta) => sum + delta, 0) / deltas.length : 0;
    const maxDrift = spaced.length ? Math.max(...spaced.map(anchor => Math.abs(anchor.pdf - anchor.audio - center))) : Infinity;
    return { spaced, center, maxDrift };
  }).filter(candidate =>
    candidate.spaced.length >= 2 &&
    candidate.spaced.at(-1)!.audio - candidate.spaced[0].audio >= 6 &&
    candidate.maxDrift <= 5
  );

  candidates.sort((a, b) => (b.spaced.length - a.spaced.length) || (a.maxDrift - b.maxDrift));
  const best = candidates[0];
  if (!best) return { segments: [] };
  const runnerUp = candidates.find(candidate => Math.abs(candidate.center - best.center) > 12);
  if (runnerUp && runnerUp.spaced.length >= best.spaced.length - 1) return { segments: [] };

  const spaced = best.spaced;
  const mapAudioToPdf = (audioIndex: number): number => {
    if (audioIndex <= spaced[0].audio) {
      return Math.max(0, Math.min(index.words.length - 1, spaced[0].pdf + (audioIndex - spaced[0].audio)));
    }
    const last = spaced[spaced.length - 1];
    if (audioIndex >= last.audio) {
      return Math.max(0, Math.min(index.words.length - 1, last.pdf + (audioIndex - last.audio)));
    }
    for (let k = 0; k < spaced.length - 1; k++) {
      const a = spaced[k];
      const b = spaced[k + 1];
      if (audioIndex >= a.audio && audioIndex <= b.audio) {
        const ratio = (audioIndex - a.audio) / (b.audio - a.audio);
        return Math.max(0, Math.min(index.words.length - 1, Math.round(a.pdf + ratio * (b.pdf - a.pdf))));
      }
    }
    return spaced[0].pdf;
  };

  const spanStart = spaced[0].audio;
  const spanEnd = Math.min(spoken.length - 1, spaced[spaced.length - 1].audio + LIVE_WIDTH - 1);
  let matchedWords = 0;
  for (let i = spanStart; i <= spanEnd; i++) {
    const mapped = mapAudioToPdf(i);
    const word = spoken[i].word;
    const lo = Math.max(0, mapped - 2);
    const hi = Math.min(index.words.length - 1, mapped + 2);
    for (let p = lo; p <= hi; p++) {
      if (index.words[p].word === word) {
        matchedWords++;
        break;
      }
    }
  }
  const spanLen = spanEnd - spanStart + 1;
  const matchRatio = spanLen > 0 ? matchedWords / spanLen : 0;
  if (spaced.length === 2 && matchRatio < 0.55) return { segments: [] };
  const confidence = Math.min(1, (spaced.length / 4) * 0.4 + matchRatio * 0.6);
  const minConfidence = anchor ? 0.5 : 0.65;
  if (confidence < minConfidence) return { segments: [] };

  let fromWord = spanStart;
  while (fromWord > Math.max(0, spanStart - 4)) {
    const prev = fromWord - 1;
    if (index.words[mapAudioToPdf(prev)].word !== spoken[prev].word) break;
    fromWord = prev;
  }
  let toWord = spanEnd;
  while (toWord < Math.min(spoken.length - 1, spanEnd + 4)) {
    const next = toWord + 1;
    if (index.words[mapAudioToPdf(next)].word !== spoken[next].word) break;
    toWord = next;
  }
  const spanAudioDuration = Math.max(0.5, spoken[toWord].end - spoken[fromWord].start);
  const wordsPerSecond = Math.min(4.2, Math.max(1.4, (toWord - fromWord + 1) / spanAudioDuration));

  const wordMatches: { start: number; end: number; match: ParagraphMatch; pdfWord: LivePdfIndex['words'][number] }[] = [];
  for (let i = fromWord; i <= toWord; i++) {
    const pdfWord = index.words[mapAudioToPdf(i)];
    wordMatches.push({
      start: spoken[i].start,
      end: spoken[i].end,
      match: { page: pdfWord.page, start: pdfWord.paragraphStart, length: pdfWord.paragraphLength },
      pdfWord,
    });
  }

  // Smooth single-word boundary flickers when surrounded by the same paragraph.
  for (let i = 1; i < wordMatches.length - 1; i++) {
    const prev = wordMatches[i - 1].match;
    const curr = wordMatches[i].match;
    const next = wordMatches[i + 1].match;
    if (prev.page === next.page && prev.start === next.start && (curr.page !== prev.page || curr.start !== prev.start)) {
      wordMatches[i].match = prev;
      wordMatches[i].pdfWord = wordMatches[i - 1].pdfWord;
    }
  }

  const segments: LiveAlignmentSegment[] = [];
  for (const item of wordMatches) {
    const remainingWords = Math.max(0, item.pdfWord.paragraphWordCount - 1 - item.pdfWord.wordIndexInParagraph);
    const estimatedEnd = item.end + remainingWords / wordsPerSecond;
    const prev = segments.at(-1);
    if (prev && prev.match.page === item.match.page && prev.match.start === item.match.start) {
      prev.end = Math.max(prev.end, item.end);
      prev.wordCount += 1;
      prev.estimatedEnd = estimatedEnd;
    } else {
      segments.push({
        start: item.start,
        end: item.end,
        match: item.match,
        confidence,
        wordCount: 1,
        anchorCount: spaced.length,
        firstWordInParagraph: item.pdfWord.wordIndexInParagraph,
        firstPdfWord: item.pdfWord.word,
        estimatedEnd,
      });
    }
  }
  const filtered = segments.length > 1 ? segments.filter(seg => seg.wordCount >= 2) : segments;
  return {
    segments: filtered,
    anchor: filtered.length ? { pdfWordIndex: mapAudioToPdf(toWord), audioTime: spoken[toWord].end } : undefined,
  };
}

/** Maps timestamped ASR cues to PDF paragraphs, rejecting low-confidence or ambiguous matches. */
export function alignLiveCuesToParagraphs(index: LivePdfIndex, cues: Cue[]): LiveAlignmentSegment[] {
  return alignLiveCuesWithAnchor(index, cues).segments;
}

/** Merges newly aligned segments into the timeline while keeping recent history for backward seeks. */
export function mergeLiveSegments(
  existing: LiveAlignmentSegment[],
  incoming: LiveAlignmentSegment[],
  currentTime: number,
): LiveAlignmentSegment[] {
  if (!incoming.length) return existing.filter(seg => seg.end >= currentTime - 120);
  const rangeStart = incoming[0].start;
  const rangeEnd = incoming[incoming.length - 1].end;
  const kept: LiveAlignmentSegment[] = [];
  for (const seg of existing) {
    if (seg.end < currentTime - 120) continue;
    if (seg.end <= rangeStart || seg.start >= rangeEnd) {
      kept.push(seg);
    } else {
      if (seg.start < rangeStart) kept.push({ ...seg, end: rangeStart });
      if (seg.end > rangeEnd) kept.push({ ...seg, start: rangeEnd });
    }
  }
  const combined = [...kept, ...incoming].sort((a, b) => a.start - b.start);
  const merged: LiveAlignmentSegment[] = [];
  for (const seg of combined) {
    if (seg.end <= seg.start) continue;
    const prev = merged.at(-1);
    if (
      prev &&
      prev.match.page === seg.match.page &&
      prev.match.start === seg.match.start &&
      seg.start - prev.end <= 4.0
    ) {
      prev.end = Math.max(prev.end, seg.end);
      prev.confidence = Math.max(prev.confidence, seg.confidence);
      prev.wordCount = Math.max(prev.wordCount, seg.wordCount);
      prev.anchorCount = Math.max(prev.anchorCount, seg.anchorCount);
      prev.estimatedEnd = Math.max(prev.estimatedEnd ?? prev.end, seg.estimatedEnd ?? seg.end);
    } else {
      merged.push({ ...seg });
    }
  }
  return merged;
}

/** Finds the active paragraph segment at the exact playback position, holding across pauses and recognition gaps. */
export function liveSegmentAtTime(segments: LiveAlignmentSegment[], time: number): LiveAlignmentSegment | undefined {
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    if (time >= seg.start && time <= seg.end) return seg;
    if (time > seg.end) {
      const holdDuration = Math.min(12, Math.max(4, (seg.estimatedEnd ?? seg.end) - seg.end + 3));
      const next = segments[i + 1];
      if (time <= seg.end + holdDuration && (!next || time < next.start)) return seg;
    }
    if (time < seg.start) {
      if (seg.start - time <= 0.35) return seg;
      break;
    }
  }
  return undefined;
}

export type LiveSwitchPending = { match: ParagraphMatch; hits: number; firstAt: number };

/** Applies hysteresis so paragraph switches require strong confidence or repeated consistent matches. */
export function resolveLiveParagraphMatch(
  current: ParagraphMatch | undefined,
  candidate: LiveAlignmentSegment | undefined,
  pending: LiveSwitchPending | undefined,
  time: number,
  isSeeked = false,
): { match: ParagraphMatch | undefined; pending: LiveSwitchPending | undefined } {
  if (!candidate) return { match: undefined, pending: undefined };
  const next = candidate.match;
  if (!current || isSeeked) return { match: next, pending: undefined };
  if (next.page === current.page && next.start === current.start) {
    return { match: current, pending: undefined };
  }

  const backward = next.page < current.page || (next.page === current.page && next.start < current.start);
  const strongForward = !backward && candidate.confidence >= 0.72 && candidate.wordCount >= 3 && candidate.anchorCount >= 2;
  const strongBackward = backward && candidate.confidence >= 0.8 && candidate.wordCount >= 4 && candidate.anchorCount >= 3;
  if (strongForward || strongBackward) return { match: next, pending: undefined };

  const samePending = pending && pending.match.page === next.page && pending.match.start === next.start;
  const updated: LiveSwitchPending = samePending
    ? { match: next, hits: pending.hits + 1, firstAt: pending.firstAt }
    : { match: next, hits: 1, firstAt: time };
  const requiredHits = backward ? 3 : 2;
  if (updated.hits >= requiredHits && time - updated.firstAt >= 0.35) {
    return { match: next, pending: undefined };
  }
  return { match: current, pending: updated };
}

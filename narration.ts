import * as Speech from 'expo-speech';
import type { NarrationPreset } from './narrationPreferences';

let stopping = Promise.resolve();

export function stopSpeech() {
  stopping = stopping.then(() => Speech.stop()).catch(() => {});
  return stopping;
}

export function waitForSpeechStop() {
  return stopping;
}

export function narrationTuning(preset: NarrationPreset) {
  return preset === 'narrator' ? { rate: 0.95, pitch: 0.98 } : { rate: 1, pitch: 1 };
}

// Prefer sentence boundaries, then whitespace, and keep offsets in UTF-16 for iOS word callbacks.
export function chunkEnd(text: string, offset: number) {
  const limit = Math.min(800, Speech.maxSpeechInputLength);
  if (text.length - offset <= limit) return text.length;
  const fragment = text.slice(offset, offset + limit);
  const sentence = Array.from(fragment.matchAll(/[.!?…]["”’)]*\s+/g)).findLast(match => {
    const preceding = fragment.slice(0, (match.index ?? 0) + 1);
    return !/\b(?:mr|mrs|ms|dr|prof|sr|jr|st|vs)\.$/i.test(preceding) && !/\b[A-Z]\.$/.test(preceding);
  });
  if (sentence?.index !== undefined) return offset + sentence.index + sentence[0].length;
  const space = fragment.search(/\s\S*$/);
  if (space >= 0) return offset + space + 1;
  const last = fragment.charCodeAt(fragment.length - 1);
  return offset + fragment.length - (last >= 0xd800 && last <= 0xdbff ? 1 : 0);
}

export function narrationSegment(text: string, offset: number, preset: NarrationPreset, heading?: string) {
  const end = chunkEnd(text, offset);
  if (preset === 'standard') return { end, pause: 0 };
  const paragraph = text.indexOf('\n\n', offset);
  if (paragraph >= 0 && paragraph + 2 <= end) {
    return { end: paragraph + 2, pause: heading && paragraph === heading.length ? 360 : 220 };
  }
  return { end, pause: 0 };
}

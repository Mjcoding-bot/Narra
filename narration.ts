import * as Speech from 'expo-speech';
import type { NarrationPreferences, NarrationPreset } from './narrationPreferences';

export function isAllowedNarrationVoice(voice: Pick<Speech.Voice, 'name' | 'language'>) {
  const language = voice.language.replace('_', '-');
  return /^en(?:-|$)/i.test(language) && !/^en-IN(?:-|$)/i.test(language);
}

let stopping = Promise.resolve();

export function stopSpeech() {
  stopping = stopping.then(() => Speech.stop()).catch(() => {});
  return stopping;
}

export function waitForSpeechStop() {
  return stopping;
}

type PrimaryVoice = { name: string; locale: string; region: string; quality?: 'Premium' };

export const primaryVoices: readonly [PrimaryVoice, PrimaryVoice] = [
  { name: 'Ava', locale: 'en-US', region: 'United States', quality: 'Premium' },
  { name: 'Evan', locale: 'en-US', region: 'United States' },
];

export function voiceQuality(voice: Speech.Voice) {
  return /\bpremium\b/i.test(voice.name + ' ' + voice.identifier) ? 'Premium' : voice.quality;
}

export function featuredVoice(voices: Speech.Voice[], primary: PrimaryVoice) {
  const rank = (voice: Speech.Voice) => voiceQuality(voice) === 'Premium' ? 2 : voice.quality === 'Enhanced' ? 1 : 0;
  return voices.filter(voice => voice.language.replace('_', '-').toLowerCase() === primary.locale.toLowerCase() &&
    voice.name.split(/[ (]/)[0].toLowerCase() === primary.name.toLowerCase() &&
    (!primary.quality || voiceQuality(voice) === primary.quality)).sort((a, b) => rank(b) - rank(a))[0];
}

export function resolveNarrationVoice(voices: Speech.Voice[], saved?: string) {
  const allowed = voices.filter(isAllowedNarrationVoice);
  return allowed.find(voice => voice.identifier === saved) ?? featuredVoice(allowed, primaryVoices[0]) ??
    featuredVoice(allowed, primaryVoices[1]) ?? allowed.find(voice => /^en[-_]US(?:-|$)/i.test(voice.language)) ?? allowed[0];
}

export function narrationTuning(preferences: NarrationPreferences) {
  return { rate: preferences.rate ?? (preferences.preset === 'narrator' ? 0.95 : 1),
    pitch: preferences.pitch ?? (preferences.preset === 'narrator' ? 0.98 : 1) };
}

// Prefer sentence boundaries, then whitespace, and keep offsets in UTF-16 for iOS word callbacks.
export function chunkEnd(text: string, offset: number, maximum = 800) {
  const limit = Math.min(maximum, Speech.maxSpeechInputLength);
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

export function narrationSegment(text: string, offset: number, preset: NarrationPreset, heading?: string, maximum?: number) {
  const end = chunkEnd(text, offset, maximum);
  if (preset === 'standard') return { end, pause: 0 };
  const paragraph = text.indexOf('\n\n', offset);
  if (paragraph >= 0 && paragraph + 2 <= end) {
    return { end: paragraph + 2, pause: heading && paragraph === heading.length ? 360 : 220 };
  }
  return { end, pause: 0 };
}

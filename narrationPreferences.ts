import { File, Paths } from 'expo-file-system';

export type NarrationPreset = 'narrator' | 'standard';
export const sleepTimerOptions = [0, 15, 30, 60] as const;
export type SleepMinutes = typeof sleepTimerOptions[number];
export type NarrationPreferences = {
  preset: NarrationPreset; highlightWords: boolean; rate?: number; pitch?: number;
  sleepMinutes?: SleepMinutes; trimLongPauses?: boolean; voice?: { identifier: string; name: string };
};
const preferencesFile = () => new File(Paths.document, 'narration-preferences.json');

export function loadNarrationPreferences(): NarrationPreferences {
  try {
    const file = preferencesFile();
    if (file.exists) {
      const saved = JSON.parse(file.textSync());
      return {
        preset: saved.preset === 'standard' ? 'standard' : 'narrator',
        highlightWords: saved.highlightWords !== false,
        rate: Number.isFinite(saved.rate) && saved.rate >= 0.5 && saved.rate <= 2 ? saved.rate : undefined,
        pitch: Number.isFinite(saved.pitch) && saved.pitch >= 0.5 && saved.pitch <= 2 ? saved.pitch : undefined,
        sleepMinutes: sleepTimerOptions.find(minutes => minutes === saved.sleepMinutes),
        trimLongPauses: saved.trimLongPauses === true,
        voice: typeof saved.voice?.identifier === 'string' && typeof saved.voice.name === 'string' ? saved.voice : undefined,
      };
    }
  } catch {
    // A missing or unreadable preference file uses the device voice.
  }
  return { preset: 'narrator', highlightWords: true };
}

export function saveNarrationPreferences(preferences: NarrationPreferences) {
  preferencesFile().writeSync(JSON.stringify(preferences));
}

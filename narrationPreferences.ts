import { File, Paths } from 'expo-file-system';

export type NarrationPreset = 'narrator' | 'standard';
export type NarrationPreferences = { preset: NarrationPreset; highlightWords: boolean; voice?: { identifier: string; name: string } };
const preferencesFile = () => new File(Paths.document, 'narration-preferences.json');

export function loadNarrationPreferences(): NarrationPreferences {
  try {
    const file = preferencesFile();
    if (file.exists) {
      const saved = JSON.parse(file.textSync());
      return {
        preset: saved.preset === 'standard' ? 'standard' : 'narrator',
        highlightWords: saved.highlightWords !== false,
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

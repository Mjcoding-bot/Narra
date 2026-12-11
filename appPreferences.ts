import { File, Paths } from 'expo-file-system';

export type Appearance = 'dark' | 'light';
const preferencesFile = () => new File(Paths.document, 'app-preferences.json');

export function loadAppearance(): Appearance {
  try {
    const file = preferencesFile();
    if (file.exists && JSON.parse(file.textSync()).appearance === 'light') return 'light';
  } catch { /* Use the default appearance if the saved setting is missing or invalid. */ }
  return 'dark';
}

export function saveAppearance(appearance: Appearance) {
  preferencesFile().writeSync(JSON.stringify({ appearance }));
}

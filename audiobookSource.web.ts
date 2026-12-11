import { File } from './web/files';

export function openAudiobookSource(path: string) {
  const uri = URL.createObjectURL(new File(path).blob());
  return { uri, close: () => URL.revokeObjectURL(uri) };
}

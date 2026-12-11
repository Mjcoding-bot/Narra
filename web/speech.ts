export const maxSpeechInputLength = 800;
const synth = () => globalThis.speechSynthesis;
const local = () => synth()?.getVoices().filter(voice => voice.localService) ?? [];

export async function getAvailableVoicesAsync() {
  if (synth() && !synth().getVoices().length) {
    await new Promise<void>(resolve => {
      const done = () => { clearTimeout(timeout); synth().removeEventListener('voiceschanged', done); resolve(); };
      const timeout = setTimeout(done, 350);
      synth().addEventListener('voiceschanged', done);
    });
  }
  return local().map(voice => ({ identifier: voice.voiceURI, name: voice.name, language: voice.lang, quality: 'Default' }));
}

type Options = {
  voice?: string; language?: string; pitch?: number; rate?: number;
  onStart?: () => void; onDone?: () => void; onStopped?: () => void; onError?: (error: Error) => void;
  onBoundary?: (event: { charIndex: number; charLength: number }) => void;
};
let active: Options | undefined;
export function speak(text: string, options: Options = {}) {
  const voices = local();
  const voice = voices.find(item => item.voiceURI === options.voice) ??
    voices.find(item => item.lang.startsWith('en'));
  if (!voice) {
    options.onError?.(new Error('No offline narration voice is available in this browser.'));
    return;
  }
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.voice = voice;
  utterance.lang = voice.lang;
  utterance.pitch = options.pitch ?? 1;
  utterance.rate = options.rate ?? 1;
  utterance.onstart = () => options.onStart?.();
  utterance.onboundary = event => options.onBoundary?.(event);
  utterance.onend = () => { if (active === options) { active = undefined; options.onDone?.(); } };
  utterance.onerror = event => { if (active === options) { active = undefined; options.onError?.(new Error(event.error)); } };
  active = options;
  synth().speak(utterance);
}
export async function stop() {
  const previous = active;
  active = undefined;
  synth()?.cancel();
  previous?.onStopped?.();
}

import * as Speech from 'expo-speech';
import { useContext, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, AppState, FlatList, Modal, Platform, Pressable, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { narrationTuning, stopSpeech, waitForSpeechStop } from './narration';
import type { NarrationPreferences } from './narrationPreferences';
import { Button, Icon, IconButton, styles as s, Theme, Txt } from './ui';

const sample = 'The room grew quiet as the last light faded. She turned the page, and the story began.';
type VoiceOption = { identifier?: string; name: string; language?: string; quality?: Speech.VoiceQuality };
const systemVoice: VoiceOption = { name: 'System Default' };
const isSiriVoice = (voice: VoiceOption) => Platform.OS === 'ios' &&
  /(?:^|[.\s_-])siri(?:[.\s_-]|$)/i.test(`${voice.name} ${voice.identifier ?? ''}`);

export default function VoicePicker({ preferences, onSelect, onClose }: {
  preferences: NarrationPreferences;
  onSelect: (voice: NarrationPreferences['voice']) => void;
  onClose: () => void;
}) {
  const c = useContext(Theme);
  const [voices, setVoices] = useState<Speech.Voice[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [previewError, setPreviewError] = useState('');
  const [query, setQuery] = useState('');
  const [siriOnly, setSiriOnly] = useState(false);
  const [previewing, setPreviewing] = useState<string | null>(null);
  const previewId = useRef<string | null>(null);
  const generation = useRef(0);

  useEffect(() => {
    let request = 0;
    let disposed = false;
    async function refresh() {
      const id = ++request;
      setLoading(true);
      setLoadError('');
      try {
        const list = await Speech.getAvailableVoicesAsync();
        if (disposed || id !== request) return;
        const language = Intl.DateTimeFormat().resolvedOptions().locale.split('-')[0];
        const preferred = (voice: Speech.Voice) => Number(voice.language.split('-')[0] === language) * 2
          + Number(voice.quality === 'Enhanced');
        setVoices(list.sort((a, b) => preferred(b) - preferred(a) || a.name.localeCompare(b.name) || a.language.localeCompare(b.language)));
      } catch {
        if (!disposed && id === request) setLoadError('Could not load the iPhone voice list. Close and reopen the picker to try again.');
      } finally {
        if (!disposed && id === request) setLoading(false);
      }
    }
    void refresh();
    const subscription = AppState.addEventListener('change', state => {
      if (state === 'active') void refresh();
      else cancelPreview();
    });
    return () => {
      disposed = true;
      subscription.remove();
      generation.current += 1;
      if (previewId.current !== null) void stopSpeech();
    };
  }, []);

  function cancelPreview() {
    generation.current += 1;
    if (previewId.current !== null) void stopSpeech();
    previewId.current = null;
    setPreviewing(null);
  }

  function dismiss() {
    cancelPreview();
    onClose();
  }

  async function preview(voice: VoiceOption) {
    const id = voice.identifier ?? 'system';
    const wasPlaying = previewId.current === id;
    cancelPreview();
    setPreviewError('');
    if (wasPlaying) return;
    const run = generation.current;
    previewId.current = id;
    setPreviewing(id);
    await waitForSpeechStop();
    if (run !== generation.current) return;
    function finished() {
      if (run !== generation.current) return;
      previewId.current = null;
      setPreviewing(null);
    }
    try {
      Speech.speak(sample, {
        ...narrationTuning(preferences.preset),
        voice: voice.identifier,
        useApplicationAudioSession: false,
        onDone: finished,
        onStopped: finished,
        onError: () => { if (run === generation.current) setPreviewError('Could not preview this voice. Try another iPhone voice.'); finished(); },
      });
    } catch {
      if (run === generation.current) setPreviewError('Could not preview this voice. Try another iPhone voice.');
      finished();
    }
  }

  const search = query.trim().toLowerCase();
  const hasSiri = voices.some(isSiriVoice);
  const available = voices.filter(voice => (!siriOnly || isSiriVoice(voice)) &&
    `${voice.name} ${voice.language} ${voice.quality}${isSiriVoice(voice) ? ' Siri' : ''}`.toLowerCase().includes(search));
  const selectedUnavailable = !loading && !loadError && preferences.voice && !voices.some(voice => voice.identifier === preferences.voice?.identifier);

  return <Modal visible presentationStyle="pageSheet" animationType="slide" onRequestClose={dismiss}>
    <SafeAreaView style={{ flex: 1, backgroundColor: c.bg }}>
      <View style={s.header}><Txt kind="serif" size={27}>Narration Voice</Txt><Button secondary label="Done" onPress={dismiss} /></View>
      <View style={{ paddingHorizontal: 20, paddingVertical: 6, gap: 10 }}>
        <Txt tone="muted" size={13}>Preview and choose a voice. To add more, open iPhone Settings → Accessibility → Read &amp; Speak → Voices.</Txt>
        {Platform.OS === 'ios' && <View style={s.row}>
          {[false, true].map(filter => <Pressable key={String(filter)} accessibilityRole="tab" accessibilityState={{ selected: siriOnly === filter }}
            onPress={() => { setSiriOnly(filter); setQuery(''); }} style={[s.center, { minHeight: 44, paddingHorizontal: 14,
              borderRadius: 22, borderColor: c.border, borderWidth: 1, backgroundColor: siriOnly === filter ? c.text : c.card }]}>
            <Txt kind="strong" size={13} tone={siriOnly === filter ? 'ink' : 'text'}>{filter ? 'Siri' : 'All Voices'}</Txt>
          </Pressable>)}
        </View>}
        <TextInput accessibilityLabel="Search iPhone voices" placeholder="Search voices" placeholderTextColor={c.muted} value={query}
          onChangeText={setQuery} autoCorrect={false}
          style={{ color: c.text, backgroundColor: c.card, minHeight: 44, borderRadius: 8, paddingHorizontal: 12 }} />
        {loading && <ActivityIndicator accessibilityLabel="Loading iPhone voices" color={c.text} />}
        {!!loadError && <Txt tone="error" size={13}>{loadError}</Txt>}
        {!!previewError && <Txt tone="error" size={13} accessibilityLiveRegion="polite">{previewError}</Txt>}
        {selectedUnavailable && <Txt tone="muted" size={13}>Your saved voice is unavailable. Narra will use the system voice until it’s available again.</Txt>}
      </View>
      <FlatList<VoiceOption> data={search || siriOnly ? available : [systemVoice, ...available]} keyExtractor={item => item.identifier ?? 'system'}
        keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingHorizontal: 20 }}
        ListEmptyComponent={!loading && !loadError ? siriOnly && !hasSiri ? <View style={[s.stack, { paddingVertical: 14 }]}>
          <Txt tone="muted">iOS doesn’t make any Siri voices available to Narra on this device.</Txt>
          <Button secondary label="Browse Enhanced Voices" onPress={() => { setSiriOnly(false); setQuery('Enhanced'); }} />
        </View> : <Txt tone="muted" style={{ paddingVertical: 14 }}>No matching voices.</Txt> : undefined}
        renderItem={({ item }) => {
          const selected = item.identifier === preferences.voice?.identifier;
          const playing = previewing === (item.identifier ?? 'system');
          return <View style={[s.row, { borderBottomWidth: 1, borderBottomColor: c.border, minHeight: 60 }]}>
            <Pressable accessibilityRole="radio" accessibilityState={{ checked: selected }} onPress={() => {
              onSelect(item.identifier ? { identifier: item.identifier, name: item.name } : undefined);
            }} style={[s.row, { flex: 1, minHeight: 48 }]}>
              <View style={s.copy}>
                <Txt kind="strong">{item.name}</Txt>
                {item.language && <Txt size={12} tone="muted">{[item.language, isSiriVoice(item) ? 'Siri' : null,
                  item.quality === 'Enhanced' ? 'Enhanced' : null].filter(Boolean).join(' · ')}</Txt>}
              </View>
              <Icon name={selected ? 'check-circle' : 'radio-button-unchecked'} size={19} color={selected ? c.text : c.muted} />
            </Pressable>
            <IconButton name={playing ? 'stop' : 'play-arrow'} label={playing ? `Stop preview of ${item.name}` : `Preview ${item.name}`} onPress={() => void preview(item)} />
          </View>;
        }} />
    </SafeAreaView>
  </Modal>;
}

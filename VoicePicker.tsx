import * as Speech from 'expo-speech';
import { useCallback, useContext, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, AppState, FlatList, Modal, Platform, Pressable, ScrollView, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { featuredVoice, isAllowedNarrationVoice, narrationTuning, primaryVoices, resolveNarrationVoice, stopSpeech, voiceQuality, waitForSpeechStop } from './narration';
import type { NarrationPreferences } from './narrationPreferences';
import { Button, Card, Icon, IconButton, Section, styles as s, Theme, Txt, useDesktopLayout } from './ui';

const sample = 'The room grew quiet as the last light faded. She turned the page, and the story began.';
const voiceSettings = 'iPhone Settings → Accessibility → VoiceOver → Speech';
type VoiceOption = { identifier?: string; name: string; language?: string; quality?: Speech.VoiceQuality };
const isSiriVoice = (voice: VoiceOption) => Platform.OS === 'ios' &&
  /(?:^|[.\s_-])siri(?:[.\s_-]|$)/i.test(`${voice.name} ${voice.identifier ?? ''}`);

export default function VoicePicker({ preferences, onSelect, onTuning, onClose }: {
  preferences: NarrationPreferences;
  onSelect: (voice: NarrationPreferences['voice']) => void;
  onTuning: (patch: Partial<NarrationPreferences>) => void;
  onClose?: () => void;
}) {
  const c = useContext(Theme);
  const desktop = useDesktopLayout() && !onClose;
  const [voices, setVoices] = useState<Speech.Voice[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [previewError, setPreviewError] = useState('');
  const [query, setQuery] = useState('');
  const [browse, setBrowse] = useState(false);
  const [filter, setFilter] = useState<'All' | 'Premium' | 'Siri'>('All');
  const [previewing, setPreviewing] = useState<string | null>(null);
  const previewId = useRef<string | null>(null);
  const speechPreviewTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const generation = useRef(0);
  const request = useRef(0);

  const refresh = useCallback(async () => {
    const id = ++request.current;
    setLoading(true);
    setLoadError('');
    try {
      const list = await Speech.getAvailableVoicesAsync();
      if (id !== request.current) return;
      const supported = list.filter(isAllowedNarrationVoice);
        setVoices(supported.sort((a, b) => a.name.localeCompare(b.name) || a.language.localeCompare(b.language)));
    } catch {
      if (id === request.current) setLoadError('Could not load the iPhone voice list. Close and reopen the picker to try again.');
    } finally {
      if (id === request.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
    const browserSpeech = Platform.OS === 'web' ? globalThis.speechSynthesis : undefined;
    const refreshBrowserVoices = () => { void refresh(); };
    browserSpeech?.addEventListener('voiceschanged', refreshBrowserVoices);
    const subscription = AppState.addEventListener('change', state => {
      if (state === 'active') void refresh();
      else cancelPreview();
    });
    return () => {
      browserSpeech?.removeEventListener('voiceschanged', refreshBrowserVoices);
      request.current += 1;
      subscription.remove();
      generation.current += 1;
      clearTimeout(speechPreviewTimer.current);
      if (previewId.current !== null) void stopSpeech();
    };
  }, [refresh]);

  function cancelPreview() {
    generation.current += 1;
    clearTimeout(speechPreviewTimer.current);
    if (previewId.current !== null) {
      if (Platform.OS === 'web') void Speech.stop();
      else void stopSpeech();
    }
    previewId.current = null;
    setPreviewing(null);
  }

  function dismiss() {
    cancelPreview();
    onClose?.();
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
    if (Platform.OS !== 'web') await waitForSpeechStop();
    if (run !== generation.current) return;
    function finished() {
      if (run !== generation.current) return;
      clearTimeout(speechPreviewTimer.current);
      previewId.current = null;
      setPreviewing(null);
    }
    try {
      if (Platform.OS === 'web') speechPreviewTimer.current = setTimeout(() => {
        if (run !== generation.current) return;
        cancelPreview();
        setPreviewError('Safari did not start speaking. Try again or preview a different voice.');
      }, 5000);
      Speech.speak(sample, {
        ...narrationTuning(preferences),
        voice: voice.identifier,
        useApplicationAudioSession: false,
        onStart: () => { if (run === generation.current) clearTimeout(speechPreviewTimer.current); },
        onDone: finished,
        onStopped: finished,
        onError: () => { if (run === generation.current) setPreviewError('Could not play this voice. Try another available voice.'); finished(); },
      });
    } catch {
      if (run === generation.current) setPreviewError('Could not preview this voice. Try another iPhone voice.');
      finished();
    }
  }

  const search = query.trim().toLowerCase();
  const hasSiri = voices.some(isSiriVoice);
  const available = (browse || desktop) ? voices.filter(voice => (filter === 'All' || (filter === 'Siri' ? isSiriVoice(voice) : voiceQuality(voice) === 'Premium')) &&
    `${voice.name} ${voice.language} ${voiceQuality(voice)}${isSiriVoice(voice) ? ' Siri' : ''}`.toLowerCase().includes(search)) : [];
  const selectedUnavailable = !loading && !loadError && preferences.voice && !voices.some(voice => voice.identifier === preferences.voice?.identifier);
  const current = resolveNarrationVoice(voices, preferences.voice?.identifier);
  const tuning = narrationTuning(preferences);

  const previewCard = <Card>
          <Txt tone="muted" size={12}>Currently selected</Txt>
          <View style={[s.row, s.between]}>
            <Pressable style={s.copy} accessibilityRole="button" accessibilityLabel="Choose narration voice"
              disabled={desktop} onPress={() => { cancelPreview(); setBrowse(true); }}>
              <Txt kind="serifStrong" size={24}>{current?.name ?? (loading ? 'Loading…' : Platform.OS === 'web' ? 'No offline voice available' : 'System Default')}</Txt>
              {current && <Txt tone="muted" size={12}>{current.language} · {voiceQuality(current)}</Txt>}
            </Pressable>
            <Button secondary icon={previewing === (current?.identifier ?? 'system') ? 'stop' : 'play-arrow'}
              label={previewing === (current?.identifier ?? 'system') ? 'Stop' : 'Preview'}
              disabled={loading || (Platform.OS === 'web' && !current)} onPress={() => void preview(current ?? { name: 'System Default' })} />
          </View>
          {(desktop ? !!current : previewing === (current?.identifier ?? 'system')) && <Txt kind="serif" size={16} style={{ fontStyle: 'italic' }}>{sample}</Txt>}
        </Card>;
  const voiceRow = (item: VoiceOption) => {
          const selected = item.identifier === current?.identifier;
          const playing = previewing === (item.identifier ?? 'system');
          return <View key={item.identifier ?? item.name} style={[s.row, { borderBottomWidth: 1, borderBottomColor: c.border, minHeight: 60 }, desktop && { backgroundColor: selected ? c.raised : c.card, borderColor: selected ? c.muted : c.border, borderWidth: 1, paddingHorizontal: 12, borderRadius: 12 }]}>
            <Pressable accessibilityRole="radio" accessibilityState={{ checked: selected }} onPress={() => {
              onSelect(item.identifier ? { identifier: item.identifier, name: item.name } : undefined);
            }} style={[s.row, { flex: 1, minHeight: 48 }]}>
              <View style={s.copy}>
                <Txt kind="strong">{item.name}</Txt>
                {item.language && <Txt size={12} tone="muted">{[item.language, isSiriVoice(item) ? 'Siri' : null,
                  item.identifier ? voiceQuality(item as Speech.Voice) : null].filter(Boolean).join(' · ')}</Txt>}
              </View>
              <Icon name={selected ? 'check-circle' : 'radio-button-unchecked'} size={19} color={selected ? c.text : c.muted} />
            </Pressable>
            <IconButton name={playing ? 'stop' : 'play-arrow'} label={playing ? `Stop preview of ${item.name}` : `Preview ${item.name}`} onPress={() => void preview(item)} />
          </View>;
        };
  const narrationControls = <View style={s.stack}>
          <Section compact title="Narration Preferences" />
          <View style={{ borderWidth: 1, borderColor: c.border, borderRadius: 14, backgroundColor: c.card }}>
            {(['rate', 'pitch'] as const).map(key => {
              const label = key === 'rate' ? 'Speaking rate' : 'Pitch';
              return <View key={key} style={[s.row, { paddingVertical: 8, paddingHorizontal: 12, borderBottomWidth: 1, borderBottomColor: c.border, gap: 6 }]}>
                <View style={s.copy}>
                  <Txt kind="strong" size={14}>{label}</Txt>
                  <Txt tone="muted" size={11}>{key === 'rate' ? 'Pace of narration' : 'Tone of the voice'}</Txt>
                </View>
                <TuningStep direction={-1} label={label} value={tuning[key]} onChange={value => onTuning({ [key]: value })} />
                <Txt kind="mono" size={12}>{tuning[key].toFixed(2)}{key === 'rate' ? '×' : ''}</Txt>
                <TuningStep direction={1} label={label} value={tuning[key]} onChange={value => onTuning({ [key]: value })} />
              </View>;
            })}
            <Txt tone="muted" size={12} style={{ padding: 12 }}>{(current?.name ?? 'The system voice') + ' reads at ' + tuning.rate.toFixed(2) + '× speed with ' +
                (tuning.pitch === 1 ? 'natural pitch' : 'pitch set to ' + tuning.pitch.toFixed(2)) + '.'}</Txt>
          </View>
        </View>;

  if (desktop) return <ScrollView style={{ flex: 1 }} contentContainerStyle={[s.content, { paddingTop: 24 }]} keyboardShouldPersistTaps="handled">
    <View style={s.copy}><Txt kind="mono" size={11} tone="muted">SYSTEM VOICES</Txt>
      <Txt kind="serifStrong" size={36}>Voice Studio</Txt>
      <Txt size={14} tone="muted">Choose the voice that brings your books to life.</Txt>
    </View>
    <View style={[s.desktopColumns, { alignItems: 'flex-start' }]}>
      <View style={[s.copy, { flex: 6, gap: 10 }]}>
        <Section compact title="Voice Library" />
        {!!voices.length && <TextInput accessibilityLabel="Search voices" placeholder="Search voices" placeholderTextColor={c.muted}
          value={query} onChangeText={setQuery} autoCorrect={false} style={{ color: c.text, backgroundColor: c.card, minHeight: 42,
          borderWidth: 1, borderColor: c.border, borderRadius: 10, paddingHorizontal: 12, fontFamily: 'Commissioner' }} />}
        {loading ? <ActivityIndicator color={c.text} accessibilityLabel="Loading voices" /> : loadError ? <Txt tone="error">{loadError}</Txt> :
          available.length ? available.map(voiceRow) : <Txt tone="muted">{query.trim() ? 'No matching voices found.' : 'This browser has no compatible offline voices.'}</Txt>}
      </View>
      <View style={[s.copy, { flex: 4, gap: 16 }]}>
        {previewCard}
        {!!previewError && <Txt tone="error" size={13} accessibilityLiveRegion="polite">{previewError}</Txt>}
        {narrationControls}
      </View>
    </View>
  </ScrollView>;

  const studio = <>
    <View style={s.header}>
      {(browse || onClose) && <IconButton name="arrow-back" label={browse ? 'Back to Voice Studio' : 'Back'}
        onPress={browse ? () => setBrowse(false) : dismiss} />}
      <View style={[s.copy, { paddingVertical: 8 }]}>
        <View style={[s.row, { gap: 6 }]}><Icon name="auto-stories" size={17} />
          <Txt kind="strong" tone="muted" size={10} style={{ letterSpacing: 1.4 }}>NARRA</Txt>
        </View>
        <Txt kind="serifStrong" size={29}>{browse ? 'Voice Library' : 'Voice Studio'}</Txt>
      </View>
    </View>
    <FlatList<VoiceOption> key={browse ? 'library' : 'studio'} data={available} keyExtractor={item => item.identifier ?? item.name}
      keyboardShouldPersistTaps="handled" contentContainerStyle={s.content}
      ListHeaderComponent={<View style={s.stack}>
        {!browse ? <>
        {previewCard}
        {Platform.OS !== 'web' && <>
        <Section compact title="Primary Voices" />
        {primaryVoices.map(primary => {
          const voice = featuredVoice(voices, primary);
          const label = [primary.name, primary.quality].filter(Boolean).join(' ');
          const selected = !!voice && current?.identifier === voice.identifier;
          return <View key={primary.name} style={[s.row, { minHeight: 60, paddingHorizontal: 12, borderRadius: 12,
            borderWidth: 1, borderColor: selected ? c.muted : c.border, backgroundColor: c.card }]}>
            <Pressable style={[s.copy, { minHeight: 44, justifyContent: 'center' }]} accessibilityRole={voice ? 'radio' : undefined}
              accessibilityState={voice ? { checked: selected } : undefined} disabled={!voice}
              onPress={() => { if (voice) onSelect({ identifier: voice.identifier, name: voice.name }); }}>
              <Txt kind="strong">{label}</Txt>
              <Txt tone="muted" size={12}>{primary.region}{voice && !primary.quality ? ' · ' + voiceQuality(voice) : ''}</Txt>
            </Pressable>
            {voice ? <>
              {selected && <Icon name="check-circle" size={17} />}
              <IconButton name={previewing === voice.identifier ? 'stop' : 'play-arrow'}
                label={(previewing === voice.identifier ? 'Stop preview of ' : 'Preview ') + label} onPress={() => void preview(voice)} />
            </> : !loading && <Button secondary icon="file-download" label="Download" onPress={() =>
                Alert.alert('Download ' + primary.name, 'Open ' + voiceSettings + ' → English (' +
                  primary.region + '). Choose ' + label + ' and tap the download icon. Narra updates the list when you return.') } />}
          </View>;
        })}
        <Button secondary label="Browse Voice Library" icon="chevron-right" onPress={() => { cancelPreview(); setBrowse(true); }} />
        </>}
        </> : <>
        {Platform.OS === 'ios' && <Txt tone="muted" size={12}>
          To download voices, open {voiceSettings}. Downloaded VoiceOver voices may not be available to other apps; Narra shows only voices iOS exposes to app speech.
        </Txt>}
        <View style={s.row}>
          {(['All', 'Premium', 'Siri'] as const).filter(option => option !== 'Siri' || Platform.OS === 'ios').map(option =>
            <Pressable key={option} accessibilityRole="tab" accessibilityState={{ selected: filter === option }}
              onPress={() => setFilter(option)} style={[s.center, { minHeight: 44, paddingHorizontal: 14,
                borderRadius: 22, borderColor: c.border, borderWidth: 1, backgroundColor: filter === option ? c.text : c.card }]}>
              <Txt kind="strong" size={13} tone={filter === option ? 'ink' : 'text'}>{option}</Txt>
          </Pressable>)}
        </View>
        <TextInput accessibilityLabel="Search iPhone voices" placeholder="Search voices" placeholderTextColor={c.muted} value={query}
          onChangeText={setQuery} autoCorrect={false}
          style={{ color: c.text, backgroundColor: c.card, minHeight: 44, borderRadius: 8, paddingHorizontal: 12 }} />
        </>}
        {loading && <ActivityIndicator accessibilityLabel="Loading iPhone voices" color={c.text} />}
        {!!loadError && <Txt tone="error" size={13}>{loadError}</Txt>}
        {!!previewError && <Txt tone="error" size={13} accessibilityLiveRegion="polite">{previewError}</Txt>}
        {selectedUnavailable && <Txt tone="muted" size={13}>Your saved voice isn’t available in the current English voice list. Choose one below.</Txt>}
      </View>}
        ListEmptyComponent={browse && !loading && !loadError ? filter === 'Siri' && !hasSiri ? <View style={[s.stack, { paddingVertical: 14 }]}>
          <Txt tone="muted">Siri Voice 1 in VoiceOver settings isn’t exposed to regular app speech on iPhone, so Narra can’t use it. Choose Jamie or another available English voice.</Txt>
        </View> : <Txt tone="muted" style={{ paddingVertical: 14 }}>No matching voices found.</Txt> : undefined}
        renderItem={({ item }) => voiceRow(item)}
        ListFooterComponent={!browse ? narrationControls : undefined} />
  </>;

  return onClose ? <Modal visible presentationStyle="pageSheet" animationType="slide" onRequestClose={browse ? () => setBrowse(false) : dismiss}>
    <SafeAreaView style={{ flex: 1, backgroundColor: c.bg }}>{studio}</SafeAreaView>
  </Modal> : <View style={{ flex: 1 }}>{studio}</View>;
}

function TuningStep({ direction, label, value, onChange }: {
  direction: -1 | 1; label: string; value: number; onChange: (value: number) => void;
}) {
  const c = useContext(Theme);
  const next = Math.max(0.5, Math.min(2, Math.round((value + direction * 0.05) * 100) / 100));
  const disabled = next === value;
  return <Pressable accessibilityRole="button" accessibilityState={{ disabled }} disabled={disabled}
    accessibilityLabel={(direction < 0 ? 'Decrease ' : 'Increase ') + label.toLowerCase()}
    onPress={() => onChange(next)} style={[s.center, { width: 44, height: 44, opacity: disabled ? 0.4 : 1 }]}>
    <View style={[s.center, { width: 32, height: 32, borderRadius: 16, borderWidth: 1, borderColor: c.border, backgroundColor: c.raised }]}>
      <Icon name={direction < 0 ? 'remove' : 'add'} size={17} />
    </View>
  </Pressable>;
}

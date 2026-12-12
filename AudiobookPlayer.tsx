import type { File } from 'expo-file-system';
import { useContext, useRef, useState } from 'react';
import { ActivityIndicator, Modal, Pressable, ScrollView, TextInput, View } from 'react-native';
import type { BookInfo } from './bookInfo';
import { Cover } from './BookScreens';
import { Card, Icon, IconButton, styles as s, Theme, Txt, useDesktopLayout, type IconName } from './ui';
import SpokenText from './SpokenText';

const time = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;

export default function AudiobookPlayer(props: {
  file: File; info: BookInfo; title: string; subtitle: string; paragraph?: string; transcript: string;
  fraction: number; duration: number; rate: number; voice: string; sleep: string; playing: boolean;
  loading: boolean; error: string; notice: string; previous: boolean; next: boolean; recorded?: boolean;
  onBack: () => void; onBookmark: () => void; onPlay: () => void; onRead: () => void;
  onParts?: () => void;
  onPrevious: () => void; onNext: () => void; onSeek: (fraction: number) => void;
  onSpeed: () => void; onVoice: () => void; onSleep: () => void;
  wordStart: number; wordLength: number; paragraphStart: number;
}) {
  const c = useContext(Theme);
  const desktop = useDesktopLayout();
  const [expanded, setExpanded] = useState(false);
  const [timeEntry, setTimeEntry] = useState(false);
  const [timeValue, setTimeValue] = useState('');
  const trackWidth = useRef(0);
  const busy = props.loading || !!props.error;
  const elapsed = props.duration * props.fraction;
  const utility = (icon: IconName, value: string, label: string, onPress: () => void) => <Pressable
    key={label} accessibilityRole="button" accessibilityLabel={label} onPress={onPress}
    style={[s.center, { flex: 1, minHeight: 48, gap: 5 }, desktop && { borderRadius: 12, backgroundColor: c.card, borderWidth: 1, borderColor: c.border }]}>
    <Icon name={icon} size={20} />
    <Txt size={11} tone="muted" lines={1}>{value}</Txt>
  </Pressable>;

  const cover = <View style={s.centered}>
        <Cover book={props.file} info={props.info} width={desktop ? 250 : 190} radius={18} />
        <Txt kind="serifStrong" size={30} style={s.centerText}>{props.title}</Txt>
        {!!props.subtitle && (props.onParts ?
          <Pressable accessibilityRole="button" accessibilityLabel={`Choose audiobook part, ${props.subtitle}`} onPress={props.onParts}>
            <Txt size={13} tone="muted" style={s.centerText}>{props.subtitle} ▾</Txt>
          </Pressable> : <Txt size={13} tone="muted" style={s.centerText}>{props.subtitle}</Txt>)}
      </View>;
  const transcript = <Card>
        <View style={[s.row, s.between]}>
          <View style={[s.row, { gap: 5, flexShrink: 1 }]}><Icon name="graphic-eq" size={16} />
            <Txt kind="strong" size={10} tone="muted">{props.playing ? 'CURRENTLY NARRATING' : 'AT YOUR POSITION'}</Txt></View>
          <Pressable accessibilityRole="button" accessibilityState={{ expanded }} onPress={() => setExpanded(!expanded)} hitSlop={8}>
            <Txt size={12}>{expanded ? 'Hide transcript' : 'Show transcript'}</Txt>
          </Pressable>
        </View>
        {props.loading ? <ActivityIndicator color={c.text} /> : props.error ? <Txt tone="error">{props.error}</Txt> :
          <Txt kind="serif" size={21} style={{ lineHeight: 28 }} selectable>
            <SpokenText text={(expanded ? props.transcript : props.paragraph) || 'This page has no selectable text.'}
              start={props.wordStart - (expanded ? 0 : props.paragraphStart)} length={props.wordLength} />
          </Txt>}
      </Card>;
  const transport = <View style={[s.dock, { borderTopColor: c.border, backgroundColor: c.bg }, desktop && { borderTopWidth: 0, paddingHorizontal: 0 }]}>
      {!!props.notice && <Txt tone="muted" size={12}>{props.notice}</Txt>}
      <Pressable disabled={busy || !props.duration} accessibilityRole="adjustable" accessibilityLabel={props.recorded ? 'Position in audiobook' : 'Position on this page'}
        accessibilityValue={{ min: 0, max: 100, now: Math.round(props.fraction * 100) }}
        accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
        onAccessibilityAction={event => props.onSeek(props.fraction + (event.nativeEvent.actionName === 'increment' ? 0.1 : -0.1))}
        onLayout={event => { trackWidth.current = event.nativeEvent.layout.width; }}
        onPress={event => { if (trackWidth.current) props.onSeek(event.nativeEvent.locationX / trackWidth.current); }}
        style={{ paddingVertical: 10 }}>
        <View pointerEvents="none" style={{ height: 5, borderRadius: 3, backgroundColor: c.border }}>
          <View style={{ width: `${props.fraction * 100}%`, height: 5, borderRadius: 3, backgroundColor: c.text }} />
        </View>
      </Pressable>
      <View style={[s.row, s.between]}><Pressable accessibilityRole="button" accessibilityLabel="Jump to time" onPress={() => { setTimeValue(time(elapsed)); setTimeEntry(true); }}>
          <Txt kind="mono" tone="muted" size={10}>{props.recorded ? '' : '~'}{time(elapsed)}</Txt>
        </Pressable>
        <Txt kind="mono" tone="muted" size={10}>{props.recorded ? 'Audiobook' : 'Page estimate'}</Txt><Txt kind="mono" tone="muted" size={10}>−{time(Math.max(0, props.duration - elapsed))}</Txt></View>
      <View style={[s.row, s.between, { gap: 0, paddingTop: 6 }]}>
        <IconButton name="skip-previous" label="Previous chapter or page" disabled={busy || !props.previous} onPress={props.onPrevious} />
        <IconButton name="replay-10" label="Back about ten seconds" disabled={busy || !props.duration} onPress={() => props.onSeek((elapsed - 10) / props.duration)} />
        <Pressable accessibilityRole="button" accessibilityLabel={props.playing ? 'Pause narration' : 'Play narration'} disabled={busy} onPress={props.onPlay}
          style={[s.center, { width: 62, height: 62, borderRadius: 31, backgroundColor: c.text, opacity: busy ? 0.4 : 1 }]}>
          <Icon name={props.playing ? 'pause' : 'play-arrow'} color={c.ink} size={31} />
        </Pressable>
        <IconButton name="forward-30" label="Forward about thirty seconds" disabled={busy || !props.duration} onPress={() => props.onSeek((elapsed + 30) / props.duration)} />
        <IconButton name="skip-next" label="Next chapter or page" disabled={busy || !props.next} onPress={props.onNext} />
      </View>
    </View>;
  const utilities = <View style={[s.dock, s.row, { backgroundColor: c.card, borderTopColor: c.border }, desktop && { backgroundColor: c.bg, borderTopWidth: 0, padding: 0, paddingHorizontal: 0, paddingVertical: 0 }]}>
      {utility('speed', `${props.rate}×`, 'Change narration speed', props.onSpeed)}
      {!props.recorded && utility('record-voice-over', props.voice, 'Choose narration voice', props.onVoice)}
      {utility('bedtime', props.sleep, 'Change sleep timer', props.onSleep)}
      {utility('menu-book', 'Read', 'Open reading screen', props.onRead)}
    </View>;

  return <>
    <View style={s.header}>
      <IconButton name="keyboard-arrow-down" label="Close audiobook player" onPress={props.onBack} />
      <View style={[s.copy, { alignItems: 'center' }]}>
        <Txt kind="strong" size={12} style={{ letterSpacing: 1.3 }}>NOW LISTENING</Txt>
        <Txt kind="mono" size={10} tone="muted">Offline · On Device</Txt>
      </View>
      <IconButton name={props.info.bookmark === undefined ? 'bookmark-border' : 'bookmark'} label="Toggle bookmark" onPress={props.onBookmark} />
    </View>
    {desktop ? <ScrollView style={{ flex: 1 }} contentContainerStyle={[s.content, { flexGrow: 1, justifyContent: 'center' }]}>
      <View style={[s.desktopColumns, { width: '100%', maxWidth: 1080, alignSelf: 'center', alignItems: 'center' }]}>
        <View style={{ flex: 5, gap: 14, minWidth: 0 }}>{cover}{transport}</View>
        <View style={{ flex: 6, gap: 12, minWidth: 0 }}>{transcript}{utilities}</View>
      </View>
    </ScrollView> : <>
      <ScrollView style={{ flex: 1 }} contentContainerStyle={[s.content, { gap: 18 }]}>{cover}{transcript}</ScrollView>
      {transport}{utilities}
    </>}
    <Modal visible={timeEntry} transparent animationType="fade" onRequestClose={() => setTimeEntry(false)}>
      <View style={[s.center, { flex: 1, padding: 28, backgroundColor: '#0009' }]}>
        <Card><Txt kind="strong">Jump to time</Txt>
          <TextInput value={timeValue} onChangeText={setTimeValue} keyboardType="numbers-and-punctuation" placeholder="m:ss" placeholderTextColor={c.muted}
            accessibilityLabel="Time to seek to" style={{ color: c.text, borderWidth: 1, borderColor: c.border, borderRadius: 10, padding: 12, marginVertical: 14 }} />
          <View style={[s.row, s.between]}>
            <Pressable accessibilityRole="button" onPress={() => setTimeEntry(false)}><Txt>Cancel</Txt></Pressable>
            <Pressable accessibilityRole="button" onPress={() => {
              const value = timeValue.trim();
              const pieces = value.split(':').map(Number);
              const seconds = pieces.length === 2 ? pieces[0] * 60 + pieces[1] : Number(value);
              if (Number.isFinite(seconds) && seconds >= 0 && seconds <= props.duration) props.onSeek(seconds / props.duration);
              setTimeEntry(false);
            }}><Txt kind="strong">Go</Txt></Pressable>
          </View>
        </Card>
      </View>
    </Modal>
  </>;
}

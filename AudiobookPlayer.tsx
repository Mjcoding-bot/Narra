import type { File } from 'expo-file-system';
import { useContext, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, View } from 'react-native';
import type { BookInfo } from './bookInfo';
import { Cover } from './BookScreens';
import { Card, Icon, IconButton, styles as s, Theme, Txt, type IconName } from './ui';
import SpokenText from './SpokenText';

const time = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;

export default function AudiobookPlayer(props: {
  file: File; info: BookInfo; title: string; subtitle: string; paragraph?: string; transcript: string;
  fraction: number; duration: number; rate: number; voice: string; sleep: string; playing: boolean;
  loading: boolean; error: string; notice: string; previous: boolean; next: boolean;
  onBack: () => void; onBookmark: () => void; onPlay: () => void; onRead: () => void;
  onPrevious: () => void; onNext: () => void; onSeek: (fraction: number) => void;
  onSpeed: () => void; onVoice: () => void; onSleep: () => void;
  wordStart: number; wordLength: number; paragraphStart: number;
}) {
  const c = useContext(Theme);
  const [expanded, setExpanded] = useState(false);
  const trackWidth = useRef(0);
  const busy = props.loading || !!props.error;
  const elapsed = props.duration * props.fraction;
  const utility = (icon: IconName, value: string, label: string, onPress: () => void) => <Pressable
    key={label} accessibilityRole="button" accessibilityLabel={label} onPress={onPress}
    style={[s.center, { flex: 1, minHeight: 48, gap: 5 }]}>
    <Icon name={icon} size={20} />
    <Txt size={11} tone="muted" lines={1}>{value}</Txt>
  </Pressable>;

  return <>
    <View style={s.header}>
      <IconButton name="keyboard-arrow-down" label="Close audiobook player" onPress={props.onBack} />
      <View style={[s.copy, { alignItems: 'center' }]}>
        <Txt kind="strong" size={12} style={{ letterSpacing: 1.3 }}>NOW LISTENING</Txt>
        <Txt kind="mono" size={10} tone="muted">Offline · On Device</Txt>
      </View>
      <IconButton name={props.info.bookmark === undefined ? 'bookmark-border' : 'bookmark'} label="Toggle bookmark" onPress={props.onBookmark} />
    </View>
    <ScrollView style={{ flex: 1 }} contentContainerStyle={[s.content, { gap: 18 }]}>
      <View style={s.centered}>
        <Cover book={props.file} info={props.info} width={190} radius={18} />
        <Txt kind="serifStrong" size={30} style={s.centerText}>{props.title}</Txt>
        {!!props.subtitle && <Txt size={13} tone="muted" style={s.centerText}>{props.subtitle}</Txt>}
      </View>
      <Card>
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
      </Card>
    </ScrollView>
    <View style={[s.dock, { borderTopColor: c.border, backgroundColor: c.bg }]}>
      {!!props.notice && <Txt tone="muted" size={12}>{props.notice}</Txt>}
      <Pressable disabled={busy || !props.duration} accessibilityRole="adjustable" accessibilityLabel="Position on this page"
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
      <View style={[s.row, s.between]}><Txt kind="mono" tone="muted" size={10}>~{time(elapsed)}</Txt>
        <Txt kind="mono" tone="muted" size={10}>Page estimate</Txt><Txt kind="mono" tone="muted" size={10}>−{time(props.duration - elapsed)}</Txt></View>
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
    </View>
    <View style={[s.dock, s.row, { backgroundColor: c.card, borderTopColor: c.border }]}>
      {utility('speed', `${props.rate}×`, 'Change narration speed', props.onSpeed)}
      {utility('record-voice-over', props.voice, 'Choose narration voice', props.onVoice)}
      {utility('bedtime', props.sleep, 'Change sleep timer', props.onSleep)}
      {utility('menu-book', 'Read', 'Open reading screen', props.onRead)}
    </View>
  </>;
}

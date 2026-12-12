import { useContext, useState } from 'react';
import { Pressable, ScrollView, View } from 'react-native';
import { Card, Icon, Section, styles as s, Theme, Txt } from './ui';

export default function DesktopImport({ busy, error, onPick, onDrop, onClose }: {
  busy: boolean; error: string; onPick: () => void; onDrop: (book: File) => void; onClose: () => void;
}) {
  const c = useContext(Theme);
  const [dragging, setDragging] = useState(false);
  return <ScrollView style={{ flex: 1 }} contentContainerStyle={s.content}>
    <View style={[s.row, s.between]}>
      <View style={s.copy}>
        <Txt kind="mono" tone="muted" size={11}>ON-DEVICE EXTRACTION</Txt>
        <Txt kind="serifStrong" size={36}>Import Book</Txt>
      </View>
      <Pressable accessibilityRole="button" onPress={onClose} disabled={busy} style={{ padding: 10 }}>
        <Txt tone="muted" size={13}>Cancel</Txt>
      </Pressable>
    </View>
    <View style={[s.desktopColumns, { alignItems: 'flex-start' }]}>
      <div style={{ flex: 7, minWidth: 0 }} onDragOver={event => { event.preventDefault(); if (!busy) setDragging(true); }}
        onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false); }}
        onDrop={event => {
          event.preventDefault();
          setDragging(false);
          const pdf = event.dataTransfer.files.item(0);
          if (!busy && pdf) onDrop(pdf);
        }}>
        <View style={[s.center, { minHeight: 270, gap: 12, padding: 24, borderRadius: 16, borderWidth: 1,
          borderStyle: 'dashed', borderColor: dragging ? c.muted : c.border, backgroundColor: dragging ? c.raised : c.card }]}>
          <View style={[s.center, { width: 54, height: 54, borderRadius: 27, backgroundColor: c.raised }]}>
            <Icon name="upload-file" size={24} />
          </View>
          <Txt kind="serifStrong" size={24}>{busy ? 'Importing book…' : 'Drop a PDF or EPUB here or browse'}</Txt>
          <Txt tone="muted" size={14} style={[s.centerText, { maxWidth: 340 }]}>Import a PDF or EPUB to read on your device, even offline.</Txt>
          <Pressable accessibilityRole="button" disabled={busy} onPress={onPick}
            style={[s.center, { paddingHorizontal: 20, minHeight: 38, borderRadius: 20, backgroundColor: c.text, opacity: busy ? 0.5 : 1 }]}>
            <Txt kind="strong" size={13} tone="ink">Select File</Txt>
          </Pressable>
          {!!error && <Txt tone="error" size={13} accessibilityLiveRegion="polite">{error}</Txt>}
        </View>
      </div>
      <View style={{ flex: 3, minWidth: 175, gap: 12 }}>
        <Card><View style={s.row}><Icon name="lock-outline" size={17} /><Txt kind="strong">Private by design</Txt></View>
          <Txt size={13} tone="muted">Your books and reading progress are stored locally in this browser.</Txt>
        </Card>
        <Card><Section compact title="Supported Formats" /><Txt size={13} tone="muted">Text-based PDF and DRM-free EPUB</Txt></Card>
      </View>
    </View>
  </ScrollView>;
}

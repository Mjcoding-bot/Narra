import { useContext, useState } from 'react';
import { Alert, Pressable, ScrollView, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { highlightColors, saveAnnotation, type Annotation, type HighlightColor } from './annotations';
import { exportAnnotations } from './backup';
import { Button, Card, Icon, styles as s, Theme, Txt } from './ui';

const quote = (item: Annotation) => item.passages.map(passage => passage.quote).join('\n\n');

export function HighlightsNotes({ items, onClose, onOpen, onEdit, onSelect }: {
  items: Annotation[]; onClose: () => void; onOpen: (item: Annotation) => void;
  onEdit: (item: Annotation) => void; onSelect?: () => void;
}) {
  const c = useContext(Theme);
  const [selectedBook, setSelectedBook] = useState<string | null>(null);
  const books = [...new Map(items.map(item => [JSON.stringify([item.book, item.fingerprint]), item])).entries()]
    .map(([key, item]) => ({ key, title: item.title }));
  const visibleItems = selectedBook ? items.filter(item => JSON.stringify([item.book, item.fingerprint]) === selectedBook) : items;
  const groups = new Map<string, { title: string; chapter: string; items: Annotation[] }>();
  for (const item of visibleItems) {
    const chapter = item.chapter ?? 'Page ' + (item.passages[0].page + 1);
    const key = JSON.stringify([item.book, item.fingerprint, chapter]);
    const group = groups.get(key) ?? { title: item.title, chapter, items: [] };
    group.items.push(item);
    groups.set(key, group);
  }
  return <SafeAreaView style={{ flex: 1, backgroundColor: c.bg }}>
    <View style={s.header}><Txt kind="serif" size={25}>Highlights &amp; Notes</Txt><Button secondary label="Done" onPress={onClose} /></View>
    <ScrollView contentContainerStyle={s.content}>
      {onSelect && <Button label="Select text on this page" onPress={onSelect} />}
      {items.length > 0 && <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={[s.row, { gap: 8 }]}>
        {[{ key: null, title: 'All books' }, ...books].map(option => {
          const selected = selectedBook === option.key;
          return <Pressable key={option.key ?? 'all'} accessibilityRole="button" accessibilityState={{ selected }}
            onPress={() => setSelectedBook(option.key)}
            style={[s.center, { minHeight: 38, maxWidth: 190, paddingHorizontal: 13, borderRadius: 20,
              borderWidth: 1, borderColor: c.border, backgroundColor: selected ? c.text : c.card }]}>
            <Txt kind="strong" size={12} tone={selected ? 'ink' : 'text'} lines={1}>{option.title}</Txt>
          </Pressable>;
        })}
      </ScrollView>}
      {!!visibleItems.length && <View style={s.row}>
        <View style={{ flex: 1 }}><Button secondary label="Export TXT" onPress={() => void exportAnnotations(visibleItems, 'txt').catch(error => Alert.alert('Could not export notes', error instanceof Error ? error.message : undefined))} /></View>
        <View style={{ flex: 1 }}><Button secondary label="Export Markdown" onPress={() => void exportAnnotations(visibleItems, 'md').catch(error => Alert.alert('Could not export notes', error instanceof Error ? error.message : undefined))} /></View>
      </View>}
      {!items.length && <Txt tone="muted">No saved highlights or notes yet.</Txt>}
      {!!items.length && !visibleItems.length && <Txt tone="muted">No saved highlights or notes for this book.</Txt>}
      {[...groups.entries()].map(([key, group]) => <View key={key} style={s.stack}>
        <Txt kind="serifStrong" size={22}>{group.title}</Txt>
        <Txt tone="muted" size={12}>{group.chapter}</Txt>
        {group.items.map(item => <Card key={item.id}>
          <Pressable accessibilityRole="button" accessibilityHint="Opens the saved passage" onPress={() => onOpen(item)}>
            <Txt kind="serif" size={19} style={{ borderLeftWidth: 3, borderLeftColor: highlightColors[item.color], paddingLeft: 10 }}>{quote(item)}</Txt>
          </Pressable>
          {!!item.note && <Txt>{item.note}</Txt>}
          <View style={[s.row, s.between]}>
            <Txt tone="muted" size={12}>{new Date(item.createdAt).toLocaleDateString()}</Txt>
            <Button secondary label="Edit" onPress={() => onEdit(item)} />
          </View>
        </Card>)}
      </View>)}
    </ScrollView>
  </SafeAreaView>;
}

export function AnnotationEditor({ item, existing, addNote, onClose, onSaved }: {
  item: Annotation; existing?: boolean; addNote?: boolean; onClose: () => void; onSaved: () => void;
}) {
  const c = useContext(Theme);
  const [color, setColor] = useState(item.color);
  const [note, setNote] = useState(item.note);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function save(value?: Annotation) {
    setBusy(true);
    setError('');
    try {
      await saveAnnotation(item.id, value);
      onSaved();
    } catch {
      setError('Could not save your changes. Try again.');
    } finally {
      setBusy(false);
    }
  }
  return <SafeAreaView style={{ flex: 1, backgroundColor: c.bg }}>
    <View style={s.header}><Txt kind="serif" size={25}>{existing ? 'Edit highlight' : addNote ? 'Add Note' : 'Highlight'}</Txt>
      <Button secondary label="Cancel" disabled={busy} onPress={onClose} /></View>
    <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={s.content}>
      <Txt kind="serif" size={21} style={{ borderLeftWidth: 3, borderLeftColor: highlightColors[color], paddingLeft: 10 }}>{quote(item)}</Txt>
      <View style={s.row}>
        {(Object.keys(highlightColors) as HighlightColor[]).map(option =>
          <Pressable key={option} accessibilityRole="radio" accessibilityLabel={option} accessibilityState={{ checked: color === option }}
            onPress={() => setColor(option)} style={[s.center, { width: 44, height: 44, borderRadius: 22, backgroundColor: highlightColors[option] }]}>
            {color === option && <Icon name="check" size={20} />}
          </Pressable>)}
      </View>
      <TextInput accessibilityLabel="Personal note" placeholder="Write a note…" placeholderTextColor={c.muted} multiline
        value={note} onChangeText={setNote} style={{ padding: 12, minHeight: 96, color: c.text, backgroundColor: c.card, borderRadius: 10, textAlignVertical: 'top' }} />
      {!!error && <Txt tone="error">{error}</Txt>}
      <Button label="Save" disabled={busy} onPress={() => void save({ ...item, color, note: note.trim() })} />
      {!!item.note && <Button secondary label="Delete note" disabled={busy} onPress={() => void save({ ...item, color, note: '' })} />}
      {existing && <Button secondary label="Remove highlight" disabled={busy} onPress={() => Alert.alert('Remove highlight?', 'This also deletes its attached note.', [
        { text: 'Cancel', style: 'cancel' }, { text: 'Remove', style: 'destructive', onPress: () => void save() },
      ])} />}
    </ScrollView>
  </SafeAreaView>;
}

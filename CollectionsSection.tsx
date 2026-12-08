import type { File } from 'expo-file-system';
import { useContext, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { displayTitle, loadBookInfo } from './bookInfo';
import { Cover } from './BookScreens';
import { changeCollections, collectionIcons, loadCollections, type Collection } from './collections';
import { Button, Card, Icon, IconButton, Section, styles as s, Theme, Txt } from './ui';

type Draft = Omit<Collection, 'id'> & { id?: number };
const emptyDraft: Draft = { name: '', description: '', icon: 'folder-open', books: [] };

export default function CollectionsSection({ books, onOpenBook }: { books: File[]; onOpenBook: (file: File) => void }) {
  const c = useContext(Theme);
  const [collections, setCollections] = useState<Collection[]>([]);
  const [error, setError] = useState('');
  const [selectedId, setSelectedId] = useState<number>();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);
  const saveLock = useRef(false);
  const selected = collections.find(item => item.id === selectedId);
  const entries = useMemo(() => books.map(file => ({ file, info: loadBookInfo(file) })), [books]);
  const selectedBooks = selected ? entries.filter(({ file }) => selected.books.includes(file.name)) : [];

  useEffect(() => {
    try { setCollections(loadCollections()); } catch { setError('Could not load collections.'); }
  }, [books]);

  function close() {
    if (saveLock.current) return;
    if (draft && selected) setDraft(null);
    else {
      setDraft(null);
      setSelectedId(undefined);
    }
  }

  function edit(patch: Partial<Draft>) {
    setDraft(previous => previous ? { ...previous, ...patch } : previous);
  }

  async function save() {
    const name = draft?.name.trim();
    if (!draft || !name || saveLock.current) return;
    saveLock.current = true;
    setSaving(true);
    try {
      let id = draft.id ?? Date.now();
      const next = await changeCollections(current => {
        if (draft.id === undefined) while (current.some(item => item.id === id)) id += 1;
        const item: Collection = {
          id, name, description: draft.description.trim(), icon: draft.icon,
          books: books.filter(file => draft.books.includes(file.name)).map(file => file.name),
        };
        return draft.id === undefined ? [...current, item] : current.map(previous => previous.id === id ? item : previous);
      });
      setCollections(next);
      setSelectedId(id);
      setDraft(null);
    } catch {
      Alert.alert('Could not save collection', 'Your changes are still here. Try saving again.');
    } finally {
      saveLock.current = false;
      setSaving(false);
    }
  }

  function remove(item: Collection) {
    Alert.alert('Delete collection?', `“${item.name}” will be removed. Its books will stay in your library.`, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Delete', style: 'destructive', onPress: async () => {
        if (saveLock.current) return;
        saveLock.current = true;
        setSaving(true);
        try {
          setCollections(await changeCollections(current => current.filter(entry => entry.id !== item.id)));
          setDraft(null);
          setSelectedId(undefined);
        } catch {
          Alert.alert('Could not delete collection');
        } finally {
          saveLock.current = false;
          setSaving(false);
        }
      } },
    ]);
  }

  const input = { color: c.text, backgroundColor: c.bg, borderColor: c.border, borderWidth: 1,
    borderRadius: 10, paddingHorizontal: 14, paddingVertical: 12, minHeight: 48, fontFamily: 'Commissioner', fontSize: 15 };
  const title = draft ? draft.id === undefined ? 'Create a collection' : 'Edit collection' : selected?.name;

  return <View style={s.stack}>
    <View style={[s.row, s.between]}>
      <Section compact title="Collections" />
      <Pressable accessibilityRole="button" accessibilityState={{ disabled: !!error }} disabled={!!error}
        onPress={() => { setSelectedId(undefined); setDraft(emptyDraft); }}
        style={[s.row, { gap: 5, minHeight: 36, paddingHorizontal: 10, borderRadius: 18, borderWidth: 1, borderColor: c.border, backgroundColor: c.card }]}>
        <Icon name="create-new-folder" size={16} /><Txt kind="strong" size={11}>New Collection</Txt>
      </Pressable>
    </View>
    {!!error && <Txt size={13} tone="error">{error}</Txt>}
    {collections.length > 0 && <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }}>
      {collections.map(item => {
        const count = books.filter(file => item.books.includes(file.name)).length;
        return <Pressable key={item.id} accessibilityRole="button" accessibilityLabel={`${item.name}, ${count} books`} onPress={() => setSelectedId(item.id)}
          style={[s.row, { maxWidth: 200, minHeight: 40, paddingHorizontal: 11, gap: 7, borderRadius: 20, borderWidth: 1, borderColor: c.border, backgroundColor: c.card }]}>
          <Icon name={item.icon} size={16} color={c.muted} />
          <Txt kind="strong" size={12} lines={1} style={{ flexShrink: 1 }}>{item.name}</Txt>
          <Txt kind="mono" tone="muted" size={10}>{count}</Txt>
        </Pressable>;
      })}
    </ScrollView>}
    <Modal visible={!!draft || !!selected} presentationStyle="pageSheet" animationType="slide" onRequestClose={close}>
      <SafeAreaView style={{ flex: 1, backgroundColor: c.card }}>
        <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
          <View style={[s.header, { paddingHorizontal: 20, borderBottomWidth: 1, borderBottomColor: c.border }]}>
            <View style={s.copy}><Txt kind="serifStrong" size={29} lines={2}>{title}</Txt></View>
            <IconButton name="close" label="Close collection" disabled={saving} onPress={close} />
          </View>
          <ScrollView contentContainerStyle={s.content} keyboardShouldPersistTaps="handled" keyboardDismissMode="interactive" style={{ flex: 1 }}>
            {draft ? <>
              {draft.id === undefined && <Card><View style={s.centered}>
                {entries.length ? <View style={[s.row, { paddingVertical: 9, gap: 0 }]}>
                  {entries.slice(0, 3).map(({ file, info }, i) => <View key={file.uri}
                    style={{ marginLeft: i ? -8 : 0, transform: [{ rotate: `${(i - (Math.min(entries.length, 3) - 1) / 2) * 9}deg` }] }}>
                    <Cover book={file} info={info} width={54} />
                  </View>)}
                </View> : <Icon name="collections-bookmark" size={42} color={c.muted} />}
                <Txt size={13} tone="muted" style={s.centerText}>Group your imported books into lists you can find again.</Txt>
              </View></Card>}
              <View style={s.stack}><Txt kind="strong">Name your collection</Txt>
                <TextInput accessibilityLabel="Collection name" placeholder="Collection name" placeholderTextColor={c.muted}
                  value={draft.name} onChangeText={name => edit({ name })} maxLength={80} editable={!saving} style={input} />
              </View>
              <View style={s.stack}><Txt kind="strong">Description</Txt>
                <TextInput accessibilityLabel="Collection description" placeholder="Add a description (optional)" placeholderTextColor={c.muted}
                  value={draft.description} onChangeText={description => edit({ description })} maxLength={400} multiline editable={!saving}
                  style={[input, { minHeight: 96, textAlignVertical: 'top' }]} />
              </View>
              <View style={s.stack}><Txt kind="strong">Pick an icon</Txt>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                  {collectionIcons.map(([icon, label]) => <Pressable key={icon} accessibilityRole="radio" accessibilityLabel={label}
                    accessibilityState={{ checked: draft.icon === icon, disabled: saving }} disabled={saving} onPress={() => edit({ icon })}
                    style={[s.center, { width: '17%', minHeight: 50, borderWidth: 2, borderRadius: 10,
                      borderColor: draft.icon === icon ? c.text : c.raised, backgroundColor: c.raised }]}>
                    <Icon name={icon} size={22} />
                  </Pressable>)}
                </View>
              </View>
              <View style={s.stack}><Section compact title="Add Books" detail={draft.books.length ? `${draft.books.length} selected` : undefined} />
                {!entries.length && <Txt tone="muted" size={13}>Import a PDF to add it to a collection.</Txt>}
                {entries.map(({ file, info }) => {
                  const included = draft.books.includes(file.name);
                  return <Pressable key={file.uri} accessibilityRole="checkbox" accessibilityState={{ checked: included, disabled: saving }}
                    disabled={saving} onPress={() => setDraft(previous => previous ? { ...previous,
                      books: previous.books.includes(file.name) ? previous.books.filter(name => name !== file.name) : [...previous.books, file.name],
                    } : previous)} style={[s.row, { minHeight: 45, paddingVertical: 7, borderBottomWidth: 1, borderColor: c.border }]}>
                    <Icon name={included ? 'check-box' : 'check-box-outline-blank'} size={20} />
                    <View style={s.copy}><Txt lines={2}>{displayTitle(file, info)}</Txt></View>
                  </Pressable>;
                })}
              </View>
            </> : selected && <>
              <View style={s.stack}>
                {!!selected.description && <Txt tone="muted">{selected.description}</Txt>}
                <Button secondary icon="edit" label="Edit Collection" disabled={saving} onPress={() => setDraft(selected)} />
              </View>
              <View style={s.stack}>
                <Section compact title="Books" detail={String(selectedBooks.length)} />
                {!selectedBooks.length && <Txt tone="muted" size={13}>Use Edit Collection to add books.</Txt>}
                {selectedBooks.map(({ file, info }) => <Pressable key={file.uri} accessibilityRole="button" disabled={saving}
                  onPress={() => { setSelectedId(undefined); onOpenBook(file); }}
                  style={[s.row, { paddingVertical: 7, minHeight: 52, borderBottomWidth: 1, borderColor: c.border }]}>
                  <Cover book={file} info={info} width={34} />
                  <View style={s.copy}><Txt kind="strong" lines={2}>{displayTitle(file, info)}</Txt></View>
                  <Icon name="chevron-right" size={19} color={c.muted} />
                </Pressable>)}
              </View>
              <Pressable accessibilityRole="button" disabled={saving} onPress={() => remove(selected)} style={{ minHeight: 44, justifyContent: 'center' }}>
                <Txt tone="error">Delete Collection</Txt>
              </Pressable>
            </>}
          </ScrollView>
          {draft && <View style={[s.dock, { borderTopColor: c.border }]}>
            <Button label={saving ? 'Saving…' : draft.id === undefined ? 'Create Collection' : 'Save Changes'}
              disabled={saving || !draft.name.trim()} onPress={() => void save()} />
          </View>}
        </KeyboardAvoidingView>
      </SafeAreaView>
    </Modal>
  </View>;
}

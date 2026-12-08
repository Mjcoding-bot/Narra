import type { File } from 'expo-file-system';
import { useContext, useRef, useState } from 'react';
import { Alert, Modal, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Cover } from './BookScreens';
import { displayTitle, loadBookInfo, progressPercent, saveBookInfo } from './bookInfo';
import { changeCollections, loadCollections, type Collection } from './collections';
import { isFinished, loadReadingProgress, removeReadingProgress, saveReadingProgress } from './readingProgress';
import { Card, Icon, styles as s, Theme, Txt, type IconName } from './ui';

export default function BookActions({ file, onClose, onChange }: { file: File; onClose: () => void; onChange: () => void }) {
  const c = useContext(Theme);
  const [info] = useState(() => loadBookInfo(file));
  const [progress] = useState(() => loadReadingProgress(file));
  const [collections, setCollections] = useState<Collection[] | null>(null);
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const finished = isFinished(progress, info.pages);
  const title = displayTitle(file, info);
  const percent = progressPercent(progress, info);
  const close = () => { if (!lock.current) onClose(); };

  async function change(action: () => Promise<void> | void, dismiss = true) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    try {
      await action();
      onChange();
      if (dismiss) onClose();
    } catch {
      Alert.alert('Could not update this book');
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }

  function resetProgress() {
    Alert.alert('Mark as unread?', 'Your saved reading and listening position will be reset.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Mark as unread', onPress: () => void change(() => removeReadingProgress(file)) },
    ]);
  }

  function row(label: string, icon: IconName, onPress: () => void, disabled = false, selected?: boolean) {
    return <Pressable accessibilityRole={selected === undefined ? 'button' : 'checkbox'} accessibilityState={{ disabled: busy || disabled, checked: selected }}
      disabled={busy || disabled} onPress={onPress} style={[s.row, { minHeight: 46, paddingVertical: 8, paddingHorizontal: 14,
        borderBottomColor: c.border, borderBottomWidth: 1, opacity: disabled ? 0.45 : 1 }]}>
      <View style={s.copy}><Txt size={15}>{label}</Txt></View><Icon name={icon} size={21} color={c.muted} />
    </Pressable>;
  }

  return <Modal visible transparent animationType="fade" onRequestClose={close}>
    <SafeAreaView style={[s.center, { flex: 1, paddingHorizontal: 24 }]}>
      <Pressable accessibilityRole="button" accessibilityLabel="Dismiss book options" disabled={busy} onPress={close}
        style={[StyleSheet.absoluteFill, { backgroundColor: '#0009' }]} />
      <ScrollView style={{ width: '100%', maxWidth: 350, maxHeight: '84%', flexGrow: 0 }}
        contentContainerStyle={{ gap: 10 }} bounces={false} showsVerticalScrollIndicator={false}>
        <Card><View style={s.row}><Cover book={file} info={info} width={56} />
          <View style={s.copy}><Txt kind="serifStrong" size={23} lines={2}>{title}</Txt>
            <Txt tone="muted" size={12}>{finished ? 'Completed' : !progress ? 'Unread' :
              percent !== undefined ? `${percent}% through` : `Page ${progress.page + 1}`}</Txt>
          </View>
        </View></Card>
        <View style={{ borderRadius: 12, overflow: 'hidden', backgroundColor: c.card, borderWidth: 1, borderColor: c.border }}>
          {collections ? <>
            {row('Back to Book Options', 'arrow-back', () => setCollections(null))}
            {collections.length ? collections.map(item => {
              const included = item.books.includes(file.name);
              return <View key={item.id}>{row(item.name, included ? 'check-box' : 'check-box-outline-blank', () => void change(async () => {
                setCollections(await changeCollections(current => current.map(entry => entry.id === item.id ? { ...entry,
                  books: entry.books.includes(file.name) ? entry.books.filter(name => name !== file.name) : [...entry.books, file.name],
                } : entry)));
              }, false), false, included)}</View>;
            }) : <View style={{ padding: 14 }}><Txt tone="muted" size={13}>Create a collection in Library first.</Txt></View>}
          </> : <>
            {row(info.queuedAt ? 'Remove from Queue' : 'Add to Queue', 'queue-music', () => void change(() =>
              saveBookInfo(file, { ...loadBookInfo(file), queuedAt: info.queuedAt ? undefined : Date.now(), archived: false })), !!info.archived)}
            {row('Mark as Unread', 'radio-button-unchecked', resetProgress, !progress)}
            {row('Mark as Completed', 'check-circle-outline', () => void change(() => saveReadingProgress(file, {
              page: 0, scrollY: 0, spokenOffset: 0, ...progress, finished: true, updatedAt: Date.now(),
            })), finished)}
            {row('Add to Collection', 'collections-bookmark', () => {
              try { setCollections(loadCollections()); } catch { Alert.alert('Could not load collections'); }
            })}
            {row(info.archived ? 'Restore to Library' : 'Archive', info.archived ? 'unarchive' : 'archive', () => void change(() =>
              saveBookInfo(file, { ...loadBookInfo(file), archived: !info.archived, queuedAt: undefined })))}
          </>}
        </View>
      </ScrollView>
    </SafeAreaView>
  </Modal>;
}

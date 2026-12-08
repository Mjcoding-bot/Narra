import MaterialIcons from '@expo/vector-icons/MaterialIcons';
import { Commissioner_400Regular } from '@expo-google-fonts/commissioner/400Regular';
import { Commissioner_600SemiBold } from '@expo-google-fonts/commissioner/600SemiBold';
import { CrimsonPro_400Regular } from '@expo-google-fonts/crimson-pro/400Regular';
import { CrimsonPro_600SemiBold } from '@expo-google-fonts/crimson-pro/600SemiBold';
import { SourceCodePro_400Regular } from '@expo-google-fonts/source-code-pro/400Regular';
import { useFonts } from 'expo-font';
import type { File } from 'expo-file-system';
import { useEffect, useRef, useState } from 'react';
import { Alert, Modal, Pressable, ScrollView, StatusBar, StyleSheet, Switch, View } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { bookTitle, formatSize, importBook, isTextBook, listBooks } from './library';
import { loadBookInfo, removeBookInfo, saveBookInfo } from './bookInfo';
import { BookDetails, BooksContent, LibraryListeningBar, LibraryShelf, type LibraryFilter, type LibraryLayout, type LibrarySort } from './BookScreens';
import CollectionsSection from './CollectionsSection';
import BookActions from './BookActions';
import { removeBookFromCollections } from './collections';
import Reader from './Reader';
import ActivityScreen from './ActivityScreen';
import VoicePicker from './VoicePicker';
import { loadNarrationPreferences, saveNarrationPreferences, type NarrationPreferences } from './narrationPreferences';
import { removeReadingProgress } from './readingProgress';
import PdfProof from './pdf-proof/PdfProof';
import { Button, Card, dark, Icon, light, Section, styles as s, Theme, Txt } from './ui';

const tabs = ['Home', 'Library', 'Import', 'Activity', 'Settings'] as const;
const tabIcons = { Home: 'home', Library: 'menu-book', Activity: 'bar-chart', Settings: 'settings' } as const;
type Tab = Exclude<(typeof tabs)[number], 'Import'>;

export default function App() {
  const [ready, fontError] = useFonts({
    Commissioner: Commissioner_400Regular,
    CommissionerSemiBold: Commissioner_600SemiBold, CrimsonPro: CrimsonPro_400Regular, CrimsonProSemiBold: CrimsonPro_600SemiBold,
    SourceCodePro: SourceCodePro_400Regular, ...MaterialIcons.font,
  });
  const [tab, setTab] = useState<Tab>('Home');
  const [screen, setScreen] = useState<'Tab' | 'Details' | 'Reader' | 'PdfProof'>('Tab');
  const [books, setBooks] = useState<File[]>([]);
  const [book, setBook] = useState<File | null>(null);
  const [bookMenu, setBookMenu] = useState<File | null>(null);
  const [readerOptions, setReaderOptions] = useState<{ listen?: boolean; page?: number }>({});
  const [libraryQuery, setLibraryQuery] = useState('');
  const [libraryFilter, setLibraryFilter] = useState<LibraryFilter>('All');
  const [libraryLayout, setLibraryLayout] = useState<LibraryLayout>('grid');
  const [librarySort, setLibrarySort] = useState<LibrarySort>('Recent');
  const [narrationPreferences, setNarrationPreferences] = useState(loadNarrationPreferences);
  const [voicePickerOpen, setVoicePickerOpen] = useState(false);
  const [isLight, setLight] = useState(false);
  const importing = useRef(false);
  const [importOpen, setImportOpen] = useState(false);
  const [pickingFile, setPickingFile] = useState(false);
  const [opening, setOpening] = useState(false);
  const [libraryError, setLibraryError] = useState(false);
  const c = isLight ? light : dark;

  function refreshLibrary() {
    try {
      setBooks(listBooks());
      setLibraryError(false);
    } catch {
      setLibraryError(true);
    }
  }

  useEffect(refreshLibrary, []);

  const showImport = () => setImportOpen(true);
  const closeImport = () => { if (!importing.current) setImportOpen(false); };

  async function pickFile() {
    if (importing.current) return;
    importing.current = true;
    setPickingFile(true);
    try {
      const file = await importBook();
      if (file) finishImport(file);
    } catch (error) {
      Alert.alert('Could not import PDF', error instanceof Error ? error.message : undefined);
    } finally {
      importing.current = false;
      setPickingFile(false);
    }
  }

  function readBook(file: File, options: { listen?: boolean; page?: number } = {}) {
    if (options.listen) {
      try {
        const info = loadBookInfo(file);
        if (info.queuedAt) saveBookInfo(file, { ...info, queuedAt: undefined });
      } catch { /* Playback can still start if the queue cannot be updated. */ }
    }
    setBook(file);
    setReaderOptions(options);
    setScreen('Reader');
  }

  function playNextQueued(current: File) {
    const next = books.map(file => ({ file, info: loadBookInfo(file) }))
      .filter(({ file, info }) => file.uri !== current.uri && file.exists && !info.archived && info.queuedAt)
      .sort((a, b) => (a.info.queuedAt ?? 0) - (b.info.queuedAt ?? 0))[0];
    if (next) readBook(next.file, { listen: true });
  }

  function showBookDetails(file: File) {
    try { saveBookInfo(file, { ...loadBookInfo(file), openedAt: Date.now() }); } catch { /* The book can still be opened. */ }
    setBook(file);
    setScreen('Details');
  }

  function updateNarration(patch: Partial<NarrationPreferences>) {
    const preferences = { ...narrationPreferences, ...patch };
    try {
      saveNarrationPreferences(preferences);
      setNarrationPreferences(preferences);
    } catch {
      Alert.alert('Could not save narration settings');
    }
  }

  function finishImport(file: File) {
    setImportOpen(false);
    refreshLibrary();
    setTab('Library');
    setLibraryQuery('');
    setLibraryFilter('All');
    readBook(file);
  }

  function removeBook(file: File) {
    Alert.alert('Remove book?', 'This removes the copy saved in Narra.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Remove', style: 'destructive', onPress: () => {
        try {
          if (file.exists) file.delete();
          void removeReadingProgress(file).catch(() => {});
          void removeBookFromCollections(file.name).catch(() => {});
          try { removeBookInfo(file); } catch { /* Book removal succeeded even if its cache could not be removed. */ }
          refreshLibrary();
          setBook(null);
          setScreen('Tab');
        } catch {
          Alert.alert('Could not remove the book');
        }
      } },
    ]);
  }

  async function openOriginal(file: File) {
    if (opening) return;
    setOpening(true);
    try {
      await file.preview({ title: bookTitle(file), mimeType: isTextBook(file) ? 'text/plain' : 'application/pdf' });
    } catch {
      Alert.alert('Could not open the original file');
    } finally {
      setOpening(false);
    }
  }

  const storage = books.reduce((total, file) => total + file.size, 0);
  const isSettings = screen === 'Tab' && tab === 'Settings';
  const hour = new Date().getHours();
  const greeting = hour < 12 ? 'Good Morning' : hour < 18 ? 'Good Afternoon' : 'Good Evening';
  const header = isSettings ? <View style={s.header}>
    <Txt kind="serif" size={34}>Settings</Txt>
    <Button secondary icon={isLight ? 'dark-mode' : 'light-mode'} label={isLight ? 'Dark' : 'Light Paper'} onPress={() => setLight(!isLight)} />
  </View> : <View style={[s.header, { paddingHorizontal: 20 }]}>
    <View style={[s.copy, { paddingVertical: 8 }]}>
      <View style={[s.row, { gap: 6 }]}><Icon name="auto-stories" size={17} />
        <Txt kind="strong" tone="muted" size={10} style={{ letterSpacing: 1.4 }}>NARRA</Txt>
      </View>
      <Txt kind="serifStrong" size={29} lines={1}>{tab === 'Home' ? greeting : 'Library'}</Txt>
    </View>
  </View>;
  const navigation = <View style={[s.dock, s.row, { backgroundColor: c.card, borderTopColor: c.border, paddingHorizontal: 10, paddingVertical: 8, gap: 0 }]}>
    {tabs.map(item => item === 'Import' ?
      <View key={item} style={[s.center, { flex: 1 }]}>
        <Pressable accessibilityRole="button" accessibilityLabel="Import options" onPress={showImport}
          style={({ pressed }) => [s.center, { width: 46, height: 46, borderRadius: 23, backgroundColor: c.text, opacity: pressed ? 0.75 : 1 }]}>
          <Icon name="add" size={29} color={c.ink} />
        </Pressable>
      </View> :
      <Pressable key={item} accessibilityRole="tab" accessibilityState={{ selected: tab === item }} onPress={() => setTab(item)}
        style={[s.center, { flex: 1, minHeight: 48, gap: 4 }]}>
        <Icon name={tabIcons[item]} size={22} color={tab === item ? c.text : c.muted} />
        <Txt size={11} tone={tab === item ? 'text' : 'muted'} lines={1}>{item}</Txt>
      </Pressable>)}
  </View>;

  return <SafeAreaProvider><Theme.Provider value={c}>
    <SafeAreaView style={{ flex: 1, backgroundColor: c.bg }}>
      <StatusBar barStyle={isLight ? 'dark-content' : 'light-content'} />
      {(ready || fontError) && (screen === 'PdfProof' ? <PdfProof onBack={() => setScreen('Tab')} /> : screen === 'Reader' && book ?
        <Reader key={book.uri} file={book} title={bookTitle(book)} initialPage={readerOptions.page} autoPlay={readerOptions.listen}
          preferences={narrationPreferences} onPickVoice={() => setVoicePickerOpen(true)} onBack={() => setScreen('Details')}
          onNarrationEnd={() => playNextQueued(book)} /> :
        screen === 'Details' && book ? <BookDetails key={book.uri} book={book} opening={opening}
          onBack={() => setScreen('Tab')} onRead={readBook} onPreview={() => void openOriginal(book)} onRemove={() => removeBook(book)} /> :
        screen === 'Tab' && tab === 'Activity' ? <>
          <ActivityScreen books={books} onBack={() => setTab('Home')} onListen={(file, page) => readBook(file, { listen: true, page })} />
          <LibraryListeningBar books={books} onMenu={setBookMenu} onListen={file => readBook(file, { listen: true })} />
          {navigation}
        </> : <>
        {header}
        <ScrollView key={screen === 'Tab' ? tab : screen} keyboardShouldPersistTaps="handled" contentContainerStyle={[s.content,
          screen === 'Tab' && tab === 'Library' && { paddingTop: 4, gap: 16 }, screen === 'Tab' && tab === 'Home' && { gap: 21, paddingTop: 10 }]} style={{ flex: 1 }}>
          {isSettings ? <>
            <View style={s.stack}><Section title="Narration" /><Card>
              <View style={s.stack}>
                <Txt kind="strong">Reading style</Txt>
                <View style={s.row}>
                  <Button label="Narrator" secondary={narrationPreferences.preset !== 'narrator'} onPress={() => updateNarration({ preset: 'narrator' })} />
                  <Button label="Standard" secondary={narrationPreferences.preset !== 'standard'} onPress={() => updateNarration({ preset: 'standard' })} />
                </View>
                <Txt size={13} tone="muted">{narrationPreferences.preset === 'narrator' ? 'Gentler pacing with pauses after headings and paragraphs.' : 'Normal speed with no added pauses.'}</Txt>
              </View>
              <Button secondary icon="record-voice-over" label="Choose Narration Voice" onPress={() => setVoicePickerOpen(true)} />
              <Txt size={13} tone="muted">{narrationPreferences.voice?.name ?? 'System Default'}</Txt>
              <View style={[s.row, s.between]}>
                <View style={s.copy}><Txt kind="strong">Highlight spoken words</Txt></View>
                <Switch accessibilityLabel="Highlight spoken words" value={narrationPreferences.highlightWords}
                  onValueChange={highlightWords => updateNarration({ highlightWords })} />
              </View>
            </Card></View>
            <View style={s.stack}><Section title="Local Storage" /><Card>
              <Txt kind="strong">{books.length} {books.length === 1 ? 'book' : 'books'}</Txt>
              <Txt kind="mono" size={13} tone="muted">{formatSize(storage)} used by imported content</Txt>
            </Card></View>
            <View style={s.stack}><Section title="About Narra" /><Card>
              <Txt kind="strong">Narra for iPhone</Txt>
              <Txt tone="muted" size={13}>Keep your PDF library on your device.</Txt>
            </Card></View>
            <Button secondary label="PDF.js Test" onPress={() => setScreen('PdfProof')} />
          </> : libraryError ? <Card>
            <Txt tone="error">Could not load your library.</Txt>
            <Button secondary label="Try Again" onPress={refreshLibrary} />
          </Card> : tab === 'Library' ? <LibraryShelf books={books} storage={storage} query={libraryQuery} filter={libraryFilter} sort={librarySort} layout={libraryLayout}
            onQuery={setLibraryQuery} onFilter={setLibraryFilter} onDetails={showBookDetails} onMenu={setBookMenu}
            onSort={setLibrarySort} onLayout={setLibraryLayout} showImport={showImport}>
            <CollectionsSection books={books} onOpenBook={showBookDetails} />
          </LibraryShelf> :
          <BooksContent books={books} storage={storage} showImport={showImport}
            onDetails={showBookDetails} onRead={readBook} />}
        </ScrollView>
        {screen === 'Tab' && tab === 'Library' && !libraryError && <LibraryListeningBar books={books} onMenu={setBookMenu}
          onListen={file => readBook(file, { listen: true })} />}
        {screen === 'Tab' && navigation}
      </>)}
      {importOpen && <Modal visible transparent animationType="fade" onRequestClose={closeImport}>
        <View style={{ flex: 1, justifyContent: 'flex-end' }}>
          <Pressable accessibilityRole="button" accessibilityLabel="Dismiss import options" onPress={closeImport} disabled={pickingFile}
            style={[StyleSheet.absoluteFill, { backgroundColor: '#0009' }]} />
          <SafeAreaView edges={['bottom']} style={{ backgroundColor: c.card, borderTopLeftRadius: 26, borderTopRightRadius: 26, paddingHorizontal: 16, paddingBottom: 16, gap: 12 }}>
            <View style={{ alignSelf: 'center', width: 32, height: 4, borderRadius: 3, marginTop: 9, backgroundColor: c.muted }} />
            <Txt kind="strong" size={18} style={s.centerText}>Import content</Txt>
            <Button secondary icon="upload-file" label={pickingFile ? 'Opening Files…' : 'Upload a file'} disabled={pickingFile} onPress={() => void pickFile()} />
          </SafeAreaView>
        </View>
      </Modal>}
      {voicePickerOpen && <VoicePicker preferences={narrationPreferences}
        onSelect={voice => updateNarration({ voice })} onClose={() => setVoicePickerOpen(false)} />}
      {bookMenu && <BookActions key={bookMenu.uri} file={bookMenu} onClose={() => setBookMenu(null)} onChange={refreshLibrary} />}
    </SafeAreaView>
  </Theme.Provider></SafeAreaProvider>;
}

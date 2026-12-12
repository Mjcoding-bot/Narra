import MaterialIcons from '@expo/vector-icons/MaterialIcons';
import { Commissioner_400Regular } from '@expo-google-fonts/commissioner/400Regular';
import { Commissioner_600SemiBold } from '@expo-google-fonts/commissioner/600SemiBold';
import { CrimsonPro_400Regular } from '@expo-google-fonts/crimson-pro/400Regular';
import { CrimsonPro_600SemiBold } from '@expo-google-fonts/crimson-pro/600SemiBold';
import { SourceCodePro_400Regular } from '@expo-google-fonts/source-code-pro/400Regular';
import { useFonts } from 'expo-font';
import { File, Paths } from 'expo-file-system';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Alert, Image, Modal, Platform, Pressable, ScrollView, StatusBar, StyleSheet, Switch, View } from 'react-native';
import OriginalPdf from './OriginalPdf';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { bookTitle, formatSize, importBook, isEpub, isTextBook, listBooks, storeBook } from './library';
import { loadBookInfo, removeBookInfo, saveBookInfo } from './bookInfo';
import { BookDetails, BooksContent, LibraryListeningBar, LibrarySearch, LibraryShelf, Pill, type BookOpenOptions, type LibraryFilter, type LibraryLayout, type LibrarySort } from './BookScreens';
import DesktopImport from './DesktopImport';
import CollectionsSection from './CollectionsSection';
import BookActions from './BookActions';
import { removeBookFromCollections } from './collections';
import Reader from './Reader';
import ActivityScreen from './ActivityScreen';
import VoicePicker from './VoicePicker';
import { removeAudiobook } from './importedAudiobook';
import { AnnotationEditor, HighlightsNotes } from './HighlightsNotes';
import { loadAnnotations, type Annotation } from './annotations';
import { loadNarrationPreferences, saveNarrationPreferences, sleepTimerOptions, type NarrationPreferences } from './narrationPreferences';
import { narrationTuning } from './narration';
import { loadAppearance, saveAppearance } from './appPreferences';
import { createBackup, estimateBackupSize, restoreBackup, shareBookPdf, type OperationProgress } from './backup';
import { removeReadingProgress } from './readingProgress';
import { Button, Card, dark, desktopRailWidth, Icon, IconButton, light, Section, styles as s, Theme, Txt, useDesktopLayout } from './ui';

const tabs = ['Home', 'Library', 'Import', 'Activity', 'Voices'] as const;
const tabIcons = { Home: 'home', Library: 'menu-book', Activity: 'bar-chart', Voices: 'record-voice-over' } as const;
type Tab = Exclude<(typeof tabs)[number], 'Import'>;

export default function App() {
  const [ready, fontError] = useFonts({
    Commissioner: Commissioner_400Regular,
    CommissionerSemiBold: Commissioner_600SemiBold, CrimsonPro: CrimsonPro_400Regular, CrimsonProSemiBold: CrimsonPro_600SemiBold,
    SourceCodePro: SourceCodePro_400Regular, ...MaterialIcons.font,
  });
  const [tab, setTab] = useState<Tab>('Home');
  const [screen, setScreen] = useState<'Tab' | 'Details' | 'Reader' | 'Settings'>('Tab');
  const [books, setBooks] = useState<File[]>([]);
  const [book, setBook] = useState<File | null>(null);
  const [bookMenu, setBookMenu] = useState<File | null>(null);
  const [readerOptions, setReaderOptions] = useState<BookOpenOptions & { annotation?: Annotation }>({});
  const [savedAnnotations, setSavedAnnotations] = useState<Annotation[] | null>(null);
  const [annotationEdit, setAnnotationEdit] = useState<Annotation>();
  const [libraryQuery, setLibraryQuery] = useState('');
  const [libraryFilter, setLibraryFilter] = useState<LibraryFilter>('All');
  const [libraryLayout, setLibraryLayout] = useState<LibraryLayout>('grid');
  const [librarySort, setLibrarySort] = useState<LibrarySort>('Recent');
  const [narrationPreferences, setNarrationPreferences] = useState(loadNarrationPreferences);
  const [voicePickerOpen, setVoicePickerOpen] = useState(false);
  const [isLight, setLightState] = useState(() => loadAppearance() === 'light');
  const importing = useRef(false);
  const [importOpen, setImportOpen] = useState(false);
  const [pickingFile, setPickingFile] = useState(false);
  const [importError, setImportError] = useState('');
  const [opening, setOpening] = useState(false);
  const [originalPdf, setOriginalPdf] = useState<File | null>(null);
  const [libraryError, setLibraryError] = useState(false);
  const [backupBusy, setBackupBusy] = useState(false);
  const [backupProgress, setBackupProgress] = useState<OperationProgress | null>(null);
  const c = isLight ? light : dark;
  const desktop = useDesktopLayout();

  function refreshLibrary() {
    try {
      setBooks(listBooks());
      setLibraryError(false);
    } catch {
      setLibraryError(true);
    }
  }

  useEffect(refreshLibrary, []);

  const showImport = () => { setImportError(''); setImportOpen(true); };
  const closeImport = () => { if (!importing.current) setImportOpen(false); };

  async function pickFile(dropped?: globalThis.File) {
    if (importing.current) return;
    importing.current = true;
    setPickingFile(true);
    setImportError('');
    const staging = dropped ? new File(Paths.cache, `drop-${Date.now()}.pdf`) : undefined;
    try {
      let file: File | null;
      if (dropped && staging && 'writeBlob' in staging && typeof staging.writeBlob === 'function') {
        await staging.writeBlob(dropped);
        file = await storeBook(staging, dropped.name);
      } else {
        file = await importBook();
      }
      if (file) finishImport(file);
    } catch (error) {
      if (staging?.uri.startsWith('cache/') && staging.exists) staging.delete();
      const message = error instanceof Error ? error.message : 'Could not import book.';
      if (desktop) setImportError(message);
      else Alert.alert('Could not import book', message);
    } finally {
      importing.current = false;
      setPickingFile(false);
    }
  }

  async function makeBackup() {
    if (backupBusy) return;
    setBackupBusy(true);
    setBackupProgress({ label: 'Preparing backup…', fraction: 0 });
    try {
      const archive = await createBackup(setBackupProgress);
      setBackupProgress({ label: `Backup ready · ${formatSize(archive.size)}`, fraction: 1 });
      try {
        const Sharing = await import('expo-sharing');
        if (!(await Sharing.isAvailableAsync())) throw new Error('The iOS share sheet is not available.');
        await Sharing.shareAsync(archive.uri, { mimeType: 'application/zip', dialogTitle: 'Save Narra backup to Files' });
      } finally {
        if (archive.exists) archive.delete();
      }
    } catch (error) {
      Alert.alert('Could not create backup', error instanceof Error ? error.message : 'Check available storage and try again.');
      setBackupProgress(null);
    } finally { setBackupBusy(false); }
  }

  async function pickBackup() {
    if (backupBusy) return;
    setBackupBusy(true);
    setBackupProgress({ label: 'Choose a Narra backup…', fraction: 0 });
    try {
      const picked = await File.pickFileAsync({ mimeTypes: ['application/zip', 'application/x-zip-compressed'] });
      if (picked.canceled) { setBackupProgress(null); return; }
      const result = await restoreBackup(picked.result, setBackupProgress);
      refreshLibrary();
      setNarrationPreferences(loadNarrationPreferences());
      if (result.appearance) setLightState(result.appearance === 'light');
      Alert.alert('Backup restored', `${result.booksAdded} book${result.booksAdded === 1 ? '' : 's'} added${result.preferencesRestored ? ', including narration preferences' : ''}. Existing books were kept; name conflicts were restored as separate copies.`);
    } catch (error) {
      Alert.alert('Could not restore backup', error instanceof Error ? error.message : 'The backup could not be validated.');
      setBackupProgress(null);
    } finally { setBackupBusy(false); }
  }

  function readBook(file: File, options: BookOpenOptions & { annotation?: Annotation } = {}) {
    if (options.listen && !options.syncTest) {
      try {
        const info = loadBookInfo(file);
        if (info.queuedAt) saveBookInfo(file, { ...info, queuedAt: undefined });
      } catch { /* Playback can still start if the queue cannot be updated. */ }
    }
    setBook(file);
    setReaderOptions(options);
    setScreen('Reader');
  }

  function showHighlights() {
    try {
      setSavedAnnotations(loadAnnotations());
    } catch {
      Alert.alert('Could not load highlights and notes.');
    }
  }

  function openHighlight(item: Annotation) {
    try {
      const file = books.find(book => book.name === item.book);
      if (file && (!file.md5 || file.md5 === item.fingerprint)) {
        setSavedAnnotations(null);
        readBook(file, { page: item.passages[0].page, annotation: item });
        return;
      }
    } catch { /* The saved quote can still be read without the original PDF. */ }
    Alert.alert('Original book unavailable', 'Reimport the original file to open this passage.');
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

  function updateAppearance(lightMode: boolean) {
    try {
      saveAppearance(lightMode ? 'light' : 'dark');
      setLightState(lightMode);
    } catch {
      Alert.alert('Could not save appearance preference');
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
          try { removeAudiobook(file); } catch { /* The book has already been removed. */ }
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
    if (Platform.OS === 'web' && !isTextBook(file)) { setOriginalPdf(file); return; }
    if (opening) return;
    setOpening(true);
    try {
      await file.preview({ title: bookTitle(file), mimeType: isEpub(file) ? 'application/epub+zip' : isTextBook(file) ? 'text/plain' : 'application/pdf' });
    } catch {
      Alert.alert('Could not open the original file');
    } finally {
      setOpening(false);
    }
  }

  const storage = books.reduce((total, file) => total + file.size, 0);
  const isSettings = screen === 'Settings';
  const greetingHour = new Date().getHours();
  const renderHeader = (action?: ReactNode) => desktop ? <View style={[s.header, { paddingHorizontal: 20, paddingTop: 20, paddingBottom: 12 }]}>
    <View style={s.copy}>
      <Txt kind="mono" tone="muted" size={11}>{isSettings ? 'PREFERENCES' : tab === 'Library' ? 'OFFLINE BOOKSHELF' :
        tab === 'Activity' ? 'LISTENING STATS & HISTORY' : `GOOD ${greetingHour < 12 ? 'MORNING' : greetingHour < 18 ? 'AFTERNOON' : 'EVENING'}`}</Txt>
      <Txt kind="serifStrong" size={36}>{isSettings ? 'Settings' : tab === 'Home' ? 'Home & Bookshelf' : tab}</Txt>
    </View>
    {action}
    {!isSettings && tab === 'Library' && <>
      <View style={{ width: 256 }}><LibrarySearch query={libraryQuery} onQuery={setLibraryQuery} /></View>
      <Pressable accessibilityRole="button" accessibilityLabel="Notes and highlights" onPress={showHighlights}
        style={[s.row, { minHeight: 38, paddingHorizontal: 12, borderRadius: 22, backgroundColor: c.card, borderWidth: 1, borderColor: c.border }]}>
        <Icon name="edit-note" size={17} /><Txt kind="strong" size={13}>Notes</Txt>
      </Pressable>
    </>}
  </View> : isSettings ? <View style={s.header}>
    <IconButton name="arrow-back" label="Back to Home" onPress={() => setScreen('Tab')} />
    <View style={s.copy}>
      <Txt kind="strong" tone="muted" size={10} style={{ letterSpacing: 1.4 }}>PREFERENCES</Txt>
      <Txt kind="serifStrong" size={29}>Settings</Txt>
    </View>
  </View> : <View style={[s.header, { paddingHorizontal: 20 }]}>
    <View style={[s.copy, { paddingVertical: 8 }]}>
      <View style={[s.row, { gap: 6 }]}><Icon name="auto-stories" size={17} />
        <Txt kind="strong" tone="muted" size={10} style={{ letterSpacing: 1.4 }}>NARRA</Txt>
      </View>
      <Txt kind="serifStrong" size={29} lines={1}>{tab}</Txt>
    </View>
    {action}
    {tab === 'Library' && <Pressable accessibilityRole="button" accessibilityLabel="Notes and highlights" onPress={showHighlights}
      style={({ pressed }) => [s.row, { minHeight: 40, paddingHorizontal: 11, borderRadius: 10, borderWidth: 1,
        borderColor: c.border, backgroundColor: c.card, gap: 6, opacity: pressed ? 0.7 : 1 }]}>
      <Icon name="edit-note" size={18} /><Txt kind="strong" size={13}>Notes</Txt>
    </Pressable>}
    {tab === 'Home' && <IconButton name="settings" label="Settings" onPress={() => setScreen('Settings')} />}
  </View>;
  const sideNavigation = <View style={{ width: desktopRailWidth, backgroundColor: c.card, borderRightWidth: 1, borderRightColor: c.border }}>
    <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 16, gap: 20 }}>
      <Pressable accessibilityRole="button" accessibilityLabel="Narra Home" style={s.row}
        onPress={() => { closeImport(); setScreen('Tab'); setTab('Home'); }}>
        <Image source={require('./assets/narra-icon.png')} style={{ width: 36, height: 36, borderRadius: 7 }} />
        <Txt kind="serifStrong" size={21}>Narra</Txt>
      </Pressable>
      <Pill compact label="Import Book" icon="add" onPress={showImport} />
      <View accessibilityRole="tablist" style={{ gap: 3 }}>
        {(['Home', 'Library', 'Activity', 'Voices', 'Settings'] as const).map(item => {
          const selected = !importOpen && (item === 'Settings' ? isSettings :
            (item === tab && screen === 'Tab') || (item === 'Library' && (screen === 'Details' || screen === 'Reader')));
          const label = item === 'Voices' ? 'Voice Studio' : item;
          return <Pressable key={item} accessibilityRole="tab" accessibilityLabel={label} accessibilityState={{ selected }} onPress={() => {
            if (pickingFile) return;
            closeImport();
            if (item === 'Settings') setScreen('Settings');
            else { setTab(item); setScreen('Tab'); }
          }} style={({ pressed }) => [s.row, { minHeight: 38, borderRadius: 20, paddingHorizontal: 13,
            backgroundColor: selected || pressed ? c.raised : 'transparent' }]}>
            <Icon name={item === 'Settings' ? 'settings' : tabIcons[item]} size={19} color={selected ? c.text : c.muted} />
            <Txt kind={selected ? 'strong' : 'body'} tone={selected ? 'text' : 'muted'} size={14}>{label}</Txt>
          </Pressable>;
        })}
      </View>
    </ScrollView>
    {screen === 'Reader' && !importOpen ? <View style={{ margin: 16, padding: 12, borderRadius: 12, backgroundColor: c.raised }}>
      <Txt kind="mono" size={11}>Now Listening</Txt>
    </View> : <LibraryListeningBar books={books} onMenu={setBookMenu} onListen={file => { if (!pickingFile) { closeImport(); readBook(file, { listen: true }); } }} />}
  </View>;
  const navigation = <View style={[s.dock, s.row, { backgroundColor: c.card, borderTopColor: c.border,
    paddingHorizontal: 10, paddingVertical: 8, gap: 0 }]}>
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
      {(ready || fontError) && <View style={{ flex: 1, flexDirection: desktop ? 'row' : 'column', minHeight: 0 }}>
        {desktop && (screen !== 'Reader' || importOpen) && sideNavigation}
        <View style={{ flex: 1, minWidth: 0, minHeight: 0 }}>
        {desktop && importOpen ? <DesktopImport busy={pickingFile} error={importError} onPick={() => void pickFile()}
          onDrop={pdf => void pickFile(pdf)} onClose={closeImport} /> : screen === 'Reader' && book ?
        <Reader key={book.uri} file={book} title={bookTitle(book)} initialPage={readerOptions.page} initialAnnotation={readerOptions.annotation}
          autoPlay={readerOptions.listen} syncTest={readerOptions.syncTest} initialPart={readerOptions.part}
          restartPart={readerOptions.restartPart} initialChapterTitle={readerOptions.chapterTitle}
          preferences={narrationPreferences} onPickVoice={() => setVoicePickerOpen(true)} onBack={() => setScreen('Details')}
          onNarrationEnd={() => playNextQueued(book)} desktopNavigation={desktop ? sideNavigation : undefined} /> :
        screen === 'Details' && book ? <BookDetails key={book.uri} book={book} opening={opening}
          onBack={() => { if (desktop) setTab('Library'); setScreen('Tab'); }} onRead={readBook} onPreview={() => void openOriginal(book)} onRemove={() => removeBook(book)}
          onExport={() => void shareBookPdf(book).catch(error => Alert.alert('Could not export PDF', error instanceof Error ? error.message : undefined))} /> :
        screen === 'Tab' && tab === 'Voices' ? <>
          <VoicePicker preferences={narrationPreferences} onSelect={voice => updateNarration({ voice })} onTuning={updateNarration} />
          {!desktop && navigation}
        </> : screen === 'Tab' && tab === 'Activity' ? <>
          <ActivityScreen books={books} renderHeader={renderHeader} onListen={(file, page) => readBook(file, { listen: true, page })} />
          {!desktop && <LibraryListeningBar books={books} onMenu={setBookMenu} onListen={file => readBook(file, { listen: true })} />}
          {!desktop && navigation}
        </> : <>
        {renderHeader()}
        <ScrollView key={screen === 'Tab' ? tab : screen} keyboardShouldPersistTaps="handled" contentContainerStyle={[s.content,
          screen === 'Tab' && tab === 'Library' && { paddingTop: 4, gap: 16 }, screen === 'Tab' && tab === 'Home' && { gap: 21, paddingTop: 10 }]} style={{ flex: 1 }}>
          {isSettings ? <View style={desktop ? s.desktopColumns : { gap: 24 }}>
            <View style={desktop ? [s.copy, { gap: 24 }] : { gap: 24 }}>
            <View style={s.stack}><Section title="Narration" /><Card>
              <Button secondary icon="record-voice-over" label="Voice Studio" onPress={() => {
                if (desktop) { setTab('Voices'); setScreen('Tab'); }
                else setVoicePickerOpen(true);
              }} />
              <Txt size={13} tone="muted">{narrationPreferences.voice?.name ?? 'Ava Premium or Evan, when available'}</Txt>
            </Card></View>
            <View style={s.stack}><Section title="Playback Defaults" />
              <View style={{ borderRadius: 14, borderWidth: 1, borderColor: c.border, backgroundColor: c.card }}>
                <Pressable accessibilityRole="button" accessibilityLabel="Change reading speed"
                  onPress={() => Alert.alert('Reading Speed', undefined, [
                    ...[0.8, 1, 1.2, 1.5, 2].map(rate => ({ text: rate.toFixed(1) + '×', onPress: () => updateNarration({ rate }) })),
                    { text: 'Cancel', style: 'cancel' },
                  ])}
                  style={[s.row, { minHeight: 52, paddingHorizontal: 12, borderBottomWidth: 1, borderBottomColor: c.border }]}>
                  <Icon name="speed" size={18} /><View style={s.copy}><Txt kind="strong" size={14}>Reading Speed</Txt></View>
                  <Txt kind="mono" size={11} style={{ borderRadius: 12, overflow: 'hidden', backgroundColor: c.raised, padding: 6 }}>{narrationTuning(narrationPreferences).rate.toFixed(2)}×</Txt>
                </Pressable>
                <Pressable accessibilityRole="button" accessibilityLabel="Change default sleep timer"
                  onPress={() => Alert.alert('Default Sleep Timer', undefined, [
                    ...sleepTimerOptions.map(sleepMinutes => ({ text: sleepMinutes ? sleepMinutes + ' min' : 'Off', onPress: () => updateNarration({ sleepMinutes }) })),
                    { text: 'Cancel', style: 'cancel' },
                  ])}
                  style={[s.row, { minHeight: 52, paddingHorizontal: 12, borderBottomWidth: 1, borderBottomColor: c.border }]}>
                  <Icon name="bedtime" size={18} /><View style={s.copy}><Txt kind="strong" size={14}>Default Sleep Timer</Txt></View>
                  <Txt kind="mono" size={11} style={{ borderRadius: 12, overflow: 'hidden', backgroundColor: c.raised, padding: 6 }}>
                    {narrationPreferences.sleepMinutes ? narrationPreferences.sleepMinutes + ' min' : 'Off'}
                  </Txt>
                </Pressable>
                <View style={[s.row, { minHeight: 60, paddingHorizontal: 12, paddingVertical: 8 }]}>
                  <Icon name="graphic-eq" size={18} />
                  <View style={s.copy}><Txt kind="strong" size={14}>Trim Long Pauses</Txt>
                    <Txt size={12} tone="muted">Shorten pauses between paragraphs</Txt></View>
                  <Switch accessibilityLabel="Trim long pauses" value={narrationPreferences.trimLongPauses ?? false}
                    trackColor={desktop ? { false: c.border, true: c.muted } : undefined}
                    thumbColor={desktop ? c.text : undefined}
                    onValueChange={trimLongPauses => updateNarration({ trimLongPauses })} />
                </View>
              </View>
            </View>
            <View style={s.stack}><Section title="Reading" /><Card>
              <View style={[s.row, s.between]}>
                <View style={s.copy}><Txt kind="strong">Highlight spoken words</Txt></View>
                <Switch accessibilityLabel="Highlight spoken words" value={narrationPreferences.highlightWords}
                  trackColor={desktop ? { false: c.border, true: c.muted } : undefined}
                  thumbColor={desktop ? c.text : undefined}
                  onValueChange={highlightWords => updateNarration({ highlightWords })} />
              </View>
              <View style={s.stack}>
                <Txt kind="strong">Reading style</Txt>
                <View accessibilityRole="radiogroup" style={{ flexDirection: 'row', padding: 4, borderRadius: 12, backgroundColor: c.raised }}>
                  {(['narrator', 'standard'] as const).map(preset => {
                    const selected = narrationPreferences.preset === preset;
                    const label = preset === 'narrator' ? 'Narrator' : 'Standard';
                    return <Pressable key={preset} accessibilityRole="radio" accessibilityState={{ checked: selected }}
                      onPress={() => updateNarration({ preset })}
                      style={[s.center, { flex: 1, minHeight: 38, borderRadius: 9, backgroundColor: selected ? c.card : 'transparent' }]}>
                      <Txt kind="strong" size={13}>{label}</Txt>
                    </Pressable>;
                  })}
                </View>
                <Txt tone="muted" size={12}>{narrationPreferences.preset === 'narrator'
                  ? 'Gentler pacing with pauses after headings and paragraphs.'
                  : 'Straightforward delivery with no added pauses.'}</Txt>
              </View>
            </Card></View>
            <View style={s.stack}><Section title="Appearance" /><Card>
              <View style={[s.row, { gap: 12 }]}>
                <View style={[s.center, { width: 38, height: 38, borderRadius: 19, backgroundColor: c.raised }]}>
                  <Icon name={isLight ? 'light-mode' : 'dark-mode'} size={20} />
                </View>
                <View style={s.copy}>
                  <Txt kind="strong">{isLight ? 'Light mode' : 'Dark mode'}</Txt>
                  <Txt tone="muted" size={12}>Choose the reading appearance</Txt>
                </View>
                <View style={{ flexDirection: 'row', borderWidth: 1, borderColor: c.border, borderRadius: 11, padding: 3, backgroundColor: c.raised }}>
                  {(['dark', 'light'] as const).map(mode => {
                    const selected = isLight === (mode === 'light');
                    return <Pressable key={mode} accessibilityRole="button" accessibilityState={{ selected }}
                      accessibilityLabel={`${mode === 'light' ? 'Light' : 'Dark'} mode`}
                      onPress={() => updateAppearance(mode === 'light')}
                      style={[s.center, { width: 40, height: 36, borderRadius: 8, backgroundColor: selected ? c.card : 'transparent' }]}>
                      <Icon name={mode === 'light' ? 'light-mode' : 'dark-mode'} size={18} color={selected ? c.text : c.muted} />
                    </Pressable>;
                  })}
                </View>
              </View>
            </Card></View>
            </View>
            <View style={desktop ? [s.copy, { gap: 24 }] : { gap: 24 }}>
            <View style={s.stack}><Section title="Local Storage" /><Card>
              <Txt kind="strong">{books.length} {books.length === 1 ? 'book' : 'books'}</Txt>
              <Txt kind="mono" size={13} tone="muted">{formatSize(storage)} used by imported content</Txt>
            </Card></View>
            <View style={s.stack}><Section title="Data & Backup" /><Card>
              <Txt tone="muted" size={12}>Keep a copy of your books, reading progress, bookmarks, collections, highlights, notes, and narration settings on your device or in Files.</Txt>
              <View style={s.row}>
                <View style={{ flex: 1 }}><Button secondary icon="upload-file" label="Import Book" disabled={backupBusy} onPress={showImport} /></View>
                <View style={{ flex: 1 }}><Button secondary icon="restore" label="Restore Backup" disabled={backupBusy} onPress={() => void pickBackup()} /></View>
              </View>
              <Button icon="archive" label={backupBusy ? 'Working…' : 'Export Full Backup'} disabled={backupBusy} onPress={() => void makeBackup()} />
              <Txt kind="mono" tone="muted" size={11}>Estimated backup size · {formatSize(estimateBackupSize())}</Txt>
              {backupProgress && <View style={s.stack}>
                <View accessibilityRole="progressbar" accessibilityValue={{ min: 0, max: 100, now: Math.round(backupProgress.fraction * 100) }}
                  style={{ height: 5, borderRadius: 3, overflow: 'hidden', backgroundColor: c.border }}>
                  <View style={{ width: `${Math.round(backupProgress.fraction * 100)}%`, height: 5, backgroundColor: c.text }} />
                </View>
                <Txt tone="muted" size={12}>{backupProgress.label}</Txt>
              </View>}
              <Txt tone="muted" size={11}>Restoring keeps existing books. If a filename is already in use, Narra restores the backup as a separate copy.</Txt>
            </Card></View>
            <View style={s.stack}><Section title="About Narra" /><Card>
              <Txt kind="strong">{desktop ? 'Narra Web' : 'Narra for iPhone'}</Txt>
              <Txt tone="muted" size={13}>Keep your library on your device.</Txt>
            </Card></View>
            </View>
          </View> : libraryError ? <Card>
            <Txt tone="error">Could not load your library.</Txt>
            <Button secondary label="Try Again" onPress={refreshLibrary} />
          </Card> : tab === 'Library' ? <LibraryShelf books={books} storage={storage} query={libraryQuery} filter={libraryFilter} sort={librarySort} layout={libraryLayout}
            onQuery={setLibraryQuery} onFilter={setLibraryFilter} onDetails={showBookDetails} onMenu={setBookMenu}
            onSort={setLibrarySort} onLayout={setLibraryLayout} showImport={showImport}>
            <CollectionsSection books={books} onOpenBook={showBookDetails} />
          </LibraryShelf> :
          <BooksContent books={books} storage={storage} showImport={showImport}
            onDetails={showBookDetails} onRead={readBook} onSeeMore={() => setTab('Library')} />}
        </ScrollView>
        {!desktop && screen === 'Tab' && tab === 'Library' && !libraryError && <LibraryListeningBar books={books} onMenu={setBookMenu}
          onListen={file => readBook(file, { listen: true })} />}
        {!desktop && screen === 'Tab' && navigation}
      </>}
        </View>
      </View>}
      {importOpen && !desktop && <Modal visible transparent animationType="fade" onRequestClose={closeImport}>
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
        onSelect={voice => updateNarration({ voice })} onTuning={updateNarration} onClose={() => setVoicePickerOpen(false)} />}
      <Modal visible={savedAnnotations !== null} animationType="slide" presentationStyle="pageSheet"
        onRequestClose={() => { setAnnotationEdit(undefined); setSavedAnnotations(null); }}>
        {annotationEdit ? <AnnotationEditor key={annotationEdit.id} item={annotationEdit} existing
          onClose={() => setAnnotationEdit(undefined)} onSaved={() => { setAnnotationEdit(undefined); showHighlights(); }} /> :
          <HighlightsNotes items={savedAnnotations ?? []} onClose={() => setSavedAnnotations(null)}
            onOpen={openHighlight} onEdit={setAnnotationEdit} />}
      </Modal>
      {bookMenu && <BookActions key={bookMenu.uri} file={bookMenu} onClose={() => setBookMenu(null)} onChange={refreshLibrary} />}
      {originalPdf && <OriginalPdf file={originalPdf} onClose={() => setOriginalPdf(null)} />}
    </SafeAreaView>
  </Theme.Provider></SafeAreaProvider>;
}

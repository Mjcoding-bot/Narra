import { attachAudiobook, audiobookFiles, latestAudiobookSync, saveAudiobookOrder, saveSyncWindow, sortAudiobookParts } from './importedAudiobook';
import { downloadSyncModel, hasSyncModel, preparePartRecognition, runFullSync, supportsSyncTest } from './offlineSync';
import { alignLiveCuesToParagraphs, createLivePdfIndex } from './audiobookAlignment';
import { createLiveSync } from './liveSync';
import type { File } from 'expo-file-system';
import { useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ActivityIndicator, Alert, Image, Modal, PanResponder, Platform, Pressable, ScrollView, TextInput, View, type ViewStyle } from 'react-native';
import { displayTitle, loadBookInfo, progressPercent, saveBookInfo, type BookInfo } from './bookInfo';
import { formatSize, isEpub, isTextBook } from './library';
import PdfWebView, { type PdfCommands, type PdfMessage } from './pdf-proof/PdfWebView';
import { readCachedPages } from './pdf-proof/pageCache';
import { isFinished, loadReadingProgress, type ReadingProgress } from './readingProgress';
import { Card, Icon, IconButton, Section, styles as s, Theme, Txt, useDesktopLayout, type IconName } from './ui';

type Entry = { file: File; info: BookInfo; progress: ReadingProgress | null };
export type BookOpenOptions = { listen?: boolean; page?: number; syncTest?: boolean; part?: string; restartPart?: boolean; chapterTitle?: string };
type Open = (book: File, options?: BookOpenOptions) => void;

export function Pill({ label, icon, onPress, secondary = false, grow = false, compact = false, danger = false }: {
  label: string; icon: IconName; onPress: () => void; secondary?: boolean; grow?: boolean; compact?: boolean; danger?: boolean;
}) {
  const c = useContext(Theme);
  const tone = danger ? 'error' : secondary ? 'text' : 'ink';
  return <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress} style={({ pressed }) => [s.center, {
    flexDirection: 'row', gap: compact ? 4 : 7, flex: grow ? 1 : undefined, minHeight: compact ? 44 : 48,
    paddingHorizontal: compact ? 5 : 15, paddingVertical: 6, borderRadius: 28, borderWidth: 1,
    backgroundColor: secondary ? c.card : c.text, borderColor: secondary ? c.border : c.text, opacity: pressed ? 0.7 : 1,
  }]}>
    <Icon name={icon} size={compact ? 15 : 19} color={c[tone]} />
    <Txt kind="strong" size={compact ? 11 : 14} tone={tone} style={{ flexShrink: 1, textAlign: 'center' }}>{label}</Txt>
  </Pressable>;
}

export function Cover({ book, info, width, radius }: { book: File; info: BookInfo; width: number | '100%'; radius?: number }) {
  const c = useContext(Theme);
  const small = typeof width === 'number' && width < 60;
  const frame = { width, aspectRatio: 0.75, borderRadius: radius ?? (small ? 4 : 8), borderWidth: 1, borderColor: c.border, overflow: 'hidden' as const };
  if (info.cover?.startsWith('data:image/jpeg;')) {
    return <Image accessible={false} source={{ uri: info.cover }} resizeMode="cover" style={frame} />;
  }
  return <View style={[s.center, frame, { backgroundColor: c.raised, padding: small ? 4 : 12, gap: 8 }]}>
    <Icon name="menu-book" size={small ? 17 : 23} color={c.muted} />
    {!small && <Txt kind="serif" size={width === 94 ? 16 : 24} lines={4} style={s.centerText}>{displayTitle(book, info)}</Txt>}
  </View>;
}

function ProgressBar({ value, height = 5 }: { value: number; height?: number }) {
  const c = useContext(Theme);
  return <View accessibilityRole="progressbar" accessibilityValue={{ min: 0, max: 100, now: value }} style={{ height, borderRadius: 3, backgroundColor: c.border }}>
    <View style={{ height, borderRadius: 3, width: `${value}%`, backgroundColor: c.text }} />
  </View>;
}

const pageLabel = (progress: ReadingProgress, info: BookInfo) => {
  const total = info.pages ?? progress.pageCount;
  return total ? `Page ${progress.page + 1} of ${total}` : `Page ${progress.page + 1}`;
};

export function BooksContent({ books, storage, showImport, onDetails, onRead, onSeeMore }: {
  books: File[]; storage: number; showImport: () => void; onDetails: (book: File) => void; onRead: Open; onSeeMore: () => void;
}) {
  const c = useContext(Theme);
  const desktop = useDesktopLayout();
  const entries: Entry[] = books.flatMap(file => {
    const info = loadBookInfo(file);
    return info.archived ? [] : [{ file, info, progress: loadReadingProgress(file) }];
  });
  if (!entries.length) return <View style={[s.centered, { paddingVertical: 44, paddingHorizontal: 16, gap: 18 }]}>
    <View style={[s.center, { width: 80, height: 80, borderRadius: 40, backgroundColor: c.card, borderColor: c.border, borderWidth: 1 }]}>
      <Icon name="menu-book" size={32} color={c.muted} />
    </View>
    <View style={s.centered}>
      <Txt kind="serif" size={30} style={s.centerText}>Your bookshelf is waiting</Txt>
      <Txt tone="muted" style={{ ...s.centerText, maxWidth: 280, lineHeight: 23 }}>Import a book to read or listen offline.</Txt>
    </View>
    <Pill label="Import First Book" icon="upload-file" onPress={showImport} />
  </View>;

  const openedAt = (entry: Entry) => Math.max(entry.progress?.updatedAt ?? 0, entry.info.openedAt ?? 0);
  const recent = entries.filter(entry => entry.progress || entry.info.openedAt).sort((a, b) => openedAt(b) - openedAt(a));
  const featured = recent.find(entry => entry.progress);
  const otherRecent = recent.filter(entry => entry.file.uri !== featured?.file.uri);
  const recentRows = (otherRecent.length ? otherRecent : recent).slice(0, desktop ? 3 : 2);
  const featuredPercent = featured && progressPercent(featured.progress, featured.info);
  const listening = Boolean(featured?.progress?.listenedAt || featured?.progress?.spokenOffset);
  const librarySummary = `${entries.length} ${entries.length === 1 ? 'book' : 'books'} · ${formatSize(entries.length === books.length ? storage : entries.reduce((total, entry) => total + entry.file.size, 0))}`;

  return <>
    {(featured?.progress || recentRows.length > 0) && <View style={desktop ? s.desktopColumns : { gap: 21 }}>
    {featured?.progress && <View style={[s.stack, desktop && { flex: 7, minWidth: 0 }]}>
      <Section compact title={listening ? 'Continue Listening' : 'Continue Reading'} detail={featuredPercent !== undefined ? `${featuredPercent}%` : undefined} />
      <Card>
        <Pressable accessibilityRole="button" onPress={() => onDetails(featured.file)} style={[s.row, { alignItems: 'flex-start', gap: 15 }]}>
          <Cover book={featured.file} info={featured.info} width={82} />
          <View style={[s.copy, { paddingTop: 4, gap: 6 }]}>
            <Txt kind="mono" size={10} tone="muted" style={{ letterSpacing: 0.8, textTransform: 'uppercase' }}>{pageLabel(featured.progress, featured.info)}</Txt>
            <Txt kind="serifStrong" size={22} lines={2}>{displayTitle(featured.file, featured.info)}</Txt>
            {featured.info.author && <Txt tone="muted" size={12} lines={1}>{featured.info.author}</Txt>}
          </View>
        </Pressable>
        {featuredPercent !== undefined && <ProgressBar value={featuredPercent} />}
        <View style={s.row}>
          <Pill compact grow label={listening ? 'Resume Listening' : 'Continue Reading'} icon={listening ? 'play-arrow' : 'menu-book'} onPress={() => onRead(featured.file, { listen: listening })} />
          <Pressable accessibilityRole="button" accessibilityLabel={listening ? 'Read book' : 'Listen to book'}
            onPress={() => onRead(featured.file, { listen: !listening })} style={[s.center, { width: 46, height: 46, borderRadius: 23, borderWidth: 1, borderColor: c.border }]}>
            <Icon name={listening ? 'menu-book' : 'headphones'} size={20} />
          </Pressable>
        </View>
      </Card>
    </View>}
    {recentRows.length > 0 && <View style={[s.stack, desktop && { flex: 5, minWidth: 0 }]}>
      <Section compact title="Recently Opened" detail="Offline ready" />
      <View style={{ borderWidth: 1, borderColor: c.border, borderRadius: 10, backgroundColor: c.card }}>
        {recentRows.map(({ file, info, progress }, index) => <Pressable key={file.uri} accessibilityRole="button" onPress={() => onDetails(file)}
          style={[s.row, { padding: 12, borderTopWidth: index ? 1 : 0, borderColor: c.border, gap: 12 }]}>
          <Cover book={file} info={info} width={40} />
          <View style={s.copy}><Txt kind="serifStrong" size={17} lines={2}>{displayTitle(file, info)}</Txt>
            <Txt tone="muted" size={12} lines={1}>{[info.author, progress && pageLabel(progress, info)].filter(Boolean).join(' · ')}</Txt>
          </View>
          <Icon name="chevron-right" size={20} color={c.muted} />
        </Pressable>)}
      </View>
    </View>}
    </View>}
    <View style={s.stack}>
      <View style={[s.row, s.between]}>
        <Txt kind="serif" size={21}>My Library</Txt>
        <View style={s.row}>
        {desktop && <Txt kind="mono" tone="muted" size={10}>{librarySummary}</Txt>}
        <Pressable accessibilityRole="button" onPress={onSeeMore} style={[s.row, { minHeight: 36, gap: 3 }]}>
          <Txt kind="strong" size={12}>See More</Txt><Icon name="chevron-right" size={17} color={c.muted} />
        </Pressable>
        </View>
      </View>
      {!desktop && <Txt kind="mono" tone="muted" size={10}>{librarySummary}</Txt>}
      <View style={[s.grid, desktop && { justifyContent: 'flex-start', columnGap: '2%' }]}>{entries.slice(0, desktop ? 4 : 2).map(({ file, info, progress }) => <Pressable key={file.uri}
        accessibilityRole="button" onPress={() => onDetails(file)} style={[{ width: desktop ? '23.5%' : '48%', gap: 5 },
          desktop && { padding: 10, borderRadius: 14, backgroundColor: c.card, borderWidth: 1, borderColor: c.border }]}>
        <Cover book={file} info={info} width="100%" />
        <Txt kind="serifStrong" size={18} lines={2}>{displayTitle(file, info)}</Txt>
        <Txt size={12} tone="muted" lines={1}>{info.author || (progress ? pageLabel(progress, info) : formatSize(file.size))}</Txt>
      </Pressable>)}</View>
    </View>
  </>;
}

export function LibrarySearch({ query, onQuery }: { query: string; onQuery: (query: string) => void }) {
  const c = useContext(Theme);
  return <View style={[s.row, { minHeight: 42, paddingHorizontal: 14, borderRadius: 24, borderWidth: 1, borderColor: c.border, backgroundColor: c.card }]}>
    <Icon name="search" color={c.muted} size={19} />
    <TextInput value={query} onChangeText={onQuery} accessibilityLabel="Search titles or authors"
      placeholder="Search titles or authors…" placeholderTextColor={c.muted} autoCorrect={false} returnKeyType="search"
      style={{ flex: 1, minWidth: 0, minHeight: 42, color: c.text, fontFamily: 'Commissioner', fontSize: 14 }} />
    {!!query && <IconButton name="close" label="Clear search" onPress={() => onQuery('')} />}
  </View>;
}

const libraryFilters = ['All', 'Listening', 'Bookmarked', 'Finished'] as const;
export type LibraryFilter = (typeof libraryFilters)[number] | 'Archived';
export type LibrarySort = 'Recent' | 'Title' | 'Author';
export type LibraryLayout = 'grid' | 'list';

function getLibraryEntries(books: File[]) {
  return books.map(file => {
    const info = loadBookInfo(file);
    const progress = loadReadingProgress(file);
    const title = displayTitle(file, info);
    const finished = isFinished(progress, info.pages);
    return { file, info, progress, title, finished, listening: !finished && Boolean(progress?.listenedAt || progress?.spokenOffset) };
  });
}

export function LibraryShelf({ books, storage, query, filter, sort, layout, onQuery, onFilter, onSort, onLayout, onDetails, onMenu, showImport, children }: {
  books: File[]; storage: number; query: string; filter: LibraryFilter;
  onQuery: (query: string) => void; onFilter: (filter: LibraryFilter) => void; onDetails: (book: File) => void; showImport: () => void;
  onMenu: (file: File) => void; sort: LibrarySort; layout: LibraryLayout;
  onSort: (sort: LibrarySort) => void; onLayout: (layout: LibraryLayout) => void;
  children: ReactNode;
}) {
  const c = useContext(Theme);
  const desktop = useDesktopLayout();
  const [showOptions, setShowOptions] = useState(false);
  const entries = useMemo(() => getLibraryEntries(books), [books]);
  const search = query.trim().toLocaleLowerCase();
  const available = entries.filter(entry => !entry.info.archived);
  const archived = entries.length - available.length;
  const shelfCount = filter === 'Archived' ? archived : available.length;
  const recent = (entry: (typeof entries)[number]) => Math.max(entry.progress?.updatedAt ?? 0, entry.info.openedAt ?? 0, entry.file.modificationTime ?? 0);
  const visible = entries.filter(entry =>
    (filter === 'Archived' ? entry.info.archived : !entry.info.archived && (filter === 'All' ||
      (filter === 'Listening' ? entry.listening : filter === 'Bookmarked' ? entry.info.bookmark !== undefined : entry.finished))) &&
    (!search || [entry.title, entry.info.author, entry.file.name].some(value => value?.toLocaleLowerCase().includes(search))))
    .sort((a, b) => sort === 'Recent' ? recent(b) - recent(a) : sort === 'Author' ?
      (a.info.author || '\uffff').localeCompare(b.info.author || '\uffff') || a.title.localeCompare(b.title) : a.title.localeCompare(b.title));
  const list = layout === 'list';

  return <>
    {!desktop && <LibrarySearch query={query} onQuery={onQuery} />}
    <View style={desktop ? [s.desktopColumns, { justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap' }] : undefined}>
      {desktop && <View accessibilityRole="tablist" style={[s.row, { gap: 2, padding: 4, borderRadius: 20, backgroundColor: c.raised }]}>
        {libraryFilters.map(option => <Pressable key={option} accessibilityRole="tab" accessibilityState={{ selected: filter === option }}
          onPress={() => onFilter(option)} style={[s.center, { minHeight: 30, paddingHorizontal: 12,
            backgroundColor: filter === option ? c.border : 'transparent', borderRadius: 16 }]}>
          <Txt kind={filter === option ? 'strong' : 'body'} tone={filter === option ? 'text' : 'muted'} size={12}>
            {option === 'All' ? `All (${available.length})` : option}
          </Txt>
        </Pressable>)}
      </View>}
      {children}
    </View>
    <View style={[s.row, s.between, { flexWrap: 'wrap', gap: 6 }]}>
      <View style={[s.copy, { minWidth: 90 }]}><Txt kind="mono" tone="muted" size={10} lines={1}>{`${shelfCount} ${shelfCount === 1 ? 'book' : 'books'} · ${formatSize(storage)}`}</Txt></View>
      {(archived > 0 || filter === 'Archived') && <IconButton name={filter === 'Archived' ? 'unarchive' : 'archive'} label={filter === 'Archived' ? 'Back to all books' : 'Show archived books'}
        onPress={() => onFilter(filter === 'Archived' ? 'All' : 'Archived')} />}
      <Pressable accessibilityRole="button" accessibilityLabel={`Filter and sort books. ${filter}, sorted by ${sort}`}
        onPress={() => setShowOptions(true)}
        style={[s.row, { gap: 5, minHeight: 36, paddingHorizontal: 8, borderRadius: 18, borderWidth: 1, borderColor: c.border, backgroundColor: c.card }]}>
        <Icon name="sort" size={15} /><Txt size={11}>{filter === 'All' ? sort : filter}</Txt>
      </Pressable>
      <View style={{ flexDirection: 'row', gap: 2, padding: 2, borderRadius: 20, borderWidth: 1, borderColor: c.border, backgroundColor: c.card }}>
        {(['grid', 'list'] as const).map(mode => <Pressable key={mode} accessibilityRole="button"
          accessibilityLabel={mode === 'grid' ? 'Grid view' : 'List view'} accessibilityState={{ selected: layout === mode }} onPress={() => onLayout(mode)}
          style={[s.center, { width: 35, minHeight: 36, borderRadius: 18, backgroundColor: layout === mode ? c.border : 'transparent' }]}>
          <Icon name={mode === 'grid' ? 'grid-view' : 'view-list'} size={18} color={layout === mode ? c.text : c.muted} />
        </Pressable>)}
      </View>
    </View>
    <Modal transparent visible={showOptions} animationType="fade" onRequestClose={() => setShowOptions(false)}>
      <View style={{ flex: 1, justifyContent: 'center', padding: 24 }}>
        <Pressable accessibilityRole="button" accessibilityLabel="Close library options" onPress={() => setShowOptions(false)}
          style={{ position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, backgroundColor: '#0009' }} />
        <View accessibilityViewIsModal style={{ width: '100%', maxWidth: 360, alignSelf: 'center', borderRadius: 20, padding: 16, backgroundColor: c.card }}>
          <View style={[s.row, s.between]}>
            <Txt kind="serifStrong" size={24}>Library options</Txt>
            <IconButton name="close" label="Close options" onPress={() => setShowOptions(false)} />
          </View>
          <Txt kind="strong" size={12} tone="muted">Show books</Txt>
          {libraryFilters.map(option => (
            <Pressable key={option} accessibilityRole="radio" accessibilityState={{ checked: option === filter }}
              onPress={() => { onFilter(option); setShowOptions(false); }} style={[s.row, s.between, { minHeight: 44 }]}>
              <Txt>{option === 'All' ? `All (${available.length})` : option}</Txt>
              {option === filter && <Icon name="check" size={18} />}
            </Pressable>
          ))}
          <Txt kind="strong" size={12} tone="muted" style={{ marginTop: 8 }}>Sort by</Txt>
          {(['Recent', 'Title', 'Author'] as const).map(option => (
            <Pressable key={option} accessibilityRole="radio" accessibilityState={{ checked: option === sort }}
              onPress={() => { onSort(option); setShowOptions(false); }} style={[s.row, s.between, { minHeight: 44 }]}>
              <Txt>{option}</Txt>
              {option === sort && <Icon name="check" size={18} />}
            </Pressable>
          ))}
        </View>
      </View>
    </Modal>
    {visible.length ? <View style={list ? { gap: 8 } : [s.grid, { justifyContent: 'flex-start', columnGap: '2%' }]}>
      {visible.map(({ file, info, progress, title, finished }) => {
        const percent = progressPercent(progress, info) ?? (progress ? undefined : 0);
        return <Pressable key={file.uri} accessibilityRole="button" accessibilityLabel={title} accessibilityHint="Press and hold for book options"
          accessibilityActions={[{ name: 'longpress', label: 'Book options' }]}
          onAccessibilityAction={event => { if (event.nativeEvent.actionName === 'longpress') onMenu(file); }}
          onPress={() => onDetails(file)} onLongPress={() => onMenu(file)}
          style={({ pressed }) => [list ? [s.row, { padding: 9, borderWidth: 1, borderColor: c.border, backgroundColor: c.card, borderRadius: 10 }] :
            { width: desktop ? '23.5%' : '32%', gap: 6 }, desktop && !list && { padding: 10, borderRadius: 14, borderWidth: 1,
              borderColor: c.border, backgroundColor: c.card }, { opacity: pressed ? 0.72 : 1 }]}>
          <Cover book={file} info={info} width={list ? 48 : '100%'} radius={list ? 5 : 13} />
          <View style={list ? s.copy : { gap: 5 }}>
          <Txt kind="serifStrong" size={20} lines={2}>{title}</Txt>
          {info.author && <Txt tone="muted" size={12} lines={1}>{info.author}</Txt>}
          {finished ? <View style={[s.row, { gap: 5 }]}>
            <Icon name="check-circle-outline" size={14} />
            <Txt size={12}>Completed</Txt>
          </View> : percent === undefined && progress ? <Txt kind="mono" tone="muted" size={11}>{pageLabel(progress, info)}</Txt> :
            <View style={[s.row, { gap: 8 }]}>
              <View style={{ flex: 1 }}><ProgressBar value={percent ?? 0} height={4} /></View>
              <Txt kind="mono" tone="muted" size={10}>{percent ?? 0}%</Txt>
            </View>}
          </View>
          {list && <Icon name="chevron-right" size={20} color={c.muted} />}
        </Pressable>;
      })}
    </View> : <View style={[s.centered, { paddingVertical: 28 }]}>
      <Icon name={search ? 'search' : 'menu-book'} size={29} color={c.muted} />
      <Txt kind="serif" size={25}>{!books.length ? 'Your bookshelf is waiting' : search ? 'No matching books' :
        filter === 'Archived' ? 'No archived books' : filter === 'Finished' ? 'No finished books yet' :
          filter === 'All' ? 'No books on this shelf' : filter === 'Bookmarked' ? 'No bookmarked books yet' : 'No books in progress'}</Txt>
      {!books.length && <Pill label="Import a Book" icon="upload-file" onPress={showImport} />}
    </View>}
  </>;
}

export function LibraryListeningBar({ books, onListen, onMenu }: {
  books: File[]; onListen: (file: File) => void; onMenu: (file: File) => void;
}) {
  const c = useContext(Theme);
  const [showQueue, setShowQueue] = useState(false);
  const entries = useMemo(() => getLibraryEntries(books).filter(entry => !entry.info.archived), [books]);
  const queued = entries.filter(entry => entry.info.queuedAt).sort((a, b) => (a.info.queuedAt ?? 0) - (b.info.queuedAt ?? 0));
  const recent = entries.filter(entry => entry.listening).sort((a, b) => (b.progress?.listenedAt ?? 0) - (a.progress?.listenedAt ?? 0));
  const featured = recent[0] ?? queued[0];
  if (!featured) return null;

  return <View style={{ paddingHorizontal: 16, paddingBottom: 8, paddingTop: 4 }}>
    <View style={{ backgroundColor: c.raised, borderRadius: 13, borderWidth: 1, borderColor: c.border, overflow: 'hidden' }}>
      {showQueue && queued.length > 0 && <ScrollView style={{ maxHeight: 160 }} contentContainerStyle={{ paddingHorizontal: 10 }}>
        {queued.map(({ file, title }) => <View key={file.uri} style={[s.row, { borderBottomWidth: 1, borderBottomColor: c.border }]}>
          <Pressable accessibilityRole="button" accessibilityHint="Press and hold for book options"
            accessibilityActions={[{ name: 'longpress', label: 'Book options' }]}
            onAccessibilityAction={event => { if (event.nativeEvent.actionName === 'longpress') onMenu(file); }}
            onPress={() => onListen(file)} onLongPress={() => onMenu(file)}
            style={[s.copy, { justifyContent: 'center', minHeight: 44 }]}>
            <Txt size={13} lines={1}>{title}</Txt>
          </Pressable>
          <IconButton name="play-arrow" label={`Listen to ${title}`} onPress={() => onListen(file)} />
        </View>)}
      </ScrollView>}
      <View style={[s.row, { padding: 8, gap: 8 }]}>
        <Pressable accessibilityRole="button" accessibilityLabel={`Listen to ${featured.title}`} accessibilityHint="Press and hold for book options"
          accessibilityActions={[{ name: 'longpress', label: 'Book options' }]}
          onAccessibilityAction={event => { if (event.nativeEvent.actionName === 'longpress') onMenu(featured.file); }}
          onPress={() => onListen(featured.file)} onLongPress={() => onMenu(featured.file)}
          style={[s.row, { flex: 1, minWidth: 0 }]}>
          <Cover book={featured.file} info={featured.info} width={33} />
          <View style={s.copy}>
            <Txt kind="serifStrong" size={17} lines={1}>{featured.title}</Txt>
            <Txt kind="mono" tone="muted" size={10} lines={1}>{featured.progress ? pageLabel(featured.progress, featured.info) : 'Up next'}</Txt>
          </View>
        </Pressable>
        {!!queued.length && <Pressable accessibilityRole="button" accessibilityLabel={`Listening queue, ${queued.length} books`}
          accessibilityState={{ expanded: showQueue }} onPress={() => setShowQueue(!showQueue)}
          style={[s.center, { minHeight: 44, minWidth: 44 }]}>
          <Icon name="queue-music" size={21} />
        </Pressable>}
        <Pressable accessibilityRole="button" accessibilityLabel="Play audiobook" onPress={() => onListen(featured.file)}
          style={[s.center, { width: 44, height: 44, borderRadius: 22, backgroundColor: c.text }]}>
          <Icon name="play-arrow" size={24} color={c.ink} />
        </Pressable>
      </View>
    </View>
  </View>;
}

const partRowHeight = 56;

function AudioPartRow({ label, index, detail, disabled, count, onDrag, onMove, onSelect }: {
  label: string; index: number; detail: string; disabled: boolean; count: number;
  onDrag: (dragging: boolean) => void; onMove: (by: number) => void; onSelect: () => void;
}) {
  const c = useContext(Theme);
  const [delta, setDelta] = useState<number | null>(null);
  const callbacks = useRef({ disabled, onDrag, onMove });
  callbacks.current = { disabled, onDrag, onMove };
  const responder = useMemo(() => PanResponder.create({
    onStartShouldSetPanResponder: () => !callbacks.current.disabled,
    onPanResponderGrant: () => { setDelta(0); callbacks.current.onDrag(true); },
    onPanResponderMove: (_, gesture) => setDelta(gesture.dy),
    onPanResponderRelease: (_, gesture) => {
      setDelta(null);
      callbacks.current.onDrag(false);
      callbacks.current.onMove(Math.round(gesture.dy / partRowHeight));
    },
    onPanResponderTerminate: () => { setDelta(null); callbacks.current.onDrag(false); },
  }), []);
  return <View style={[s.row, { height: partRowHeight, paddingLeft: count > 1 ? 0 : 12, gap: 0,
    borderBottomWidth: index < count - 1 ? 1 : 0, borderBottomColor: c.border,
    borderTopLeftRadius: index === 0 ? 14 : 0, borderTopRightRadius: index === 0 ? 14 : 0,
    borderBottomLeftRadius: index === count - 1 ? 14 : 0, borderBottomRightRadius: index === count - 1 ? 14 : 0,
    backgroundColor: c.card, zIndex: delta === null ? 0 : 1, transform: [{ translateY: delta ?? 0 }] }]}>
    {count > 1 && <View {...responder.panHandlers} accessible accessibilityRole="adjustable" accessibilityState={{ disabled }}
      accessibilityLabel={`Move part ${index + 1}, ${label}`}
      accessibilityActions={[{ name: 'decrement', label: 'Move earlier' }, { name: 'increment', label: 'Move later' }]}
      onAccessibilityAction={event => { if (!disabled) onMove(event.nativeEvent.actionName === 'decrement' ? -1 : 1); }}
      style={[s.center, { width: 34, height: 44 }, Platform.OS === 'web' && ({ touchAction: 'none' } as ViewStyle)]}>
      <Icon name="drag-handle" size={17} color={c.muted} />
    </View>}
    <Pressable style={[s.copy, { justifyContent: 'center', minHeight: 44 }]} accessibilityRole="button"
      accessibilityLabel={`Options for part ${index + 1}, ${label}`} onPress={onSelect}>
      <Txt kind="strong" size={13} lines={1}>{index + 1}. {label}</Txt>
      <Txt kind="mono" size={10} tone="muted" lines={1}>{detail}</Txt>
    </Pressable>
    {count > 1 && <><IconButton name="keyboard-arrow-up" label={`Move part ${index + 1} earlier`} disabled={disabled || index === 0} onPress={() => onMove(-1)} />
    <IconButton name="keyboard-arrow-down" label={`Move part ${index + 1} later`} disabled={disabled || index === count - 1} onPress={() => onMove(1)} /></>}
  </View>;
}

export function BookDetails({ book, onBack, onRead, onPreview, onRemove, onExport, opening }: {
  book: File; onBack: () => void; onRead: Open; onPreview: () => void; onRemove: () => void; onExport: () => void; opening: boolean;
}) {
  const c = useContext(Theme);
  const desktop = useDesktopLayout();
  const [attachment, setAttachment] = useState(() => audiobookFiles(book));
  const [attaching, setAttaching] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [selectedPart, setSelectedPart] = useState<string>();
  const [detailsTab, setDetailsTab] = useState<'parts' | 'chapters'>('parts');
  const selectedAudioPart = attachment.parts.find(part => part.name === selectedPart);
  const [syncStatus, setSyncStatus] = useState('');
  const [syncError, setSyncError] = useState('');
  const syncJob = useRef<AbortController | null>(null);
  const detailsOpen = useRef(false);
  const [syncExtract, setSyncExtract] = useState(false);
  const [syncExtractStatus, setSyncExtractStatus] = useState('');
  const syncPages = useRef(new Map<number, { type: 'page'; number: number; text: string; readingText?: string }>());
  const syncPageCount = useRef(0);
  const pdfDocumentReady = useRef(false);
  const pdfDocumentPages = useRef(0);
  const syncTextWaiter = useRef<{ resolve: (pages: { number: number; text: string }[]) => void; reject: (error: Error) => void } | null>(null);
  useEffect(() => {
    detailsOpen.current = true;
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) void autoSync(audiobookFiles(book));
    });
    return () => {
      cancelled = true;
      detailsOpen.current = false;
      syncJob.current?.abort();
      syncTextWaiter.current?.reject(new Error('PDF text scan stopped.'));
      syncTextWaiter.current = null;
    };
  }, []);

  async function autoSync(files: ReturnType<typeof audiobookFiles>) {
    if (!detailsOpen.current || !supportsSyncTest || isTextBook(book) || !files.tracks.length) return;
    if (files.tracks.every(track => latestAudiobookSync(book, track)?.done)) return;
    if (files.parts.some(part => part.match === undefined)) await detectPartOrder(files);
    if (detailsOpen.current) await syncWholeBook(audiobookFiles(book));
  }

  async function syncWholeBook(files = audiobookFiles(book)) {
    if (syncJob.current || !supportsSyncTest) return;
    const controller = new AbortController();
    syncJob.current = controller;
    setSyncError('');
    setSyncStatus('Starting offline audiobook sync…');
    try {
      const pending = files.tracks.flatMap(audio => {
        const last = latestAudiobookSync(book, audio);
        return last?.done ? [] : [{ path: audio.uri, start: last?.end ?? 0, pdfCursor: last?.pdfCursor }];
      });
      if (!pending.length) return;
      if (!await hasSyncModel()) {
        if (controller.signal.aborted) return;
        await downloadSyncModel(setSyncStatus, controller.signal);
      }
      if (controller.signal.aborted) return;
      const pages = await extractSyncText();
      await runFullSync(pending, pages, setSyncStatus, controller.signal, async (path, window) => {
        const audio = files.tracks.find(file => file.uri === path);
        if (!audio || controller.signal.aborted) return;
        await saveSyncWindow(book, audio, window);
      });
    } catch (error) {
      if (!controller.signal.aborted) setSyncError(error instanceof Error ? error.message : 'Sync paused. Reopen this book to retry.');
    } finally {
      syncJob.current = null;
      setSyncStatus('');
    }
  }

  function extractSyncText() {
    if (syncPages.current.size && syncPages.current.size === syncPageCount.current) {
      return Promise.resolve([...syncPages.current.values()].sort((a, b) => a.number - b.number)
        .map(({ number, readingText, text }) => ({ number, text: readingText || text })));
    }
    return new Promise<{ number: number; text: string }[]>((resolve, reject) => {
      syncTextWaiter.current = { resolve, reject };
      setSyncExtractStatus('Opening the local PDF text extractor…');
      setSyncStatus('Reading PDF text…');
      setSyncExtract(true);
      if (pdfDocumentReady.current) startTextScan(pdfDocumentPages.current);
    });
  }

  function startTextScan(pageCount: number) {
    if (pageCount < 1) {
      syncTextWaiter.current?.reject(new Error('This PDF has no pages to extract.'));
      syncTextWaiter.current = null;
      setSyncExtract(false);
      return;
    }
    syncPageCount.current = pageCount;
    syncPages.current = new Map(readCachedPages(book, pageCount).map(page => [page.number, page]));
    if (syncPages.current.size === pageCount) {
      const pages = [...syncPages.current.values()].sort((a, b) => a.number - b.number)
        .map(({ number, readingText, text }) => ({ number, text: readingText || text }));
      if (!pages.some(page => page.text.trim())) {
        syncTextWaiter.current?.reject(new Error('This PDF has no extractable text and needs OCR before audiobook sync.'));
      } else syncTextWaiter.current?.resolve(pages);
      syncTextWaiter.current = null;
      setSyncExtract(false);
      return;
    }
    bridge.current?.send({ type: 'scan-all', skipPages: [...syncPages.current.keys()] });
  }

  async function detectPartOrder(files = audiobookFiles(book), retry = false) {
    if (syncJob.current || !files.tracks.length || !supportsSyncTest || isTextBook(book)) return;
    const controller = new AbortController();
    syncJob.current = controller;
    setSyncError('');
    try {
      await preparePartRecognition(setSyncStatus, controller.signal);
      const pages = await extractSyncText();
      const index = createLivePdfIndex(pages);
      const parts = [...files.parts];
      for (const [i, part] of parts.entries()) {
        if (controller.signal.aborted) return;
        if ((part.match && (!retry || part.match.audioStart !== undefined)) || (part.match === null && !retry)) continue;
        setSyncStatus(`Checking the opening of part ${i + 1} of ${parts.length}…`);
        const session = await createLiveSync(files.tracks[i].uri);
        let match = part.match ?? null;
        try {
          for (const start of [0, 16, 32]) {
            if (controller.signal.aborted) return;
            const heard = await session.recognize(start, { duration: 16, lookBehind: 0 });
            if (heard.windowEnd <= start) break;
            const segments = alignLiveCuesToParagraphs(index, heard.cues);
            const first = segments.find(segment => segment.confidence >= 0.8 && segment.anchorCount >= 3 && segment.wordCount >= 4);
            if (first) {
              const { page, start } = first.match;
              match = { page, start, confidence: first.confidence, audioStart: first.start, audioEnd: first.end };
              break;
            }
          }
        } finally { session.close(); }
        parts[i] = { ...part, match };
        if (controller.signal.aborted) return;
        await saveAudiobookOrder(book, parts, files.manualOrder);
        setAttachment(audiobookFiles(book));
      }
      if (controller.signal.aborted) return;
      const sorted = sortAudiobookParts(parts);
      if (sorted && (!files.manualOrder || retry)) {
        await saveAudiobookOrder(book, sorted, false);
        setAttachment(audiobookFiles(book));
      } else if (!sorted) {
        setSyncError('Some starts could not be distinguished. Drag the parts into playback order.');
      }
    } catch (error) {
      if (!controller.signal.aborted) setSyncError(error instanceof Error ? error.message : 'Could not detect part order.');
    } finally {
      syncJob.current = null;
      setSyncStatus('');
    }
  }

  async function movePart(from: number, by: number) {
    if (syncJob.current || attaching) return;
    const parts = [...audiobookFiles(book).parts];
    const to = Math.max(0, Math.min(parts.length - 1, from + by));
    if (from === to || !parts[from]) return;
    parts.splice(to, 0, parts.splice(from, 1)[0]);
    setAttaching(true);
    try {
      await saveAudiobookOrder(book, parts, true);
      setAttachment(audiobookFiles(book));
      setSyncError('');
    } catch { Alert.alert('Could not save part order'); }
    finally { setAttaching(false); }
  }

  async function attach() {
    setAttaching(true);
    try {
      const added = await attachAudiobook(book);
      const files = audiobookFiles(book);
      setAttachment(files);
      if (added) void autoSync(files);
    } catch (error) {
      Alert.alert('Could not import file', error instanceof Error ? error.message : undefined);
    } finally { setAttaching(false); }
  }
  const [info, setInfo] = useState(() => loadBookInfo(book));
  const current = useRef(info);
  const bridge = useRef<PdfCommands>(null);
  const completed = useRef({ chapters: false, cover: false });
  const [inspect, setInspect] = useState(!info.indexed && !isTextBook(book));
  const saved = loadReadingProgress(book);
  const chapters = info.chapters ?? [];
  const activeChapter = saved ? chapters.findLastIndex(chapter => chapter.page <= saved.page + 1) : -1;
  const percent = progressPercent(saved, info);

  function update(patch: Partial<BookInfo>) {
    const next = { ...current.current, ...patch };
    saveBookInfo(book, next);
    current.current = next;
    setInfo(next);
  }

  useEffect(() => {
    if (!inspect) return;
    const timeout = setTimeout(() => setInspect(false), 25_000);
    return () => clearTimeout(timeout);
  }, [inspect]);

  useEffect(() => {
    if (inspect || syncExtract) return;
    pdfDocumentReady.current = false;
  }, [inspect, syncExtract]);

  useEffect(() => {
    if (!syncExtract) return;
    const timeout = setTimeout(() => {
      syncTextWaiter.current?.reject(new Error('PDF text extraction timed out.'));
      syncTextWaiter.current = null;
      setSyncExtract(false);
    }, 90_000);
    return () => clearTimeout(timeout);
  }, [syncExtract]);

  function receive(message: PdfMessage) {
    try {
      if (message.type === 'document') {
        pdfDocumentReady.current = true;
        pdfDocumentPages.current = message.pages;
        update({ title: message.title, author: message.author, pages: message.pages });
        if (syncExtract) startTextScan(message.pages);
        bridge.current?.send({ type: 'contents' });
        bridge.current?.send({ type: 'cover' });
      } else if (message.type === 'page' && syncExtract) {
        syncPages.current.set(message.number, message);
        setSyncExtractStatus(`Reading PDF text · page ${syncPages.current.size} of ${syncPageCount.current}`);
        setSyncStatus(`Reading PDF text · page ${syncPages.current.size} of ${syncPageCount.current}`);
      } else if (message.type === 'scan-progress' && syncExtract) {
        setSyncExtractStatus(`Reading PDF text · page ${message.number} of ${message.total ?? syncPageCount.current}`);
        setSyncStatus(`Reading PDF text · page ${message.number} of ${message.total ?? syncPageCount.current}`);
      } else if (message.type === 'scan-complete' && syncExtract) {
        const pages = [...syncPages.current.values()].sort((a, b) => a.number - b.number)
          .map(({ number, readingText, text }) => ({ number, text: readingText || text }));
        if (pages.length !== message.pages) throw new Error('PDF text extraction was interrupted. Retry sync to continue.');
        if (!pages.some(page => page.text.trim())) throw new Error('This PDF has no extractable text and needs OCR before audiobook sync.');
        syncTextWaiter.current?.resolve(pages);
        syncTextWaiter.current = null;
        setSyncExtract(false);
        setSyncExtractStatus('');
        setSyncStatus('Starting offline audiobook sync…');
      } else if (message.type === 'contents' || message.type === 'cover') {
        if (!inspect) return;
        completed.current[message.type === 'contents' ? 'chapters' : 'cover'] = true;
        const indexed = completed.current.chapters && completed.current.cover;
        update({ ...(message.type === 'contents' ? { chapters: message.entries } : { cover: message.uri }), indexed });
        if (indexed) setInspect(false);
      } else if (message.type === 'error') {
        if (syncExtract) {
          syncTextWaiter.current?.reject(new Error(message.message));
          syncTextWaiter.current = null;
          setSyncExtract(false);
        }
        setInspect(false);
      }
    } catch (error) {
      syncTextWaiter.current?.reject(error instanceof Error ? error : new Error('Could not read PDF text.'));
      syncTextWaiter.current = null;
      setSyncExtract(false);
      setInspect(false);
    }
  }

  function toggleBookmark() {
    try {
      update({ bookmark: current.current.bookmark === undefined ? saved?.page ?? 0 : undefined });
    } catch {
      Alert.alert('Could not save the bookmark');
    }
  }

  return <>
    {(inspect || syncExtract) && <PdfWebView file={book} ref={bridge} onMessage={receive} />}
    <View style={[s.header, desktop && { paddingHorizontal: 20, paddingTop: 12 }]}>
      {desktop ? <Pressable accessibilityRole="button" accessibilityLabel="Back to Library" onPress={onBack}
        disabled={opening} style={[s.row, { minHeight: 44, marginRight: 'auto' }]}>
        <Icon name="arrow-back" size={17} /><Txt kind="strong" size={13}>Back to Library</Txt>
      </Pressable> : <IconButton name="arrow-back" label="Back" onPress={onBack} disabled={opening} />}
      <Txt kind={desktop ? 'mono' : 'body'} size={desktop ? 11 : 13} tone="muted" lines={1}
        style={{ flexShrink: 1, textAlign: 'center' }}>Stored Locally · {formatSize(book.size)}</Txt>
      <IconButton name={info.bookmark === undefined ? 'bookmark-border' : 'bookmark'} label={info.bookmark === undefined ? 'Bookmark book' : 'Remove bookmark'} onPress={toggleBookmark} />
    </View>
    <ScrollView contentContainerStyle={[s.content, desktop && [s.desktopColumns, { alignItems: 'flex-start' }]]} style={{ flex: 1 }} scrollEnabled={!dragging}>
      <View style={desktop ? { flex: 4, minWidth: 0, gap: 18 } : { gap: 24 }}>
      <View style={[s.centered, { gap: 10 }, desktop && { alignItems: 'flex-start' }]}>
        <Cover book={book} info={info} width={desktop ? 256 : 176} radius={desktop ? 14 : undefined} />
        <Txt kind="serifStrong" size={desktop ? 27 : 36} style={[!desktop && s.centerText, { maxWidth: desktop ? 480 : 320 }]}>{displayTitle(book, info)}</Txt>
        {info.author && <Txt tone="muted" size={16} style={!desktop && s.centerText}>{info.author}</Txt>}
      </View>
      <View style={{ borderWidth: 1, borderColor: c.border, backgroundColor: c.card, padding: 14, borderRadius: 20, gap: 10 }}>
        <View style={[s.row, s.between]}>
          <View style={s.copy}><Txt kind="strong" size={13}>{activeChapter >= 0 ? `Chapter ${activeChapter + 1}` : saved ? `Page ${saved.page + 1}` : 'Ready to read'}</Txt></View>
          {percent !== undefined && <Txt kind="mono" size={11} tone="muted">{percent}% through</Txt>}
          {percent === undefined && saved && <Txt kind="mono" size={11} tone="muted">Last read</Txt>}
        </View>
        {percent !== undefined && <ProgressBar value={percent} />}
      {opening || attaching ? <ActivityIndicator color={c.text} accessibilityLabel={attaching ? 'Importing audiobook file' : 'Opening PDF'} /> : <View style={s.stack}>
        <Pill label={saved?.listenedAt || saved?.spokenOffset ? 'Resume Listening' : 'Listen Now'} icon="headphones" onPress={() => onRead(book, { listen: true })} />
        <View style={[s.row, { gap: 7 }]}>
          <Pill compact grow secondary label="Read Book" icon="menu-book" onPress={() => onRead(book)} />
          <Pill compact grow secondary label={info.bookmark === undefined ? 'Bookmark' : 'Bookmarked'} icon={info.bookmark === undefined ? 'bookmark-add' : 'bookmark'} onPress={toggleBookmark} />
          <Pill compact grow secondary danger label="Remove" icon="delete-outline" onPress={onRemove} />
        </View>
        <View style={{ borderTopWidth: 1, borderTopColor: c.border, paddingTop: 8, gap: 8 }}>
          <View style={[s.row, s.between, { gap: 8 }]}>
            <Pressable style={[s.row, { gap: 5, minHeight: 26 }]} accessibilityRole="button" onPress={onPreview} hitSlop={8}>
              <Icon name="open-in-new" size={14} color={c.muted} /><Txt tone="muted" size={12}>Open original {isEpub(book) ? 'EPUB' : isTextBook(book) ? 'text' : 'PDF'}</Txt>
            </Pressable>
            {!isTextBook(book) && <Pressable style={[s.row, { gap: 5, minHeight: 26 }]} accessibilityRole="button" onPress={onExport} hitSlop={8}>
              <Icon name="share" size={14} color={c.muted} /><Txt tone="muted" size={12}>Export PDF</Txt>
            </Pressable>}
          </View>
          {info.bookmark !== undefined && <Pressable accessibilityRole="button" onPress={() => onRead(book, { page: info.bookmark })} hitSlop={8}>
            <Txt tone="muted" size={12}>Go to bookmark · Page {info.bookmark + 1}</Txt>
          </Pressable>}
        </View>
      </View>}
      </View>
      {!desktop && !isTextBook(book) && <View accessibilityRole="tablist" style={[s.row, { padding: 4, gap: 4, borderWidth: 1, borderColor: c.border, backgroundColor: c.card, borderRadius: 22 }]}>
        {(['parts', 'chapters'] as const).map(tab => <Pressable key={tab} accessibilityRole="tab" accessibilityState={{ selected: detailsTab === tab }}
          onPress={() => setDetailsTab(tab)} style={[s.center, { flex: 1, minHeight: 34, paddingHorizontal: 4, borderRadius: 18,
            backgroundColor: detailsTab === tab ? c.border : 'transparent' }]}>
          <Txt kind={detailsTab === tab ? 'strong' : 'body'} size={12} lines={1} tone={detailsTab === tab ? 'text' : 'muted'}>
            {tab === 'parts' ? `Audiobook Parts · ${attachment.parts.length}` : `Chapters · ${chapters.length}`}
          </Txt>
        </Pressable>)}
      </View>}
      {(desktop || detailsTab === 'parts' || isTextBook(book)) && <View style={{ gap: 10 }}>
          <View style={[s.row, s.between, { gap: 8 }]}>
            <View style={[s.copy, { gap: 2 }]}>
              <Txt kind="serifStrong" size={20}>Audiobook Parts</Txt>
              {attachment.parts.length > 1 && <Txt size={11} tone="muted">
                {attachment.manualOrder ? 'Manual order' : 'Playback order'} · Drag or use arrows
              </Txt>}
            </View>
            <Pressable accessibilityRole="button" accessibilityState={{ disabled: attaching || !!syncStatus }} disabled={attaching || !!syncStatus}
              onPress={() => { if (!syncJob.current) void attach(); }}
              style={[s.row, { gap: 5, paddingHorizontal: 10, minHeight: 34, borderRadius: 17, borderWidth: 1,
                borderColor: c.border, backgroundColor: c.card, opacity: attaching || syncStatus ? 0.5 : 1 }]}>
              <Icon name="audio-file" size={15} /><Txt kind="strong" size={12}>Add Parts</Txt>
            </Pressable>
          </View>
          {attachment.audio && <>
            <View style={{ backgroundColor: c.card, borderRadius: 14, borderWidth: 1, borderColor: c.border }}>{attachment.parts.map((part, index) =>
              <AudioPartRow key={part.name} label={part.label ?? part.name} index={index} count={attachment.parts.length}
                detail={part.match ? `PDF p. ${part.match.page + 1} · ${Math.round(part.match.confidence * 100)}% match` :
                  part.match === null ? 'Start uncertain' : 'Start unchecked'}
                disabled={!!syncStatus} onDrag={setDragging} onMove={by => void movePart(index, by)}
                onSelect={() => setSelectedPart(current => current === part.name ? undefined : part.name)} />)}</View>
            {selectedAudioPart && <View style={[s.row, { gap: 8 }]}>
              {selectedAudioPart.match && selectedAudioPart.match.confidence >= 0.8 && <Pill compact grow secondary
                label={`Open PDF Page ${selectedAudioPart.match.page + 1}`} icon="menu-book"
                onPress={() => onRead(book, { page: selectedAudioPart.match!.page })} />}
              <Pill compact grow secondary label="Play Part" icon="play-arrow"
                onPress={() => onRead(book, { listen: true, part: selectedAudioPart.name })} />
              <IconButton name="replay" label="Restart part from beginning"
                onPress={() => onRead(book, { listen: true, part: selectedAudioPart.name, restartPart: true })} />
            </View>}
            {supportsSyncTest && !isTextBook(book) && !syncStatus &&
              <Pill secondary label="Detect Part Order" icon="sort" onPress={() => void detectPartOrder(undefined, true)} />}
            {!!(syncStatus || syncError) && <View style={[s.row, { gap: 7, paddingHorizontal: 12, paddingVertical: 8,
              borderWidth: 1, borderColor: c.border, borderRadius: 16, backgroundColor: c.card }]}>
              {syncStatus ? <ActivityIndicator size="small" color={c.muted} /> : <Icon name="error-outline" size={15} color={c.error} />}
              <View style={s.copy}><Txt kind="mono" size={11} lines={syncStatus ? 1 : undefined}
                tone={syncStatus ? 'muted' : 'error'} accessibilityLiveRegion="polite">{syncStatus || syncError}</Txt></View>
            </View>}
          </>}
        </View>}
      </View>
      {(desktop || detailsTab === 'chapters') && !isTextBook(book) && <View style={[s.stack, desktop && { flex: 6, minWidth: 0 }]}>
        <Section title="Chapters" detail={chapters.length ? `${chapters.length} detected` : undefined} />
        {chapters.length ? <View style={{ borderWidth: 1, borderColor: c.border, borderRadius: 10, overflow: 'hidden', backgroundColor: c.card }}>
          {chapters.map((chapter, index) => <Pressable key={`${chapter.page}:${index}`} accessibilityRole="button"
            accessibilityState={{ selected: index === activeChapter }} onPress={() => onRead(book, { page: chapter.page - 1, chapterTitle: chapter.title })}
            style={[s.row, { padding: 13, gap: 12, borderTopWidth: index ? 1 : 0, borderColor: c.border, backgroundColor: index === activeChapter ? c.raised : c.card }]}>
            <View style={s.copy}>
              <Txt kind={index === activeChapter ? 'strong' : 'body'}>{index + 1}. {chapter.title}</Txt>
              <Txt kind="mono" tone="muted" size={10}>Page {chapter.page}{index === activeChapter ? ' · Current chapter' : ''}</Txt>
            </View>
            <Icon name={index === activeChapter ? 'graphic-eq' : 'chevron-right'} size={20} color={c.muted} />
          </Pressable>)}
        </View> : <Card><Txt size={13} tone="muted">{inspect ? 'Looking for chapters…' : info.chapters ? 'This PDF has no embedded chapter list.' : 'Chapters are unavailable for this PDF.'}</Txt></Card>}
      </View>}
    </ScrollView>
  </>;
}

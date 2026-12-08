import * as Speech from 'expo-speech';
import type { File } from 'expo-file-system';
import { useContext, useEffect, useRef, useState, type ComponentRef } from 'react';
import { ActivityIndicator, AppState, BackHandler, FlatList, Modal, Pressable, ScrollView, StatusBar, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import PdfWebView, { type PdfCommands, type PdfMessage } from './pdf-proof/PdfWebView';
import { narrationSegment, narrationTuning, stopSpeech, waitForSpeechStop } from './narration';
import type { NarrationPreferences } from './narrationPreferences';
import { loadBookInfo, saveBookInfo, type BookInfo } from './bookInfo';
import { isFinished, loadReadingProgress, saveReadingProgress, type ReadingProgress } from './readingProgress';
import { Button, Icon, IconButton, styles as s, Theme, Txt } from './ui';
import AudiobookPlayer from './AudiobookPlayer';
import SpokenText from './SpokenText';
import { createListeningTracker } from './listeningActivity';
import { isTextBook, readTextPages } from './library';

type Page = { index: number; text: string; heading?: string; pageCount: number };
type PageRequest = { promise: Promise<Page>; resolve: (page: Page) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> };
type Playback = 'idle' | 'playing' | 'paused';
export default function Reader({ file, title, initialPage, autoPlay, preferences, onPickVoice, onBack, onNarrationEnd }: {
  file: File; title: string; initialPage?: number; autoPlay?: boolean; preferences: NarrationPreferences; onPickVoice: () => void; onBack: () => void;
  onNarrationEnd?: () => void;
}) {
  const c = useContext(Theme);
  const [page, setPage] = useState<Page | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [playback, setPlayback] = useState<Playback>('idle');
  const [rateOverride, setRateOverride] = useState<number>();
  const tuning = narrationTuning(preferences.preset);
  const rate = rateOverride ?? tuning.rate;
  const speeds = Array.from(new Set([0.8, tuning.rate, 1, 1.2, 1.5, 2]));
  const generation = useRef(0);
  const offset = useRef(0);
  const active = useRef(false);
  const cancelChunk = useRef<(() => void) | null>(null);
  const extractor = useRef<PdfCommands>(null);
  const textPages = useRef<string[]>([]);
  const plainText = isTextBook(file);
  const requests = useRef(new Map<number, PageRequest>());
  const pageCount = useRef(0);
  const failure = useRef('');
  const startup = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  const paragraphY = useRef(new Map<string, number>());
  const [bookName, setBookName] = useState('');
  const [contents, setContents] = useState<{ title: string; page: number }[] | null>(null);
  const contentsRef = useRef<typeof contents>(null);
  const tracker = useRef<ReturnType<typeof createListeningTracker> | null>(null);
  const [showContents, setShowContents] = useState(false);
  const [showAudio, setShowAudio] = useState(false);
  const [player, setPlayer] = useState(Boolean(autoPlay));
  const [fullScreen, setFullScreen] = useState(false);

  useEffect(() => {
    if (!fullScreen) return;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      setFullScreen(false);
      return true;
    });
    return () => subscription.remove();
  }, [fullScreen]);
  const [sleepMinutes, setSleepMinutes] = useState(0);
  const [sleepDeadline, setSleepDeadline] = useState(0);
  const [pageInput, setPageInput] = useState('');
  const [spokenOffset, setSpokenOffset] = useState(0);
  const [wordLength, setWordLength] = useState(0);
  const [savedPosition] = useState(() => loadReadingProgress(file));
  const positionRef = useRef<ReadingProgress | null>(null);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const dirty = useRef(false);
  const mounted = useRef(true);
  const restoreScroll = useRef<ReadingProgress | null>(null);
  const draggedPage = useRef<number | null>(null);
  const shouldAutoPlay = useRef(autoPlay);
  const [cachedInfo] = useState(() => loadBookInfo(file));
  const [playerInfo, setPlayerInfo] = useState(cachedInfo);
  const coverReady = useRef(false);

  function cacheBookInfo(patch: Partial<BookInfo>) {
    if (cachedInfo.indexed) return;
    try {
      saveBookInfo(file, { ...loadBookInfo(file), ...patch });
    } catch {
      // Book details can reload the metadata if the local cache is unavailable.
    }
  }

  function flushProgress() {
    clearTimeout(saveTimer.current);
    saveTimer.current = undefined;
    if (!dirty.current || !positionRef.current) return;
    dirty.current = false;
    void saveReadingProgress(file, positionRef.current).catch(() => {
      if (!mounted.current) return;
      dirty.current = true;
      setNotice('Could not save your reading position.');
    });
  }

  function recordProgress(position: ReadingProgress) {
    positionRef.current = { ...position, updatedAt: Date.now() };
    dirty.current = true;
    saveTimer.current ??= setTimeout(flushProgress, 900);
  }

  function updateProgress(changes: Partial<Pick<ReadingProgress, 'scrollY' | 'spokenOffset' | 'listenedAt' | 'finished'>>) {
    if (positionRef.current) recordProgress({ ...positionRef.current, ...changes });
  }

  function selectPage(next: Page, previous?: ReadingProgress) {
    const spokenOffset = Math.min(previous?.spokenOffset ?? 0, next.text.length);
    offset.current = spokenOffset;
    setSpokenOffset(spokenOffset);
    setWordLength(0);
    paragraphY.current.clear();
    draggedPage.current = null;
    const position = { page: next.index, scrollY: previous?.scrollY ?? 0, spokenOffset, pageCount: next.pageCount, pageTextLength: next.text.length,
      listenedAt: positionRef.current?.listenedAt ?? savedPosition?.listenedAt, finished: isFinished(positionRef.current ?? savedPosition, next.pageCount) };
    restoreScroll.current = position.scrollY > 0 ? position : null;
    recordProgress(position);
    setPage(next);
  }

  function interrupt() {
    generation.current += 1;
    tracker.current?.close();
    tracker.current = null;
    if (active.current) {
      active.current = false;
      cancelChunk.current?.();
      cancelChunk.current = null;
      void stopSpeech();
    }
  }

  function readPage(index: number): Promise<Page> {
    if (failure.current) return Promise.reject(new Error(failure.current));
    if (plainText) {
      const text = textPages.current[index];
      return text === undefined ? Promise.reject(new Error('That page is unavailable.')) :
        Promise.resolve({ index, text, pageCount: textPages.current.length });
    }
    const existing = requests.current.get(index);
    if (existing) return existing.promise;
    let complete!: PageRequest['resolve'];
    let fail!: PageRequest['reject'];
    const promise = new Promise<Page>((resolve, reject) => { complete = resolve; fail = reject; });
    const timer = setTimeout(() => {
      requests.current.delete(index);
      fail(new Error('This page took too long to load. Try opening it again.'));
    }, 45_000);
    requests.current.set(index, { promise, resolve: complete, reject: fail, timer });
    extractor.current?.send({ type: 'page', number: index + 1 });
    return promise;
  }

  function receive(message: PdfMessage) {
    if (failure.current) return;
    if (message.type === 'document') {
      clearTimeout(startup.current);
      pageCount.current = message.pages;
      setBookName(message.title ?? '');
      cacheBookInfo({ title: message.title, author: message.author, pages: message.pages });
      const saved = savedPosition && savedPosition.page < message.pages ? savedPosition : undefined;
      const requested = initialPage !== undefined && initialPage < message.pages ? initialPage : saved?.page ?? 0;
      void goTo(requested, saved?.page === requested ? saved : undefined);
      extractor.current?.send({ type: 'contents' });
    } else if (message.type === 'page') {
      const index = message.number - 1;
      const request = requests.current.get(index);
      if (!request) return;
      requests.current.delete(index);
      clearTimeout(request.timer);
      const body = message.readingText ?? message.text;
      const text = message.heading ? [message.heading, body].filter(Boolean).join('\n\n') : body;
      request.resolve({ index, text, heading: message.heading, pageCount: pageCount.current });
    } else if (message.type === 'contents') {
      contentsRef.current = message.entries;
      setContents(message.entries);
      cacheBookInfo({ chapters: message.entries, indexed: coverReady.current });
    } else if (message.type === 'cover') {
      coverReady.current = true;
      setPlayerInfo(info => ({ ...info, cover: message.uri }));
      cacheBookInfo({ cover: message.uri, indexed: Boolean(loadBookInfo(file).chapters) });
    } else if (message.type === 'error') {
      clearTimeout(startup.current);
      failure.current = message.message;
      for (const request of requests.current.values()) {
        clearTimeout(request.timer);
        request.reject(new Error(message.message));
      }
      requests.current.clear();
      interrupt();
      setPlayback('idle');
      setError(message.message);
      setLoading(false);
    }
  }

  async function goTo(index: number, previous?: ReadingProgress) {
    interrupt();
    const run = generation.current;
    setPlayback('idle');
    setNotice('');
    setError('');
    setLoading(true);
    try {
      const next = await readPage(index);
      if (run === generation.current) {
        selectPage(next, previous);
        if (!page && !cachedInfo.indexed) extractor.current?.send({ type: 'cover' });
      }
    } catch (err) {
      if (run === generation.current) setError(err instanceof Error ? err.message : 'Could not read the PDF.');
    } finally {
      if (run === generation.current) setLoading(false);
    }
  }

  useEffect(() => {
    mounted.current = true;
    function armStartup() {
      clearTimeout(startup.current);
      startup.current = setTimeout(() => receive({ type: 'error', message: 'The PDF took too long to open. Reopen it to try again.' }), 45_000);
    }
    if (plainText) {
      try {
        textPages.current = readTextPages(file);
        setContents([]);
        receive({ type: 'document', pages: textPages.current.length, title, worker: false });
      } catch (err) {
        receive({ type: 'error', message: err instanceof Error ? err.message : 'Could not open this text.' });
      }
    } else if (!pageCount.current && !failure.current) armStartup();
    const subscription = AppState.addEventListener('change', state => {
      if (state !== 'active') {
        if (active.current) {
          interrupt();
          setPlayback('paused');
        }
        flushProgress();
      }
    });
    return () => {
      subscription.remove();
      interrupt();
      mounted.current = false;
      flushProgress();
      clearTimeout(startup.current);
      for (const request of requests.current.values()) {
        clearTimeout(request.timer);
        request.reject(new Error('The reader was closed.'));
      }
      requests.current.clear();
    };
  }, []);

  async function start() {
    if (!page || error || loading || active.current || AppState.currentState === 'background') return;
    active.current = true;
    const run = ++generation.current;
    setPlayback('playing');
    setNotice('');
    updateProgress({ listenedAt: Date.now() });
    if (page.index + 1 === page.pageCount && offset.current >= page.text.length) offset.current = 0;
    try {
      await waitForSpeechStop();
      const requestedVoice = preferences.voice?.identifier;
      const available = requestedVoice ? await Speech.getAvailableVoicesAsync().catch(() => []) : [];
      if (run !== generation.current) return;
      const voice = available.find(option => option.identifier === requestedVoice)?.identifier;
      tracker.current = createListeningTracker(file.name, bookName || title, rate);
      let current = page;
      let spoke = offset.current > 0;
      while (generation.current === run) {
        while (offset.current < current.text.length && generation.current === run) {
          const begin = offset.current;
          const { end, pause: pauseMs } = narrationSegment(current.text, begin, preferences.preset, current.heading);
          const chunk = current.text.slice(begin, end);
          if (chunk.trim()) {
            const completed = await new Promise<boolean>((resolve, reject) => {
              cancelChunk.current = () => resolve(false);
              Speech.speak(chunk, {
                rate,
                pitch: tuning.pitch,
                voice,
                useApplicationAudioSession: false,
                onStart: () => {
                  if (run !== generation.current) return;
                  const chapter = contentsRef.current?.findLast(entry => entry.page <= current.index + 1);
                  tracker.current?.begin(current.index, chapter?.page);
                },
                onBoundary: ({ charIndex, charLength }: { charIndex: number; charLength: number }) => {
                  if (run === generation.current && charIndex >= 0 && begin + charIndex < end) {
                    offset.current = begin + charIndex;
                    setSpokenOffset(offset.current);
                    if (preferences.highlightWords) setWordLength(Math.min(charLength || 0, end - offset.current));
                    updateProgress({ spokenOffset: offset.current });
                  }
                },
                onDone: () => {
                  if (run === generation.current) {
                    tracker.current?.end();
                    offset.current = end;
                    updateProgress({ spokenOffset: end });
                  }
                  resolve(true);
                },
                onStopped: () => {
                  if (run === generation.current) tracker.current?.end();
                  resolve(false);
                },
                onError: reject,
              });
            });
            if (run !== generation.current) return;
            cancelChunk.current = null;
            if (!completed) {
              setPlayback('paused');
              return;
            }
            spoke = true;
          }
          offset.current = end;
          if (pauseMs && end < current.text.length) {
            await new Promise<void>(resolve => {
              const timer = setTimeout(resolve, pauseMs);
              cancelChunk.current = () => { clearTimeout(timer); resolve(); };
            });
            if (run !== generation.current) return;
            cancelChunk.current = null;
          }
        }
        if (run !== generation.current) return;
        if (current.index + 1 >= current.pageCount) {
          if (spoke) updateProgress({ finished: true });
          setNotice(spoke ? 'End of book.' : 'No selectable text from this page to the end. Scanned pages need OCR.');
          setPlayback('idle');
          setSpokenOffset(offset.current);
          setWordLength(0);
          flushProgress();
          if (spoke) onNarrationEnd?.();
          return;
        }
        const next = await readPage(current.index + 1);
        if (run !== generation.current) return;
        current = next;
        selectPage(next);
      }
    } catch (err) {
      if (run === generation.current) {
        setNotice(err instanceof Error ? err.message : 'Narration could not continue.');
        setPlayback('paused');
      }
    } finally {
      if (run === generation.current) {
        tracker.current?.close();
        tracker.current = null;
        active.current = false;
        cancelChunk.current = null;
      }
    }
  }

  function pause() {
    interrupt();
    setPlayback('paused');
    flushProgress();
  }

  useEffect(() => {
    if (shouldAutoPlay.current && !loading && page && !error) {
      shouldAutoPlay.current = false;
      void start();
    }
  }, [loading, page, error]);

  let position = 0;
  const paragraphs = page?.text.split('\n\n').filter(Boolean).map(text => {
    const paragraph = { text, start: position };
    position += text.length + 2;
    return paragraph;
  }) ?? [];
  const activeParagraph = paragraphs.findLastIndex(paragraph => paragraph.start <= spokenOffset);
  const chapterIndex = contents?.findLastIndex(entry => entry.page <= (page?.index ?? -1) + 1) ?? -1;
  const chapter = chapterIndex >= 0 ? contents?.[chapterIndex] : undefined;
  const previousChapter = chapterIndex > 0 ? contents?.[chapterIndex - 1] : undefined;
  const nextChapter = contents?.[chapterIndex + 1];
  const currentNumber = (page?.index ?? 0) + 1;
  const progress = page ? (page.index + (page.text.length ? spokenOffset / page.text.length : 0)) / page.pageCount * 100 : 0;

  useEffect(() => {
    if (playback !== 'playing' || !page) return;
    const y = paragraphY.current.get(`${page.index}:${activeParagraph}`);
    if (y !== undefined) {
      const scrollY = Math.max(0, y - 24);
      draggedPage.current = null;
      scroll.current?.scrollTo({ y: scrollY, animated: true });
      updateProgress({ scrollY });
    }
  }, [page?.index, activeParagraph, playback]);

  function skipParagraph(direction: number) {
    const target = paragraphs[activeParagraph + direction];
    if (!target) return;
    interrupt();
    offset.current = target.start;
    setSpokenOffset(target.start);
    setWordLength(0);
    updateProgress({ spokenOffset: target.start });
    setPlayback('paused');
    const y = paragraphY.current.get(`${page?.index}:${activeParagraph + direction}`);
    if (y !== undefined) {
      const scrollY = Math.max(0, y - 24);
      draggedPage.current = null;
      scroll.current?.scrollTo({ y: scrollY, animated: true });
      updateProgress({ scrollY });
    }
    if (playback === 'playing') void start();
  }

  function jumpTo(number: number) {
    setShowContents(false);
    if (number !== currentNumber || error) void goTo(number - 1);
  }

  function finishBook() {
    updateProgress({ finished: true });
    setNotice('Book marked finished.');
    flushProgress();
  }

  useEffect(() => {
    if (!sleepDeadline) return;
    const timer = setTimeout(() => {
      if (active.current) pause();
      setSleepMinutes(0);
      setSleepDeadline(0);
      setNotice('Sleep timer ended.');
    }, Math.max(0, sleepDeadline - Date.now()));
    return () => clearTimeout(timer);
  }, [sleepDeadline]);

  function seek(fraction: number) {
    if (!page?.text.length || !Number.isFinite(fraction)) return;
    const resume = active.current;
    interrupt();
    let target = Math.min(page.text.length - 1, Math.max(0, Math.round(fraction * page.text.length)));
    while (target > 0 && !/\s/.test(page.text[target - 1])) target -= 1;
    offset.current = target;
    setSpokenOffset(target);
    setWordLength(0);
    updateProgress({ spokenOffset: target });
    setPlayback('paused');
    if (resume) void start();
  }

  function playerJump(number: number) {
    if (number === currentNumber) return;
    shouldAutoPlay.current = active.current;
    jumpTo(number);
  }

  function changeSpeed() {
    if (active.current) pause();
    setRateOverride(speeds[(speeds.indexOf(rate) + 1) % speeds.length]);
  }

  function togglePlayerBookmark() {
    try {
      const info = { ...loadBookInfo(file), bookmark: playerInfo.bookmark === undefined ? page?.index ?? 0 : undefined };
      saveBookInfo(file, info);
      setPlayerInfo(info);
    } catch {
      setNotice('Could not save the bookmark.');
    }
  }

  const leaveReader = () => { interrupt(); flushProgress(); onBack(); };
  return <>
    {!plainText && !failure.current && <PdfWebView file={file} ref={extractor} onMessage={receive} />}
    {player ? <AudiobookPlayer file={file} info={playerInfo} title={bookName || title.replace(/_+/g, ' ')}
      subtitle={chapter ? `Chapter ${chapterIndex + 1} · ${chapter.title}` : page ? `Page ${currentNumber} of ${page.pageCount}` : ''}
      paragraph={paragraphs[activeParagraph]?.text} transcript={page?.text ?? ''}
      wordStart={spokenOffset} wordLength={wordLength} paragraphStart={paragraphs[activeParagraph]?.start ?? 0}
      fraction={page?.text.length ? Math.min(1, spokenOffset / page.text.length) : 0}
      duration={(page?.text.length ?? 0) / (14 * rate)} rate={rate} voice={preferences.voice?.name ?? 'System Voice'}
      sleep={sleepMinutes ? `${sleepMinutes} min` : 'Sleep off'} loading={loading} error={error} notice={notice} playing={playback === 'playing'}
      previous={currentNumber > 1} next={Boolean(page && currentNumber < page.pageCount)}
      onBack={leaveReader} onBookmark={togglePlayerBookmark}
      onPlay={playback === 'playing' ? pause : () => void start()}
      onRead={() => { restoreScroll.current = positionRef.current; setPlayer(false); }}
      onPrevious={() => playerJump((chapter && chapter.page < currentNumber ? chapter.page : previousChapter?.page) ?? currentNumber - 1)}
      onNext={() => playerJump(nextChapter?.page ?? currentNumber + 1)} onSeek={seek} onSpeed={changeSpeed}
      onVoice={() => { if (active.current) pause(); onPickVoice(); }}
      onSleep={() => {
        const options = [0, 15, 30, 60];
        const next = options[(options.indexOf(sleepMinutes) + 1) % options.length];
        setSleepMinutes(next);
        setSleepDeadline(next ? Date.now() + next * 60_000 : 0);
      }} /> : <>
    {fullScreen && <StatusBar hidden />}
    {!fullScreen && <View style={[s.header, { borderBottomWidth: 1, borderBottomColor: c.border }]}>
      <IconButton name="arrow-back" label="Back" onPress={leaveReader} />
      <View style={[s.copy, { alignItems: 'center' }]}>
        <Txt kind="serif" size={21} lines={1}>{bookName || title.replace(/_+/g, ' ')}</Txt>
        {page && <Txt kind="mono" size={11} tone="muted">Page {currentNumber} of {page.pageCount} · {Math.round(progress)}%</Txt>}
      </View>
      <IconButton name="toc" label="Contents and page navigation" disabled={!page} onPress={() => { setPageInput(String(currentNumber)); setShowContents(true); }} />
    </View>}
    <ScrollView ref={scroll} key={page?.index} contentContainerStyle={[s.content, { padding: 24, paddingTop: 24, gap: 18, width: '100%', maxWidth: 620, alignSelf: 'center' },
      fullScreen && { paddingBottom: 78 }]} style={{ flex: 1 }}
      onContentSizeChange={() => {
        const saved = restoreScroll.current;
        if (!loading && saved && page?.index === saved.page) {
          restoreScroll.current = null;
          scroll.current?.scrollTo({ y: saved.scrollY, animated: false });
        }
      }}
      onScrollBeginDrag={() => {
        if (!loading && page) {
          restoreScroll.current = null;
          draggedPage.current = page.index;
        }
      }}
      scrollEventThrottle={32}
      onScroll={event => {
        if (!loading && page && draggedPage.current === page.index && positionRef.current?.page === page.index) {
          updateProgress({ scrollY: Math.max(0, event.nativeEvent.contentOffset.y) });
        }
      }}>
      {loading ? <ActivityIndicator accessibilityLabel="Extracting page text" color={c.text} /> : error ?
        <Txt tone="error">{error}</Txt> :
        page && <>
          <View style={{ gap: 6 }}>
            <Txt kind="mono" size={11} tone="muted" style={{ letterSpacing: 1.4, textTransform: 'uppercase' }}>{chapter ? `Chapter ${chapterIndex + 1}` : `Page ${currentNumber}`}</Txt>
            {(page.heading || (chapter?.page === currentNumber && chapter.title)) &&
              <Txt kind="serif" size={35} selectable>{page.heading ? <SpokenText text={page.heading}
                start={spokenOffset} length={wordLength} /> : chapter?.title}</Txt>}
          </View>
          {paragraphs.map((paragraph, index) => {
            const highlighted = playback !== 'idle' && activeParagraph === index;
            if (index === 0 && page.heading) return null;
            return <View key={paragraph.start} onLayout={event => paragraphY.current.set(`${page.index}:${index}`, event.nativeEvent.layout.y)}
              style={highlighted ? { borderRadius: 8, padding: 12, backgroundColor: c.raised, gap: 4 } : undefined}>
              {highlighted && <View style={s.row}><Icon name="graphic-eq" size={16} /><Txt kind="mono" size={10} tone="muted">{playback === 'playing' ? 'NARRATING' : 'PAUSED'}</Txt></View>}
              <Txt kind="serif" size={23} style={{ lineHeight: 33 }} selectable>
                {highlighted ? <SpokenText text={paragraph.text} start={spokenOffset - paragraph.start} length={wordLength} /> : paragraph.text}
              </Txt>
            </View>;
          })}
          {!page.text && <Txt tone="muted">This page has no selectable text. Scanned pages need OCR.</Txt>}
          <View style={[s.row, s.between, { borderTopWidth: 1, borderTopColor: c.border, paddingTop: 14 }]}>
            <Button secondary icon="chevron-left" label={previousChapter ? 'Prev. ch.' : 'Prev. page'} disabled={currentNumber === 1} onPress={() => jumpTo(previousChapter?.page ?? currentNumber - 1)} />
            <Txt kind="mono" size={10} tone="muted">{chapter ? `${chapterIndex + 1} of ${contents?.length}` : `${currentNumber} / ${page.pageCount}`}</Txt>
            {currentNumber === page.pageCount ?
              <Button secondary icon="check" label={isFinished(positionRef.current) ? 'Finished' : 'Finish book'}
                disabled={isFinished(positionRef.current) || playback === 'playing'} onPress={finishBook} /> :
              <Button secondary icon="chevron-right" label={nextChapter ? 'Next ch.' : 'Next page'} onPress={() => jumpTo(nextChapter?.page ?? currentNumber + 1)} />}
          </View>
        </>}
    </ScrollView>
    {!fullScreen && page && !error && <View style={[s.dock, { backgroundColor: c.card, borderTopColor: c.border }]}>
      <View accessibilityRole="progressbar" accessibilityValue={{ min: 0, max: 100, now: Math.round(progress) }} style={{ height: 4, borderRadius: 2, backgroundColor: c.border }}>
        <View style={{ height: 4, borderRadius: 2, width: `${progress}%`, backgroundColor: c.text }} />
      </View>
      {!!notice && <Txt size={13} tone="muted" accessibilityLiveRegion="polite">{notice}</Txt>}
      <View style={[s.row, { gap: 0 }]}>
        <Pressable accessibilityRole="button" accessibilityLabel="Narration controls" accessibilityState={{ expanded: showAudio }}
          onPress={() => setShowAudio(!showAudio)} style={[s.center, { flex: 1, minHeight: 44 }]}>
          <Txt kind="mono" size={11} tone="muted">{rate}×</Txt>
        </Pressable>
        <View style={[s.center, { flex: 1 }]}><IconButton name="skip-previous" label="Previous paragraph" disabled={loading || activeParagraph <= 0} onPress={() => skipParagraph(-1)} /></View>
        <View style={[s.center, { flex: 1 }]}>
        <Pressable accessibilityRole="button" accessibilityLabel={playback === 'playing' ? 'Pause narration' : 'Play narration'} accessibilityState={{ disabled: loading }}
          disabled={loading} onPress={playback === 'playing' ? pause : () => void start()}
          style={[s.center, { width: 44, height: 44, borderRadius: 22, backgroundColor: c.text, opacity: loading ? 0.4 : 1 }]}>
          <Icon name={playback === 'playing' ? 'pause' : 'play-arrow'} color={c.ink} size={25} />
        </Pressable>
        </View>
        <View style={[s.center, { flex: 1 }]}><IconButton name="skip-next" label="Next paragraph" disabled={loading || activeParagraph >= paragraphs.length - 1} onPress={() => skipParagraph(1)} /></View>
        <View style={[s.center, { flex: 1 }]}><IconButton name="open-in-full" label="Enter full-screen reading" onPress={() => setFullScreen(true)} /></View>
      </View>
      {showAudio && <View style={[s.row, { gap: 8 }]}>
        <View style={s.copy}><Button secondary label={`${rate}× Speed`} disabled={playback === 'playing'} onPress={() => setRateOverride(speeds[(speeds.indexOf(rate) + 1) % speeds.length])} /></View>
        <View style={s.copy}><Button secondary label="Voice" disabled={playback === 'playing'} onPress={onPickVoice} /></View>
        <View style={s.copy}><Button secondary label="Stop" disabled={playback === 'idle'} onPress={() => {
          interrupt();
          offset.current = 0;
          setSpokenOffset(0);
          setWordLength(0);
          updateProgress({ spokenOffset: 0 });
          setPlayback('idle');
        }} /></View>
        <IconButton name="headphones" label="Open audiobook player" onPress={() => setPlayer(true)} />
      </View>}
    </View>}
    {fullScreen && <View style={{ position: 'absolute', right: 16, bottom: 12, borderRadius: 24, borderWidth: 1,
      borderColor: c.border, backgroundColor: c.card, zIndex: 1 }}>
      <IconButton name="close-fullscreen" label="Exit full-screen reading" onPress={() => setFullScreen(false)} />
    </View>}
    </>}
    <Modal visible={showContents} presentationStyle="pageSheet" animationType="slide" onRequestClose={() => setShowContents(false)}>
      <SafeAreaView style={{ flex: 1, backgroundColor: c.bg }}>
        <View style={s.header}><Txt kind="serif" size={25}>Contents</Txt><Button secondary label="Done" onPress={() => setShowContents(false)} /></View>
        <View style={[s.row, { paddingHorizontal: 20, paddingVertical: 8 }]}>
          <Txt>Go to page</Txt>
          <TextInput keyboardType="number-pad" accessibilityLabel="Page number" value={pageInput} onChangeText={setPageInput} selectTextOnFocus
            style={{ minWidth: 64, minHeight: 44, backgroundColor: c.card, color: c.text, textAlign: 'center', borderRadius: 8 }} />
          <Button secondary label="Go" disabled={!Number.isInteger(Number(pageInput)) || Number(pageInput) < 1 || Number(pageInput) > pageCount.current} onPress={() => jumpTo(Number(pageInput))} />
        </View>
        <FlatList data={contents ?? []} keyExtractor={(item, index) => `${item.page}:${index}`} contentContainerStyle={{ paddingHorizontal: 20 }}
          ListEmptyComponent={<Txt tone="muted" size={13} style={{ paddingVertical: 14 }}>{contents ? 'This PDF has no embedded chapter list.' : 'Loading chapter list…'}</Txt>}
          renderItem={({ item }) => <Pressable accessibilityRole="button" onPress={() => jumpTo(item.page)}
            style={[s.row, s.between, { paddingVertical: 14, borderTopWidth: 1, borderTopColor: c.border }]}>
            <View style={s.copy}><Txt>{item.title}</Txt></View><Txt kind="mono" size={11} tone="muted">{item.page}</Txt>
          </Pressable>} />
      </SafeAreaView>
    </Modal>
  </>;
}

import * as Speech from 'expo-speech';
import { setAudioModeAsync, useAudioPlayer, useAudioPlayerStatus } from 'expo-audio';
import type { File } from 'expo-file-system';
import { useContext, useEffect, useMemo, useRef, useState, type ComponentRef, type ReactNode } from 'react';
import { ActivityIndicator, Alert, AppState, BackHandler, FlatList, Modal, Platform, Pressable, ScrollView, StatusBar, Text, TextInput, View, type GestureResponderEvent, type ViewStyle } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import PdfWebView, { type PdfCommands, type PdfMessage } from './pdf-proof/PdfWebView';
import { narrationSegment, narrationTuning, resolveNarrationVoice, stopSpeech, waitForSpeechStop } from './narration';
import { sleepTimerOptions, type NarrationPreferences, type SleepMinutes } from './narrationPreferences';
import { loadBookInfo, saveBookInfo, type BookInfo } from './bookInfo';
import { isFinished, loadReadingProgress, saveReadingProgress, type ReadingProgress } from './readingProgress';
import { Button, Icon, IconButton, desktopRailWidth, styles as s, Theme, Txt, useDesktopLayout } from './ui';
import AudiobookPlayer from './AudiobookPlayer';
import SpokenText from './SpokenText';
import PassageSelection from './PassageSelection';
import { AnnotationEditor, HighlightsNotes } from './HighlightsNotes';
import { highlightColors, loadAnnotations, locatePassage, type Annotation, type Passage } from './annotations';
import { createListeningTracker } from './listeningActivity';
import { isTextBook, readTextPages } from './library';
import { audiobookCues, audiobookFiles, audiobookSync, audiobookTranscript, paragraphSyncFiles, cueAt, textWords, type Cue, type PartMatch } from './importedAudiobook';
import { openAudiobookSource } from './audiobookSource';
import { matchParagraphTranscript, type ParagraphLookupMatch } from './paragraphLookup';
import { alignLiveCuesWithAnchor, createLivePdfIndex, createParagraphMatcher, findChapterAudioTarget, findPreciseParagraphTarget, hasVerifiedParagraphOpening, indexParagraphTimestamps, liveSegmentAtTime, mergeLiveSegments, paragraphMatchesAtPage, preciseParagraphSegments, resolveLiveParagraphMatch, type ChapterAudioTarget, type LiveAlignmentSegment, type LivePdfIndex, type LiveSwitchPending, type LiveSyncAnchor, type ParagraphMatch, type SyncTextPage } from './audiobookAlignment';
import { createLiveSync } from './liveSync';
type Page = { index: number; text: string; heading?: string; pageCount: number };
function detectedPartSegment(source: Page, detected: PartMatch): LiveAlignmentSegment | undefined {
  const { audioStart, audioEnd } = detected;
  if (detected.page !== source.index || detected.confidence < 0.8 || audioStart === undefined ||
    audioEnd === undefined || !Number.isFinite(audioStart) || !Number.isFinite(audioEnd) ||
    audioStart < 0 || audioEnd <= audioStart) return;
  const start = detected.start + (source.heading ? source.heading.length + 2 : 0);
  const length = source.text.slice(start).split('\n\n')[0].length;
  if (!length || start < 0 || (start !== 0 && source.text.slice(start - 2, start) !== '\n\n')) return;
  return { start: audioStart, end: audioEnd, match: { page: source.index, start, length },
    confidence: detected.confidence, wordCount: 4, anchorCount: 3 };
}
type PageRequest = { promise: Promise<Page>; resolve: (page: Page) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> };
type Playback = 'idle' | 'playing' | 'paused';
export default function Reader({ file, title, initialPage, initialAnnotation, initialPart, restartPart, initialChapterTitle, autoPlay, syncTest, preferences, onPickVoice, onBack, onNarrationEnd, desktopNavigation }: {
  file: File; title: string; initialPage?: number; autoPlay?: boolean; preferences: NarrationPreferences; onPickVoice: () => void; onBack: () => void;
  onNarrationEnd?: () => void;
  desktopNavigation?: ReactNode;
  syncTest?: boolean;
  initialAnnotation?: Annotation;
  initialPart?: string;
  restartPart?: boolean;
  initialChapterTitle?: string;
}) {
  const c = useContext(Theme);
  const desktop = useDesktopLayout();
  const [page, setPage] = useState<Page | null>(null);
  const pageRef = useRef<Page | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [playback, setPlayback] = useState<Playback>('idle');
  const [rateOverride, setRateOverride] = useState<number>();
  const tuning = narrationTuning(preferences);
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
  const viewport = useRef({ y: 0, height: 0 });
  const progressWidth = useRef(0);
  const scrubOrigin = useRef<{ local: number; page: number } | null>(null);
  const [scrubFraction, setScrubFraction] = useState<number | null>(null);
  const paragraphY = useRef(new Map<string, number>());
  const paragraphTap = useRef<{ page: Page; start: number; time: number } | null>(null);
  const [annotations, setAnnotations] = useState<Annotation[]>([]);
  const [annotationView, setAnnotationView] = useState<'list' | 'select' | 'edit'>();
  const [draft, setDraft] = useState<{ item: Annotation; existing?: boolean; addNote?: boolean }>();
  const fingerprint = useRef<string | null>(null);
  const [destination, setDestination] = useState(initialAnnotation);
  const [bookName, setBookName] = useState('');
  const [contents, setContents] = useState<{ title: string; page: number }[] | null>(null);
  const contentsRef = useRef<typeof contents>(null);
  const tracker = useRef<ReturnType<typeof createListeningTracker> | null>(null);
  const [showContents, setShowContents] = useState(false);
  const [showParts, setShowParts] = useState(false);
  const [player, setPlayer] = useState(Boolean(autoPlay));
  const [fullScreen, setFullScreen] = useState(false);
  const [narrationEnabled, setNarrationEnabled] = useState(true);

  useEffect(() => {
    if (!fullScreen) return;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      setFullScreen(false);
      return true;
    });
    return () => subscription.remove();
  }, [fullScreen]);
  const [sleepMinutes, setSleepMinutes] = useState<SleepMinutes>(0);
  const [sleepDeadline, setSleepDeadline] = useState(0);
  const sleepConfigured = useRef(false);
  const [pageInput, setPageInput] = useState('');
  const [spokenOffset, setSpokenOffset] = useState(0);
  const [wordLength, setWordLength] = useState(0);
  const [savedPosition] = useState(() => loadReadingProgress(file));
  const [attachment] = useState(() => audiobookFiles(file));
  const { tracks, test } = attachment;
  const [part, setPart] = useState(() => syncTest ? 0 : Math.max(0, tracks.findIndex(track =>
    initialPart ? track.name === initialPart : track.uri === savedPosition?.audioUri)));
  const audio = tracks[part];
  const trackData = useMemo(() => tracks.map((track, index) => {
    if (syncTest) return { cues: index === 0 ? test?.cues ?? [] : [], transcript: [] as Cue[] };
    const windows = audiobookSync(file, track);
    const synced = audiobookCues(windows);
    const attached = audiobookTranscript(file, track, track.name === attachment.transcriptPart ? attachment.cues : undefined);
    return { cues: synced.length ? synced : attached, transcript: attached.length ? attached :
      windows.flatMap(window => window.transcript ?? window.cues.filter(cue => cue.pdfPage === undefined)) };
  }), [attachment, file, syncTest, test, tracks]);
  const trackCues = useMemo(() => trackData.map(track => track.cues), [trackData]);
  const cues = useMemo(() => trackCues.flat(), [trackCues]);
  const cueOffset = trackCues.slice(0, part).reduce((total, current) => total + current.length, 0);
  const audioSource = useMemo(() => audio ? openAudiobookSource(audio.uri) : undefined, [audio]);
  useEffect(() => () => audioSource?.close(), [audioSource]);
  const audioPlayer = useAudioPlayer(audioSource ? { uri: audioSource.uri } : null, { updateInterval: 100 });
  const currentAudioPlayer = useRef(audioPlayer);
  currentAudioPlayer.current = audioPlayer;
  const audioStatus = useAudioPlayerStatus(audioPlayer);
  const startedAudio = useRef(false);
  const continueAudio = useRef(false);
  const lastAudioSave = useRef(-5);
  const [alignment, setAlignment] = useState(new Map<number, ParagraphMatch>());
  const [liveMatch, setLiveMatch] = useState<ParagraphMatch>();
  const [liveLatency, setLiveLatency] = useState(0);
  const liveMatchRef = useRef<ParagraphMatch | undefined>(undefined);
  const liveSession = useRef<Awaited<ReturnType<typeof createLiveSync>> | null>(null);
  const [liveGeneration, setLiveGeneration] = useState(0);
  const livePages = useRef<SyncTextPage[]>([]);
  const livePdfIndex = useRef<LivePdfIndex | null>(null);
  const liveSegments = useRef<LiveAlignmentSegment[]>([]);
  const savedParagraphs = useRef<LiveAlignmentSegment[][]>([]);
  const liveParagraphs = useRef<LiveAlignmentSegment[][]>([]);
  const pdfRevision = useMemo(() => file.md5 ?? `${file.size}:${file.modificationTime}`, [file]);
  const liveCoveredWindows = useRef<{ start: number; end: number }[]>([]);
  const liveInFlight = useRef(false);
  const livePendingSeek = useRef<number | undefined>(undefined);
  const liveSwitchPending = useRef<LiveSwitchPending | undefined>(undefined);
  const liveSeeked = useRef(false);
  const liveAnchor = useRef<LiveSyncAnchor | undefined>(undefined);
  const liveDiscoveryCues = useRef<Cue[]>([]);
  const liveLocalMisses = useRef(0);
  const [liveTimelineVersion, setLiveTimelineVersion] = useState(0);
  const pendingAudioSeek = useRef<number | undefined>(undefined);
  const switchingPart = useRef(false);
  const restartOnOpen = useRef(restartPart);
  const pendingChapterSeek = useRef<{ done: () => void; failed: () => void } | null>(null);
  const chapterSeeking = useRef(false);
  const pdfNavigationDetached = useRef(false);
  const chapterScrollTarget = useRef<{ page: number; index: number } | null>(null);
  const livePartSegments = useRef(new Map<string, LiveAlignmentSegment[]>());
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
    if (syncTest) return;
    dirty.current = true;
    saveTimer.current ??= setTimeout(flushProgress, 900);
  }

  function updateProgress(changes: Partial<Pick<ReadingProgress, 'scrollY' | 'spokenOffset' | 'listenedAt' | 'finished' | 'audioUri' | 'audioSeconds'>>, rememberPart = true) {
    const current = positionRef.current;
    if (!current) return;
    const audioParts = { ...current.audioParts };
    if (current.audioUri && current.audioSeconds !== undefined && audioParts[current.audioUri] === undefined) {
      audioParts[current.audioUri] = current.audioSeconds;
    }
    if (rememberPart && changes.audioUri && changes.audioSeconds !== undefined) {
      audioParts[changes.audioUri] = changes.audioSeconds;
    }
    recordProgress({ ...current, ...changes, audioParts });
  }

  function selectPage(next: Page, previous?: ReadingProgress, savePdfPosition = true) {
    pageRef.current = next;
    const spokenOffset = Math.min(previous?.spokenOffset ?? 0, next.text.length);
    offset.current = spokenOffset;
    setSpokenOffset(spokenOffset);
    setWordLength(0);
    paragraphY.current.clear();
    viewport.current.y = previous?.scrollY ?? 0;
    draggedPage.current = null;
    const position = { page: next.index, scrollY: previous?.scrollY ?? 0, spokenOffset, pageCount: next.pageCount, pageTextLength: next.text.length,
      listenedAt: positionRef.current?.listenedAt ?? savedPosition?.listenedAt, finished: isFinished(positionRef.current ?? savedPosition, next.pageCount),
      audioUri: positionRef.current?.audioUri ?? savedPosition?.audioUri, audioSeconds: positionRef.current?.audioSeconds ?? savedPosition?.audioSeconds,
      audioParts: positionRef.current?.audioParts ?? savedPosition?.audioParts };
    restoreScroll.current = position.scrollY > 0 ? position : null;
    if (savePdfPosition || !positionRef.current) recordProgress(position);
    setPage(next);
  }

  function interrupt() {
    if (audio && startedAudio.current) {
      audioPlayer.pause();
      updateProgress({ audioUri: audio.uri, audioSeconds: audioPlayer.currentTime });
    }
    generation.current += 1;
    tracker.current?.close();
    tracker.current = null;
    if (active.current) {
      active.current = false;
      cancelChunk.current?.();
      cancelChunk.current = null;
      if (Platform.OS === 'web') void Speech.stop();
      else void stopSpeech();
    }
  }
  const currentInterrupt = useRef(interrupt);
  currentInterrupt.current = interrupt;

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
      void goTo(requested, saved?.page === requested && !initialChapterTitle ? saved : undefined).then(() => {
        const next = pageRef.current;
        if (initialChapterTitle && next?.index === requested && mounted.current) {
          const { blocks, heading } = chapterOpening(next, initialChapterTitle);
          showChapter(next, heading?.start ?? 0, heading ? blocks.indexOf(heading) : 0);
        }
      });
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
      void readTextPages(file).then(pages => {
        if (!mounted.current) return;
        textPages.current = pages;
        setContents([]);
        receive({ type: 'document', pages: textPages.current.length, title, worker: false });
      }).catch(err => {
        if (mounted.current) receive({ type: 'error', message: err instanceof Error ? err.message : 'Could not open this text.' });
      });
    } else if (!pageCount.current && !failure.current) armStartup();
    const subscription = AppState.addEventListener('change', state => {
      if (state !== 'active') {
        if (active.current) {
          currentInterrupt.current();
          setPlayback('paused');
        }
        flushProgress();
      }
    });
    return () => {
      subscription.remove();
      currentInterrupt.current();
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

  async function waitForAudio() {
    const deadline = Date.now() + 15_000;
    while (!audioPlayer.isLoaded) {
      if (!mounted.current || currentAudioPlayer.current !== audioPlayer || Date.now() >= deadline) {
        throw new Error('The audiobook part could not load.');
      }
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    if (!mounted.current || currentAudioPlayer.current !== audioPlayer) throw new Error('Audio source changed.');
  }

  useEffect(() => {
    if (!audio) return;
    const resume = continueAudio.current;
    const target = pendingAudioSeek.current;
    const chapterSeek = pendingChapterSeek.current;
    continueAudio.current = false;
    pendingAudioSeek.current = undefined;
    pendingChapterSeek.current = null;
    let cancelled = false;
    function resumeTrack() {
      if (!resume) return;
      audioPlayer.setPlaybackRate(rate);
      startedAudio.current = true;
      audioPlayer.play();
      setPlayback('playing');
    }
    if (target !== undefined || resume) {
      void (async () => {
        try {
          await waitForAudio();
          if (cancelled) return;
          const seconds = Math.min(target ?? 0, audioPlayer.duration || Infinity);
          if (target !== undefined) await audioPlayer.seekTo(seconds);
          if (cancelled || currentAudioPlayer.current !== audioPlayer) return;
          switchingPart.current = false;
          if (chapterSeek) chapterSeek.done();
          else {
            startedAudio.current = true;
            updateProgress({ audioUri: audio.uri, audioSeconds: seconds });
            flushProgress();
          }
          resumeTrack();
        } catch {
          if (cancelled || currentAudioPlayer.current !== audioPlayer) return;
          switchingPart.current = false;
          setPlayback('paused');
          if (chapterSeek) chapterSeek.failed();
          else setNotice('Could not load or seek this audiobook part.');
        }
      })();
    }
    return () => { cancelled = true; };
  }, [audio, audioPlayer]);

  const pages = page?.pageCount;
  useEffect(() => {
    if (!pages || livePages.current.length === pages) return;
    let cancelled = false;
    void (async () => {
      const found: SyncTextPage[] = [];
      for (let index = 0; index < pages; index++) {
        const source = await readPage(index);
        if (cancelled) return;
        found.push({ number: index + 1, text: source.text, bodyOffset: source.heading ? source.heading.length + 2 : 0 });
      }
      livePages.current = found;
      livePdfIndex.current = createLivePdfIndex(found);
      if (!syncTest) {
        savedParagraphs.current = tracks.map((track, i) => {
          const store = paragraphSyncFiles(file, track);
          const data = trackData[i];
          const json = JSON.stringify(data);
          let hash = 2166136261;
          for (let at = 0; at < json.length; at++) hash = Math.imul(hash ^ json.charCodeAt(at), 16777619);
          const revision = `2:${pdfRevision}:${json.length}:${hash}`;
          const cached = store.read<{ revision: string; segments: LiveAlignmentSegment[] }>('paragraph-map-v1.json');
          if (cached?.revision === revision) return cached.segments;
          const segments = indexParagraphTimestamps(found, livePdfIndex.current!, data.cues, data.transcript);
          void store.write('paragraph-map-v1.json', { revision, segments }).catch(() => {});
          return segments;
        });
        liveParagraphs.current = tracks.map(track => {
          const store = paragraphSyncFiles(file, track);
          return store.live().flatMap(name => {
            const cached = store.read<{ revision: string; segments: LiveAlignmentSegment[] }>(name);
            return cached?.revision === pdfRevision ? cached.segments : [];
          }).sort((a, b) => a.start - b.start);
        });
      }
      setLiveGeneration(value => value + 1);
    })().catch(() => {});
    return () => { cancelled = true; };
  }, [pages]);

  useEffect(() => {
    liveMatchRef.current = undefined;
    liveSegments.current = audio ? livePartSegments.current.get(audio.uri) ?? [] : [];
    liveCoveredWindows.current = [];
    liveInFlight.current = false;
    livePendingSeek.current = undefined;
    liveSwitchPending.current = undefined;
    liveSeeked.current = false;
    liveAnchor.current = undefined;
    liveDiscoveryCues.current = [];
    liveLocalMisses.current = 0;
    setLiveMatch(undefined);
    setLiveTimelineVersion(value => value + 1);
    if (!audio) return;
    let cancelled = false;
    void createLiveSync(audio.uri).then(session => {
      if (cancelled) session.close();
      else { liveSession.current = session; setLiveGeneration(value => value + 1); }
    }).catch(error => { if (!cancelled) setNotice(error instanceof Error ? error.message : 'Live matching is unavailable.'); });
    return () => {
      cancelled = true;
      livePartSegments.current.set(audio.uri, liveSegments.current);
      liveSession.current?.close();
      liveSession.current = null;
    };
  }, [audio]);

  useEffect(() => {
    const detected = attachment.parts[part]?.match;
    if (!audio || syncTest || !pages || !detected || detected.page >= pages || detected.audioStart === undefined) return;
    let cancelled = false;
    void readPage(detected.page).then(source => {
      if (cancelled) return;
      const segment = detectedPartSegment(source, detected);
      if (!segment) return;
      liveSegments.current = mergeLiveSegments(liveSegments.current, [segment], audioPlayer.currentTime);
      setLiveTimelineVersion(value => value + 1);
    }).catch(() => { /* Live matching can still discover the passage. */ });
    return () => { cancelled = true; };
  }, [audio, part, pages, syncTest]);

  function needsLiveRecognition(targetTime: number) {
    const lookAhead = Math.max(5, 5.5 * rate);
    const indexed = liveSegmentAtTime(savedParagraphs.current[part] ?? [], targetTime) ??
      liveSegmentAtTime(liveParagraphs.current[part] ?? [], targetTime);
    if (indexed && indexed.start <= targetTime && indexed.end >= targetTime + lookAhead) return false;
    return !liveCoveredWindows.current.some(window => window.start <= targetTime && window.end >= targetTime + lookAhead);
  }

  async function syncLiveAt(targetTime: number) {
    if (!audio || !liveSession.current || !livePdfIndex.current) return;
    if (liveInFlight.current) {
      livePendingSeek.current = targetTime;
      return;
    }
    if (!needsLiveRecognition(targetTime)) return;
    const session = liveSession.current;
    liveInFlight.current = true;
    const duration = Math.min(16, Math.max(12, Math.round(10 * rate + 2)));
    try {
      const recognition = await session.recognize(targetTime, { duration, lookBehind: 1.5 });
      if (liveSession.current !== session || recognition.busy) return;
      setLiveLatency(recognition.processingSeconds);
      if (recognition.windowEnd > recognition.windowStart) {
        liveCoveredWindows.current = [
          ...liveCoveredWindows.current.filter(window => window.end >= audioPlayer.currentTime - 120),
          { start: recognition.windowStart, end: recognition.windowEnd },
        ].slice(-24);
      }
      if (recognition.cues.length && livePdfIndex.current) {
        cacheLiveParagraphs(recognition);
        if (liveAnchor.current) {
          const aligned = alignLiveCuesWithAnchor(livePdfIndex.current, recognition.cues, liveAnchor.current);
          if (aligned.segments.length) {
            liveLocalMisses.current = 0;
            if (aligned.anchor) liveAnchor.current = aligned.anchor;
            liveSegments.current = mergeLiveSegments(liveSegments.current, aligned.segments, audioPlayer.currentTime);
          } else {
            liveLocalMisses.current += 1;
            if (liveLocalMisses.current >= 2) {
              liveAnchor.current = undefined;
              liveLocalMisses.current = 0;
              liveDiscoveryCues.current = recognition.cues;
            }
          }
        } else {
          const windowCutoff = recognition.windowStart;
          const combined = [
            ...liveDiscoveryCues.current.filter(cue => cue.end >= targetTime - 25 && cue.end < windowCutoff),
            ...recognition.cues,
          ].sort((a, b) => a.start - b.start);
          liveDiscoveryCues.current = combined;
          const discovered = alignLiveCuesWithAnchor(livePdfIndex.current, combined);
          if (discovered.segments.length && discovered.anchor) {
            liveAnchor.current = discovered.anchor;
            liveLocalMisses.current = 0;
            liveDiscoveryCues.current = [];
            liveSegments.current = mergeLiveSegments(liveSegments.current, discovered.segments, audioPlayer.currentTime);
          }
        }
      }
      setLiveTimelineVersion(value => value + 1);
    } catch {
      // Low-confidence or failed recognition leaves existing timestamped segments intact.
    } finally {
      if (liveSession.current === session) {
        liveInFlight.current = false;
        const pending = livePendingSeek.current;
        livePendingSeek.current = undefined;
        if (pending !== undefined) void syncLiveAt(pending);
      }
    }
  }

  function cacheLiveParagraphs(recognition: Awaited<ReturnType<Awaited<ReturnType<typeof createLiveSync>>['recognize']>>) {
    if (!audio || syncTest || !livePdfIndex.current || !recognition.cues.length) return [];
    const segments = preciseParagraphSegments(livePdfIndex.current, recognition.cues, true);
    const history = liveParagraphs.current[part] ?? [];
    liveParagraphs.current[part] = [...history, ...segments.filter(segment => !history.some(prior =>
      prior.match.page === segment.match.page && prior.match.start === segment.match.start && Math.abs(prior.start - segment.start) < 0.1))]
      .sort((a, b) => a.start - b.start);
    const store = paragraphSyncFiles(file, audio);
    void store.write(`paragraph-live-${Math.round(recognition.windowStart * 1000)}.json`,
      { revision: pdfRevision, cues: recognition.cues, segments }).catch(() => {});
    return segments;
  }

  useEffect(() => {
    if (!audio || chapterSeeking.current || !audioStatus.playing || !liveSession.current || !livePdfIndex.current) return;
    if (needsLiveRecognition(audioStatus.currentTime)) {
      void syncLiveAt(audioStatus.currentTime);
    }
  }, [audio, audioStatus.playing, audioStatus.currentTime, rate, liveGeneration, liveTimelineVersion]);

  const partCues = trackCues[part] ?? [];
  const localCue = cueAt(partCues, audioStatus.currentTime);
  const cueIndex = localCue < 0 ? -1 : cueOffset + localCue;
  const recentCue = localCue < 0 ? partCues.findLastIndex(cue => cue.end <= audioStatus.currentTime) : -1;
  const exactMatch = alignment.get(cueIndex);
  const match = exactMatch ?? (recentCue >= 0 && audioStatus.currentTime - partCues[recentCue].end < 0.7
    ? alignment.get(cueOffset + recentCue) : undefined);
  const activeWord = localCue >= 0 ? partCues[localCue] : undefined;
  useEffect(() => {
    if (!audio || !startedAudio.current || chapterSeeking.current || pdfNavigationDetached.current) return;
    const activeSegment = liveSegmentAtTime(savedParagraphs.current[part] ?? [], audioStatus.currentTime) ??
      liveSegmentAtTime(liveParagraphs.current[part] ?? [], audioStatus.currentTime) ??
      liveSegmentAtTime(liveSegments.current, audioStatus.currentTime);
    const prev = liveMatchRef.current;
    const resolved = resolveLiveParagraphMatch(
      prev,
      activeSegment,
      liveSwitchPending.current,
      audioStatus.currentTime,
      liveSeeked.current,
    );
    liveSwitchPending.current = resolved.pending;
    if (activeSegment) liveSeeked.current = false;
    const nextMatch = resolved.match ?? match;
    if (nextMatch?.page === prev?.page && nextMatch?.start === prev?.start) return;
    liveMatchRef.current = nextMatch;
    setLiveMatch(nextMatch);
    if (!nextMatch) return;
    void (async () => {
      const currentPage = pageRef.current;
      const next = currentPage?.index === nextMatch.page ? currentPage : await readPage(nextMatch.page);
      if (!mounted.current || chapterSeeking.current || pdfNavigationDetached.current || liveMatchRef.current !== nextMatch) return;
      if (pageRef.current?.index !== nextMatch.page) selectPage(next, undefined, false);
      offset.current = nextMatch.start;
      setSpokenOffset(nextMatch.start);
    })().catch(() => { /* Keep playback going if the PDF page cannot be read. */ });
  }, [audio, audioStatus.currentTime, liveGeneration, liveTimelineVersion, match]);

  useEffect(() => {
    if (!pages || !cues.length) return;
    let cancelled = false;
    const matches = new Map<number, ParagraphMatch>();
    const located = cues.map((cue, index) => ({ cue, index })).filter(({ cue }) =>
      Number.isInteger(cue.pdfPage) && Number.isInteger(cue.pdfStart) && Number.isInteger(cue.pdfEnd));
    const locatedIndices = new Set(located.map(entry => entry.index));
    const locatedByPage = new Map<number, typeof located>();
    for (const entry of located) {
      const entries = locatedByPage.get(entry.cue.pdfPage!) ?? [];
      entries.push(entry);
      locatedByPage.set(entry.cue.pdfPage!, entries);
    }
    const fallbackIndices = cues.map((_, index) => index).filter(index => !locatedIndices.has(index));
    const fallbackCues = fallbackIndices.map(index => cues[index]);
    const fallbackMatches = new Map<number, ParagraphMatch>();
    const matchPage = fallbackCues.length ? createParagraphMatcher(fallbackCues) : undefined;
    void (async () => {
      for (let index = 0; index < pages; index++) {
        const source = await readPage(index);
        if (cancelled) return;
        for (const [cue, match] of paragraphMatchesAtPage(index, source.text, locatedByPage.get(index) ?? [], source.heading ? source.heading.length + 2 : 0)) matches.set(cue, match);
        if (matchPage?.(index, source.text, fallbackMatches)) {
          for (const [cue, match] of fallbackMatches) matches.set(fallbackIndices[cue], match);
        }
        if (matches.size) setAlignment(new Map(matches));
      }
    })().catch(() => { /* Unmatched text does not prevent listening. */ });
    return () => { cancelled = true; };
  }, [pages, cues, audio]);

  useEffect(() => {
    if (!audio || !startedAudio.current || chapterSeeking.current || switchingPart.current) return;
    if (syncTest && test && audioStatus.playing && audioStatus.currentTime >= test.audioSeconds) {
      audioPlayer.pause();
      setPlayback('paused');
      setNotice('End of the one-minute sync test.');
      return;
    }
    if (audioStatus.playing && Math.abs(audioStatus.currentTime - lastAudioSave.current) >= 5) {
      lastAudioSave.current = audioStatus.currentTime;
      updateProgress({ audioUri: audio.uri, audioSeconds: audioStatus.currentTime });
    }
    if (audioStatus.didJustFinish) {
      startedAudio.current = false;
      updateProgress({ audioUri: audio.uri, audioSeconds: audioStatus.currentTime });
      if (!syncTest && part + 1 < tracks.length) {
        jumpPart(part + 1, 0, true);
        return;
      }
      setPlayback('idle');
      updateProgress({ audioUri: audio.uri, audioSeconds: 0, finished: true }, false);
      flushProgress();
    }
    if (audioStatus.playbackState === 'failed') {
      setPlayback('paused');
      setNotice('This audiobook could not be played. Try importing it as MP3 or M4A.');
    }
  }, [audioStatus.currentTime, audioStatus.playing, audioStatus.didJustFinish, audioStatus.playbackState]);

  async function start() {
    if (!narrationEnabled) return;
    if (!page || error || loading || active.current || AppState.currentState === 'background') return;
    if (player && !sleepConfigured.current) {
      sleepConfigured.current = true;
      const minutes = preferences.sleepMinutes ?? 0;
      if (minutes) {
        setSleepMinutes(minutes);
        setSleepDeadline(Date.now() + minutes * 60_000);
      }
    }
    if (audio) {
      if (switchingPart.current) return;
      try {
        pdfNavigationDetached.current = false;
        if (Platform.OS !== 'web') await setAudioModeAsync({ shouldPlayInBackground: true, playsInSilentMode: true });
        await waitForAudio();
        if (syncTest && test && audioPlayer.currentTime >= test.audioSeconds) await audioPlayer.seekTo(0);
        const position = positionRef.current ?? savedPosition;
        if (!syncTest && !startedAudio.current) {
          const resume = restartOnOpen.current ? 0 :
            position?.audioUri === audio.uri ? position.audioSeconds : position?.audioParts?.[audio.uri];
          restartOnOpen.current = false;
          if (resume && resume > 0) await audioPlayer.seekTo(resume);
          if (!mounted.current || currentAudioPlayer.current !== audioPlayer) return;
          updateProgress({ audioUri: audio.uri, audioSeconds: resume ?? 0 });
        }
        startedAudio.current = true;
        audioPlayer.setPlaybackRate(rate);
        audioPlayer.play();
        setPlayback('playing');
        setNotice('');
        updateProgress({ listenedAt: Date.now() });
      } catch {
        setPlayback('paused');
        setNotice('Could not start the audiobook. Tap Play to retry.');
      }
      return;
    }
    active.current = true;
    const run = ++generation.current;
    setPlayback('playing');
    setNotice('');
    try {
      if (Platform.OS !== 'web') await waitForSpeechStop();
      // Safari can require a direct tap before the first browser utterance.
      const available = Platform.OS === 'web'
        ? (globalThis.speechSynthesis?.getVoices() ?? []).filter(voice => voice.localService)
          .map(voice => ({ identifier: voice.voiceURI, name: voice.name, language: voice.lang, quality: 'Default' as Speech.VoiceQuality }))
        : await Speech.getAvailableVoicesAsync().catch(() => []);
      if (run !== generation.current) return;
      const voice = resolveNarrationVoice(available, preferences.voice?.identifier)?.identifier;
      tracker.current = createListeningTracker(file.name, bookName || title, rate);
      let current = page;
      let spoke = offset.current > 0;
      while (generation.current === run) {
        while (offset.current < current.text.length && generation.current === run) {
          const begin = offset.current;
          const { end, pause: paragraphPause } = narrationSegment(current.text, begin, preferences.preset, current.heading);
          const pauseMs = preferences.trimLongPauses ? Math.min(paragraphPause, 100) : paragraphPause;
          const chunk = current.text.slice(begin, end);
          if (chunk.trim()) {
            const completed = await new Promise<boolean>((resolve, reject) => {
              const startupTimer = Platform.OS === 'web' ? setTimeout(() => {
                reject(new Error('Safari did not start narration. Tap Play again or try another voice.'));
                void Speech.stop();
              }, 5000) : undefined;
              cancelChunk.current = () => { clearTimeout(startupTimer); resolve(false); };
              Speech.speak(chunk, {
                rate,
                pitch: tuning.pitch,
                voice,
                useApplicationAudioSession: false,
                onStart: () => {
                  clearTimeout(startupTimer);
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
                  clearTimeout(startupTimer);
                  if (run === generation.current) {
                    tracker.current?.end();
                    offset.current = end;
                    updateProgress({ spokenOffset: end });
                  }
                  resolve(true);
                },
                onStopped: () => {
                  clearTimeout(startupTimer);
                  if (run === generation.current) tracker.current?.end();
                  resolve(false);
                },
                onError: error => { clearTimeout(startupTimer); reject(error); },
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

  function toggleNarration() {
    if (narrationEnabled && (active.current || audioStatus.playing)) pause();
    setNarrationEnabled(!narrationEnabled);
  }

  useEffect(() => {
    if (shouldAutoPlay.current && !loading && page && !error) {
      shouldAutoPlay.current = false;
      void start();
    }
  }, [loading, page, error]);

  let position = 0;
  const paragraphs = page?.text.split('\n\n').map(text => {
    const paragraph = { text, start: position };
    position += text.length + 2;
    return paragraph;
  }).filter(paragraph => paragraph.text.length > 0) ?? [];
  const activeParagraph = paragraphs.findLastIndex(paragraph => paragraph.start <= spokenOffset);
  const paragraphHighlightActive = playback !== 'idle' && (audio ? Boolean(match || liveMatch) : narrationEnabled) &&
    activeParagraph >= 0 && !!page && (!audio || liveMatch?.page === page.index);
  const chapterIndex = contents?.findLastIndex(entry => entry.page <= (page?.index ?? -1) + 1) ?? -1;
  const contentsAudioParts = useMemo(() => {
    const chapters = new Map<number, number[]>();
    if (!showContents || !contents?.length || !tracks.length) return chapters;
    const coverage = new Map<number, Set<number>>();
    function add(page: number, part: number) {
      const parts = coverage.get(page) ?? new Set<number>();
      parts.add(part + 1);
      coverage.set(page, parts);
    }
    let cueOffset = 0;
    trackCues.forEach((cues, part) => {
      cues.forEach((_, index) => {
        const match = alignment.get(cueOffset + index);
        if (match) add(match.page + 1, part);
      });
      cueOffset += cues.length;
      for (const segment of [...(savedParagraphs.current[part] ?? []), ...(liveParagraphs.current[part] ?? [])]) {
        if (segment.confidence >= 0.8) add(segment.match.page + 1, part);
      }
      const detected = !syncTest && attachment.parts[part]?.match;
      if (detected && detected.confidence >= 0.8) add(detected.page + 1, part);
    });
    const starts = [...new Set(contents.map(entry => entry.page))].sort((a, b) => a - b);
    const matchedPages = [...coverage].sort(([a], [b]) => a - b);
    let cursor = 0;
    for (const [index, start] of starts.entries()) {
      const parts = new Set<number>();
      while (cursor < matchedPages.length && matchedPages[cursor][0] < (starts[index + 1] ?? Infinity)) {
        const [page, coveredBy] = matchedPages[cursor++];
        if (page >= start) coveredBy.forEach(part => parts.add(part));
      }
      if (parts.size) chapters.set(start, [...parts].sort((a, b) => a - b));
    }
    return chapters;
  }, [showContents, contents, tracks, trackCues, alignment, liveGeneration, liveTimelineVersion, syncTest, attachment.parts]);
  const chapter = chapterIndex >= 0 ? contents?.[chapterIndex] : undefined;
  const previousChapter = chapterIndex > 0 ? contents?.[chapterIndex - 1] : undefined;
  const nextChapter = contents?.[chapterIndex + 1];
  const currentNumber = (page?.index ?? 0) + 1;
  const progress = page ? (page.index + (page.text.length ? spokenOffset / page.text.length : 0)) / page.pageCount * 100 : 0;
  const audioDuration = syncTest ? test?.audioSeconds ?? audioStatus.duration : audioStatus.duration;
  const seekProgress = audio ? Math.min(100, audioDuration > 0 ? audioStatus.currentTime / audioDuration * 100 : 0) :
    page?.text.length ? spokenOffset / page.text.length * 100 : 0;
  const displayedSeekProgress = (scrubFraction ?? seekProgress / 100) * 100;

  function scrubAt(pageX: number) {
    const origin = scrubOrigin.current;
    const width = progressWidth.current - 14;
    if (!origin || width <= 0) return;
    return Math.max(0, Math.min(1, (origin.local + pageX - origin.page - 7) / width));
  }
  const pageSeconds = (page?.text.length ?? 0) / (14 * rate);
  const elapsedSeconds = Math.min(spokenOffset / (14 * rate), pageSeconds);
  const formatTime = (seconds: number) => {
    const whole = Math.floor(seconds);
    return Math.floor(whole / 60) + ':' + String(whole % 60).padStart(2, '0');
  };
  const pageTime = formatTime(elapsedSeconds) + ' / ' + formatTime(pageSeconds);

  function refreshAnnotations() {
    try {
      const entries = loadAnnotations().filter(item => item.book === file.name);
      if (entries.length || initialAnnotation) fingerprint.current ??= file.md5 ?? entries[0]?.fingerprint;
      setAnnotations(entries.filter(item => item.fingerprint === fingerprint.current));
    } catch {
      Alert.alert('Could not load highlights and notes.');
    }
  }

  useEffect(refreshAnnotations, []);

  function openAnnotation(item: Annotation) {
    setAnnotationView(undefined);
    setDestination(item);
    if (page?.index !== item.passages[0].page) jumpTo(item.passages[0].page + 1);
  }

  function scrollToPassage(index: number, y: number) {
    if (page && scroll.current && chapterScrollTarget.current?.page === page.index &&
      chapterScrollTarget.current.index === index) {
      chapterScrollTarget.current = null;
      const scrollY = Math.max(0, y - 24);
      scroll.current.scrollTo({ y: scrollY, animated: false });
      updateProgress({ scrollY });
      return;
    }
    if (!destination || !page || page.index !== destination.passages[0].page || !scroll.current) return;
    if (index !== destinationParagraph) return;
    const scrollY = Math.max(0, y - 24);
    restoreScroll.current = null;
    scroll.current.scrollTo({ y: scrollY, animated: false });
    updateProgress({ scrollY });
    setDestination(undefined);
  }

  const target = destination?.passages[0];
  const targetOffset = target && page?.index === target.page && destination?.fingerprint === fingerprint.current
    ? locatePassage(page.text, target) : undefined;
  const destinationParagraph = targetOffset === undefined ? -1 : paragraphs.findLastIndex(paragraph => paragraph.start <= targetOffset);
  useEffect(() => {
    if (!destination || loading || !page || page.index !== target?.page) return;
    if (destinationParagraph < 0) {
      setDestination(undefined);
      Alert.alert('Passage location unavailable', 'The saved passage is still available in Highlights & Notes.');
    } else {
      const y = paragraphY.current.get(page.index + ':' + destinationParagraph);
      if (y !== undefined) scrollToPassage(destinationParagraph, y);
    }
  }, [destination, destinationParagraph, loading, page]);

  function createAnnotation(passages: Passage[], addNote: boolean) {
    try {
      fingerprint.current ??= file.md5;
      if (!fingerprint.current) throw new Error();
      const now = Date.now();
      setDraft({ addNote, item: {
        id: now + '-' + Math.random().toString(36).slice(2), book: file.name, fingerprint: fingerprint.current,
        title: bookName || title, chapter: contentsRef.current?.findLast(entry => entry.page <= passages[0].page + 1)?.title,
        passages, color: 'Yellow', note: '', createdAt: now,
      } });
      setAnnotationView('edit');
    } catch {
      Alert.alert('Could not identify this book.', 'The passage was not saved.');
    }
  }

  const pageHighlights = useMemo(() => page ? annotations.flatMap(item => item.passages.flatMap(passage => {
    if (passage.page !== page.index) return [];
    const start = locatePassage(page.text, passage);
    return start === undefined ? [] : [{ item, start, end: start + passage.quote.length }];
  })) : [], [annotations, page]);

  function renderPassage(text: string, start: number, speaking: boolean) {
    const highlights = pageHighlights.filter(mark => mark.start < start + text.length && mark.end > start);
    const edges = [...new Set([0, text.length, ...highlights.flatMap(mark => [
      Math.max(0, mark.start - start), Math.min(text.length, mark.end - start),
    ])])].sort((a, b) => a - b);
    return edges.slice(0, -1).map((from, index) => {
      const end = edges[index + 1];
      const mark = highlights.findLast(mark => mark.start <= start + from && mark.end >= start + end);
      const wordFrom = Math.max(from, spokenOffset - start);
      const wordEnd = Math.min(end, spokenOffset - start + wordLength);
      const segment = <SpokenText text={text.slice(from, end)} start={wordFrom - from} length={speaking ? wordEnd - wordFrom : 0} />;
      return <Text key={from} style={mark ? { backgroundColor: highlightColors[mark.item.color] } : undefined}
        onPress={mark ? event => {
          event.stopPropagation();
          paragraphTap.current = null;
          if (active.current || audioStatus.playing) pause();
          setDraft({ item: mark.item, existing: true });
          setAnnotationView('edit');
        } : undefined}>{segment}</Text>;
    });
  }

  function skipParagraph(direction: number) {
    const target = paragraphs[activeParagraph + direction];
    if (!target) return;
    if (audio && page) { void jumpToParagraph(page, target); return; }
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

  function changeSleepTimer() {
    sleepConfigured.current = true;
    const next = sleepTimerOptions[(sleepTimerOptions.indexOf(sleepMinutes) + 1) % sleepTimerOptions.length];
    setSleepMinutes(next);
    setSleepDeadline(next ? Date.now() + next * 60_000 : 0);
  }

  function seek(fraction: number) {
    if (audio) {
      if (switchingPart.current || !audioStatus.duration || !Number.isFinite(fraction)) return;
      const duration = syncTest ? test?.audioSeconds ?? audioStatus.duration : audioStatus.duration;
      const seconds = Math.max(0, Math.min(1, fraction)) * duration;
      startedAudio.current = true;
      pdfNavigationDetached.current = false;
      liveSeeked.current = true;
      if (!liveSegmentAtTime(liveSegments.current, seconds) || Math.abs(seconds - audioStatus.currentTime) > 15) {
        liveAnchor.current = undefined;
        liveDiscoveryCues.current = [];
        liveLocalMisses.current = 0;
        liveSwitchPending.current = undefined;
        liveMatchRef.current = undefined;
        setLiveMatch(undefined);
      }
      void audioPlayer.seekTo(seconds).then(() => {
        if (!mounted.current || currentAudioPlayer.current !== audioPlayer) return;
        updateProgress({ audioUri: audio.uri, audioSeconds: seconds });
        void syncLiveAt(seconds);
      }).catch(() => {});
      return;
    }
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
    if (audio) {
      void jumpToChapter(number);
      return;
    }
    if (number === currentNumber) return;
    shouldAutoPlay.current = active.current;
    jumpTo(number);
  }

  function showChapter(next: Page, start: number, index: number) {
    const samePage = pageRef.current?.index === next.index;
    const y = start === 0 ? 0 : samePage ? paragraphY.current.get(`${next.index}:${index}`) : undefined;
    if (!samePage || positionRef.current?.page !== next.index) selectPage(next);
    offset.current = start;
    setSpokenOffset(start);
    setWordLength(0);
    setError('');
    setLoading(false);
    updateProgress({ spokenOffset: start });
    if (y === undefined || (!samePage && start !== 0)) {
      chapterScrollTarget.current = { page: next.index, index };
    } else {
      chapterScrollTarget.current = null;
      const scrollY = Math.max(0, y - 24);
      scroll.current?.scrollTo({ y: scrollY, animated: false });
      updateProgress({ scrollY });
    }
  }

  function chapterOpening(next: Page, title?: string) {
    const normalize = (text: string) => textWords(text).map(word => word.word).join(' ');
    const key = title ? normalize(title) : '';
    let start = 0;
    const blocks = next.text.split('\n\n').map(text => {
      const block = { text, start };
      start += text.length + 2;
      return block;
    }).filter(block => block.text);
    const titles = key ? blocks.filter(block => normalize(block.text) === key) : [];
    return { blocks, heading: titles.length === 1 ? titles[0] : undefined };
  }

  async function jumpToChapter(number: number, title?: string) {
    setShowContents(false);
    if (chapterSeeking.current || switchingPart.current) return;
    chapterSeeking.current = true;
    try {
      const next = pageRef.current?.index === number - 1 ? pageRef.current : await readPage(number - 1);
      if (!mounted.current) return;
      const samePageChapters = (contentsRef.current ?? []).filter(chapter => chapter.page === number);
      const chapterTitle = title ?? (samePageChapters.length === 1 ? samePageChapters[0].title : undefined);
      const { blocks, heading } = chapterOpening(next, chapterTitle);
      const index = heading ? blocks.indexOf(heading) : 0;
      const start = heading?.start ?? 0;
      if (!audio) {
        interrupt();
        setPlayback('idle');
        setNotice('');
      }
      showChapter(next, start, index);
      if (!audio) { chapterSeeking.current = false; return; }
      const opening = samePageChapters.length > 1 && !heading ? [] :
        blocks.slice(index, heading || next.heading ? index + 2 : index + 1).map(block => block.start);
      await seekToPassage(next, opening, false);
    } catch {
      chapterSeeking.current = false;
      setNotice('Could not open that PDF chapter.');
    }
  }

  async function jumpToParagraph(page: Page, paragraph: { text: string; start: number }) {
    if (!audio || chapterSeeking.current || switchingPart.current || !paragraph.text.trim()) return;
    chapterSeeking.current = true;
    await seekToPassage(page, [paragraph.start], true);
  }

  function pressParagraph(event: GestureResponderEvent, page: Page, paragraph: { text: string; start: number }) {
    if (Platform.OS === 'web' && event.type !== 'keyup') {
      const pointer = (event.nativeEvent as unknown as PointerEvent).pointerType;
      if (pointer ? pointer !== 'touch' : !window.matchMedia('(pointer: coarse)').matches) return;
    }
    const previous = paragraphTap.current;
    const time = Date.now();
    // React Native Web delivers keyboard activation as a keyup event.
    if ((Platform.OS === 'web' && event.type === 'keyup') ||
      (previous?.page === page && previous.start === paragraph.start && time - previous.time <= 400)) {
      paragraphTap.current = null;
      void jumpToParagraph(page, paragraph);
      return;
    }
    paragraphTap.current = { page, start: paragraph.start, time };
  }

  const playWebParagraph = useRef<(id: string) => boolean>(() => false);
  playWebParagraph.current = id => {
    if (!page || !audio || !id.startsWith(`narra-audio-paragraph-${page.index}-`)) return false;
    const paragraph = paragraphs.find(item => id === `narra-audio-paragraph-${page.index}-${item.start}`);
    if (!paragraph) return false;
    void jumpToParagraph(page, paragraph);
    return true;
  };
  useEffect(() => {
    if (Platform.OS !== 'web') return;
    function doubleClick(event: MouseEvent) {
      if (!(event.target instanceof Element)) return;
      const paragraph = event.target.closest('[id^="narra-audio-paragraph-"]');
      if (!paragraph || !playWebParagraph.current(paragraph.id)) return;
      event.preventDefault();
      window.getSelection()?.removeAllRanges();
    }
    document.addEventListener('dblclick', doubleClick);
    return () => document.removeEventListener('dblclick', doubleClick);
  }, []);

  async function seekToPassage(next: Page, opening: number[], play: boolean) {
    if (!audio) { chapterSeeking.current = false; return; }
    const fail = (message: string) => {
      if (!play) {
        pdfNavigationDetached.current = true;
        liveMatchRef.current = undefined;
        setLiveMatch(undefined);
        pause();
      }
      chapterSeeking.current = false;
      setNotice(message);
    };
    try {
      const candidates: ChapterAudioTarget[] = [];
      let cueIndex = 0;
      for (const [track, list] of trackCues.entries()) {
        const detected = !syncTest && attachment.parts[track]?.match;
        const openingSegment = detected ? detectedPartSegment(next, detected) : undefined;
        if (openingSegment && !play) candidates.push({ ...openingSegment, part: track });
        const cached = [...(savedParagraphs.current[track] ?? []), ...(liveParagraphs.current[track] ?? [])];
        for (const segment of cached) {
          if ((play ? hasVerifiedParagraphOpening(segment) : segment.firstWordInParagraph === 0) &&
            segment.match.page === next.index && opening.includes(segment.match.start)) {
            candidates.push({ ...segment, part: track });
          }
        }
        const located = list.flatMap((cue, index) => cue.pdfPage === next.index ? [{ cue, index }] : []);
        const direct = paragraphMatchesAtPage(next.index, next.text, located, next.heading ? next.heading.length + 2 : 0);
        for (const [index, cue] of list.entries()) {
          const match = direct.get(index) ?? (!play ? alignment.get(cueIndex + index) : undefined);
          if (!match || match.page !== next.index) continue;
          const wordStart = cue.pdfStart === undefined ? undefined : cue.pdfStart + (next.heading ? next.heading.length + 2 : 0);
          if (play && wordStart !== match.start || !play && wordStart !== undefined && wordStart > match.start + 35) continue;
          candidates.push({ part: track, start: cue.start, end: cue.end, match });
        }
        cueIndex += list.length;
        const segments = track === part ? liveSegments.current : livePartSegments.current.get(tracks[track].uri) ?? [];
        for (const segment of segments) {
          if (!play && segment.confidence >= 0.8 && (segment.firstWordInParagraph ?? Infinity) <= 3) {
            candidates.push({ ...segment, part: track });
          }
        }
      }
      let target = play ? findPreciseParagraphTarget(candidates, next.index, opening[0]) :
        findChapterAudioTarget(candidates, next.index, opening);
      let outsideAudioCoverage = false;
      if (play && !target) {
        const competing = candidates.filter(candidate => candidate.match.page === next.index && candidate.match.start === opening[0]);
        if (competing.length) {
          console.info('[Narra paragraph lookup] Conflicting saved timestamps', JSON.stringify({ page: next.index + 1, offset: opening[0],
            candidates: competing.map(({ part, start }) => ({ part: part + 1, seconds: start })) }));
        } else {
          const result = await lookupUnindexedParagraph(next, opening[0]);
          outsideAudioCoverage = result === 'coverage-gap';
          if (result !== 'coverage-gap') target = result;
        }
        if (!mounted.current || currentAudioPlayer.current !== audioPlayer) {
          chapterSeeking.current = false;
          return;
        }
      }
      if (!target) {
        fail(play ? outsideAudioCoverage ? 'This page falls between the uploaded audio parts. Add the part that contains this passage.' :
          'This paragraph has no confirmed timestamp yet. The Contents icon only marks matched passages in the section.' :
          'Chapter opened. No reliable audiobook timestamp was found, so playback is paused.');
        return;
      }
      const destinationAudio = tracks[target.part];
      const commit = () => {
        offset.current = target.match.start;
        setSpokenOffset(target.match.start);
        setWordLength(0);
        liveSeeked.current = true;
        pdfNavigationDetached.current = false;
        liveAnchor.current = undefined;
        liveSwitchPending.current = undefined;
        liveDiscoveryCues.current = [];
        liveLocalMisses.current = 0;
        liveMatchRef.current = target.match;
        setLiveMatch(target.match);
        liveSegments.current = mergeLiveSegments(liveSegments.current, [{
          start: target.start, end: target.end, match: target.match, confidence: 1, wordCount: 4, anchorCount: 3,
        }], target.start);
        setLiveTimelineVersion(value => value + 1);
        startedAudio.current = true;
        if (play && target.part === part) {
          audioPlayer.setPlaybackRate(rate);
          audioPlayer.play();
        }
        setPlayback(play || audioPlayer.playing ? 'playing' : 'paused');
        updateProgress({ audioUri: destinationAudio.uri, audioSeconds: target.start });
        flushProgress();
        chapterSeeking.current = false;
        setNotice('');
      };
      if (target.part !== part) {
        pendingChapterSeek.current = { done: commit, failed: () => {
          setPlayback('paused');
          fail('Could not seek to that audiobook position.');
        } };
        jumpPart(target.part, target.start, play || audioPlayer.playing);
      } else {
        await waitForAudio();
        await audioPlayer.seekTo(target.start);
        if (mounted.current && currentAudioPlayer.current === audioPlayer) commit();
      }
    } catch {
      fail('Could not seek to that audiobook position.');
    }
  }

  async function lookupUnindexedParagraph(page: Page, offset: number): Promise<ChapterAudioTarget | 'coverage-gap' | undefined> {
    const key = `paragraph-seek-${page.index}-${offset}.json`;
    const stores = tracks.map(track => paragraphSyncFiles(file, track));
    const found: (ParagraphLookupMatch & { part: number })[] = [];
    const reasons: { part: number; source: string; reason: string }[] = [];
    const hints: { index: number; time: number; count: number }[] = [];
    const sampled: { part: number; seconds: number; pdfPages: number[] }[] = [];
    const outsideCoverage = new Set<number>();
    function search(index: number, source: string, cues: Cue[]) {
      const result = matchParagraphTranscript(page.index, page.text, offset, cues);
      for (const match of result.matches) found.push({ ...match, part: index });
      for (const hint of result.hints) hints.push({ ...hint, index });
      if (result.reason) reasons.push({ part: index + 1, source, reason: result.reason });
    }
    function pick() {
      const ranked = found.slice().sort((a, b) => b.confidence - a.confidence || a.start - b.start);
      const best = ranked[0];
      if (!best || ranked.some(other => (other.part !== best.part || Math.abs(other.start - best.start) > 2) &&
        best.confidence - other.confidence < 0.09)) return;
      return best;
    }
    for (const [index, store] of stores.entries()) {
      const cached = store.read<ParagraphLookupMatch & { revision: string; audio: string }>(key);
      if (cached?.revision === pdfRevision && cached.audio === tracks[index].name) found.push({ ...cached, part: index });
    }
    if (found.length) return pick();
    for (const [index, store] of stores.entries()) {
      search(index, 'saved transcript', trackData[index].transcript);
      search(index, 'saved alignment', trackData[index].cues.filter(cue => cue.pdfPage !== undefined));
      for (const name of store.live()) {
        const window = store.read<{ cues?: Cue[] }>(name);
        if (window?.cues?.length) search(index, 'cached audio recognition', window.cues);
      }
    }
    if (!found.length) {
      setNotice('Matching this paragraph to the audiobook…');
      // These locations only select windows to recognize. Seeks always use a timestamp from a matched cue.
      const probes = tracks.flatMap((track, index) => {
        const segments = [...(savedParagraphs.current[index] ?? []), ...(liveParagraphs.current[index] ?? [])];
        const nearby = segments.filter(segment => Math.abs(segment.match.page - page.index) <= 1)
          .sort((a, b) => Math.abs(a.match.page - page.index) - Math.abs(b.match.page - page.index) ||
            Math.abs(a.match.start - offset) - Math.abs(b.match.start - offset))[0];
        const detected = attachment.parts[index]?.match;
        const hint = nearby?.start ?? (detected && Math.abs(detected.page - page.index) <= 1 ? detected.audioStart : undefined);
        const windows = index === part ? [audioPlayer.currentTime, hint] : [hint];
        return windows.flatMap(time => time === undefined ? [] :
          [{ index, uri: track.uri, time, onMatchedPage: time === hint && (nearby?.match.page ?? detected?.page) === page.index }]);
      }).filter((probe, i, all) => all.findIndex(other => other.index === probe.index && Math.abs(other.time - probe.time) < 8) === i);
      probes.sort((a, b) => Number(b.index === part) - Number(a.index === part));
      const orderedProbes = [
        ...probes.filter(probe => probe.onMatchedPage),
        ...hints.sort((a, b) => b.count - a.count).map(hint => ({ ...hint, uri: tracks[hint.index].uri })),
        ...probes,
      ].filter((probe, i, all) => all.findIndex(other => other.index === probe.index && Math.abs(other.time - probe.time) < 8) === i);
      for (const probe of orderedProbes.slice(0, 4)) {
        if (!mounted.current || currentAudioPlayer.current !== audioPlayer) return;
        let session: Awaited<ReturnType<typeof createLiveSync>> | undefined;
        try {
          session = await createLiveSync(probe.uri);
          const recognized: Cue[] = [];
          for (const [time, lookBehind] of [[probe.time, 3], [probe.time + 13, 3], [probe.time, 12]]) {
            const recognition = await session.recognize(time, { duration: 16, lookBehind });
            if (!mounted.current || currentAudioPlayer.current !== audioPlayer) return;
            search(probe.index, 'nearby audio', recognition.cues);
            if (found.some(match => match.part === probe.index)) break;
            for (const cue of recognition.cues) {
              if (!recognized.some(other => Math.abs(other.start - cue.start) < 0.5 &&
                textWords(other.text)[0]?.word === textWords(cue.text)[0]?.word)) recognized.push(cue);
            }
            search(probe.index, 'joined nearby audio windows', recognized);
            if (found.some(match => match.part === probe.index)) break;
          }
        } catch (error) {
          reasons.push({ part: probe.index + 1, source: 'nearby audio', reason: error instanceof Error ? error.message : String(error) });
        } finally { session?.close(); }
      }
    }
    if (!found.length && livePdfIndex.current) {
      const pdf = livePdfIndex.current;
      const starts = attachment.parts.flatMap((entry, index) => entry.match && entry.match.confidence >= 0.8 ?
        [{ index, page: entry.match.page, audioStart: entry.match.audioStart ?? 0 }] : []).sort((a, b) => a.page - b.page);
      const opening = starts.findLast(entry => entry.page <= page.index);
      const searchParts = [...new Set([...(opening ? [opening.index] : []), ...tracks.map((_, index) => index)])];
      for (const index of searchParts) {
        if (found.length || !mounted.current || currentAudioPlayer.current !== audioPlayer) break;
        const detected = starts.find(entry => entry.index === index);
        if (detected && detected.page > page.index + 1 && detected.audioStart < 45) {
          outsideCoverage.add(index);
          continue;
        }
        let session: Awaited<ReturnType<typeof createLiveSync>> | undefined;
        try {
          session = await createLiveSync(tracks[index].uri);
          const duration = await session.duration();
          if (duration) {
            let totalWords = 0;
            const wordPositions = livePages.current.map(source => {
              const start = totalWords;
              totalWords += textWords(source.text).length;
              return start;
            });
            const coordinate = (page: number, start: number) => (wordPositions[page] ?? totalWords) +
              textWords(livePages.current[page]?.text.slice(0, start) ?? '').length;
            const destination = coordinate(page.index, offset);
            let low = { time: detected?.audioStart ?? 0, pdf: coordinate(detected?.page ?? 0, 0) };
            let high = { time: duration, pdf: totalWords };
            for (const segment of [...(savedParagraphs.current[index] ?? []), ...(liveParagraphs.current[index] ?? [])]) {
              const pdf = coordinate(segment.match.page, segment.match.start);
              if (pdf < destination && segment.start >= low.time && segment.start < high.time) low = { time: segment.start, pdf };
              if (pdf > destination && segment.start > low.time && segment.start <= high.time) high = { time: segment.start, pdf };
            }
            const checked: number[] = [];
            for (let attempt = 0; attempt < 9 && !found.length && high.time > low.time; attempt++) {
              if (!mounted.current || currentAudioPlayer.current !== audioPlayer) return;
              const guess = low.time + (high.time - low.time) *
                Math.max(0, Math.min(1, (destination - low.pdf) / Math.max(1, high.pdf - low.pdf)));
              const center = (attempt === 0 ? [duration - 18] : attempt === 1 && !detected ? [18] :
                [guess, (low.time + high.time) / 2, guess - 12, guess + 12,
                guess + 30, guess - 30, low.time, high.time, guess + 60, guess - 60]
                )
                .map(time => Math.max(0, Math.min(duration - 1, time)))
                .find(time => !checked.some(previous => Math.abs(previous - Math.max(0, Math.floor(time - 18))) < 6));
              if (center === undefined) break;
              checked.push(Math.max(0, Math.floor(center - 18)));
              const heard = await session.recognize(center, { duration: 36, lookBehind: 18 });
              search(index, 'section audio search', heard.cues);
              const anchors = alignLiveCuesWithAnchor(pdf, heard.cues).segments.filter(segment =>
                segment.confidence >= 0.8 && segment.anchorCount >= 3);
              sampled.push({ part: index + 1, seconds: heard.windowStart,
                pdfPages: [...new Set(anchors.map(segment => segment.match.page + 1))] });
              if (heard.cues.length) {
                void stores[index].write(`paragraph-live-${Math.round(heard.windowStart * 1000)}.json`,
                  { revision: pdfRevision, cues: heard.cues, segments: preciseParagraphSegments(pdf, heard.cues, true) }).catch(() => {});
              }
              if (found.length) break;
              if (attempt === 0 && anchors.length && anchors.every(anchor => anchor.match.page < page.index - 1)) {
                outsideCoverage.add(index);
                reasons.push({ part: index + 1, source: 'end of audio', reason: 'verified passages end before the requested page' });
                break;
              }
              if (attempt === 1 && !detected && anchors.length && anchors.every(anchor => anchor.match.page > page.index + 1)) {
                outsideCoverage.add(index);
                reasons.push({ part: index + 1, source: 'start of audio', reason: 'verified passages begin after the requested page' });
                break;
              }
              for (const anchor of anchors) {
                if (anchor.start <= low.time || anchor.start >= high.time) continue;
                const position = coordinate(anchor.match.page, anchor.match.start);
                if (position > low.pdf && position < destination) low = { time: anchor.start, pdf: position };
                else if (position >= destination && position < high.pdf) high = { time: anchor.start, pdf: position };
              }
              if (attempt === 0 && anchors.length) {
                const last = anchors.at(-1)!;
                const endPosition = coordinate(last.match.page, last.match.start + last.match.length);
                if (endPosition > destination && last.end <= duration && last.end > low.time && high.time === duration) {
                  high = { time: last.end, pdf: endPosition };
                }
              }
            }
          }
        } catch (error) {
          reasons.push({ part: index + 1, source: 'section audio search', reason: error instanceof Error ? error.message : String(error) });
        } finally { session?.close(); }
      }
    }
    const target = pick();
    if (!target) {
      const gap = outsideCoverage.size === tracks.length;
      console.info('[Narra paragraph lookup] No confirmed timestamp', JSON.stringify({ page: page.index + 1, offset,
        reason: gap ? 'page is outside the verified audio boundaries' :
          found.length ? 'competing matches at different audio positions' : 'no matching timed passage',
        attempts: [...new Map(reasons.map(reason => [JSON.stringify(reason), reason])).values()].slice(0, 24), sampled }));
      return gap ? 'coverage-gap' : undefined;
    }
    await stores[target.part].write(key, { ...target, revision: pdfRevision, audio: tracks[target.part].name })
      .catch(error => console.warn('[Narra paragraph lookup] Could not cache confirmed timestamp', error));
    return target;
  }

  function changeSpeed() {
    if (active.current) pause();
    setRateOverride(speeds[(speeds.indexOf(rate) + 1) % speeds.length]);
    if (audio) audioPlayer.setPlaybackRate(speeds[(speeds.indexOf(rate) + 1) % speeds.length]);
  }

  function jumpPart(index: number, seconds?: number, resume = audioPlayer.playing) {
    const next = tracks[index];
    if (!next || index === part || switchingPart.current) return;
    if (audio && startedAudio.current) updateProgress({ audioUri: audio.uri, audioSeconds: audioPlayer.currentTime });
    const target = seconds ?? positionRef.current?.audioParts?.[next.uri] ?? 0;
    continueAudio.current = resume;
    pendingAudioSeek.current = target;
    switchingPart.current = true;
    audioPlayer.pause();
    startedAudio.current = false;
    pdfNavigationDetached.current = false;
    setWordLength(0);
    lastAudioSave.current = -5;
    flushProgress();
    setPart(index);
  }

  async function playPart(index: number, restart = false) {
    if (switchingPart.current || chapterSeeking.current) return;
    setShowParts(false);
    if (index !== part) { jumpPart(index, restart ? 0 : undefined, true); return; }
    if (!restart || !audio) { void start(); return; }
    try {
      await waitForAudio();
      await audioPlayer.seekTo(0);
      if (currentAudioPlayer.current !== audioPlayer) return;
      pdfNavigationDetached.current = false;
      liveSeeked.current = true;
      liveAnchor.current = undefined;
      liveSwitchPending.current = undefined;
      liveMatchRef.current = undefined;
      setLiveMatch(undefined);
      startedAudio.current = true;
      updateProgress({ audioUri: audio.uri, audioSeconds: 0 });
      flushProgress();
      await start();
    } catch { setNotice('Could not restart this audiobook part.'); }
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

  const leaveReader = () => {
    interrupt();
    flushProgress();
    onBack();
  };
  const readingDock = !fullScreen && narrationEnabled && page && !error && <View style={[s.dock, { backgroundColor: c.card, borderTopColor: c.border, paddingHorizontal: desktop ? 12 : 20 }]}>
      <View accessible accessibilityRole="adjustable" accessibilityLabel={audio ? 'Seek in audiobook' : 'Seek in narration'}
        accessibilityValue={{ min: 0, max: 100, now: Math.round(displayedSeekProgress) }}
        accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
        onAccessibilityAction={event => seek((seekProgress + (event.nativeEvent.actionName === 'increment' ? 5 : -5)) / 100)}
        onLayout={event => { progressWidth.current = event.nativeEvent.layout.width; }}
        onStartShouldSetResponder={() => true}
        onResponderGrant={({ nativeEvent }) => {
          scrubOrigin.current = { local: nativeEvent.locationX, page: nativeEvent.pageX };
          setScrubFraction(scrubAt(nativeEvent.pageX) ?? null);
        }}
        onResponderMove={({ nativeEvent }) => setScrubFraction(scrubAt(nativeEvent.pageX) ?? null)}
        onResponderRelease={({ nativeEvent }) => {
          const fraction = scrubAt(nativeEvent.pageX);
          scrubOrigin.current = null;
          setScrubFraction(null);
          if (fraction !== undefined) seek(fraction);
        }}
        onResponderTerminate={() => { scrubOrigin.current = null; setScrubFraction(null); }}
        style={[{ height: 30, paddingHorizontal: 7, justifyContent: 'center' },
          Platform.OS === 'web' && ({ touchAction: 'none', cursor: 'pointer' } as ViewStyle)]}>
        <View pointerEvents="none" style={{ height: 4, borderRadius: 2, backgroundColor: c.border }}>
          <View style={{ height: 4, borderRadius: 2, width: `${displayedSeekProgress}%`, backgroundColor: c.text }} />
          <View style={{ position: 'absolute', top: -5, left: `${displayedSeekProgress}%`, marginLeft: -7,
            width: 14, height: 14, borderRadius: 7, backgroundColor: c.text }} />
        </View>
      </View>
      <View style={[s.row, { justifyContent: 'space-between' }]}>
        <Pressable accessibilityRole={audio && !syncTest ? 'button' : undefined} accessibilityLabel={audio && !syncTest ? `Choose audiobook part, current part ${part + 1}` : undefined}
          disabled={!audio || syncTest} onPress={() => setShowParts(true)}>
          <Txt kind="mono" size={desktop ? 10 : 11} tone="muted">{audio ? `${formatTime(audioStatus.currentTime)} / ${formatTime(audioDuration)} · Part ${part + 1}` : desktop ? pageTime : `${pageTime} · Page estimate`}</Txt>
        </Pressable>
        <Txt kind="mono" size={desktop ? 10 : 11} tone="muted">{Math.round(progress)}%{desktop ? '' : ' of book'}</Txt>
      </View>
      {!!notice && <Txt size={13} tone="muted" accessibilityLiveRegion="polite">{notice}</Txt>}
      <View style={[s.row, { gap: 0 }]}>
        <View style={[s.center, { flex: 1, minHeight: 44 }]}>
          <Txt kind="mono" size={11} tone="muted">{rate}×</Txt>
        </View>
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
    </View>;
  return <>
    {!plainText && !failure.current && <PdfWebView file={file} ref={extractor} onMessage={receive} />}
    {player ? <View style={{ flex: 1, flexDirection: desktop ? 'row' : 'column' }}>
      {desktopNavigation}
      <View style={{ flex: 1, minWidth: 0 }}><AudiobookPlayer file={file} info={playerInfo} title={bookName || title.replace(/_+/g, ' ')}
      subtitle={audio && tracks.length > 1 ? `Part ${part + 1} of ${tracks.length}` :
        chapter ? `Chapter ${chapterIndex + 1} · ${chapter.title}` : page ? `Page ${currentNumber} of ${page.pageCount}` : ''}
      paragraph={audio && !liveMatch ? 'Listening for a matching passage…' : paragraphs[activeParagraph]?.text}
      transcript={page?.text ?? ''}
      wordStart={spokenOffset} wordLength={wordLength} paragraphStart={paragraphs[activeParagraph]?.start ?? 0}
      fraction={audio ? Math.min(1, audioStatus.currentTime / ((syncTest ? test?.audioSeconds : audioStatus.duration) || 1)) : page?.text.length ? Math.min(1, spokenOffset / page.text.length) : 0}
      duration={audio ? (syncTest ? test?.audioSeconds ?? 0 : audioStatus.duration) : pageSeconds}
      rate={rate} voice={audio ? 'Imported audio' : preferences.voice?.name ?? 'System Voice'} recorded={!!audio}
      sleep={sleepMinutes ? `${sleepMinutes} min` : 'Sleep off'} loading={loading} error={error} notice={notice} playing={playback === 'playing'}
      previous={tracks.length > 1 && !syncTest ? part > 0 : currentNumber > 1}
      next={tracks.length > 1 && !syncTest ? part + 1 < tracks.length : Boolean(page && currentNumber < page.pageCount)}
      onBack={leaveReader} onBookmark={togglePlayerBookmark}
      onParts={audio && !syncTest ? () => setShowParts(true) : undefined}
      onPlay={playback === 'playing' ? pause : () => void start()}
      onRead={() => { restoreScroll.current = positionRef.current; setPlayer(false); }}
      onPrevious={() => tracks.length > 1 && !syncTest ? jumpPart(part - 1) : playerJump((chapter && chapter.page < currentNumber ? chapter.page : previousChapter?.page) ?? currentNumber - 1)}
      onNext={() => tracks.length > 1 && !syncTest ? jumpPart(part + 1) : playerJump(nextChapter?.page ?? currentNumber + 1)} onSeek={seek} onSpeed={changeSpeed}
      onVoice={() => { if (active.current) pause(); onPickVoice(); }}
      onSleep={changeSleepTimer} /></View></View> : <View style={{ flex: 1, flexDirection: desktop ? 'row' : 'column' }}>
    {desktop && !fullScreen && <View style={{ width: desktopRailWidth, backgroundColor: c.card, borderRightWidth: 1, borderRightColor: c.border }}>
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 16, gap: 12 }}>
        <View style={s.row}><Icon name="auto-stories" size={22} /><Txt kind="serifStrong" size={21}>Narra</Txt></View>
        <Pressable accessibilityRole="button" onPress={leaveReader} style={[s.row, { minHeight: 38 }]}>
          <Icon name="arrow-back" size={17} /><Txt size={13}>Book Details</Txt>
        </Pressable>
        {!!contents?.length && <View style={{ gap: 4 }}>
          <Txt kind="serifStrong" size={20}>Chapters</Txt>
          {contents.map((entry, index) => <Pressable key={index} accessibilityRole="button" accessibilityState={{ selected: chapterIndex === index }}
            onPress={() => void jumpToChapter(entry.page, entry.title)} style={{ padding: 8, borderRadius: 8, backgroundColor: chapterIndex === index ? c.raised : 'transparent' }}>
            <Txt kind={chapterIndex === index ? 'strong' : 'body'} size={13} tone={chapterIndex === index ? 'text' : 'muted'} lines={2}>{index + 1}. {entry.title}</Txt>
          </Pressable>)}
        </View>}
      </ScrollView>
      {readingDock}
    </View>}
    <View style={{ flex: 1, minWidth: 0, minHeight: 0 }}>
    {fullScreen && <StatusBar hidden />}
    {!fullScreen && <View style={[s.header, { borderBottomWidth: 1, borderBottomColor: c.border }]}>
      {!desktop && <IconButton name="arrow-back" label="Back" onPress={leaveReader} />}
      <View style={[s.copy, { alignItems: desktop ? 'flex-start' : 'center' }]}>
        <Txt kind="serif" size={21} lines={1}>{bookName || title.replace(/_+/g, ' ')}</Txt>
        {page && <Txt kind="mono" size={11} tone="muted">Page {currentNumber} of {page.pageCount} · {Math.round(progress)}%</Txt>}
      </View>
      <IconButton name={narrationEnabled ? 'volume-up' : 'volume-off'} label={narrationEnabled ? 'Turn narration off' : 'Turn narration on'} onPress={toggleNarration} />
      <IconButton name="edit-note" label="Highlights and notes" onPress={() => { if (active.current) pause(); setAnnotationView('list'); }} />
      <IconButton name="toc" label="Contents and page navigation" disabled={!page} onPress={() => { setPageInput(String(currentNumber)); setShowContents(true); }} />
    </View>}
    <ScrollView ref={scroll} key={page?.index} contentInsetAdjustmentBehavior="never"
      onLayout={event => { viewport.current.height = event.nativeEvent.layout.height; }}
      contentContainerStyle={[s.content, { padding: 24, paddingTop: 24, gap: 18, width: '100%', maxWidth: desktop ? 720 : 620, alignSelf: 'center' },
      fullScreen && { paddingBottom: 78 }]} style={{ flex: 1 }}
      onContentSizeChange={() => {
        const saved = restoreScroll.current;
        if (!loading && saved && page?.index === saved.page) {
          restoreScroll.current = null;
          viewport.current.y = saved.scrollY;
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
        viewport.current.y = Math.max(0, event.nativeEvent.contentOffset.y);
        if (!loading && page && draggedPage.current === page.index && positionRef.current?.page === page.index) {
          updateProgress({ scrollY: Math.max(0, event.nativeEvent.contentOffset.y) });
        }
      }}>
      {loading ? <ActivityIndicator accessibilityLabel="Extracting page text" color={c.text} /> : error ?
        <Txt tone="error">{error}</Txt> :
        page && <>
          <View style={{ gap: 6, ...(audio && page.heading && liveMatch?.page === page.index && liveMatch.start === 0 && playback !== 'idle'
            ? { backgroundColor: 'rgba(216,182,76,0.14)', borderRadius: 8 } : {}) }} onLayout={event => {
            if (!page.heading) return;
            const y = event.nativeEvent.layout.y;
            paragraphY.current.set(page.index + ':0', y);
            scrollToPassage(0, y);
          }}>
            <Txt kind="mono" size={11} tone="muted" style={{ letterSpacing: 1.4, textTransform: 'uppercase' }}>{chapter ? `Chapter ${chapterIndex + 1}` : `Page ${currentNumber}`}</Txt>
            {(page.heading || (chapter?.page === currentNumber && chapter.title)) &&
              <Pressable disabled={!audio || !page.heading}
                nativeID={audio && page.heading ? `narra-audio-paragraph-${page.index}-0` : undefined}
                onPress={event => { if (page.heading) pressParagraph(event, page, { text: page.heading, start: 0 }); }}
                accessibilityRole={audio && page.heading ? 'button' : undefined}
                accessibilityLabel={audio && page.heading ? `Play from ${page.heading}` : undefined}>
                <Txt kind="serif" size={35} selectable>{page.heading ? renderPassage(page.heading, 0, narrationEnabled) : chapter?.title}</Txt>
              </Pressable>}
          </View>
          {paragraphs.map((paragraph, index) => {
            const highlighted = playback !== 'idle' && (audio ? liveMatch?.page === page.index : narrationEnabled) && activeParagraph === index;
            if (index === 0 && page.heading) return null;
            // Follow the paragraph after the narration card changes the layout.
            const follow = highlighted && playback === 'playing';
            return <Pressable key={`${paragraph.start}:${follow}`}
              nativeID={audio ? `narra-audio-paragraph-${page.index}-${paragraph.start}` : undefined}
              disabled={!audio}
              accessibilityRole={audio ? 'button' : undefined}
              accessibilityLabel={audio ? `Play from paragraph ${index + 1}` : undefined}
              accessibilityHint={audio ? 'Double-tap to play the matching audiobook passage' : undefined}
              onAccessibilityTap={audio ? () => void jumpToParagraph(page, paragraph) : undefined}
              onPress={audio ? event => pressParagraph(event, page, paragraph) : undefined}
              onLayout={event => {
              const { y, height } = event.nativeEvent.layout;
              paragraphY.current.set(`${page.index}:${index}`, y);
              scrollToPassage(index, y);
              if (follow && viewport.current.height > 0) {
                const visibleTop = viewport.current.y;
                const visibleBottom = visibleTop + viewport.current.height - (fullScreen ? 60 : 12);
                if (y >= visibleTop && y + height <= visibleBottom) return;
                const scrollY = Math.max(0, y < visibleTop || height > visibleBottom - visibleTop - 24
                  ? y - 24 : y + height - (visibleBottom - visibleTop));
                draggedPage.current = null;
                scroll.current?.scrollTo({ y: scrollY, animated: true });
              }
            }}
              style={highlighted ? { borderRadius: 8, padding: 12, paddingLeft: 9, borderLeftWidth: 3,
                borderLeftColor: '#D8B64C', backgroundColor: 'rgba(216,182,76,0.14)', gap: 4 } : undefined}>
              {highlighted && <View style={s.row}><Icon name="graphic-eq" size={16} /><Txt kind="mono" size={10} tone="muted">{playback === 'playing' ? 'NARRATING' : 'PAUSED'}</Txt></View>}
              <Txt kind="serif" size={23} style={{ lineHeight: 33 }} selectable>
                {renderPassage(paragraph.text, paragraph.start, highlighted)}
              </Txt>
            </Pressable>;
          })}
          {!page.text && <Txt tone="muted">This page has no selectable text. Scanned pages need OCR.</Txt>}
          <View style={[s.row, s.between, { borderTopWidth: 1, borderTopColor: c.border, paddingTop: 14 }]}>
            <Button secondary icon="chevron-left" label={previousChapter ? 'Prev. ch.' : 'Prev. page'} disabled={currentNumber === 1}
              onPress={() => previousChapter ? void jumpToChapter(previousChapter.page) : jumpTo(currentNumber - 1)} />
            <Txt kind="mono" size={10} tone="muted">{chapter ? `${chapterIndex + 1} of ${contents?.length}` : `${currentNumber} / ${page.pageCount}`}</Txt>
            {currentNumber === page.pageCount ?
              <Button secondary icon="check" label={isFinished(positionRef.current) ? 'Finished' : 'Finish book'}
                disabled={isFinished(positionRef.current) || playback === 'playing'} onPress={finishBook} /> :
              <Button secondary icon="chevron-right" label={nextChapter ? 'Next ch.' : 'Next page'}
                onPress={() => nextChapter ? void jumpToChapter(nextChapter.page) : jumpTo(currentNumber + 1)} />}
          </View>
        </>}
    </ScrollView>
    {(!desktop || fullScreen) && readingDock}
    {fullScreen && <View style={{ position: 'absolute', right: 16, bottom: 12, borderRadius: 24, borderWidth: 1, flexDirection: 'row', alignItems: 'center',
      borderColor: c.border, backgroundColor: c.card, zIndex: 1 }}>
      {page && !loading && !error && <Txt kind="mono" size={11} tone="muted" style={{ paddingLeft: 14 }}>{pageTime} · {Math.round(progress)}%</Txt>}
      <IconButton name={narrationEnabled ? 'volume-up' : 'volume-off'} label={narrationEnabled ? 'Turn narration off' : 'Turn narration on'} onPress={toggleNarration} />
      <IconButton name="close-fullscreen" label="Exit full-screen reading" onPress={() => setFullScreen(false)} />
    </View>}
    </View></View>}
    <Modal visible={showParts} presentationStyle="pageSheet" animationType="slide" onRequestClose={() => setShowParts(false)}>
      <SafeAreaView style={{ flex: 1, backgroundColor: c.bg }}>
        <View style={s.header}><Txt kind="serif" size={25}>Audiobook Parts</Txt><Button secondary label="Done" onPress={() => setShowParts(false)} /></View>
        <FlatList data={attachment.parts} keyExtractor={entry => entry.name} contentContainerStyle={s.content}
          renderItem={({ item, index }) => <View style={[s.row, { gap: 8, minHeight: 48 }]}>
            <View style={s.copy}>
              <Txt lines={1}>{index + 1}. {item.label ?? item.name}</Txt>
              <Txt size={11} tone="muted">{index === part ? 'Current part' : item.match ? `PDF page ${item.match.page + 1}` : 'Start unchecked or uncertain'}</Txt>
            </View>
            <IconButton name="play-arrow" label={`Play part ${index + 1}`} onPress={() => void playPart(index)} />
            <IconButton name="replay" label={`Restart part ${index + 1}`} onPress={() => void playPart(index, true)} />
          </View>} />
      </SafeAreaView>
    </Modal>
    <Modal visible={showContents} presentationStyle="pageSheet" animationType="slide" onRequestClose={() => setShowContents(false)}>
      <SafeAreaView style={{ flex: 1, backgroundColor: c.bg }}>
        <View style={s.header}><Txt kind="serif" size={25}>Contents</Txt><Button secondary label="Done" onPress={() => setShowContents(false)} /></View>
        <View style={[s.row, { paddingHorizontal: 20, paddingVertical: 8 }]}>
          <Txt>Go to page</Txt>
          <TextInput keyboardType="number-pad" accessibilityLabel="Page number" value={pageInput} onChangeText={setPageInput} selectTextOnFocus
            style={{ minWidth: 64, minHeight: 44, backgroundColor: c.card, color: c.text, textAlign: 'center', borderRadius: 8 }} />
          <Button secondary label="Go" disabled={!Number.isInteger(Number(pageInput)) || Number(pageInput) < 1 || Number(pageInput) > pageCount.current} onPress={() => jumpTo(Number(pageInput))} />
        </View>
        {contentsAudioParts.size > 0 && <View style={[s.row, { gap: 6, paddingHorizontal: 20, paddingBottom: 8 }]}>
          <Icon name="headphones" size={14} color={c.muted} />
          <Txt size={11} tone="muted">Some passages matched · Press a paragraph twice to play</Txt>
        </View>}
        <FlatList data={contents ?? []} extraData={contentsAudioParts} keyExtractor={(item, index) => `${item.page}:${index}`} contentContainerStyle={{ paddingHorizontal: 20 }}
          ListEmptyComponent={<Txt tone="muted" size={13} style={{ paddingVertical: 14 }}>{contents ? 'This PDF has no embedded chapter list.' : 'Loading chapter list…'}</Txt>}
          renderItem={({ item }) => {
            const parts = contentsAudioParts.get(item.page);
            return <Pressable accessibilityRole="button"
              accessibilityHint={parts ? `Matched audiobook passages in ${parts.length === 1 ? 'part' : 'parts'} ${parts.join(', ')}` : undefined}
              onPress={() => void jumpToChapter(item.page, item.title)}
              style={[s.row, s.between, { paddingVertical: 14, borderTopWidth: 1, borderTopColor: c.border }]}>
              <View style={s.copy}><Txt>{item.title}</Txt></View>
              {parts && <View style={[s.row, { gap: 4 }]}>
                <Icon name="headphones" size={15} color={c.muted} />
                <Txt kind="mono" size={10} tone="muted">{parts.length > 3 ? `${parts.length} parts` : parts.join(', ')}</Txt>
              </View>}
              <Txt kind="mono" size={11} tone="muted">{item.page}</Txt>
            </Pressable>;
          }} />
      </SafeAreaView>
    </Modal>
    <Modal visible={!!annotationView} presentationStyle="pageSheet" animationType="slide" onRequestClose={() => setAnnotationView(undefined)}>
      {annotationView === 'select' && page ?
        <PassageSelection first={page} count={page.pageCount} readPage={readPage}
          onClose={() => setAnnotationView('list')} onChoose={createAnnotation} /> :
        annotationView === 'edit' && draft ?
          <AnnotationEditor key={draft.item.id} {...draft} onClose={() => setAnnotationView('list')}
            onSaved={() => { refreshAnnotations(); setAnnotationView('list'); }} /> :
          <HighlightsNotes items={annotations} onClose={() => setAnnotationView(undefined)}
            onOpen={openAnnotation} onEdit={item => { setDraft({ item, existing: true }); setAnnotationView('edit'); }}
            onSelect={page?.text && !loading ? () => setAnnotationView('select') : undefined} />}
    </Modal>
  </>;
}

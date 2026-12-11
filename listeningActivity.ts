import { File, Paths } from 'expo-file-system';
import { writeAsStringAsync } from 'expo-file-system/legacy';

export type ListeningSession = {
  id: number; name: string; title: string; startedAt: number; firstPage: number; rate: number;
  days: Record<string, number>; chapters: { day: string; page: number }[];
};
type Activity = { goal: number; sessions: ListeningSession[] };
export const MAX_LISTENING_SESSIONS = 100;
const activityFile = () => new File(Paths.document, 'listening-activity.json');
let cache: Activity | undefined;
let writing: Promise<unknown> = Promise.resolve();

export function dayKey(date: Date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

export function getListeningActivity() {
  if (cache) return cache;
  try {
    const file = activityFile();
    if (file.exists) {
      const value = JSON.parse(file.textSync());
      if (Array.isArray(value.sessions)) {
        const sessions = [...value.sessions].sort((a, b) => b.startedAt - a.startedAt).slice(0, MAX_LISTENING_SESSIONS);
        cache = { sessions, goal: Number.isFinite(value.goal) && value.goal > 0 ? value.goal : 30 };
        if (sessions.length !== value.sessions.length) void saveActivity(cache).catch(() => {});
        return cache;
      }
    }
  } catch {
    // An unreadable history shouldn't prevent narration or opening the library.
  }
  return cache = { goal: 30, sessions: [] };
}

function saveActivity(next: Activity) {
  cache = { ...next, sessions: [...next.sessions].sort((a, b) => b.startedAt - a.startedAt).slice(0, MAX_LISTENING_SESSIONS) };
  const snapshot = JSON.stringify(cache);
  writing = writing.catch(() => {}).then(() => writeAsStringAsync(activityFile().uri, snapshot));
  return writing;
}

export function setListeningGoal(goal: number) {
  return saveActivity({ ...getListeningActivity(), goal });
}

export function replaceListeningActivity(activity: { goal: number; sessions: ListeningSession[] }) {
  return saveActivity(activity);
}

export function createListeningTracker(name: string, title: string, rate: number) {
  let session: ListeningSession | undefined;
  let chunk: { startedAt: number; chapterPage?: number } | undefined;
  let checkpoint: ReturnType<typeof setInterval> | undefined;
  let dirty = false;

  function account() {
    if (!chunk || !session) return;
    const end = Date.now();
    let cursor = chunk.startedAt;
    while (cursor < end) {
      const date = new Date(cursor);
      const day = dayKey(date);
      const nextDay = new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1).getTime();
      const until = Math.min(end, nextDay);
      session.days[day] = (session.days[day] ?? 0) + until - cursor;
      const page = chunk.chapterPage;
      if (page !== undefined && !session.chapters.some(chapter => chapter.day === day && chapter.page === page)) {
        session.chapters.push({ day, page });
      }
      dirty = true;
      cursor = until;
    }
    chunk.startedAt = end;
  }

  function save() {
    account();
    if (!dirty || !session) return;
    const current = getListeningActivity();
    const snapshot = { ...session, days: { ...session.days }, chapters: [...session.chapters] };
    const sessions = current.sessions.some(item => item.id === snapshot.id)
      ? current.sessions.map(item => item.id === snapshot.id ? snapshot : item)
      : [snapshot, ...current.sessions];
    dirty = false;
    void saveActivity({ ...current, sessions }).catch(() => { dirty = true; });
  }

  function end() {
    account();
    chunk = undefined;
  }

  return {
    begin(page: number, chapterPage?: number) {
      end();
      const startedAt = Date.now();
      if (!session) {
        const id = getListeningActivity().sessions.reduce((max, item) => Math.max(max, item.id + 1), startedAt);
        session = { id, name, title, rate, startedAt, firstPage: page, days: {}, chapters: [] };
      }
      chunk = { startedAt, chapterPage };
      checkpoint ??= setInterval(save, 12_000);
    },
    end,
    close() {
      end();
      clearInterval(checkpoint);
      save();
    },
  };
}

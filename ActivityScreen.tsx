import type { File } from 'expo-file-system';
import { useContext, useState, type ReactNode } from 'react';
import { Alert, Pressable, ScrollView, View } from 'react-native';
import { loadBookInfo } from './bookInfo';
import { Cover } from './BookScreens';
import { dayKey, getListeningActivity, setListeningGoal, type ListeningSession } from './listeningActivity';
import { Card, Icon, IconButton, Section, styles as s, Theme, Txt, useDesktopLayout } from './ui';

const periods = ['This Week', '30 Days', 'All Time'] as const;
const offsetDay = (offset: number) => {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() - offset);
};
const duration = (ms: number) => {
  const minutes = Math.floor(ms / 60_000);
  if (!minutes) return ms >= 1000 ? `${Math.floor(ms / 1000)}s` : '0m';
  const hours = Math.floor(minutes / 60);
  return hours ? `${hours}h ${minutes % 60}m` : `${minutes}m`;
};
const sessionTime = (session: ListeningSession) => Object.values(session.days).reduce((total, ms) => total + ms, 0);

export default function ActivityScreen({ books, onListen, renderHeader }: {
  books: File[]; onListen: (file: File, page: number) => void; renderHeader: (action: ReactNode) => ReactNode;
}) {
  const c = useContext(Theme);
  const desktop = useDesktopLayout();
  const [{ sessions, goal }, setActivity] = useState(getListeningActivity);
  const [period, setPeriod] = useState<(typeof periods)[number]>('This Week');
  const [selectedDay, setSelectedDay] = useState(0);
  const [filter, setFilter] = useState<string | null>(null);
  const [filterOpen, setFilterOpen] = useState(false);
  const [showAllSessions, setShowAllSessions] = useState(false);
  const today = dayKey(offsetDay(0));
  const cutoff = period === 'This Week' ? dayKey(offsetDay(6)) : period === '30 Days' ? dayKey(offsetDay(29)) : '';
  const byDay = new Map<string, number>();
  const chapters = new Set<string>();
  let total = 0;
  let weightedSpeed = 0;
  const history = sessions.flatMap(session => {
    let inPeriod = 0;
    for (const [day, ms] of Object.entries(session.days)) {
      byDay.set(day, (byDay.get(day) ?? 0) + ms);
      if (day >= cutoff) inPeriod += ms;
    }
    if (!inPeriod) return [];
    total += inPeriod;
    weightedSpeed += inPeriod * session.rate;
    for (const chapter of session.chapters) if (chapter.day >= cutoff) chapters.add(`${session.name}:${chapter.page}`);
    return [session];
  });
  const booksByName = new Map(books.map(file => [file.name, file]));
  const filterOptions = [...new Map(history.map(session => [session.name, session.title]))];
  const daily = Array.from({ length: 7 }, (_, i) => {
    const offset = 6 - i;
    const date = offsetDay(offset);
    return { date, offset, ms: byDay.get(dayKey(date)) ?? 0 };
  });
  const selected = daily.find(day => day.offset === selectedDay) ?? daily[6];
  const maxDay = Math.max(goal * 60_000, ...daily.map(day => day.ms));
  const metGoal = daily.filter(day => day.ms >= goal * 60_000).length;
  let streak = 0;
  let streakOffset = (byDay.get(today) ?? 0) >= goal * 60_000 ? 0 : 1;
  while ((byDay.get(dayKey(offsetDay(streakOffset))) ?? 0) >= goal * 60_000) {
    streak += 1;
    streakOffset += 1;
  }
  const firstDay = [...byDay.keys()].sort()[0];
  const calendarDay = (key: string) => Date.parse(`${key}T00:00:00Z`);
  const elapsedDays = firstDay ? Math.max(1, (calendarDay(today) - calendarDay(firstDay)) / 86_400_000 + 1) : 1;
  const averageDays = period === 'This Week' ? 7 : period === '30 Days' ? 30 : elapsedDays;
  const filteredHistory = history.filter(session => !filter || session.name === filter);
  const visibleHistory = showAllSessions ? filteredHistory : filteredHistory.slice(0, 5);

  async function updateGoal(minutes: number) {
    try {
      await setListeningGoal(minutes);
      setActivity(getListeningActivity());
    } catch {
      Alert.alert('Could not save your listening goal');
    }
  }

  const pill = { paddingHorizontal: 10, borderRadius: 18, borderWidth: 1, borderColor: c.border, backgroundColor: c.raised };
  return <>
    {renderHeader(
      <Pressable accessibilityRole="button" accessibilityLabel={`Change daily goal, currently ${goal} minutes`}
        onPress={() => Alert.alert('Daily listening goal', undefined, [15, 30, 60].map(minutes => ({
          text: `${minutes} minutes`, onPress: () => void updateGoal(minutes),
        })).concat([{ text: 'Cancel', onPress: () => {} }]))}
        style={[s.row, pill, { minHeight: 44, gap: 5 }]}>
        <Icon name="flag" size={15} /><Txt kind="mono" size={11}>Goal {goal}m</Txt>
      </Pressable>
    )}
    <ScrollView style={{ flex: 1 }} contentContainerStyle={[s.content, { gap: 17, paddingTop: 8 }]}>
      <View style={{ flexDirection: 'row', padding: 4, borderRadius: 24, borderWidth: 1, borderColor: c.border, backgroundColor: c.raised,
        width: desktop ? 320 : '100%', alignSelf: desktop ? 'flex-end' : 'stretch' }}>
        {periods.map(option => <Pressable key={option} accessibilityRole="tab" accessibilityState={{ selected: period === option }}
          onPress={() => { setPeriod(option); setFilter(null); setShowAllSessions(false); }} style={[s.center, { flex: 1, minHeight: 36, borderRadius: 20,
            backgroundColor: period === option ? c.border : 'transparent' }]}>
          <Txt kind={period === option ? 'strong' : 'body'} tone={period === option ? 'text' : 'muted'} size={12}>{option}</Txt>
        </Pressable>)}
      </View>
      <View style={desktop ? s.desktopColumns : { gap: 17 }}>
      <View style={desktop && { flex: 5, minWidth: 0 }}><Card>
        <View style={[s.row, s.between]}>
          <Txt tone="muted" size={13}>Time Listened</Txt>
          <View style={[s.row, pill, { gap: 4, paddingVertical: 4 }]}>
            <Icon name="local-fire-department" size={14} /><Txt kind="mono" size={10}>{streak}d streak</Txt>
          </View>
        </View>
        <Txt kind="serifStrong" size={37} style={{ marginTop: -8 }}>{duration(total)}</Txt>
        <View style={[s.row, { borderTopWidth: 1, borderTopColor: c.border, paddingTop: 12 }]}>
          {[['Daily Avg', duration(total / averageDays)], ['Chapters', String(chapters.size)],
            ['Avg Speed', total ? `${(weightedSpeed / total).toFixed(2)}×` : '—']].map(([label, value]) =>
            <View key={label} style={s.copy}><Txt size={11} tone="muted">{label}</Txt><Txt kind="mono" size={13}>{value}</Txt></View>)}
        </View>
      </Card></View>
      <View style={desktop && { flex: 7, minWidth: 0 }}><Card>
        <Section compact title="Daily Rhythm" detail={`${selected.offset === 0 ? 'Today' : selected.date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })} · ${duration(selected.ms)}`} />
        <View style={[s.row, { alignItems: 'flex-end', gap: 6 }]}>
          {daily.map(({ date, ms, offset }) => <Pressable key={offset} onPress={() => setSelectedDay(offset)}
            accessibilityRole="button" accessibilityLabel={`${date.toLocaleDateString()}, ${duration(ms)} listened`}
            accessibilityState={{ selected: offset === selectedDay }} style={{ flex: 1, alignItems: 'center', gap: 5 }}>
            <View style={{ height: 94, width: '100%', justifyContent: 'flex-end' }}>
              <View style={{ height: Math.max(4, Math.round(ms / maxDay * 94)), borderRadius: 4,
                backgroundColor: offset === selectedDay ? c.text : ms ? c.muted : c.border }} />
            </View>
            <Txt kind="mono" size={10} tone="muted">{date.toLocaleDateString(undefined, { weekday: 'short' }).slice(0, 1)}</Txt>
          </Pressable>)}
        </View>
        <View style={[s.row, s.between, { borderTopWidth: 1, borderTopColor: c.border, paddingTop: 10 }]}>
          <Txt size={11} tone="muted">Last 7 days</Txt>
          <Txt kind="mono" size={10} tone="muted">{metGoal}/7 met {goal}m goal</Txt>
        </View>
      </Card></View>
      </View>
      <View style={s.stack}>
        <View style={[s.row, s.between]}><Section compact title="Recent Sessions" />
          <Pressable accessibilityRole="button" accessibilityLabel="Filter sessions by book" accessibilityState={{ expanded: filterOpen }}
            onPress={() => setFilterOpen(!filterOpen)} style={[s.row, pill, { minHeight: 36, maxWidth: '46%', gap: 5 }]}>
            <Icon name="filter-list" size={15} /><Txt size={11} lines={1} style={{ flexShrink: 1 }}>{filterOptions.find(([name]) => name === filter)?.[1] ?? 'All Books'}</Txt>
          </Pressable>
        </View>
        {filterOpen && <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }}>
          {([[null, 'All Books'], ...filterOptions] as [string | null, string][]).map(([name, title]) =>
            <Pressable key={name ?? 'all'} accessibilityRole="button" accessibilityState={{ selected: filter === name }}
              onPress={() => { setFilter(name); setFilterOpen(false); setShowAllSessions(false); }} style={[s.center, pill, { minHeight: 36, maxWidth: 190, backgroundColor: filter === name ? c.border : c.raised }]}>
              <Txt size={11} lines={1}>{title}</Txt>
            </Pressable>)}
        </ScrollView>}
        {filteredHistory.length ? <View style={desktop ? [s.grid, { gap: 12 }] :
          { backgroundColor: c.card, borderColor: c.border, borderWidth: 1, borderRadius: 12 }}>
          {visibleHistory.map((session, index) => {
            const file = booksByName.get(session.name);
            const date = new Date(session.startedAt);
            const chapter = session.chapters[0]?.page;
            return <View key={session.id} style={[s.row, { padding: 10, borderTopColor: c.border, borderTopWidth: index ? 1 : 0 },
              desktop && { width: '49%', borderRadius: 12, borderColor: c.border, backgroundColor: c.card, borderWidth: 1 }]}>
              {file ? <Cover book={file} info={loadBookInfo(file)} width={37} /> : <Icon name="menu-book" size={24} color={c.muted} />}
              <View style={s.copy}><Txt kind="serifStrong" size={17} lines={2}>{session.title}</Txt>
                <Txt kind="mono" size={10} tone="muted">{chapter ? `Chapter starts on p. ${chapter}` : `Page ${session.firstPage + 1}`} · {duration(sessionTime(session))} · {date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}</Txt>
              </View>
              {file && <IconButton name="play-arrow" label={`Replay session from ${session.title}`} onPress={() => onListen(file, session.firstPage)} />}
            </View>;
          })}
        </View> : <Card><Txt tone="muted" size={13}>Your listening sessions will appear here after you play an audiobook.</Txt></Card>}
        {filteredHistory.length > 5 && <Pressable accessibilityRole="button" accessibilityState={{ expanded: showAllSessions }}
          onPress={() => setShowAllSessions(!showAllSessions)} style={[s.center, pill, { minHeight: 42 }]}>
          <Txt kind="strong" size={13}>{showAllSessions ? 'Show Less' : 'See More'}</Txt>
        </Pressable>}
      </View>
    </ScrollView>
  </>;
}

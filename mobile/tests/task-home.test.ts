import {
  getHomeGreeting,
  getHomeHeadline,
  HOME_RECOMMENDATIONS,
  chooseHomeRecommendations,
  recentHomeTasks,
} from '../src/lib/task-home';
import { HOME_GREETINGS } from '../src/lib/task-home-copy';
import {
  unreadTaskIds,
  loadTaskReads,
  markTaskRead,
} from '../src/store/task-reads';
import type { SessionSummary } from '../src/types';
import AsyncStorage from '@react-native-async-storage/async-storage';

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest'),
);
const now = Date.parse('2026-11-05T08:00:00Z');
const task = (
  id: string,
  hours: number,
  extra: Partial<SessionSummary> = {},
): SessionSummary => ({
  sessionId: id,
  title: id,
  cwd: '/work',
  status: 'idle',
  isDefaultWorkspace: true,
  updatedAt: new Date(now - hours * 3_600_000).toISOString(),
  ...extra,
});

it('keeps unread tasks regardless of age, excludes archived tasks and limits the result to five', () => {
  const sessions = [
    task('old-unread', 24),
    task('old', 4),
    task('archived', 0, { archivedAt: 'yes' }),
    ...Array.from({ length: 6 }, (_, i) => task(`recent-${i}`, i / 10)),
  ];
  const recent = recentHomeTasks(
    sessions,
    new Set(['old-unread', 'archived']),
    now,
  );
  expect(recent.map(item => item.sessionId)).toEqual([
    'old-unread',
    'recent-0',
    'recent-1',
    'recent-2',
    'recent-3',
  ]);
  expect(sessions).toHaveLength(9);
});
it('uses the three-hour activity boundary and ignores invalid or future timestamps', () => {
  expect(
    recentHomeTasks(
      [
        task('edge', 3),
        task('outside', 3.01),
        task('future', -1),
        task('invalid', 1, { updatedAt: 'bad' }),
      ],
      new Set(),
      now,
    ).map(item => item.sessionId),
  ).toEqual(['edge']);
});
it('chooses three different illustrated suggestions', () => {
  const batch = chooseHomeRecommendations();
  expect(new Set(batch.map(item => item.id)).size).toBe(3);
  expect(new Set(batch.map(item => item.cover)).size).toBe(3);
  expect(batch.every(item => HOME_RECOMMENDATIONS.includes(item))).toBe(true);
});

it.each([
  [0, 2],
  [4, 2],
  [5, 8],
  [10, 8],
  [11, 12],
  [13, 12],
  [14, 16],
  [17, 16],
  [18, 20],
  [22, 20],
  [23, 2],
])('uses the correct local time period at hour %i', (hour, referenceHour) => {
  const localTime = new Date(2026, 10, 6, hour).getTime();
  const referenceTime = new Date(2026, 10, 6, referenceHour).getTime();
  expect(getHomeHeadline(localTime)).toBe(getHomeHeadline(referenceTime));
});
it('uses different greetings for all five time periods', () => {
  const greetings = [2, 8, 12, 16, 20].map(hour =>
    getHomeHeadline(new Date(2026, 10, 6, hour).getTime()),
  );
  expect(new Set(greetings).size).toBe(5);
});
it('keeps a greeting stable within its time period', () => {
  const start = new Date(2026, 10, 6, 5).getTime();
  const end = new Date(2026, 10, 6, 10, 59, 59).getTime();
  expect(getHomeHeadline(start)).toBe(getHomeHeadline(end));
  expect(getHomeHeadline(start)).toBe(getHomeHeadline(start));
  expect(getHomeGreeting(start)).toEqual(getHomeGreeting(end));
});

it('provides 20 headlines per period and 10 distinct subtitles per headline', () => {
  expect(HOME_GREETINGS).toHaveLength(5);
  for (const period of HOME_GREETINGS) {
    expect(period.greetings).toHaveLength(20);
    for (const greeting of period.greetings) {
      expect(greeting.subtitles).toHaveLength(10);
      expect(new Set(greeting.subtitles).size).toBe(10);
      expect(
        greeting.subtitles.every(subtitle => subtitle.trim().length > 0),
      ).toBe(true);
    }
  }
});

it.each([2, 8, 12, 16, 20])(
  'keeps the subtitle paired with its headline at hour %i',
  hour => {
    const greeting = getHomeGreeting(new Date(2026, 10, 6, hour).getTime());
    const copy = HOME_GREETINGS.map(period =>
      period.greetings.find(entry => entry.headline === greeting.headline),
    ).find(entry => entry !== undefined);
    expect(copy).toBeDefined();
    expect(copy!.subtitles).toContain(greeting.subtitle);
  },
);

it.each([0, 0.999999])(
  'selects a complete headline/subtitle pair at random boundary %f',
  randomValue => {
    const random = jest.spyOn(Math, 'random').mockReturnValue(randomValue);
    try {
      jest.isolateModules(() => {
        const isolated = jest.requireActual<
          typeof import('../src/lib/task-home')
        >('../src/lib/task-home');
        for (const period of HOME_GREETINGS) {
          const greeting = isolated.getHomeGreeting(
            new Date(2026, 10, 6, period.startHour).getTime(),
          );
          const entry =
            randomValue === 0
              ? period.greetings[0]
              : period.greetings[period.greetings.length - 1];
          expect(greeting.headline).toBe(entry.headline);
          expect(greeting.subtitle).toBe(
            randomValue === 0
              ? entry.subtitles[0]
              : entry.subtitles[entry.subtitles.length - 1],
          );
        }
      });
    } finally {
      random.mockRestore();
    }
  },
);

it('unread means a newer revision than the last read cursor, not a running or waiting status', () => {
  const sessions = [
    task('read', 1),
    task('updated', 1),
    task('baseline', 4),
    task('archived', 0, { archivedAt: 'yes' }),
  ];
  expect([
    ...unreadTaskIds(sessions, {
      baseline: now - 2 * 3_600_000,
      read: { read: now },
    }),
  ]).toEqual(['updated']);
});
it('persists read cursors within each account/device scope and never moves them backwards', async () => {
  const scope = 'https://example.test#user-a#machine-a';
  await AsyncStorage.setItem(
    `task.reads.v1.${scope}`,
    JSON.stringify({ baseline: now - 86_400_000, read: {} }),
  );
  await loadTaskReads(scope);
  await markTaskRead(scope, 'session-a', now);
  await markTaskRead(scope, 'session-a', now - 1000);
  await new Promise<void>(resolve => setTimeout(resolve, 0));
  const raw = await AsyncStorage.getItem(`task.reads.v1.${scope}`);
  expect(JSON.parse(raw!)).toEqual({
    baseline: now - 86_400_000,
    read: { 'session-a': now },
  });
  expect(
    await AsyncStorage.getItem(
      'task.reads.v1.https://example.test#user-b#machine-a',
    ),
  ).toBeNull();
});

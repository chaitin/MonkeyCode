import {
  getHomeGreeting,
  getHomeHeadline,
  recentHomeTasks,
} from '../src/lib/task-home';
import {
  HOME_RECOMMENDATIONS,
  chooseHomeRecommendations,
} from '../src/lib/task-home-recommendations';
import { HOME_GREETINGS } from '../src/lib/task-home-copy';
import {
  turnEnded,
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

it('keeps only tasks updated within three hours, newest first, and limits the result to five', () => {
  const sessions = [
    task('old', 4),
    task('archived', 0, { archivedAt: 'yes' }),
    ...Array.from({ length: 6 }, (_, i) => task(`recent-${i}`, i / 10)),
  ];
  const recent = recentHomeTasks(sessions, now);
  expect(recent.map(item => item.sessionId)).toEqual([
    'recent-0',
    'recent-1',
    'recent-2',
    'recent-3',
    'recent-4',
  ]);
  expect(sessions).toHaveLength(8);
});
it('orders by update time regardless of read state', () => {
  const sessions = [
    task('older-unread', 2.5, { status: 'idle' }),
    task('newer-read', 0.2, { status: 'idle' }),
  ];
  expect(recentHomeTasks(sessions, now).map(item => item.sessionId)).toEqual([
    'newer-read',
    'older-unread',
  ]);
});it('excludes subagent sessions from recent tasks', () => {
  const sessions = [
    task('child', 0, { parent: { sessionId: 'parent', toolCallId: 'c1' } }),
    task('parent', 1),
  ];
  expect(
    recentHomeTasks(sessions, now).map(item => item.sessionId),
  ).toEqual(['parent']);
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

it('keeps the suggestion pool varied and directly usable', () => {
  // 内置推荐池只增不减：少于 200 条说明有内容被误删
  expect(HOME_RECOMMENDATIONS.length).toBeGreaterThanOrEqual(200);
  expect(new Set(HOME_RECOMMENDATIONS.map(item => item.id)).size).toBe(
    HOME_RECOMMENDATIONS.length,
  );
  for (const cover of ['report', 'travel', 'data'] as const) {
    expect(
      HOME_RECOMMENDATIONS.filter(item => item.cover === cover).length,
    ).toBeGreaterThanOrEqual(3);
  }
  for (const item of HOME_RECOMMENDATIONS) {
    expect(item.title.trim()).not.toBe('');
    expect(item.category.trim()).not.toBe('');
    // 每条都自带参数，点开就能产出结果；用平实的请求语气，不喊「直接」「不用再问我」
    expect(item.prompt).not.toContain('直接');
    expect(item.prompt).not.toContain('不用再问我');
    expect(item.prompt).not.toMatch(/先问|先确认|先跟我确认/);
    expect(item.title).not.toContain('直接');
    expect(item.prompt.trim().length).toBeGreaterThan(40);
  }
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

it('只把「至少一轮已结束」的会话算成有新动态，运行中与刚建的都不算', () => {
  const sessions = [
    // 已经结束一轮的三种收尾都算：正常完成、被中断、出错都要让用户知道
    task('idle', 1, { status: 'idle' }),
    task('interrupted', 1, { status: 'interrupted' }),
    task('error', 1, { status: 'error' }),
    // 还在跑：中途 updatedAt 往前走只是过程，不算新动态
    task('running', 1, { status: 'running' }),
    // 刚建出来没跑过，没有可看的结果
    task('created', 1, { status: 'created' }),
  ];
  expect([
    ...unreadTaskIds(sessions, {
      baseline: now - 2 * 3_600_000,
      read: {},
    }),
  ]).toEqual(['idle', 'interrupted', 'error']);
});

it('轮次结束才出现未读：同一个会话在运行中不亮，收尾后才亮', () => {
  const reads = { baseline: now - 2 * 3_600_000, read: {} };
  expect([
    ...unreadTaskIds([task('live', 0.1, { status: 'running' })], reads),
  ]).toEqual([]);
  // 结束时刻的 updatedAt 通常就是运行中最后那个时间；状态一变就该亮
  expect([
    ...unreadTaskIds([task('live', 0.1, { status: 'idle' })], reads),
  ]).toEqual(['live']);
});

it('别的端已读的时刻也会压掉本机未读，与本机游标取更晚的那个', () => {
  const reads = { baseline: now - 2 * 3_600_000, read: {} };
  // updatedAt = now（这一轮刚结束），用 readAt 早于/晚于它来区分
  const session = (readAt?: string) =>
    task('shared', 0, {
      status: 'idle',
      ...(readAt ? { readAt } : {}),
    });
  // 别处看过更新的一轮：本机没看过也不再标未读
  expect([
    ...unreadTaskIds([session(new Date(now + 60_000).toISOString())], reads),
  ]).toEqual([]);
  // 别处只看到更早的一轮：最新一轮仍然算未读
  expect([
    ...unreadTaskIds([session(new Date(now - 60_000).toISOString())], reads),
  ]).toEqual(['shared']);
  // 本机游标更晚时以本机为准：不会被一条更旧的 readAt 顶回去
  expect([
    ...unreadTaskIds([session(new Date(now - 60_000).toISOString())], {
      baseline: now - 2 * 3_600_000,
      read: { shared: now + 60_000 },
    }),
  ]).toEqual([]);
  // 旧运行时没有这个字段：行为与只有本机游标时完全一致
  expect([...unreadTaskIds([session()], reads)]).toEqual(['shared']);
});

it('turnEnded 只认三个结束态，running 与 created 都不算', () => {
  expect(turnEnded('idle')).toBe(true);
  expect(turnEnded('interrupted')).toBe(true);
  expect(turnEnded('error')).toBe(true);
  expect(turnEnded('running')).toBe(false);
  expect(turnEnded('created')).toBe(false);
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

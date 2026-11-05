import {
  HOME_HEADLINE,
  HOME_HEADLINES,
  HOME_RECOMMENDATIONS,
  chooseHomeRecommendations,
  recentHomeTasks,
} from '../src/lib/task-home';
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
it('chooses three different illustrated suggestions and a valid launch headline', () => {
  const batch = chooseHomeRecommendations();
  expect(new Set(batch.map(item => item.id)).size).toBe(3);
  expect(new Set(batch.map(item => item.cover)).size).toBe(3);
  expect(batch.every(item => HOME_RECOMMENDATIONS.includes(item))).toBe(true);
  expect(HOME_HEADLINES).toContain(HOME_HEADLINE);
});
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

/** Time-aware home greetings and recent tasks shared by native page roots; 推荐文案见 task-home-recommendations.ts。 */
import type { SessionSummary } from '../types';

import { HOME_GREETINGS } from './task-home-copy';

// Share random variants across native page roots; ordinary renders stay stable.
const headlineVariant = Math.random();
const subtitleVariant = Math.random();

/** Resolve paired copy against the phone's local time, including overnight. */
export function getHomeGreeting(now: number = Date.now()): {
  headline: string;
  subtitle: string;
} {
  const hour = new Date(now).getHours();
  const period = HOME_GREETINGS.find(({ startHour, endHour }) =>
    startHour < endHour
      ? hour >= startHour && hour < endHour
      : hour >= startHour || hour < endHour,
  )!;
  const greeting =
    period.greetings[Math.floor(headlineVariant * period.greetings.length)];
  return {
    headline: greeting.headline,
    subtitle:
      greeting.subtitles[
        Math.floor(subtitleVariant * greeting.subtitles.length)
      ],
  };
}

export function getHomeHeadline(now: number = Date.now()): string {
  return getHomeGreeting(now).headline;
}
export const RECENT_TASK_WINDOW_MS = 3 * 60 * 60 * 1000;
export const RECENT_TASK_LIMIT = 5;

/**
 * 近期任务：三小时内有更新、未归档、非子会话，按更新时间从新到旧取前五条。
 *
 * 排序只看时间，不看未读——未读是「我有没有看过」的状态，不该把一条
 * 早就结束的任务顶到刚聊过的任务前面。
 */
export function recentHomeTasks(
  sessions: readonly SessionSummary[],
  now: number,
): SessionSummary[] {
  return sessions
    .filter(task => {
      if (task.archivedAt) return false;
      // 子会话不是独立任务：它从父会话的子任务面板进入
      if (task.parent) return false;
      const age = now - Date.parse(task.updatedAt);
      return age >= 0 && age <= RECENT_TASK_WINDOW_MS;
    })
    .sort(
      (a, b) =>
        (Date.parse(b.updatedAt) || 0) - (Date.parse(a.updatedAt) || 0),
    )
    .slice(0, RECENT_TASK_LIMIT);
}

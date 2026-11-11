/** Time-aware home greetings and launch suggestions shared by native page roots. */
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

export function recentHomeTasks(
  sessions: readonly SessionSummary[],
  unread: ReadonlySet<string>,
  now: number,
): SessionSummary[] {
  return sessions
    .filter(task => {
      if (task.archivedAt) return false;
      // 子会话不是独立任务：它从父会话的子任务面板进入
      if (task.parent) return false;
      const age = now - Date.parse(task.updatedAt);
      return (
        unread.has(task.sessionId) || (age >= 0 && age <= RECENT_TASK_WINDOW_MS)
      );
    })
    .sort(
      (a, b) =>
        Number(unread.has(b.sessionId)) - Number(unread.has(a.sessionId)) ||
        (Date.parse(b.updatedAt) || 0) - (Date.parse(a.updatedAt) || 0),
    )
    .slice(0, RECENT_TASK_LIMIT);
}

export interface HomeRecommendation {
  id: string;
  title: string;
  category: string;
  cover: 'report' | 'travel' | 'data';
  prompt: string;
}

export const HOME_RECOMMENDATIONS: readonly HomeRecommendation[] = [
  {
    id: 'weekly',
    title: '把一周的忙碌，整理成周报',
    category: '写作',
    cover: 'report',
    prompt:
      '帮我把本周工作记录整理成周报，先让我提供材料，提炼进展、问题和下周计划。',
  },
  {
    id: 'kyoto',
    title: '安排一个京都周末',
    category: '旅行',
    cover: 'travel',
    prompt: '帮我规划一个京都周末行程，先和我确认日期、预算和偏好。',
  },
  {
    id: 'sales',
    title: '让销售表格自己说话',
    category: '分析',
    cover: 'data',
    prompt: '帮我分析一份销售表格，先让我提供文件，找出趋势并制作清晰的图表。',
  },
  {
    id: 'monthly',
    title: '做一份清楚好读的月度总结',
    category: '写作',
    cover: 'report',
    prompt: '帮我起草月度工作总结，先让我提供工作记录，提取成果和未完成事项。',
  },
  {
    id: 'slow-trip',
    title: '做一份不赶路的京都攻略',
    category: '旅行',
    cover: 'travel',
    prompt: '帮我做一份节奏宽松的京都旅行攻略，先确认出行时间、天数和兴趣。',
  },
  {
    id: 'budget',
    title: '看看这个月，钱都花在哪',
    category: '分析',
    cover: 'data',
    prompt: '帮我整理本月开销并制作分类图表，先确认数据来源，不自行读取账户。',
  },
  {
    id: 'meeting',
    title: '从会议记录里，捞出待办',
    category: '办公',
    cover: 'report',
    prompt:
      '帮我整理会议记录，提取结论、待办、负责人和截止时间，缺失信息标注待确认。',
  },
  {
    id: 'travel-budget',
    title: '给下一趟旅行算笔账',
    category: '旅行',
    cover: 'travel',
    prompt: '帮我制定旅行预算，先确认目的地、日期、人数和出行方式。',
  },
  {
    id: 'growth',
    title: '从数据里，找找增长机会',
    category: '分析',
    cover: 'data',
    prompt:
      '帮我分析业务数据中的增长机会，先确认指标定义与数据范围，并区分事实和假设。',
  },
];

export function chooseHomeRecommendations(): HomeRecommendation[] {
  // One cover from each category keeps a batch varied; Fisher–Yates randomizes order.
  const selected = (['report', 'travel', 'data'] as const).map(cover => {
    const options = HOME_RECOMMENDATIONS.filter(task => task.cover === cover);
    return options[Math.floor(Math.random() * options.length)];
  });
  for (let i = selected.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [selected[i], selected[j]] = [selected[j], selected[i]];
  }
  return selected;
}
export const LAUNCH_RECOMMENDATIONS = chooseHomeRecommendations();

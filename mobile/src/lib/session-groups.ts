/**
 * [INPUT]: 依赖 src/types 的 SessionSummary 与 src/lib/time 的本机自然日工具。
 * [OUTPUT]: 按时间分组 groupSessionsByDay()、置顶任务拆分 pinnedSessions() / unpinnedSessions()；保留旧的按项目分组 groupSessions()。
 * [POS]: 任务列表的分组与排序规则；页面只负责把分组渲染出来。
 * [PROTOCOL]: 分组互斥——同一个会话只出现在一组里，删条件会出现重复行；
 *             边界按本机时区的自然日/自然周/自然月切，不按 UTC，也不按「24 小时」时间窗。
 */

import { startOfLocalDay } from './time';
import type { SessionSummary } from '../types';
import { t } from '../i18n';

/* ---------------- 按时间分组（当前实现） ---------------- */

/** 分组种类，数组顺序就是列表顺序。 */
export type SessionDayKind =
  | 'today'
  | 'yesterday'
  | 'week'
  | 'lastWeek'
  | 'month'
  | 'earlier';

export interface SessionDayGroup {
  kind: SessionDayKind;
  /**
   * 分组名：今天 / 昨天 / 本周 / 上周 / 这个月 / 很久以前。
   *
   * 取值函数而非字符串：分组结果常被 useMemo 缓存，写死字符串会让标题停在缓存那一刻的语言。
   */
  title: () => string;
  /** 右侧计数，例如「4 个任务」 */
  caption: string;
  /**
   * 首次渲染时是否收起。
   *
   * 只有「更早」默认收起：它通常是最长的一组，全部展开会把真正在用的
   * 本周与今天挤到屏幕外。用户手动展开后不再回到收起态（状态在页面里）。
   */
  defaultCollapsed: boolean;
  sessions: SessionSummary[];
}

/** 分组标题。用取值函数而不是常量：常量会在模块加载时定下文案，切语言不跟着变。 */
export const DAY_GROUP_TITLE: Record<SessionDayKind, () => string> = {
  today: () => t('groups.today'),
  yesterday: () => t('groups.yesterday'),
  week: () => t('groups.week'),
  lastWeek: () => t('groups.lastWeek'),
  month: () => t('groups.month'),
  earlier: () => t('groups.earlier'),
};

const DAY_ORDER: readonly SessionDayKind[] = [
  'today',
  'yesterday',
  'week',
  'lastWeek',
  'month',
  'earlier',
];

/**
 * 时间戳解析。
 *
 * 解析失败返回 0：这类数据通常是服务端缺字段，按「很久以前」处理，
 * 落到「更早」组的末尾，而不是让整行消失。
 */
function timeOf(session: SessionSummary): number {
  const value = Date.parse(session.updatedAt);
  return Number.isNaN(value) ? 0 : value;
}

/** 组内排序：更新时间倒序。 */
function sortByUpdatedDesc(sessions: SessionSummary[]): SessionSummary[] {
  return [...sessions].sort((a, b) => timeOf(b) - timeOf(a));
}

/**
 * 置顶任务：跨项目统一排在最前。
 *
 * 与桌面端侧栏同口径：归档或子会话即使带着 pinned 也不算，
 * 组内仍按 updatedAt 倒序，让刚用过的置顶任务排在前面。
 */
export function pinnedSessions(
  sessions: readonly SessionSummary[],
): SessionSummary[] {
  return sortByUpdatedDesc(
    sessions.filter(
      session => session.pinned && !session.archivedAt && !session.parent,
    ),
  );
}

/**
 * 去掉置顶任务，供项目与时间分组使用。
 *
 * 必须和 pinnedSessions() 配对：侧栏把置顶单列一组，其余分组若还带着
 * 同一条会话，列表里就会出现两行一样的任务。
 */
export function unpinnedSessions(
  sessions: readonly SessionSummary[],
): SessionSummary[] {
  return sessions.filter(
    session => !(session.pinned && !session.archivedAt && !session.parent),
  );
}

/**
 * 本周起点。
 *
 * 按中文习惯以周一为一周的第一天，不跟系统的 firstDayOfWeek 走：
 * 同一个人换台机器，「本周」的范围不该跟着变。
 */
export function startOfLocalWeek(at: number): number {
  const date = new Date(startOfLocalDay(at));
  // getDay() 周日是 0、周一是 1；换算成「距离本周一几天」
  const offset = (date.getDay() + 6) % 7;
  return new Date(
    date.getFullYear(),
    date.getMonth(),
    date.getDate() - offset,
  ).getTime();
}

/** 本月起点。 */
export function startOfLocalMonth(at: number): number {
  const date = new Date(at);
  return new Date(date.getFullYear(), date.getMonth(), 1).getTime();
}

/**
 * 把会话按「今天 / 昨天 / 本周 / 上周 / 本月 / 更早」分组。
 *
 * 规则：
 * 1. 归档的会话（archivedAt 有值）直接丢弃，不参与任何分组；
 * 2. 子会话（parent 有值）同样丢弃：它们从父会话的子任务面板进入，不是独立任务；
 * 3. 边界按本机时区：今天 00:00、昨天 00:00、本周一 00:00、
 *    上周一 00:00、本月 1 日 00:00；
 * 4. 判定是从上往下「第一个命中即止」，所以组与组严格互斥——
 *    本月 1 日落在本周里时它属于「本周」，「本周」优先，不会同时出现在两处；
 *    「上周」同理优先于「本月」，所以跨月的那一周不会被拆到两组；
 * 5. 组内按 updatedAt 倒序；空组不返回，组顺序固定。
 *
 * 这里刻意不按 pinned 提前：原型的分组语义是「什么时候做的」，
 * 一条置顶的旧任务被拉到今天的组里会让分组名说谎。置顶由
 * pinnedSessions() 在页面层单独拆成一组，不混进时间分组。
 *
 * @param sessions 原始会话列表，顺序不敏感
 * @param now 当前时间（毫秒），默认取本机时间；测试用它固定各个边界
 */
export function groupSessionsByDay(
  sessions: SessionSummary[],
  now: number = Date.now(),
): SessionDayGroup[] {
  const startToday = startOfLocalDay(now);
  const today = new Date(startToday);
  /*
    用 Date 构造器做「减一天」：跨月、跨年、夏令时都由运行时按本机时区算，
    手写 `startToday - 24h` 在夏令时切换那两天会把边界错开一小时。
  */
  const startYesterday = new Date(
    today.getFullYear(),
    today.getMonth(),
    today.getDate() - 1,
  ).getTime();
  const startWeek = startOfLocalWeek(now);
  /*
    上周起点：从本周一往前推 7 天。
    用 Date 构造器减日期而不是减 7*24h，夏令时那两天不会错开一小时。
  */
  const weekStart = new Date(startWeek);
  const startLastWeek = new Date(
    weekStart.getFullYear(),
    weekStart.getMonth(),
    weekStart.getDate() - 7,
  ).getTime();
  const startMonth = startOfLocalMonth(now);

  const buckets: Record<SessionDayKind, SessionSummary[]> = {
    today: [],
    yesterday: [],
    week: [],
    lastWeek: [],
    month: [],
    earlier: [],
  };

  for (const session of sessions) {
    if (session.archivedAt) continue;
    /*
      子代理会话不进任务列表：它属于父会话的子任务面板和工具卡，
      和桌面端侧栏同一口径，否则列表里会多出一堆读不懂的「子任务」行。
    */
    if (session.parent) continue;
    const at = timeOf(session);
    if (at >= startToday) buckets.today.push(session);
    else if (at >= startYesterday) buckets.yesterday.push(session);
    else if (at >= startWeek) buckets.week.push(session);
    else if (at >= startLastWeek) buckets.lastWeek.push(session);
    else if (at >= startMonth) buckets.month.push(session);
    else buckets.earlier.push(session);
  }

  return DAY_ORDER.flatMap<SessionDayGroup>(kind => {
    const items = sortByUpdatedDesc(buckets[kind]);
    if (items.length === 0) return [];
    return [
      {
        kind,
        title: () => DAY_GROUP_TITLE[kind](),
        // 「+ 箭头」由页面画；这里只给文字，避免把布局塞进纯函数
        caption: t('groups.taskCount', { count: items.length }),
        defaultCollapsed: kind === 'earlier',
        sessions: items,
      },
    ];
  });
}

/* ---------------- 按项目分组（已废弃，暂时保留导出） ---------------- */

/** 旧分组类型。@deprecated 随 groupSessions 一起删除。 */
export type SessionGroupKind = 'recent' | 'project' | 'loose';

export interface SessionGroup {
  kind: SessionGroupKind;
  /** 分组标题：recent/loose 是固定文案，project 是项目名 */
  title: string;
  /** 右侧计数文案，例如「3 个会话」；recent 组不显示 */
  caption?: string;
  /** project 组的完整路径，同时用作列表 key */
  cwd?: string;
  sessions: SessionSummary[];
}

export interface GroupOptions {
  /** 「最近任务」最多放几条 */
  recentLimit?: number;
}

/**
 * 「最近任务」最多放几条。
 *
 * @deprecated 按天分组不再需要条数上限，仅为旧调用点保留。
 */
export const RECENT_LIMIT = 3;

/**
 * 旧分组标题。
 *
 * @deprecated 页面已改用 DAY_GROUP_TITLE。
 */
export const GROUP_TITLE = {
  recent: 'recent',
  loose: 'loose',
} as const;

/**
 * 从 cwd 取项目名。
 *
 * 服务端同时存在 `/a/b/repo` 与 `C:\work\repo` 两种写法，
 * 所以两种分隔符都要认，不能只用 `split('/')`。
 */
export function projectName(cwd: string): string {
  const trimmed = cwd.trim().replace(/[\\/]+$/, '');
  if (!trimmed) return '';
  const parts = trimmed.split(/[\\/]/);
  const last = parts[parts.length - 1] ?? '';
  return isNoiseSegment(last) ? '' : last;
}

/**
 * 判断路径末段是不是「不是项目名」的目录。
 *
 * 会话工作目录常常落在 `~/.monkeyai/chats/chat-<uuid>` 这类程序生成的目录里，
 * 直接把它当项目名显示，列表里就会出现一列 `chat-ac3cbcdb-48dc-41cd-a…`：
 * 既读不出是什么项目，又挤掉了真正有用的时间与状态。
 *
 * 命中时返回空串，元信息里就不显示这一段（分隔点也跟着不出现）。
 */
export function isNoiseSegment(name: string): boolean {
  if (!name) return true;
  // chat-<uuid>、session-<uuid> 这类运行时目录
  if (/^(chat|session|tmp|temp)[-_][0-9a-f]{8}/i.test(name)) return true;
  // 裸 uuid（可能带花括号）
  if (/^\{?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\}?$/i.test(name)) return true;
  return false;
}

/**
 * 旧的「最近任务 / 项目 / 不在项目里」三组切分。
 *
 * @deprecated 任务列表已改为 groupSessionsByDay()，这里只为兼容旧测试与
 * 尚未迁移的调用点保留；新代码不要再用。
 */
export function groupSessions(
  sessions: SessionSummary[],
  options: GroupOptions = {},
): SessionGroup[] {
  const limit = options.recentLimit ?? RECENT_LIMIT;

  const sorted = [...sessions]
    .filter(session => !session.archivedAt && !session.parent)
    .sort((a, b) => {
      if (Boolean(a.pinned) !== Boolean(b.pinned)) return a.pinned ? -1 : 1;
      return timeOf(b) - timeOf(a);
    });

  const recent: SessionSummary[] = [];
  const rest: SessionSummary[] = [];

  // sorted 已经排好序（置顶 → 时间倒序），顺着走一遍就是优先级顺序
  for (const session of sorted) {
    if (session.status === 'running' || recent.length < limit) recent.push(session);
    else rest.push(session);
  }

  const groups: SessionGroup[] = [];
  if (recent.length > 0) {
    groups.push({ kind: 'recent', title: GROUP_TITLE.recent, sessions: recent });
  }

  // 项目分组：按 cwd 聚合，组内保持时间倒序，组之间按「最新一条」排
  const byCwd = new Map<string, SessionSummary[]>();
  const loose: SessionSummary[] = [];
  for (const session of rest) {
    const cwd = session.cwd.trim();
    if (session.isDefaultWorkspace || !cwd) {
      loose.push(session);
      continue;
    }
    const bucket = byCwd.get(cwd);
    if (bucket) bucket.push(session);
    else byCwd.set(cwd, [session]);
  }

  const projects = [...byCwd.entries()].sort((a, b) => {
    const latestA = Math.max(...a[1].map(timeOf));
    const latestB = Math.max(...b[1].map(timeOf));
    return latestB - latestA;
  });

  for (const [cwd, items] of projects) {
    const name = projectName(cwd) || cwd;
    groups.push({
      kind: 'project',
      title: name,
      caption: t('groups.sessionCount', { count: items.length }),
      cwd,
      sessions: items,
    });
  }

  if (loose.length > 0) {
    groups.push({
      kind: 'loose',
      title: GROUP_TITLE.loose,
      sessions: loose,
    });
  }

  return groups;
}

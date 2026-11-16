/**
 * [INPUT]: 依赖 src/lib/session-groups 的纯函数。
 * [OUTPUT]: 覆盖按天分组的自然日边界、组顺序、组内排序、归档过滤与项目名提取。
 * [POS]: 任务列表分组的回归；边界错一天会让「今天」组吞掉昨天的任务。
 * [PROTOCOL]: 时间一律用「本机时区」构造再转 ISO，测试才能在任何时区跑通；
 *             改了分组规则要同步 src/components/SessionRow.tsx 的行结构。
 */

import { installLocales } from '../src/i18n/locales';
import { setLocale } from '../src/i18n';
import {
  DAY_GROUP_TITLE,
  groupSessions,
  groupSessionsByDay,
  isNoiseSegment,
  projectName,
  startOfLocalMonth,
  startOfLocalWeek,
} from '../src/lib/session-groups';
import type { SessionSummary } from '../src/types';

/** 本机时区的时间戳，避免用 UTC 字符串让「自然日」取决于运行环境。 */
function local(y: number, month: number, day: number, hour = 12, minute = 0): string {
  return new Date(y, month - 1, day, hour, minute, 0, 0).toISOString();
}

/** 基准时间：2026-10-27（周二）中午，本机时区。 */
const NOW = new Date(2026, 9, 27, 12, 0, 0, 0).getTime();

/** 同一周的周五中午：用来验证「本周」里还有周二到周四。 */
const NOW_FRI = new Date(2026, 9, 30, 12, 0, 0, 0).getTime();

function session(overrides: Partial<SessionSummary> = {}): SessionSummary {
  return {
    sessionId: 'a',
    title: '会话',
    cwd: '/data/dev/projects/app',
    updatedAt: local(2026, 10, 27, 9),
    status: 'idle',
    isDefaultWorkspace: false,
    ...overrides,
  };
}

function ids(group: { sessions: SessionSummary[] } | undefined): string[] {
  return group ? group.sessions.map(item => item.sessionId) : [];
}

// 文案来自 i18n；这组断言写的是简中原文。
beforeAll(() => {
  installLocales();
});
beforeEach(() => {
  setLocale('zh-CN');
});

describe('projectName', () => {
  it('取路径最后一段', () => {
    expect(projectName('/data/dev/projects/monkeyai-app')).toBe('monkeyai-app');
  });

  it('兼容 Windows 反斜杠', () => {
    expect(projectName('C:\\work\\repo')).toBe('repo');
  });

  it('忽略结尾的分隔符', () => {
    expect(projectName('/a/b/repo/')).toBe('repo');
    expect(projectName('C:\\work\\repo\\')).toBe('repo');
  });

  it('空路径返回空串，由调用方省略项目段', () => {
    expect(projectName('')).toBe('');
    expect(projectName('/')).toBe('');
    expect(projectName('   ')).toBe('');
  });

  it('运行时目录不当项目名：末段是 chat-<uuid> 时省略整段', () => {
    // 实测：~/.monkeyai/chats/chat-<uuid> 在列表里会变成一列读不懂的 id
    expect(projectName('/home/u/.monkeyai/chats/chat-ac3cbcdb-48dc-41cd-a1b2-1234567890ab')).toBe('');
    expect(projectName('/var/tmp/session-1a2b3c4d')).toBe('');
  });

  it('裸 uuid 目录也省略', () => {
    expect(projectName('/data/ce21ba10-f182-4452-8a0f-46748a6e1268')).toBe('');
    expect(projectName('/data/{ce21ba10-f182-4452-8a0f-46748a6e1268}')).toBe('');
  });

  it('isNoiseSegment 与 projectName 的判定一致', () => {
    expect(isNoiseSegment('chat-ac3cbcdb-48dc-41cd-a1b2-1234567890ab')).toBe(true);
    expect(isNoiseSegment('monkeyai-app')).toBe(false);
    expect(isNoiseSegment('')).toBe(true);
  });

  it('看起来像但其实是项目名的目录保留', () => {
    expect(projectName('/data/chats-app')).toBe('chats-app');
    expect(projectName('/data/mychat-abc')).toBe('mychat-abc');
    expect(projectName('/data/chat-svc')).toBe('chat-svc');
  });
});

describe('groupSessionsByDay 分组', () => {
  it('空列表返回空数组', () => {
    expect(groupSessionsByDay([])).toEqual([]);
  });

  it('今天 / 昨天 / 本周 / 上周 / 本月 / 更早 六组齐全且顺序固定', () => {
    const items = [
      session({ sessionId: 'today', updatedAt: local(2026, 10, 30, 9) }),
      session({ sessionId: 'yesterday', updatedAt: local(2026, 10, 29, 20) }),
      session({ sessionId: 'week', updatedAt: local(2026, 10, 27, 20) }),
      session({ sessionId: 'month', updatedAt: local(2026, 10, 12, 20) }),
      session({ sessionId: 'earlier', updatedAt: local(2026, 9, 20, 20) }),
    ];
    const groups = groupSessionsByDay(items, NOW_FRI);
    expect(groups.map(group => group.kind)).toEqual([
      'today',
      'yesterday',
      'week',
      'month',
      'earlier',
    ]);
    // title 是取值函数，这里取出实际有效的标题。
    expect(groups.map(group => group.title())).toEqual([
      DAY_GROUP_TITLE.today(),
      DAY_GROUP_TITLE.yesterday(),
      DAY_GROUP_TITLE.week(),
      DAY_GROUP_TITLE.month(),
      DAY_GROUP_TITLE.earlier(),
    ]);
    expect(groups.map(ids)).toEqual([['today'], ['yesterday'], ['week'], ['month'], ['earlier']]);
  });

  it('条数文案是「N 个任务」，供组头右侧直接显示', () => {
    const items = [
      session({ sessionId: 'a1', updatedAt: local(2026, 10, 27, 9) }),
      session({ sessionId: 'a2', updatedAt: local(2026, 10, 27, 8) }),
    ];
    expect(groupSessionsByDay(items, NOW)[0].caption).toBe('2 个任务');
  });

  it('只有「更早」默认收起', () => {
    const items = [
      session({ sessionId: 't', updatedAt: local(2026, 10, 27, 9) }),
      session({ sessionId: 'e', updatedAt: local(2026, 9, 1, 9) }),
    ];
    const groups = groupSessionsByDay(items, NOW);
    expect(groups.map(group => [group.kind, group.defaultCollapsed])).toEqual([
      ['today', false],
      ['earlier', true],
    ]);
  });

  it('本周从周一 00:00 起算，早于周一属于上周', () => {
    const groups = groupSessionsByDay(
      [
        // 2026-10-30 是周五，本周一是 10-26，上周一是 10-19
        session({ sessionId: 'mon', updatedAt: local(2026, 10, 26, 0, 0) }),
        session({ sessionId: 'sun', updatedAt: local(2026, 10, 25, 23, 59) }),
      ],
      NOW_FRI,
    );
    expect(ids(groups.find(group => group.kind === 'week'))).toEqual(['mon']);
    expect(ids(groups.find(group => group.kind === 'lastWeek'))).toEqual(['sun']);
  });

  it('上周从上周一 00:00 到本周一之前，再早属于本月', () => {
    const groups = groupSessionsByDay(
      [
        // 本周一 10-26 之前的一周是 10-19 ~ 10-25
        session({ sessionId: 'lastMon', updatedAt: local(2026, 10, 19, 0, 0) }),
        session({ sessionId: 'lastSun', updatedAt: local(2026, 10, 25, 23, 59) }),
        session({ sessionId: 'before', updatedAt: local(2026, 10, 18, 23, 59) }),
      ],
      NOW_FRI,
    );
    expect(ids(groups.find(group => group.kind === 'lastWeek'))).toEqual([
      'lastSun',
      'lastMon',
    ]);
    expect(ids(groups.find(group => group.kind === 'month'))).toEqual(['before']);
  });

  it('跨月的那一周整体归上周，不被拆到本月', () => {
    // 2026-10-07（周三）：本周一 10-05，上周一 09-28，所以 09-30 与 10-01 都属上周
    const groups = groupSessionsByDay(
      [
        session({ sessionId: 'sep30', updatedAt: local(2026, 9, 30, 9) }),
        session({ sessionId: 'oct1', updatedAt: local(2026, 10, 1, 9) }),
      ],
      new Date(2026, 9, 7, 12).getTime(),
    );
    expect(ids(groups.find(group => group.kind === 'lastWeek'))).toEqual([
      'oct1',
      'sep30',
    ]);
    expect(groups.find(group => group.kind === 'month')).toBeUndefined();
  });

  it('本月从 1 日 00:00 起算，上个月最后一天归更早', () => {
    const groups = groupSessionsByDay(
      [
        session({ sessionId: 'first', updatedAt: local(2026, 10, 1, 0, 0) }),
        session({ sessionId: 'sept', updatedAt: local(2026, 9, 30, 23, 59) }),
      ],
      NOW_FRI,
    );
    expect(ids(groups.find(group => group.kind === 'month'))).toEqual(['first']);
    expect(ids(groups.find(group => group.kind === 'earlier'))).toEqual(['sept']);
  });

  it('本月 1 日正好落在本周时归「本周」而不是重复出现', () => {
    // 2026-10-02（周五）时本周一是 09-28，10-01 在昨天组、09-30 在本周组
    const groups = groupSessionsByDay(
      [
        session({ sessionId: 'oct1', updatedAt: local(2026, 10, 1, 9) }),
        session({ sessionId: 'sep30', updatedAt: local(2026, 9, 30, 9) }),
      ],
      new Date(2026, 9, 2, 12).getTime(),
    );
    expect(ids(groups.find(group => group.kind === 'yesterday'))).toEqual(['oct1']);
    expect(ids(groups.find(group => group.kind === 'week'))).toEqual(['sep30']);
    expect(groups.find(group => group.kind === 'month')).toBeUndefined();
  });

  it('startOfLocalWeek 以周一为第一天', () => {
    // 2026-10-27 是周二，本周一是 10-26
    expect(startOfLocalWeek(NOW)).toBe(new Date(2026, 9, 26).getTime());
    // 周日属于「上一个周一」开始的那一周
    expect(startOfLocalWeek(new Date(2026, 9, 25, 12).getTime())).toBe(
      new Date(2026, 9, 19).getTime(),
    );
  });

  it('startOfLocalMonth 取当月 1 日 00:00', () => {
    expect(startOfLocalMonth(NOW)).toBe(new Date(2026, 9, 1).getTime());
  });

  it('空组不返回：只有今天的任务时只出一组', () => {
    const groups = groupSessionsByDay([session()], NOW);
    expect(groups).toHaveLength(1);
    expect(groups[0].kind).toBe('today');
  });

  it('今天 00:00 整属于今天，不被推到昨天', () => {
    const groups = groupSessionsByDay(
      [session({ sessionId: 'midnight', updatedAt: local(2026, 10, 27, 0, 0) })],
      NOW,
    );
    expect(groups[0].kind).toBe('today');
    expect(ids(groups[0])).toEqual(['midnight']);
  });

  it('昨天 00:00 整属于昨天，前一天 23:59 落到上周', () => {
    // 2026-10-27 是周二，本周一是 10-26；10-25 属于上周
    const groups = groupSessionsByDay(
      [
        session({ sessionId: 'y0', updatedAt: local(2026, 10, 26, 0, 0) }),
        session({ sessionId: 'y23', updatedAt: local(2026, 10, 25, 23, 59) }),
      ],
      NOW,
    );
    expect(ids(groups.find(group => group.kind === 'yesterday'))).toEqual(['y0']);
    expect(ids(groups.find(group => group.kind === 'lastWeek'))).toEqual(['y23']);
  });

  it('跨年仍按自然日：1 月 1 日凌晨的昨天是 12 月 31 日', () => {
    const newYear = new Date(2027, 0, 1, 0, 30, 0, 0).getTime();
    const groups = groupSessionsByDay(
      [session({ sessionId: 'nye', updatedAt: local(2026, 12, 31, 23, 50) })],
      newYear,
    );
    expect(groups[0].kind).toBe('yesterday');
    expect(ids(groups[0])).toEqual(['nye']);
  });

  it('未来时间（设备时钟偏快）归今天，不落进更早', () => {
    const groups = groupSessionsByDay(
      [session({ sessionId: 'future', updatedAt: local(2026, 10, 27, 23, 30) })],
      NOW,
    );
    expect(groups[0].kind).toBe('today');
  });

  it('组内按 updatedAt 倒序', () => {
    const items = [
      session({ sessionId: 'morning', updatedAt: local(2026, 10, 27, 8) }),
      session({ sessionId: 'noon', updatedAt: local(2026, 10, 27, 11) }),
      session({ sessionId: 'early', updatedAt: local(2026, 10, 27, 1) }),
    ];
    expect(ids(groupSessionsByDay(items, NOW)[0])).toEqual(['noon', 'morning', 'early']);
  });

  it('更早组跨天也按时间倒序', () => {
    const items = [
      session({ sessionId: 'oct20', updatedAt: local(2026, 10, 20, 9) }),
      session({ sessionId: 'oct25', updatedAt: local(2026, 10, 25, 9) }),
      session({ sessionId: 'oct22', updatedAt: local(2026, 10, 22, 9) }),
    ];
    expect(ids(groupSessionsByDay(items, NOW)[0])).toEqual(['oct25', 'oct22', 'oct20']);
  });

  it('置顶不会跨天提前：分组只回答「哪天做的」', () => {
    const items = [
      session({ sessionId: 'fresh', updatedAt: local(2026, 10, 27, 9) }),
      session({
        sessionId: 'pinned-old',
        pinned: true,
        updatedAt: local(2026, 10, 20, 9),
      }),
    ];
    const groups = groupSessionsByDay(items, NOW);
    // 10-20 落在上周（10-19 ~ 10-25），不会因为置顶被拉到今天
    expect(groups.map(group => group.kind)).toEqual(['today', 'lastWeek']);
    expect(ids(groups[0])).toEqual(['fresh']);
  });

  it('每个会话只出现一次', () => {
    const items = [
      session({ sessionId: 'a', updatedAt: local(2026, 10, 27, 9) }),
      session({ sessionId: 'b', updatedAt: local(2026, 10, 26, 9), status: 'running' }),
      session({ sessionId: 'c', updatedAt: local(2026, 10, 1, 9), isDefaultWorkspace: true }),
    ];
    const all = groupSessionsByDay(items, NOW).flatMap(group =>
      group.sessions.map(item => item.sessionId),
    );
    expect(all.sort()).toEqual(['a', 'b', 'c']);
    expect(new Set(all).size).toBe(all.length);
  });

  it('归档的会话不出现在任何分组', () => {
    const archived = session({ archivedAt: local(2026, 10, 27, 10) });
    expect(groupSessionsByDay([archived], NOW)).toEqual([]);
  });

  it('子会话不出现在任何分组：它属于父会话的子任务面板', () => {
    const child = session({
      sessionId: 'child',
      parent: { sessionId: 'parent', toolCallId: 'call-1' },
    });
    const parent = session({ sessionId: 'parent' });
    const groups = groupSessionsByDay([parent, child], NOW);
    expect(groups.map(group => group.kind)).toEqual(['today']);
    expect(ids(groups[0])).toEqual(['parent']);
  });

  it('非法时间戳落到更早组，并排在组尾', () => {
    const items = [
      session({ sessionId: 'valid', updatedAt: local(2026, 10, 20, 9) }),
      session({ sessionId: 'broken', updatedAt: 'not-a-date' }),
    ];
    const groups = groupSessionsByDay(items, NOW);
    expect(groups.map(group => group.kind)).toEqual(['lastWeek', 'earlier']);
    // 解析失败按「很久以前」处理，排在本组末尾而不是让整行消失
    expect(ids(groups.find(group => group.kind === 'earlier'))).toEqual(['broken']);
  });

  it('now 缺省时用本机时间，今天刚更新的任务进今天组', () => {
    const groups = groupSessionsByDay([
      session({ sessionId: 'now', updatedAt: new Date().toISOString() }),
    ]);
    expect(groups[0].kind).toBe('today');
  });
});

describe('groupSessions（旧的按项目分组，保留兼容）', () => {
  it('仍然可用，且归档会话被丢弃', () => {
    const items = [
      session({ sessionId: 'a' }),
      session({ sessionId: 'archived', archivedAt: local(2026, 10, 27, 10) }),
    ];
    const groups = groupSessions(items);
    expect(groups.map(group => group.kind)).toEqual(['recent']);
    expect(groups[0].sessions.map(item => item.sessionId)).toEqual(['a']);
  });

  it('子会话同样被丢弃', () => {
    const items = [
      session({ sessionId: 'a' }),
      session({
        sessionId: 'child',
        parent: { sessionId: 'a', toolCallId: 'call-1' },
      }),
    ];
    const shown = groupSessions(items).flatMap(group =>
      group.sessions.map(item => item.sessionId),
    );
    expect(shown).toEqual(['a']);
  });

  it('空列表返回空数组', () => {
    expect(groupSessions([])).toEqual([]);
  });
});

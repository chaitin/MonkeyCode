import {
  STATUS_TEXT,
  relativeTime,
  sessionMeta,
  sessionMetaParts,
  sessionSubtitle,
  sessionTitle,
} from '../src/components/SessionRow';
import type { SessionStatus, SessionSummary } from '../src/types';
const NOW = Date.parse('2026-10-25T15:20:00Z');
function summary(overrides: Partial<SessionSummary> = {}): SessionSummary {
  return {
    sessionId: '8536ba0b-9f69-424d-a62f-0289b1ae4bf7',
    title: '帮我改个 bug',
    cwd: 'C:\\work',
    updatedAt: '2026-10-25T15:14:30.823Z',
    status: 'idle',
    isDefaultWorkspace: true,
    ...overrides,
  };
}
describe('文案纯函数', () => {
  it('相对时间按分/小时/天归档', () => {
    expect(relativeTime('2026-10-25T15:19:50Z', NOW)).toBe('刚刚');
    expect(relativeTime('2026-10-25T15:14:00Z', NOW)).toBe('6 分钟前');
    expect(relativeTime('2026-10-25T13:20:00Z', NOW)).toBe('2 小时前');
    expect(relativeTime('2026-10-23T15:20:00Z', NOW)).toBe('2 天前');
    expect(relativeTime('2026-08-01T15:20:00Z', NOW)).toBe('2026-08-01');
  });

  it('非法时间不显示 Invalid Date', () => {
    expect(relativeTime('oops', NOW)).toBe('');
  });

  it('五个状态映射到原型里的四种语气', () => {
    const expected: Record<SessionStatus, string> = {
      created: '空闲',
      running: '运行中',
      idle: '已完成',
      interrupted: '已中断',
      error: '出错',
    };
    for (const [status, text] of Object.entries(expected)) {
      // STATUS_TEXT 是取值函数（避免模块级常量固化文案），这里按简中断言。
      expect(STATUS_TEXT[status as SessionStatus]()).toBe(text);
    }
  });

  it('元信息是「项目名 状态 · 时间」：项目与状态之间不留分隔点', () => {
    expect(sessionMetaParts(summary(), NOW)).toEqual({
      project: 'work',
      time: '5 分钟前',
      status: '已完成',
    });
    // 状态自带彩色圆点，项目与状态之间只用空格分界
    expect(sessionMeta(summary(), NOW)).toBe('work 已完成 · 5 分钟前');
  });

  it('cwd 为空时省略项目段，不会以分隔点开头', () => {
    const emptyCwd = summary({ cwd: '', updatedAt: '2026-10-25T15:14:00Z' });
    expect(sessionMetaParts(emptyCwd, NOW).project).toBeNull();
    expect(sessionMeta(emptyCwd, NOW)).toBe('已完成 · 6 分钟前');
    expect(sessionMeta(emptyCwd, NOW).startsWith('·')).toBe(false);

    const slashOnly = summary({ cwd: '/', updatedAt: '2026-10-25T15:14:00Z' });
    expect(sessionMeta(slashOnly, NOW)).toBe('已完成 · 6 分钟前');
  });

  it('时间非法时只剩项目名与状态，也不是以分隔点结尾', () => {
    expect(sessionMeta(summary({ updatedAt: 'oops' }), NOW)).toBe(
      'work 已完成',
    );
  });

  it('旧副标题是「状态 · 时间」，缺时间时只留状态', () => {
    expect(sessionSubtitle(summary({ status: 'running' }), NOW)).toBe(
      '运行中 · 5 分钟前',
    );
    expect(
      sessionSubtitle(summary({ updatedAt: '', status: 'error' }), NOW),
    ).toBe('出错');
  });

  it('空标题用占位', () => {
    expect(sessionTitle(summary({ title: null }))).toBe('未命名会话');
    expect(sessionTitle(summary({ title: '   ' }))).toBe('未命名会话');
  });
});

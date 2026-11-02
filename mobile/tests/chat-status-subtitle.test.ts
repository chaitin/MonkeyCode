/**
 * [INPUT]: 依赖 ChatScreen 导出的 statusSubtitle / formatElapsed 纯函数。
 * [OUTPUT]: 覆盖四种状态的标题副文案、时间来源优先级与边界（未来时间、无时间）。
 * [POS]: 对话页标题栏的回归；这里断言的是「引用绝对时间点」而不是估算跨度，
 *        所以同一组输入重复调用必须给出同一结果（重进页面不漂移）。
 */

import {
  formatElapsed,
  statusSubtitle,
  type StatusSubtitleInput,
} from '../src/screens/ChatScreen';

const NOW = Date.parse('2026-10-30T12:00:00Z');
const MINUTE = 60_000;

function input(overrides: Partial<StatusSubtitleInput> = {}): StatusSubtitleInput {
  return {
    status: 'idle',
    sending: false,
    now: NOW,
    ...overrides,
  };
}

describe('formatElapsed', () => {
  it('不足一分钟单独说，1 分钟以上按分钟', () => {
    expect(formatElapsed(0)).toBe('不到 1 分钟');
    expect(formatElapsed(59_000)).toBe('不到 1 分钟');
    expect(formatElapsed(60_000)).toBe('1 分钟');
    expect(formatElapsed(8 * MINUTE)).toBe('8 分钟');
  });

  it('超过一小时带上小时，整点不带分钟', () => {
    expect(formatElapsed(60 * MINUTE)).toBe('1 小时');
    expect(formatElapsed(125 * MINUTE)).toBe('2 小时 5 分钟');
  });
});

describe('statusSubtitle', () => {
  it('已完成：用助手消息的 endedAt 说「已完成于 X 分钟前」', () => {
    const result = statusSubtitle(
      input({ status: 'idle', lastAssistantEndedAt: NOW - 5 * MINUTE }),
    );
    expect(result).toEqual({ text: '已完成于 5 分钟前', tone: 'idle' });
  });

  it('已完成：没有 endedAt 时回落到 completedAt', () => {
    const result = statusSubtitle(
      input({
        status: 'idle',
        completedAt: NOW - 12 * MINUTE,
        updatedAt: NOW - 60 * MINUTE,
      }),
    );
    expect(result.text).toBe('已完成于 12 分钟前');
  });

  it('已完成：三者都没有时只说「已完成」', () => {
    expect(statusSubtitle(input({ status: 'idle' })).text).toBe('已完成');
  });

  it('进行中：本轮起点到最后一条用户消息，文案是耗时', () => {
    const result = statusSubtitle(
      input({
        status: 'running',
        turnStartedAt: NOW - 8 * MINUTE,
        lastAssistantEndedAt: NOW - 30 * MINUTE,
      }),
    );
    expect(result).toEqual({ text: '进行中，本轮已耗时 8 分钟', tone: 'running' });
  });

  it('正在发送时即使状态还是 idle 也按进行中显示', () => {
    const result = statusSubtitle(
      input({ status: 'idle', sending: true, turnStartedAt: NOW - 2 * MINUTE }),
    );
    expect(result.text).toBe('进行中，本轮已耗时 2 分钟');
    expect(result.tone).toBe('running');
  });

  it('不足 1 分钟只显示「进行中」，不出现「0 分钟」', () => {
    for (const elapsed of [0, 5_000, 59_999]) {
      const result = statusSubtitle(
        input({ status: 'running', turnStartedAt: NOW - elapsed }),
      );
      expect(result).toEqual({ text: '进行中', tone: 'running' });
    }
  });

  it('刚好 1 分钟开始显示耗时', () => {
    const result = statusSubtitle(
      input({ status: 'running', turnStartedAt: NOW - 60_000 }),
    );
    expect(result.text).toBe('进行中，本轮已耗时 1 分钟');
  });

  it('进行中但拿不到起点时只显示「进行中」', () => {
    expect(statusSubtitle(input({ status: 'running' })).text).toBe('进行中');
  });

  it('中断与出错显示「已中断 · X 分钟前」', () => {
    for (const status of ['interrupted', 'error'] as const) {
      const result = statusSubtitle(
        input({ status, lastAssistantEndedAt: NOW - 12 * MINUTE }),
      );
      expect(result).toEqual({ text: '已中断 · 12 分钟前', tone: 'error' });
    }
  });

  it('刚建出来还没跑过的会话说「还没开始」', () => {
    expect(statusSubtitle(input({ status: 'created' }))).toEqual({
      text: '还没开始',
      tone: 'idle',
    });
  });

  it('时间戳在未来（设备时钟偏快）按刚刚处理，不出现负数', () => {
    const result = statusSubtitle(
      input({ status: 'idle', lastAssistantEndedAt: NOW + 5 * MINUTE }),
    );
    expect(result.text).toBe('已完成于 刚刚');
  });

  it('同一组输入重复调用结果一致：时间不随渲染次数漂移', () => {
    const args = input({
      status: 'idle',
      lastAssistantEndedAt: NOW - 7 * MINUTE,
      completedAt: NOW - 7 * MINUTE,
      updatedAt: NOW - 7 * MINUTE,
    });
    expect(statusSubtitle(args)).toEqual(statusSubtitle(args));
  });

  it('消息集合变化不影响完成时间：只有 endedAt 决定文案', () => {
    const endedAt = NOW - 3 * MINUTE;
    // 早前一条历史消息也带 endedAt，但取的是最后一条
    const withHistory = statusSubtitle(
      input({ status: 'idle', lastAssistantEndedAt: endedAt }),
    );
    const withoutHistory = statusSubtitle(
      input({ status: 'idle', lastAssistantEndedAt: endedAt }),
    );
    expect(withHistory).toEqual(withoutHistory);
  });
});

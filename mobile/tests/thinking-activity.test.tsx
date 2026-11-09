import React from 'react';
import ReactTestRenderer from 'react-test-renderer';
import { StyleSheet } from 'react-native';
import {
  ThinkingActivity,
  type ThinkingActivityProps,
} from '../src/components/ThinkingActivity';
import { ActivityText } from '../src/components/ActivityText';
import { ActivityGlyph } from '../src/components/ActivityGlyph';
import { formatActivityDuration } from '../src/lib/reply-activity';
import { SettingsScope } from '../src/ui/settings/controls';
import * as Motion from '../src/ui/motion';
import type { ChatMessage } from '../src/types';

const NOW = 1_800_000_000_000;
const message: ChatMessage = {
  id: 'active',
  role: 'assistant',
  at: NOW,
  startedAt: NOW,
  streaming: true,
  parts: [{ type: 'text', text: '正在输出的正文' }],
};
let tree: ReactTestRenderer.ReactTestRenderer | undefined;
beforeEach(() => {
  jest.useFakeTimers();
  jest.setSystemTime(NOW);
});
afterEach(() => {
  ReactTestRenderer.act(() => tree?.unmount());
  tree = undefined;
  jest.restoreAllMocks();
  jest.useRealTimers();
});
const element = (props: ThinkingActivityProps) => (
  <SettingsScope>
    <ThinkingActivity {...props} />
  </SettingsScope>
);
async function render(props: ThinkingActivityProps) {
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(element(props));
  });
}
async function update(props: ThinkingActivityProps) {
  await ReactTestRenderer.act(async () => {
    tree!.update(element(props));
  });
}
async function advance(ms: number) {
  await ReactTestRenderer.act(async () => {
    jest.advanceTimersByTime(ms);
  });
}
const label = () => tree!.root.findByType(ActivityText).props.text;
const text = (testID: string) =>
  tree!.root.findAllByProps({ testID })[0]?.props.children;

it('正文输出与思考内容统一显示正在思考，前面有九宫格，并每秒更新耗时', async () => {
  await render({ message, toolCalls: {}, clientStartedAt: NOW - 5000 });
  expect(label()).toBe('正在思考...');
  expect(tree!.root.findAllByType(ActivityGlyph)).toHaveLength(1);
  expect(text('reply-activity-elapsed')).toBe('已用 5秒');
  await advance(2000);
  expect(text('reply-activity-elapsed')).toBe('已用 7秒');
  await update({
    message: {
      ...message,
      parts: [{ type: 'thought', text: '不显示的思考原文' }],
    },
    toolCalls: {},
    clientStartedAt: NOW - 5000,
  });
  expect(label()).toBe('正在思考...');
});

it('连续 20 秒没有新内容才显示等待时长，有新正文或思考时立即恢复', async () => {
  await render({ message, toolCalls: {} });
  await advance(19000);
  expect(text('reply-activity-quiet')).toBeUndefined();
  await advance(1000);
  expect(label()).toBe('等待模型响应...');
  expect(text('reply-activity-quiet')).toBe('已 20秒没有新内容');
  await update({
    message: { ...message, parts: [{ type: 'thought', text: '新的思考片段' }] },
    toolCalls: {},
  });
  expect(label()).toBe('正在思考...');
  expect(text('reply-activity-quiet')).toBeUndefined();
  await advance(19000);
  expect(label()).toBe('正在思考...');
});

it('重复的同内容快照不会重置无响应计时', async () => {
  await render({ message, toolCalls: {} });
  await advance(10000);
  await update({
    message: { ...message, parts: message.parts.map(part => ({ ...part })) },
    toolCalls: {},
  });
  await advance(10000);
  expect(text('reply-activity-quiet')).toBe('已 20秒没有新内容');
});

it.each(['pending', 'in_progress'] as const)(
  '工具 %s 时不显示无响应，工具完成后重新计时',
  async status => {
    const current: ChatMessage = {
      ...message,
      parts: [{ type: 'tool_call', toolCallId: 'tool' }],
    };
    const tool = {
      id: 'tool',
      name: 'Bash',
      title: 'Bash',
      kind: 'execute',
      status,
    };
    await render({ message: current, toolCalls: { tool } });
    await advance(60000);
    expect(text('reply-activity-quiet')).toBeUndefined();
    expect(label()).toBe('正在思考...');
    await update({
      message: current,
      toolCalls: { tool: { ...tool, status: 'completed' } },
    });
    await advance(19000);
    expect(text('reply-activity-quiet')).toBeUndefined();
    await advance(1000);
    expect(text('reply-activity-quiet')).toBe('已 20秒没有新内容');
  },
);

it.each(['permission', 'question'] as const)(
  '等待用户 %s 时点阵静止、不判定无响应，回答后重新起算',
  async attention => {
    await render({ message, toolCalls: {}, attention });
    await advance(60000);
    expect(label()).toBe(
      attention === 'permission' ? '等待你确认...' : '等待你回答...',
    );
    expect(tree!.root.findByType(ActivityGlyph).props.active).toBe(false);
    expect(text('reply-activity-quiet')).toBeUndefined();
    await update({ message, toolCalls: {} });
    await advance(19000);
    expect(label()).toBe('正在思考...');
    await advance(1000);
    expect(label()).toBe('等待模型响应...');
  },
);

it('精简对话不判为无响应，结束精简后重新起算', async () => {
  await render({ message, toolCalls: {}, compacting: true });
  await advance(60000);
  expect(text('reply-activity-quiet')).toBeUndefined();
  await update({ message, toolCalls: {}, compacting: false });
  await advance(19000);
  expect(text('reply-activity-quiet')).toBeUndefined();
});

it.each([-30 * 60_000, 30 * 60_000])(
  '远端时钟偏差 %s 毫秒不进入耗时计算',
  async skew => {
    const startedAt = NOW + skew;
    await render({
      message: { ...message, at: startedAt + 3000, startedAt },
      toolCalls: {},
    });
    expect(text('reply-activity-elapsed')).toBe('已用 3秒');
    await advance(2000);
    expect(text('reply-activity-elapsed')).toBe('已用 5秒');
  },
);

it('九宫格在减少动态效果时静止，仍保留三行三列与低亮度中心', async () => {
  jest.spyOn(Motion, 'useMotionReduced').mockReturnValue(true);
  await render({ message, toolCalls: {} });
  const dots = tree!.root.findAll(
    node =>
      typeof node.type === 'string' &&
      String(node.props.testID ?? '').startsWith('activity-glyph-dot-'),
  );
  expect(dots).toHaveLength(9);
  const outer = StyleSheet.flatten(dots[0].props.style);
  const center = StyleSheet.flatten(dots[4].props.style);
  expect(outer.width).toBe(outer.height);
  expect(outer.opacity).toBe(0.55);
  expect(center.opacity).toBe(0.07);
  const last = StyleSheet.flatten(dots[8].props.style);
  expect(last.left).toBe(last.top);
  expect(last.left).toBeGreaterThan(0);
});

it.each([
  [1000, '1秒'],
  [161000, '2分钟 41秒'],
  [3600000, '1小时'],
  [3720000, '1小时 2分钟'],
] as const)('耗时 %s 按桌面端的两档单位显示', (ms, expected) => {
  expect(formatActivityDuration(ms)).toBe(expected);
});

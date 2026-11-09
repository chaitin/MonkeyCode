/** 正文身份不能因后续文字、工具、完成或错误而改变，也不能换父容器。 */
import React from 'react';
import Renderer, { act } from 'react-test-renderer';
import { Accordion } from 'heroui-native/accordion';
import AssistantMessage, {
  groupParts,
} from '../src/components/AssistantMessage';
import { Markdown } from '../src/components/markdown/Render';
import { SettingsScope } from '../src/ui/settings/controls';
import type { ChatMessage, MessagePart } from '../src/types';

// TestRenderer 以 memo 内部的组件类型定位实例。
const MarkdownContent = (
  Markdown as unknown as { type: React.ComponentType<{ text: string }> }
).type;

it('追加内容不改变前缀正文的类型、key 和源位置，且不修改原始 parts', () => {
  const first = Object.freeze({ type: 'text' as const, text: '先说明步骤' });
  const tails: MessagePart[][] = [
    [{ type: 'text', text: '再补充说明' }],
    [{ type: 'tool_call', toolCallId: 'read-1' }],
    [
      { type: 'thought', text: '隐藏思考' },
      { type: 'tool_call', toolCallId: 'read-1' },
    ],
    [{ type: 'error', reason: '执行失败' }],
  ];
  const expected = { kind: 'part', key: 'part-0', part: first };
  expect(groupParts([first])[0]).toEqual(expected);
  for (const tail of tails) {
    const parts = Object.freeze([first, ...tail]);
    expect(groupParts(parts)[0]).toEqual(expected);
    expect(parts[0]).toBe(first);
  }
});

it('首个工具到来、后续追加、完成及报错均不重挂已有 Markdown 或改变父容器', () => {
  const message: ChatMessage = {
    id: 'stable',
    role: 'assistant',
    at: 1,
    streaming: true,
    parts: [{ type: 'text', text: '已经展示的说明' }],
  };
  const element = (current: ChatMessage, running = true) => (
    <SettingsScope>
      <AssistantMessage
        message={current}
        toolCalls={{}}
        turnRunning={running}
        collapseIntermediate={!running}
      />
    </SettingsScope>
  );
  let tree!: Renderer.ReactTestRenderer;
  try {
    act(() => {
      tree = Renderer.create(element(message));
    });
    const first = tree.root.findByType(MarkdownContent);
    const parent = first.parent;
    const accordion = tree.root.findByType(Accordion);
    const append = (parts: MessagePart[], running = true) => {
      act(() =>
        tree.update(
          element(
            {
              ...message,
              parts,
              streaming: running,
              endedAt: running ? undefined : 10,
            },
            running,
          ),
        ),
      );
      const same = tree.root
        .findAllByType(MarkdownContent)
        .find(node => node.props.text === '已经展示的说明');
      expect(same).toBe(first);
      expect(same?.parent).toBe(parent);
      expect(tree.root.findAllByType(Accordion)[0]).toBe(accordion);
    };
    const tool: MessagePart = { type: 'tool_call', toolCallId: 'read-1' };
    append([...message.parts, tool]);
    const withText: MessagePart[] = [
      ...message.parts,
      tool,
      { type: 'text', text: '后续说明' },
    ];
    append(withText);
    const second = tree.root
      .findAllByType(MarkdownContent)
      .find(node => node.props.text === '后续说明');
    const moreTools: MessagePart[] = [
      ...withText,
      { type: 'tool_call', toolCallId: 'read-2' },
    ];
    append(moreTools);
    expect(
      tree.root
        .findAllByType(MarkdownContent)
        .find(node => node.props.text === '后续说明'),
    ).toBe(second);
    append(moreTools, false);
    append([...moreTools, { type: 'error', reason: '执行失败' }], false);
    expect(
      tree.root
        .findAllByType(MarkdownContent)
        .find(node => node.props.text === '后续说明'),
    ).toBe(second);
    const toggle = () =>
      tree.root.find(
        node =>
          node.props.testID === 'process-toggle' &&
          typeof node.props.onPress === 'function',
      );
    act(() => toggle().props.onPress());
    act(() => toggle().props.onPress());
    expect(
      tree.root
        .findAllByType(MarkdownContent)
        .find(node => node.props.text === '已经展示的说明'),
    ).toBe(first);
    expect(
      tree.root
        .findAllByType(MarkdownContent)
        .find(node => node.props.text === '后续说明'),
    ).toBe(second);
  } finally {
    act(() => tree?.unmount());
  }
});

it('逐字追加沿用同一个正文实例，纯文字历史不生成执行过程', () => {
  let tree!: Renderer.ReactTestRenderer;
  const render = (text: string) => (
    <SettingsScope>
      <AssistantMessage
        message={{
          id: 'text',
          role: 'assistant',
          at: 1,
          parts: [{ type: 'text', text }],
        }}
        toolCalls={{}}
      />
    </SettingsScope>
  );
  try {
    act(() => {
      tree = Renderer.create(render('第一行'));
    });
    const first = tree.root.findByType(MarkdownContent);
    act(() => tree.update(render('第一行，继续生成\n\n第二段')));
    expect(tree.root.findByType(MarkdownContent)).toBe(first);
    expect(tree.root.findAllByProps({ testID: 'process-toggle' })).toHaveLength(
      0,
    );
  } finally {
    act(() => tree?.unmount());
  }
});

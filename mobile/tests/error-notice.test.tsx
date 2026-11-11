/**
 * [INPUT]: 依赖 store/chat 的 applySessionUpdate、src/session/normalize 与 ErrorNotice 组件。
 * [OUTPUT]: 覆盖错误码归一、实时 `⚠️ reason` 拆成 error part、以及中文文案与原文展开。
 * [POS]: 聊天正文错误记录的协议回归；不连设备。
 * [PROTOCOL]: 错误借 `agent_message_chunk` 的壳传输，载荷在 `_meta.reason` / `_meta.rawError`。
 */

import React from 'react';
import ReactTestRenderer from 'react-test-renderer';

import { ErrorNotice } from '../src/components/ErrorNotice';
import { describeErrorCode } from '../src/lib/error-text';
import { normalizePart } from '../src/session/normalize';
import { applySessionUpdate } from '../src/store/chat';
import type { ChatMessage } from '../src/types';

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest'),
);

function texts(tree: ReactTestRenderer.ReactTestRenderer): string[] {
  const out: string[] = [];
  const walk = (value: unknown): void => {
    if (typeof value === 'string' || typeof value === 'number') {
      out.push(String(value));
      return;
    }
    if (Array.isArray(value)) {
      value.forEach(walk);
      return;
    }
    if (value && typeof value === 'object' && 'children' in value) {
      walk((value as { children: unknown }).children);
    }
  };
  for (const node of tree.root.findAllByType('Text' as never)) {
    walk(node.children);
  }
  return out;
}

describe('错误码文案', () => {
  it('引擎与上游的常见码都有中文说明', () => {
    for (const code of [
      'engine_cancelled',
      'engine_timeout',
      'engine_no_result',
      'engine_internal',
      'session_running',
      'session_missing',
      'context_overflow',
      'upstream_unauthorized',
      'upstream_rate_limited',
      'upstream_unavailable',
      'upstream_rejected',
      'tool_name_rejected',
    ]) {
      const text = describeErrorCode(code);
      // 未收录的码会把原始码塞进 message，这种就不算翻译过
      expect(text.message).not.toContain(code);
      expect(text.message.length).toBeGreaterThan(2);
    }
  });

  it('未收录的原因码保留原码，便于报障', () => {
    const text = describeErrorCode('some_vendor_quirk');
    expect(text.message).toContain('some_vendor_quirk');
  });
});

describe('错误的传输形态', () => {
  it('历史里的 error part 保留引擎原文', () => {
    expect(
      normalizePart({
        type: 'error',
        reason: 'upstream_rate_limited',
        rawError: 'API error 429: rate limit reached',
      }),
    ).toEqual({
      type: 'error',
      reason: 'upstream_rate_limited',
      rawError: 'API error 429: rate limit reached',
    });
  });

  it('实时 `⚠️ reason` 转成 error part，正文不留 emoji 与码', () => {
    const result = applySessionUpdate([], {}, {
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: '\n\n⚠️ engine_cancelled' },
      _meta: { reason: 'engine_cancelled', rawError: 'context canceled' },
    });

    const message = result.messages[0]!;
    expect(message.parts).toEqual([
      { type: 'error', reason: 'engine_cancelled', rawError: 'context canceled' },
    ]);
    expect(
      message.parts.some(
        part => part.type === 'text' && part.text.includes('⚠️'),
      ),
    ).toBe(false);
  });

  it('同一轮里错误追加在已有正文之后，不覆盖它', () => {
    let messages: ChatMessage[] = applySessionUpdate([], {}, {
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: '目录是空的，我直接写一个单文件。' },
    }).messages;
    messages = applySessionUpdate(messages, {}, {
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: '\n\n⚠️ engine_cancelled' },
      _meta: { reason: 'engine_cancelled' },
    }).messages;

    expect(messages[0]!.parts).toEqual([
      { type: 'text', text: '目录是空的，我直接写一个单文件。' },
      { type: 'error', reason: 'engine_cancelled' },
    ]);
  });
});

describe('错误记录的展示', () => {
  const render = async (
    element: React.ReactElement,
  ): Promise<ReactTestRenderer.ReactTestRenderer> => {
    let tree: ReactTestRenderer.ReactTestRenderer | null = null;
    await ReactTestRenderer.act(async () => {
      tree = ReactTestRenderer.create(element);
    });
    return tree!;
  };

  it('只留一行说明：建议与原文都收进详情', async () => {
    const tree = await render(
      <ErrorNotice reason="engine_cancelled" rawError="context canceled" />,
    );
    const all = texts(tree);
    expect(all).toEqual(expect.arrayContaining(['这一轮已停止']));
    expect(all.join('')).not.toContain('engine_cancelled');
    /*
      建议不单独占一行：消息流里连续几条错误时会把正文顶开。
      信息不丢，点开详情就能看到。
    */
    expect(all.join('')).not.toContain('忽略这条即可');
    expect(all).not.toContain('context canceled');
  });

  it('展开详情后给出引擎原文与错误码', async () => {
    const tree = await render(
      <ErrorNotice reason="engine_cancelled" rawError="context canceled" />,
    );
    await ReactTestRenderer.act(async () => {
      tree.root
        .find(node => node.props.testID === 'message-error-details-toggle')
        .props.onPress();
    });
    const all = texts(tree);
    expect(all).toEqual(
      expect.arrayContaining([
        '如果是你点的停止，忽略这条即可；否则重新发送。',
        '引擎原文',
        'context canceled',
        '错误码：engine_cancelled',
      ]),
    );
  });

  it('既没有原文也没有建议时不出现「详情」入口', async () => {
    // reason 本身就是人话：旧记录存的是引擎原文，没有码可查
    const tree = await render(<ErrorNotice reason="连接超时" />);
    expect(
      tree.root.findAll(
        node => node.props.testID === 'message-error-details-toggle',
      ),
    ).toHaveLength(0);
    expect(texts(tree)).toEqual(expect.arrayContaining(['连接超时']));
  });
});

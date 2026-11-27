import React from 'react';
import Renderer, { act } from 'react-test-renderer';
import { ProcessDisclosure } from '../src/lib/process-disclosure';
import { TOP_JUMP_GAP } from '../src/lib/chat-top-jump';
import { useTopUserJump } from '../src/ui/use-top-user-jump';
import type { ChatMessage } from '../src/types';

const messages: ChatMessage[] = [
  { id: 'u1', role: 'user', at: 1, parts: [{ type: 'text', text: '第一问' }] },
  { id: 'a1', role: 'assistant', at: 2, parts: [{ type: 'text', text: '答' }] },
  { id: 'u2', role: 'user', at: 3, parts: [{ type: 'text', text: '本轮问题' }] },
  { id: 'a2', role: 'assistant', at: 4, parts: [{ type: 'text', text: '长回答' }] },
];

it.each([false, true])('用户消息滚出视口超过 72dp 后显示，并能算出回滚目标（倒置 %s）', inverted => {
  const disclosure = new ProcessDisclosure();
  const geometry: Record<string, { y: number; height: number }> = {
    u1: { y: 0, height: 20 },
    a1: { y: 20, height: 300 },
    u2: { y: 400, height: 50 },
    a2: { y: 450, height: 500 },
  };
  const content = 1400, viewport = 400;
  const nativeOffset = (y: number) => inverted ? content - viewport - y : y;
  for (const message of messages) {
    const row = geometry[message.id];
    disclosure.recordLayout(message.id, {
      index: inverted ? messages.length - 1 - messages.indexOf(message) : messages.indexOf(message),
      height: row.height,
      y: inverted ? content - row.y - row.height : row.y,
    });
  }
  let scrollOffset = 0;
  const getScrollOffset = () => nativeOffset(scrollOffset);
  const getViewportHeight = () => viewport;
  let controls!: ReturnType<typeof useTopUserJump>;
  function Harness() {
    controls = useTopUserJump({
      messages,
      disclosure,
      viewOffset: 80,
      enabled: true,
      getScrollOffset,
      inverted,
      getViewportHeight,
    });
    return null;
  }
  let tree!: Renderer.ReactTestRenderer;
  try {
    act(() => {
      tree = Renderer.create(<Harness />);
    });
    expect(controls.visible).toBe(false);

    // 视口落在较早的响应 a1 内，也要定位到它对应的 u1。
    act(() => controls.onScroll(nativeOffset(30)));
    expect(controls.visible).toBe(true);
    expect(controls.turn?.label).toBe('第一问');
    expect(controls.targetOffset()).toBe(inverted ? nativeOffset(-80) : 0);

    // 视口上沿 = offset + 80；u2 底部 = 450，阈值边界 offset = 442。
    scrollOffset = 450 + TOP_JUMP_GAP - 80;
    act(() => controls.onScroll(nativeOffset(scrollOffset)));
    expect(controls.visible).toBe(false);
    scrollOffset += 1;
    act(() => controls.onScroll(nativeOffset(scrollOffset)));
    expect(controls.visible).toBe(true);
    expect(controls.turn?.label).toBe('本轮问题');
    expect(controls.targetOffset()).toBe(nativeOffset(400 - 80));

    // 视口上沿靠近响应末尾（a2 底部 950）：距离不足 72dp 时隐藏，避免盖住下一条消息。
    act(() => controls.onScroll(nativeOffset(900 - 80)));
    expect(controls.visible).toBe(false);
    act(() => controls.onScroll(nativeOffset(870 - 80)));
    expect(controls.visible).toBe(true);
  } finally {
    act(() => tree.unmount());
    disclosure.dispose();
  }
});

it('关闭消息定位气泡后，即使滚过阈值也不显示', () => {
  const disclosure = new ProcessDisclosure();
  disclosure.recordLayout('u1', { index: 0, y: 0, height: 20 });
  disclosure.recordLayout('a1', { index: 1, y: 20, height: 300 });
  let controls!: ReturnType<typeof useTopUserJump>;
  function Harness() {
    controls = useTopUserJump({
      messages,
      disclosure,
      viewOffset: 80,
      enabled: false,
      getScrollOffset: () => 200,
    });
    return null;
  }
  let tree!: Renderer.ReactTestRenderer;
  try {
    act(() => {
      tree = Renderer.create(<Harness />);
    });
    act(() => controls.onScroll(200));
    expect(controls.visible).toBe(false);
  } finally {
    act(() => tree.unmount());
    disclosure.dispose();
  }
});

import React from 'react';
import Renderer, { act } from 'react-test-renderer';
import type { FlatList } from 'react-native';
import { useChatScroll } from '../src/ui/use-chat-scroll';
import type { ChatMessage } from '../src/types';

it('合并几何更新，用户浏览和隐藏页面都不能被流式更新抢回', () => {
  const frames = new Map<number, FrameRequestCallback>();
  let id = 0;
  jest.spyOn(global, 'requestAnimationFrame').mockImplementation(cb => {
    frames.set(++id, cb);
    return id;
  });
  jest.spyOn(global, 'cancelAnimationFrame').mockImplementation(key => {
    frames.delete(key);
  });
  jest.spyOn(console, 'info').mockImplementation(() => {});
  const native = { scrollToOffset: jest.fn(), scrollToEnd: jest.fn() };
  const list = { current: native as unknown as FlatList<ChatMessage> };
  let controls!: ReturnType<typeof useChatScroll>;
  function Harness({
    active = true,
    scope = 'a',
  }: {
    active?: boolean;
    scope?: string;
  }) {
    controls = useChatScroll(scope, active, list);
    return null;
  }
  let tree!: Renderer.ReactTestRenderer;
  const flush = () =>
    act(() => {
      const callbacks = [...frames.values()];
      frames.clear();
      callbacks.forEach(cb => cb(16));
    });
  try {
    act(() => {
      tree = Renderer.create(<Harness />);
    });
    act(() => {
      controls.onViewport(500);
      for (let i = 0; i < 81; i++) controls.onContent(1000 + i * 10);
    });
    expect(frames.size).toBe(1);
    flush();
    expect(native.scrollToOffset).toHaveBeenLastCalledWith({
      offset: 1300,
      animated: false,
    });
    native.scrollToOffset.mockClear();
    act(() => {
      controls.onContent(1900);
      controls.stopFollowing();
    });
    flush();
    act(() => controls.onContent(2000));
    flush();
    expect(native.scrollToOffset).not.toHaveBeenCalled();
    act(() => {
      tree.update(<Harness active={false} />);
    });
    act(() => controls.onContent(2100));
    flush();
    act(() => {
      tree.update(<Harness />);
    });
    flush();
    expect(native.scrollToOffset).not.toHaveBeenCalled();
    act(() => {
      tree.update(<Harness scope="b" />);
    });
    act(() => {
      controls.onViewport(500);
      controls.onContent(1200);
    });
    flush();
    expect(native.scrollToOffset).toHaveBeenLastCalledWith({
      offset: 700,
      animated: false,
    });
    act(() => {
      controls.onContent(1400);
      tree.unmount();
    });
    expect(frames.size).toBe(0);
  } finally {
    act(() => tree?.unmount());
    jest.restoreAllMocks();
  }
});

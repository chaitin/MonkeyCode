import React from 'react';
import Renderer, { act } from 'react-test-renderer';
import type { FlatList } from 'react-native';
import { ProcessDisclosure } from '../src/lib/process-disclosure';
import { useProcessJump } from '../src/ui/use-process-jump';
import type { ChatMessage } from '../src/types';
import * as Motion from '../src/ui/motion';

const messages: ChatMessage[] = [
  { id: 'u1', role: 'user', at: 1, parts: [] },
  { id: 'a1', role: 'assistant', at: 2, parts: [] },
  { id: 'u2', role: 'user', at: 3, parts: [] },
  { id: 'a2', role: 'assistant', at: 4, parts: [] },
];
let tree: Renderer.ReactTestRenderer;
let disclosure: ProcessDisclosure;
let controls: ReturnType<typeof useProcessJump>;
let native: { scrollToOffset: jest.Mock; scrollToIndex: jest.Mock };
let stopFollowing: jest.Mock;
let scrollOffset: number;
beforeEach(() => {
  jest.useFakeTimers();
  jest.spyOn(Motion, 'useMotionReduced').mockReturnValue(false);
  disclosure = new ProcessDisclosure();
  disclosure.sync([{ id: 'group', messageId: 'a2' }], ['group']);
  native = { scrollToOffset: jest.fn(), scrollToIndex: jest.fn() };
  stopFollowing = jest.fn();
  scrollOffset = 0;
  const list = { current: native as unknown as FlatList<ChatMessage> };
  function Harness() {
    controls = useProcessJump({
      disclosure,
      messages,
      list,
      viewOffset: 80,
      stopFollowing,
      getScrollOffset: () => scrollOffset,
    });
    return null;
  }
  act(() => {
    tree = Renderer.create(<Harness />);
  });
});
afterEach(() => {
  act(() => tree.unmount());
  disclosure.dispose();
  jest.restoreAllMocks();
  jest.useRealTimers();
});

it('定位已被虚拟化的用户消息，挂载后按实际位置顶齐并保留展开状态', () => {
  act(() => controls.jumpToUser('u2'));
  expect(stopFollowing).toHaveBeenCalled();
  expect(native.scrollToIndex).toHaveBeenCalledWith({
    index: 2, viewPosition: 0, viewOffset: 80, animated: false,
  });
  expect(disclosure.openCount()).toBe(1);
  act(() => {
    disclosure.recordLayout('u2', { index: 2, y: 800, height: 100 });
    jest.advanceTimersByTime(50);
  });
  expect(native.scrollToOffset).toHaveBeenLastCalledWith({ offset: 720, animated: true });
  const count = native.scrollToOffset.mock.calls.length;
  act(() => jest.advanceTimersByTime(600));
  expect(native.scrollToOffset).toHaveBeenCalledTimes(count);
});

it('folds all groups first and uses the corresponding response header’s post-fold native position', () => {
  disclosure.recordLayout('a2', { index: 3, y: 900, height: 60 });
  act(() => controls.collapseAndJump());
  expect(disclosure.openCount()).toBe(0);
  expect(disclosure.bulkClosing()).toBe(true);
  expect(stopFollowing).toHaveBeenCalled();
  expect(native.scrollToOffset).not.toHaveBeenCalled();
  // Folding an earlier response moves this response before the scheduled jump.
  disclosure.recordLayout('a2', { index: 3, y: 400, height: 60 });
  act(() => jest.advanceTimersByTime(50));
  expect(native.scrollToOffset).toHaveBeenCalledTimes(1);
  expect(native.scrollToOffset).toHaveBeenLastCalledWith({
    offset: 320,
    animated: true,
  });
  expect(disclosure.bulkClosing()).toBe(false);
  disclosure.recordLayout('a2', { index: 3, y: 400, height: 60 });
  act(() => jest.advanceTimersByTime(1000));
  expect(native.scrollToOffset).toHaveBeenCalledTimes(1);
});

it('reveals an unmeasured virtualized target, then refines the offset when its cell is laid out', () => {
  native.scrollToIndex.mockImplementation(() =>
    controls.onScrollToIndexFailed({
      index: 3,
      averageItemLength: 100,
      highestMeasuredFrameIndex: 0,
    }),
  );
  act(() => controls.collapseAndJump());
  act(() => jest.advanceTimersByTime(50));
  expect(native.scrollToIndex).toHaveBeenCalledWith({
    index: 3,
    viewPosition: 0,
    viewOffset: 80,
    animated: false,
  });
  expect(native.scrollToOffset).toHaveBeenLastCalledWith({
    offset: 220,
    animated: false,
  });
  disclosure.recordLayout('a2', { index: 3, y: 500, height: 60 });
  act(() => jest.advanceTimersByTime(20));
  act(() => jest.advanceTimersByTime(350));
  expect(native.scrollToOffset).toHaveBeenLastCalledWith({
    offset: 420,
    animated: true,
  });
  expect(disclosure.bulkClosing()).toBe(false);
});

it('returns to the expanded response being read, even with a newer user message and another expanded response', () => {
  disclosure.sync(
    [
      { id: 'old', messageId: 'a1', kind: 'process' },
      { id: 'new', messageId: 'a2', kind: 'process' },
    ],
    [],
  );
  disclosure.toggle('old', true);
  disclosure.toggle('new', true);
  disclosure.recordLayout('a1', { index: 1, y: 100, height: 1000 });
  disclosure.recordLayout('a2', { index: 3, y: 1100, height: 1000 });
  scrollOffset = 500;
  act(() => controls.collapseAndJump());
  disclosure.recordLayout('a1', { index: 1, y: 100, height: 60 });
  act(() => jest.advanceTimersByTime(50));
  act(() => jest.advanceTimersByTime(350));
  expect(disclosure.openCount()).toBe(0);
  expect(native.scrollToOffset).toHaveBeenLastCalledWith({
    offset: 20,
    animated: true,
  });
});

it('a touch cancels a pending fold jump and removes all retry callbacks', () => {
  disclosure.recordLayout('a2', { index: 3, y: 400, height: 500 });
  act(() => controls.collapseAndJump());
  act(() => controls.cancelJump());
  act(() => jest.advanceTimersByTime(1000));
  expect(native.scrollToOffset).not.toHaveBeenCalled();
  expect(native.scrollToIndex).not.toHaveBeenCalled();
  expect(disclosure.bulkClosing()).toBe(false);
});

it.each([false, true])('reduced motion aligns the response header directly (inverted %s)', inverted => {
  jest.mocked(Motion.useMotionReduced).mockReturnValue(true);
  const geometry = { offset: 1000, contentHeight: 2200, viewportHeight: 500 };
  native.scrollToOffset.mockImplementation(({ offset }) => { geometry.offset = offset; });
  disclosure.recordLayout('a2', { index: inverted ? 0 : 3, y: 400, height: 260 });
  // Re-render so the hook observes the preference.
  act(() => disclosure.toggle('group', true));
  act(() => tree.update(<ReducedHarness />));
  function ReducedHarness() {
    controls = useProcessJump({
      disclosure,
      messages: inverted ? messages.slice().reverse() : messages,
      inverted,
      getScrollGeometry: () => geometry,
      list: { current: native as unknown as FlatList<ChatMessage> },
      viewOffset: 80,
      stopFollowing,
      getScrollOffset: () => geometry.offset,
    });
    return null;
  }
  act(() => controls.collapseAndJump());
  act(() => jest.advanceTimersByTime(50));
  expect(native.scrollToOffset).toHaveBeenCalledTimes(1);
  expect(native.scrollToOffset).toHaveBeenLastCalledWith({
    offset: inverted ? 240 : 320,
    animated: false,
  });
  expect(disclosure.bulkClosing()).toBe(false);
});

it('cancels the pending native jump when leaving the task', () => {
  act(() => controls.collapseAndJump());
  act(() => tree.unmount());
  act(() => jest.advanceTimersByTime(1000));
  expect(native.scrollToOffset).not.toHaveBeenCalled();
  expect(native.scrollToIndex).not.toHaveBeenCalled();
});

it('收起后按真实滚动范围限制末尾目标，一次原生滚动完成定位', () => {
  const geometry = { contentHeight: 2000, viewportHeight: 500, offset: 1000 };
  scrollOffset = 1000;
  native.scrollToOffset.mockImplementation(({ offset }) => {
    geometry.offset = offset;
  });
  function SettlingHarness() {
    controls = useProcessJump({
      disclosure,
      messages,
      list: { current: native as unknown as FlatList<ChatMessage> },
      viewOffset: 80,
      stopFollowing,
      getScrollOffset: () => geometry.offset,
      getScrollGeometry: () => geometry,
    });
    return null;
  }
  act(() => tree.update(<SettlingHarness />));
  disclosure.recordLayout('a2', { index: 3, y: 900, height: 500 });
  act(() => controls.collapseAndJump());
  geometry.contentHeight = 950;
  disclosure.recordLayout('a2', { index: 3, y: 800, height: 150 });
  act(() => jest.advanceTimersByTime(150));
  expect(native.scrollToOffset).toHaveBeenLastCalledWith({
    offset: 450,
    animated: true,
  });
  expect(native.scrollToOffset).toHaveBeenCalledTimes(1);
});

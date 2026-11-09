import React from 'react';
import Renderer, { act } from 'react-test-renderer';
import type { FlatList } from 'react-native';
import { ProcessDisclosure } from '../src/lib/process-disclosure';
import { useProcessJump } from '../src/ui/use-process-jump';
import type { ChatMessage } from '../src/types';
import * as Motion from '../src/ui/motion';
import { PROCESS_COLLAPSE_DURATION_MS } from '../src/lib/process-disclosure';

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
  expect(native.scrollToOffset.mock.calls.at(-1)![0].offset).toBeGreaterThan(0);
  expect(native.scrollToOffset.mock.calls.at(-1)![0].offset).toBeLessThan(320);
  // Native layout notifications during the animation must not cancel its frame loop.
  disclosure.recordLayout('a2', { index: 3, y: 400, height: 60 });
  act(() => jest.advanceTimersByTime(PROCESS_COLLAPSE_DURATION_MS));
  expect(native.scrollToOffset).toHaveBeenLastCalledWith({
    offset: 320,
    animated: false,
  });
  expect(disclosure.bulkClosing()).toBe(false);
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
  act(() => jest.advanceTimersByTime(PROCESS_COLLAPSE_DURATION_MS));
  expect(native.scrollToOffset).toHaveBeenLastCalledWith({
    offset: 420,
    animated: false,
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
  act(() => jest.advanceTimersByTime(PROCESS_COLLAPSE_DURATION_MS));
  expect(disclosure.openCount()).toBe(0);
  expect(native.scrollToOffset).toHaveBeenLastCalledWith({
    offset: 20,
    animated: false,
  });
});

it('uses constant linear progress for scrolling and lets a touch gesture cancel it', () => {
  scrollOffset = 1000;
  disclosure.recordLayout('a2', { index: 3, y: 400, height: 500 });
  const started = Date.now();
  const frames: { at: number; offset: number }[] = [];
  native.scrollToOffset.mockImplementation(({ offset }) =>
    frames.push({ at: Date.now() - started, offset }),
  );
  act(() => controls.collapseAndJump());
  act(() => jest.advanceTimersByTime(160));
  expect(frames.length).toBeGreaterThan(2);
  for (const frame of frames)
    expect(frame.offset).toBeCloseTo(
      1000 + ((320 - 1000) * frame.at) / PROCESS_COLLAPSE_DURATION_MS,
    );
  const count = frames.length;
  act(() => controls.cancelJump());
  act(() => jest.advanceTimersByTime(PROCESS_COLLAPSE_DURATION_MS));
  expect(frames).toHaveLength(count);
  expect(disclosure.bulkClosing()).toBe(false);
});

it('reduced motion goes directly to the response header without an animated scroll loop', () => {
  jest.mocked(Motion.useMotionReduced).mockReturnValue(true);
  disclosure.recordLayout('a2', { index: 3, y: 400, height: 60 });
  // Re-render so the hook observes the preference.
  act(() => disclosure.toggle('group', true));
  act(() => tree.update(<ReducedHarness />));
  function ReducedHarness() {
    controls = useProcessJump({
      disclosure,
      messages,
      list: { current: native as unknown as FlatList<ChatMessage> },
      viewOffset: 80,
      stopFollowing,
      getScrollOffset: () => 1000,
    });
    return null;
  }
  act(() => controls.collapseAndJump());
  act(() => jest.advanceTimersByTime(50));
  expect(native.scrollToOffset).toHaveBeenCalledTimes(1);
  expect(native.scrollToOffset).toHaveBeenLastCalledWith({
    offset: 320,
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

it('撤掉临时高度后重新读取目标并校正落点，末尾目标受真实滚动范围约束', () => {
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
  act(() => jest.advanceTimersByTime(PROCESS_COLLAPSE_DURATION_MS + 20));
  expect(disclosure.bulkClosing()).toBe(false);
  geometry.contentHeight = 950;
  disclosure.recordLayout('a2', { index: 3, y: 800, height: 150 });
  act(() => jest.advanceTimersByTime(150));
  expect(native.scrollToOffset).toHaveBeenLastCalledWith({
    offset: 450,
    animated: false,
  });
});

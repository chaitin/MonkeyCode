/**
 * [INPUT]: Disclosure state, FlatList ref and native cell measurements.
 * [OUTPUT]: Fold all cards, then reveal the corresponding assistant header after native layout.
 * [POS]: Chat-screen scroll command; retries only for a virtualized target.
 * [PROTOCOL]: See docs/UI-COMPOSITION.md, conversation turns and execution cards.
 */
import { useCallback, useEffect, useRef, type RefObject } from 'react';
import type { FlatList, FlatListProps } from 'react-native';
import type { ChatMessage } from '../types';
import {
  PROCESS_COLLAPSE_DURATION_MS,
  type ProcessDisclosure,
} from '../lib/process-disclosure';
import { useMotionReduced } from './motion';

interface Props {
  disclosure: ProcessDisclosure;
  list: RefObject<FlatList<ChatMessage> | null>;
  messages: ChatMessage[];
  viewOffset: number;
  stopFollowing(): void;
  getScrollOffset?(): number;
  onCollapseStart?(): void;
}

export function useProcessJump({
  disclosure,
  list,
  messages,
  viewOffset,
  stopFollowing,
  getScrollOffset,
  onCollapseStart,
}: Props) {
  const reduced = useMotionReduced();
  const current = useRef({
    messages,
    viewOffset,
    getScrollOffset,
    onCollapseStart,
    reduced,
  });
  current.current = {
    messages,
    viewOffset,
    getScrollOffset,
    onCollapseStart,
    reduced,
  };
  const pending = useRef<{
    id: string;
    attempts: number;
    ready: boolean;
    failed: boolean;
    startedAt: number;
    fromOffset?: number;
    animating: boolean;
  } | null>(null);
  const frame = useRef<number | null>(null);
  const retry = useRef<ReturnType<typeof setTimeout> | null>(null);
  const attempt = useRef<() => void>(() => {});
  const clear = useCallback(() => {
    if (frame.current !== null) cancelAnimationFrame(frame.current);
    if (retry.current !== null) clearTimeout(retry.current);
    frame.current = null;
    retry.current = null;
  }, []);
  const finish = useCallback(() => {
    clear();
    pending.current = null;
    disclosure.finishBulkClose();
  }, [clear, disclosure]);
  const schedule = useCallback(() => {
    if (pending.current?.animating) return;
    if (frame.current !== null) cancelAnimationFrame(frame.current);
    frame.current = requestAnimationFrame(() => {
      frame.current = null;
      attempt.current();
    });
  }, []);

  const onScrollToIndexFailed = useCallback<
    NonNullable<FlatListProps<ChatMessage>['onScrollToIndexFailed']>
  >(
    info => {
      const target = pending.current;
      if (!target) return;
      target.failed = true;
      if (target.attempts >= 5) {
        finish();
        return;
      }
      // A virtualized target may be outside the measured window. First bring its
      // neighborhood into view, then retry when its native cell has been measured.
      list.current?.scrollToOffset({
        offset: Math.max(
          0,
          info.averageItemLength * info.index - current.current.viewOffset,
        ),
        animated: false,
      });
      if (retry.current !== null) clearTimeout(retry.current);
      retry.current = setTimeout(schedule, 100);
    },
    [finish, list, schedule],
  );

  attempt.current = () => {
    const target = pending.current;
    if (!target?.ready || target.animating) return;
    const index = current.current.messages.findIndex(
      message => message.id === target.id,
    );
    if (index < 0 || !list.current) {
      finish();
      return;
    }
    target.attempts++;
    const layout = disclosure.layouts.get(target.id);
    if (layout?.index === index) {
      const to = Math.max(0, layout.y - current.current.viewOffset);
      if (current.current.reduced || target.fromOffset === undefined) {
        list.current.scrollToOffset({ offset: to, animated: false });
        finish();
        return;
      }
      target.animating = true;
      if (retry.current !== null) clearTimeout(retry.current);
      retry.current = null;
      const from = target.fromOffset;
      const tick = () => {
        frame.current = null;
        if (pending.current !== target) return;
        const progress = Math.min(
          1,
          Math.max(
            0,
            (Date.now() - target.startedAt) / PROCESS_COLLAPSE_DURATION_MS,
          ),
        );
        list.current?.scrollToOffset({
          offset: from + (to - from) * progress,
          animated: false,
        });
        if (progress >= 1) finish();
        else frame.current = requestAnimationFrame(tick);
      };
      tick();
      return;
    }
    target.failed = false;
    list.current.scrollToIndex({
      index,
      viewPosition: 0,
      viewOffset: current.current.viewOffset,
      animated: false,
    });
    if (!target.failed) finish();
  };

  useEffect(() => {
    const unsubscribe = disclosure.subscribeLayouts(() => {
      if (
        pending.current?.ready &&
        !pending.current.animating &&
        disclosure.layouts.has(pending.current.id)
      )
        schedule();
    });
    return () => {
      unsubscribe();
      clear();
      pending.current = null;
    };
  }, [clear, disclosure, schedule]);

  const collapseAndJump = useCallback(() => {
    clear();
    stopFollowing();
    const offset = current.current.getScrollOffset?.();
    const responseId = disclosure.collapseTarget(
      offset === undefined ? undefined : offset + current.current.viewOffset,
    );
    current.current.onCollapseStart?.();
    disclosure.collapseAll();
    const response = current.current.messages.find(
      message => message.id === responseId && message.role === 'assistant',
    );
    if (!response) {
      finish();
      return;
    }
    pending.current = {
      id: response.id,
      attempts: 0,
      ready: false,
      failed: false,
      startedAt: Date.now(),
      fromOffset: offset,
      animating: false,
    };
    // Card layout and scroll share one linear timeline. First read final Yoga
    // coordinates; native scroll bounds stay pinned until both animations finish.
    frame.current = requestAnimationFrame(() => {
      frame.current = requestAnimationFrame(() => {
        frame.current = null;
        if (pending.current) pending.current.ready = true;
        attempt.current();
      });
    });
  }, [clear, disclosure, finish, stopFollowing]);

  return { collapseAndJump, onScrollToIndexFailed, cancelJump: finish };
}

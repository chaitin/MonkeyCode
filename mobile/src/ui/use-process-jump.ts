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
  auditScroll?(source: string, extra: Record<string, unknown>): void;
  disclosure: ProcessDisclosure;
  list: RefObject<FlatList<ChatMessage> | null>;
  messages: ChatMessage[];
  viewOffset: number;
  stopFollowing(): void;
  getScrollOffset?(): number;
  getScrollGeometry?(): {
    contentHeight: number;
    viewportHeight: number;
    offset: number;
  };
  onCollapseStart?(): void;
}

export function useProcessJump({
  auditScroll,
  disclosure,
  list,
  messages,
  viewOffset,
  stopFollowing,
  getScrollOffset,
  getScrollGeometry,
  onCollapseStart,
}: Props) {
  const reduced = useMotionReduced();
  const current = useRef({
    messages,
    viewOffset,
    getScrollOffset,
    getScrollGeometry,
    onCollapseStart,
    reduced,
  });
  current.current = {
    messages,
    viewOffset,
    getScrollOffset,
    getScrollGeometry,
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
    settlingAt?: number;
    geometry?: string;
  } | null>(null);
  const frame = useRef<number | null>(null);
  const retry = useRef<ReturnType<typeof setTimeout> | null>(null);
  const attempt = useRef<() => void>(() => {});
  const jumpOffset = useCallback((phase: string, offset: number) => {
    auditScroll?.('process-' + phase, { targetOffset: offset, animated: false });
    list.current?.scrollToOffset({ offset, animated: false });
  }, [auditScroll, list]);
  const clear = useCallback(() => {
    if (frame.current !== null) return;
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
      jumpOffset('estimate', Math.max(
          0,
          info.averageItemLength * info.index - current.current.viewOffset,
        ));
      if (retry.current !== null) clearTimeout(retry.current);
      retry.current = setTimeout(schedule, 100);
    },
    [finish, jumpOffset, schedule],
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
      if (target.settlingAt !== undefined) {
        const geometry = current.current.getScrollGeometry?.();
        if (!geometry) {
          finish();
          return;
        }
        const version = `${layout.y}:${layout.height}:${geometry.contentHeight}:${geometry.viewportHeight}`;
        if (target.geometry !== version) {
          target.geometry = version;
          target.settlingAt = Date.now();
        }
        const to = Math.max(
          0,
          Math.min(
            layout.y - current.current.viewOffset,
            Math.max(0, geometry.contentHeight - geometry.viewportHeight),
          ),
        );
        if (Math.abs(geometry.offset - to) > 2) {
          jumpOffset('settle', to);
        }
        // 检查撤掉临时高度后的真实坐标和原生落点，而不是动画到时就认定定位完成。
        const elapsed = Date.now() - target.startedAt;
        if (
          (Date.now() - target.settlingAt >= 80 &&
            Math.abs(geometry.offset - to) <= 2) ||
          elapsed >= PROCESS_COLLAPSE_DURATION_MS + 600
        ) {
          finish();
        } else schedule();
        return;
      }
      const to = Math.max(0, layout.y - current.current.viewOffset);
      if (current.current.reduced || target.fromOffset === undefined) {
        jumpOffset('direct', to);
        target.settlingAt = Date.now();
        disclosure.finishBulkClose();
        schedule();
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
        const latestLayout = disclosure.layouts.get(target.id);
        const latestTo =
          latestLayout?.index === index
            ? Math.max(0, latestLayout.y - current.current.viewOffset)
            : to;
        jumpOffset('animate', from + (latestTo - from) * progress);
        if (progress >= 1) {
          target.animating = false;
          target.settlingAt = Date.now();
          disclosure.finishBulkClose();
          schedule();
        } else frame.current = requestAnimationFrame(tick);
      };
      tick();
      return;
    }
    target.failed = false;
    auditScroll?.('process-index', { index, viewOffset: current.current.viewOffset, viewPosition: 0, animated: false });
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

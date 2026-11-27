/**
 * [INPUT]: Disclosure state, FlatList ref and native cell measurements.
 * [OUTPUT]: Fold all cards, then reveal the corresponding assistant header after native layout.
 * [POS]: Chat-screen scroll command; retries only for a virtualized target.
 * [PROTOCOL]: See docs/UI-COMPOSITION.md, conversation turns and execution cards.
 */
import { useCallback, useEffect, useRef, type RefObject } from 'react';
import type { FlatList, FlatListProps } from 'react-native';
import type { ChatMessage } from '../types';
import type { ProcessDisclosure } from '../lib/process-disclosure';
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
}: Props) {
  const reduced = useMotionReduced();
  const current = useRef({
    messages,
    viewOffset,
    getScrollOffset,
    getScrollGeometry,
    reduced,
  });
  current.current = {
    messages,
    viewOffset,
    getScrollOffset,
    getScrollGeometry,
    reduced,
  };
  const pending = useRef<{
    id: string;
    attempts: number;
    ready: boolean;
    failed: boolean;
  } | null>(null);
  const frame = useRef<number | null>(null);
  const retry = useRef<ReturnType<typeof setTimeout> | null>(null);
  const attempt = useRef<() => void>(() => {});
  const jumpOffset = useCallback((phase: string, offset: number) => {
    auditScroll?.('process-' + phase, { targetOffset: offset, animated: false });
    list.current?.scrollToOffset({ offset, animated: false });
  }, [auditScroll, list]);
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
    if (!target?.ready) return;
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
      const geometry = current.current.getScrollGeometry?.();
      const offset = Math.max(
        0,
        Math.min(
          layout.y - current.current.viewOffset,
          geometry
            ? Math.max(0, geometry.contentHeight - geometry.viewportHeight)
            : Infinity,
        ),
      );
      // Layout has already committed. One native scroll owns the movement;
      // no JS frame loop competes with native anchoring or a user's next drag.
      auditScroll?.('process-target', { targetOffset: offset, animated: !current.current.reduced });
      list.current.scrollToOffset({
        offset,
        animated: !current.current.reduced,
      });
      finish();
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
      if (pending.current?.ready && disclosure.layouts.has(pending.current.id))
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
    };
    // Wait for the non-animated fold to commit and publish native measurements.
    // Keep native anchoring suspended until this explicit jump has been issued.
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

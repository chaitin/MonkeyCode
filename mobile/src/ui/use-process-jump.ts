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
  inverted?: boolean;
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
  inverted = false,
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
    userPrompt?: boolean;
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
  const headerOffset = useCallback((layout: { y: number; height: number }) => {
    const inset = current.current.viewOffset;
    if (!inverted) return Math.max(0, layout.y - inset);
    const viewport = current.current.getScrollGeometry?.().viewportHeight ?? 0;
    return Math.max(0, layout.y + layout.height - viewport + inset);
  }, [inverted]);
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
      jumpOffset('estimate', headerOffset({
        y: info.averageItemLength * info.index, height: info.averageItemLength,
      }));
      if (retry.current !== null) clearTimeout(retry.current);
      retry.current = setTimeout(schedule, 100);
    },
    [finish, headerOffset, jumpOffset, schedule],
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
          headerOffset(layout),
          geometry
            ? Math.max(0, geometry.contentHeight - geometry.viewportHeight)
            : Infinity,
        ),
      );
      // Layout has already committed. One native scroll owns the movement;
      // no JS frame loop competes with native anchoring or a user's next drag.
      auditScroll?.(target.userPrompt ? 'user-anchor' : 'process-target', { targetOffset: offset, animated: !current.current.reduced });
      list.current.scrollToOffset({
        offset,
        animated: !current.current.reduced,
      });
      finish();
      return;
    }
    target.failed = false;
    const viewPosition = inverted ? 1 : 0;
    const indexOffset = inverted ? -current.current.viewOffset : current.current.viewOffset;
    const targetIndex = { index, viewPosition, viewOffset: indexOffset, animated: false };
    auditScroll?.('process-index', targetIndex);
    list.current.scrollToIndex(targetIndex);
    if (target.failed) return;
    if (target.userPrompt && target.attempts < 5) {
      // An unmounted prompt can have an estimated frame even when scrollToIndex
      // succeeds. Align its actual header once it has mounted.
      if (retry.current !== null) clearTimeout(retry.current);
      retry.current = setTimeout(schedule, 100);
    } else finish();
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
      offset === undefined ? undefined : inverted
        ? offset + (current.current.getScrollGeometry?.().viewportHeight ?? 0) - current.current.viewOffset
        : offset + current.current.viewOffset,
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
  }, [clear, disclosure, finish, inverted, stopFollowing]);

  const jumpToUser = useCallback((id: string) => {
    finish();
    stopFollowing();
    pending.current = {
      id, userPrompt: true, attempts: 0, ready: true, failed: false,
    };
    attempt.current();
  }, [finish, stopFollowing]);

  return { collapseAndJump, jumpToUser, onScrollToIndexFailed, cancelJump: finish };
}

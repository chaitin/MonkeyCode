/**
 * [INPUT]: Chat transcript, process disclosure layouts and current scroll offset.
 * [OUTPUT]: The response under the viewport, visibility and target offset for its prompt.
 * [POS]: Chat screen only; layout reads stay outside the virtualized list.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ChatMessage } from '../types';
import type {
  MessageLayout,
  ProcessDisclosure,
} from '../lib/process-disclosure';
import {
  responseTurnAt,
  responseTurns,
  topJumpClearOfResponseEnd,
  topJumpShouldShow,
  type ResponseTurn,
} from '../lib/chat-top-jump';

interface Options {
  messages: readonly ChatMessage[];
  disclosure: ProcessDisclosure;
  viewOffset: number;
  enabled: boolean;
  getScrollOffset(): number;
  inverted?: boolean;
  getViewportHeight?(): number;
}

export function useTopUserJump({
  messages,
  disclosure,
  viewOffset,
  enabled,
  getScrollOffset,
  inverted = false,
  getViewportHeight,
}: Options) {
  const turns = useMemo(() => responseTurns(messages), [messages]);
  const layouts = useRef(new Map<string, MessageLayout>()).current;
  useEffect(() => () => layouts.clear(), [disclosure, inverted, layouts]);
  const [turn, setTurn] = useState<ResponseTurn | null>(null);
  const [visible, setVisible] = useState(false);

  const update = useCallback(
    (offset = getScrollOffset()) => {
      const viewportTop = (inverted ? -offset - (getViewportHeight?.() ?? 0) : offset) + viewOffset;
      const next = enabled
        ? responseTurnAt(turns, layouts, viewportTop)
        : null;
      setTurn(current =>
        current?.user.id === next?.user.id ? current : next,
      );
      const layout = next ? layouts.get(next.user.id) : null;
      const responseEnd = next
        ? layouts.get(next.assistantEndId) ??
          layouts.get(next.assistantStartId)
        : null;
      setVisible(
        Boolean(
          enabled &&
            next &&
            layout &&
            responseEnd &&
            topJumpShouldShow(layout.y + layout.height, viewportTop) &&
            topJumpClearOfResponseEnd(
              responseEnd.y + responseEnd.height,
              viewportTop,
            ),
        ),
      );
    },
    [enabled, getScrollOffset, getViewportHeight, inverted, layouts, turns, viewOffset],
  );

  useEffect(() => {
    const sync = () => {
      for (const [id, layout] of disclosure.layouts) {
        layouts.set(id, inverted ? { ...layout, y: -layout.y - layout.height } : layout);
      }
      update();
    };
    sync();
    return disclosure.subscribeLayouts(sync);
  }, [disclosure, inverted, layouts, update]);

  const targetOffset = useCallback(() => {
    const layout = turn ? layouts.get(turn.user.id) : null;
    if (!layout) return null;
    return Math.max(0, inverted ? -layout.y + viewOffset - (getViewportHeight?.() ?? 0) : layout.y - viewOffset);
  }, [getViewportHeight, inverted, layouts, turn, viewOffset]);

  return { visible, turn, onScroll: update, targetOffset };
}

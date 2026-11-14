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
}

export function useTopUserJump({
  messages,
  disclosure,
  viewOffset,
  enabled,
  getScrollOffset,
}: Options) {
  const turns = useMemo(() => responseTurns(messages), [messages]);
  const layouts = useRef(new Map<string, MessageLayout>());
  const [turn, setTurn] = useState<ResponseTurn | null>(null);
  const [visible, setVisible] = useState(false);

  const update = useCallback(
    (offset = getScrollOffset()) => {
      const viewportTop = offset + viewOffset;
      const next = enabled
        ? responseTurnAt(turns, layouts.current, viewportTop)
        : null;
      setTurn(current =>
        current?.user.id === next?.user.id ? current : next,
      );
      const layout = next ? layouts.current.get(next.user.id) : null;
      const responseEnd = next
        ? layouts.current.get(next.assistantEndId) ??
          layouts.current.get(next.assistantStartId)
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
    [enabled, getScrollOffset, turns, viewOffset],
  );

  useEffect(() => {
    const sync = () => {
      for (const [id, layout] of disclosure.layouts) {
        layouts.current.set(id, layout);
      }
      update();
    };
    sync();
    return disclosure.subscribeLayouts(sync);
  }, [disclosure, update]);

  const targetOffset = useCallback(() => {
    const layout = turn ? layouts.current.get(turn.user.id) : null;
    return layout ? Math.max(0, layout.y - viewOffset) : null;
  }, [turn, viewOffset]);

  return { visible, turn, onScroll: update, targetOffset };
}

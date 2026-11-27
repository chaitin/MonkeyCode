/** Resolve the prompt from the mounted message under the header, in screen coordinates. */
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ChatMessage } from '../types';
import type { MessageCellView, ProcessDisclosure } from '../lib/process-disclosure';
import { responseTurns, topJumpClearOfResponseEnd, topJumpShouldShow, type ResponseTurn } from '../lib/chat-top-jump';
import { scheduleScrollFrame } from '../lib/scroll-frame';

interface Options {
  messages: readonly ChatMessage[];
  disclosure: ProcessDisclosure;
  enabled: boolean;
  getViewportTop(): number | null;
}

function rowAt(top: number, cells: ReadonlyMap<string, MessageCellView>, previous: string | null) {
  function hit(id: string, cell?: MessageCellView) {
    const rect = cell?.getBoundingClientRect();
    return rect && rect.top <= top && top < rect.bottom
      ? { id, top: rect.top, bottom: rect.bottom }
      : null;
  }
  // Within a long response, scrolling typically needs just this one cell read.
  const same = previous && hit(previous, cells.get(previous));
  if (same) return same;
  for (const [id, cell] of cells) {
    if (id === previous) continue;
    const row = hit(id, cell);
    if (row) return row;
  }
  return null;
}

export function useTopUserJump({ messages, disclosure, enabled, getViewportTop }: Options) {
  const rows = useMemo(() => {
    const owners = new Map<string, { turn: ResponseTurn; index: number }>();
    for (const turn of responseTurns(messages)) {
      for (let i = turn.userIndex; i <= turn.assistantEndIndex; i++) {
        owners.set(messages[i].id, { turn, index: i });
      }
    }
    return owners;
  }, [messages]);
  const [promptId, setPromptId] = useState<string | null>(null);
  const lastRow = useRef<string | null>(null);
  const frame = useRef<number | null>(null);

  const measure = useCallback(() => {
    const top = getViewportTop();
    if (top === null) return;
    const cells = disclosure.cellViews;
    const hit = rowAt(top, cells, lastRow.current);
    lastRow.current = hit?.id ?? null;
    const owner = hit && rows.get(hit.id);
    if (!hit || !owner || hit.id === owner.turn.user.id) {
      setPromptId(null);
      return;
    }

    // A response can span multiple cells. Only read its neighbours if the
    // 72dp margin actually crosses a cell boundary.
    let { top: start, bottom: end } = hit;
    for (let i = owner.index - 1; !topJumpShouldShow(start, top) && i >= owner.turn.assistantStartIndex; i--) {
      const rect = cells.get(messages[i].id)?.getBoundingClientRect();
      if (!rect || rect.bottom <= rect.top) break;
      start = rect.top;
    }
    for (let i = owner.index + 1; !topJumpClearOfResponseEnd(end, top) && i <= owner.turn.assistantEndIndex; i++) {
      const rect = cells.get(messages[i].id)?.getBoundingClientRect();
      if (!rect || rect.bottom <= rect.top) break;
      end = rect.bottom;
    }
    const visible = topJumpShouldShow(start, top) && topJumpClearOfResponseEnd(end, top);
    setPromptId(visible ? owner.turn.user.id : null);
  }, [disclosure, getViewportTop, messages, rows]);

  // Always use the latest transcript when the frame fires, even if a stream
  // update arrived after the first layout notification in that frame.
  const latest = useRef(measure);
  useLayoutEffect(() => { latest.current = measure; }, [measure]);
  const onScroll = useCallback(() => {
    if (enabled) scheduleScrollFrame(frame, () => latest.current());
  }, [enabled]);

  useLayoutEffect(() => {
    lastRow.current = null;
    setPromptId(null);
    if (!enabled) return;
    const unsubscribe = disclosure.subscribeLayouts(onScroll);
    return () => {
      unsubscribe();
      if (frame.current !== null) cancelAnimationFrame(frame.current);
      frame.current = null;
    };
  }, [disclosure, enabled, onScroll]);
  useLayoutEffect(onScroll, [onScroll, measure]);

  return { turn: enabled && promptId ? rows.get(promptId)?.turn : null, onScroll };
}

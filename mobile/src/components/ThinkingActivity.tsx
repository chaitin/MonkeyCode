/** Reply activity ticks locally, without rerendering the transcript or mixing remote/client clocks. */
import React, { memo, useEffect, useMemo, useState } from 'react';
import type { ChatMessage, ToolCallDetail } from '../types';
import {
  ACTIVITY_STALL_MS,
  formatActivityDuration,
  replyActivity,
} from '../lib/reply-activity';
import { ActivityText } from './ActivityText';

export interface ThinkingActivityProps {
  message?: ChatMessage;
  toolCalls: Record<string, ToolCallDetail>;
  clientStartedAt?: number;
  attention?: 'permission' | 'question';
  compacting?: boolean;
}

export const ThinkingActivity = memo(function ThinkingActivityContent({
  message,
  toolCalls,
  clientStartedAt,
  attention,
  compacting = false,
}: ThinkingActivityProps) {
  const { busy, chars, text, thought, partCount } = replyActivity(
    message,
    toolCalls,
  );
  const at = message?.at;
  const id = message?.id;
  // Each interval stays in one clock: runtime at - startedAt, plus time since observed locally.
  const seen = useMemo(() => ({ id, at, client: Date.now() }), [id, at]);
  const quietObservation = useMemo(
    () => ({
      id,
      at,
      chars,
      partCount,
      text,
      thought,
      busy,
      attention,
      compacting,
      since: Date.now(),
    }),
    [id, at, chars, partCount, text, thought, busy, attention, compacting],
  );
  const quietSince = quietObservation.since;
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const current = Math.max(now, quietSince);
  const quiet = Math.max(0, current - quietSince);
  const stalled =
    !busy && !attention && !compacting && quiet >= ACTIVITY_STALL_MS;
  const runtimeElapsed =
    message?.startedAt !== undefined && at !== undefined
      ? Math.max(0, at - message.startedAt)
      : 0;
  const elapsed = Math.max(
    1000,
    runtimeElapsed + Math.max(0, current - seen.client),
    clientStartedAt === undefined ? 0 : Math.max(0, current - clientStartedAt),
  );
  const label =
    attention === 'permission'
      ? '等待你确认...'
      : attention === 'question'
      ? '等待你回答...'
      : stalled
      ? '等待模型响应...'
      : '正在思考...';
  return (
    <ActivityText
      text={label}
      active={!attention}
      warning={stalled}
      elapsed={`已用 ${formatActivityDuration(elapsed)}`}
      detail={
        stalled ? `已 ${formatActivityDuration(quiet)}没有新内容` : undefined
      }
    />
  );
});

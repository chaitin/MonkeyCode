/**
 * [INPUT]: Immutable chat history snapshots.
 * [OUTPUT]: Memoized display rows; observed boundaries survive history prepends.
 * [POS]: ChatScreen presentation only; protocol messages and persisted history stay intact.
 */
import type { ChatMessage, MessagePart } from '../types';

/** 一轮从用户消息开始；工具、附件和多段助手回复不另算一轮。 */
export function recentTurnStart(rows: readonly ChatMessage[], end = rows.length): number {
  let turns = 0;
  for (let i = end - 1; i >= 0; i--) {
    if (rows[i].role === 'user' && ++turns === 5) return i;
  }
  return 0;
}

function visibleParts(parts: MessagePart[]): MessagePart[] {
  return parts.filter(
    part =>
      part.type !== 'thought' &&
      part.type !== 'compaction' &&
      (part.type !== 'text' || Boolean(part.text.trim())),
  );
}

/** One projector per conversation. Never merge newly prepended history into an observed row. */
export function createChatTranscript() {
  let previous: ChatMessage[] = [];
  let cache = new Map<string, { sources: ChatMessage[]; row: ChatMessage }>();
  const visible = new WeakMap<ChatMessage, MessagePart[]>();
  return (messages: readonly ChatMessage[]): ChatMessage[] => {
    const groups: ChatMessage[][] = [];
    let tail: MessagePart | undefined;
    for (const message of messages) {
      let parts = visible.get(message);
      if (!parts) {
        parts = visibleParts(message.parts);
        visible.set(message, parts);
      }
      if (message.role === 'assistant' && !parts.length) continue;
      const group = groups.at(-1);
      if (
        message.role === 'assistant' &&
        group?.[0].role === 'assistant' &&
        tail?.type === 'tool_call' &&
        parts[0]?.type === 'tool_call' &&
        !cache.has(message.id)
      )
        group.push(message);
      else groups.push([message]);
      tail = parts.at(-1);
    }
    const next = new Map<
      string,
      { sources: ChatMessage[]; row: ChatMessage }
    >();
    const rows = groups.map(sources => {
      const first = sources[0];
      const cached = cache.get(first.id);
      if (
        cached &&
        cached.sources.length === sources.length &&
        sources.every((message, index) => message === cached.sources[index])
      ) {
        next.set(first.id, cached);
        return cached.row;
      }
      const last = sources[sources.length - 1];
      const row =
        sources.length === 1
          ? first
          : {
              ...first,
              parts: sources.flatMap(message => message.parts),
              streaming: last.streaming,
              endedAt: last.endedAt,
            };
      next.set(first.id, { sources, row });
      return row;
    });
    cache = next;
    if (
      previous.length !== rows.length ||
      rows.some((row, i) => row !== previous[i])
    )
      previous = rows;
    return previous;
  };
}

/** Stateless projection for callers that do not retain a conversation view. */
export function chatTranscript(
  messages: readonly ChatMessage[],
): ChatMessage[] {
  return createChatTranscript()(messages);
}

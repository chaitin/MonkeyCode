/**
 * [INPUT]: Immutable chat history snapshots.
 * [OUTPUT]: Display rows joining uninterrupted tool batches across assistant records.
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

/** Keep the first row ID and part positions stable as subsequent tool records stream in. */
export function chatTranscript(messages: readonly ChatMessage[]): ChatMessage[] {
  const rows: ChatMessage[] = [];
  for (const message of messages) {
    if (message.role !== 'assistant') {
      rows.push(message);
      continue;
    }
    const parts = visibleParts(message.parts);
    if (parts.length === 0) continue;
    const previous = rows.at(-1);
    if (
      previous?.role === 'assistant' &&
      visibleParts(previous.parts).at(-1)?.type === 'tool_call' &&
      parts[0].type === 'tool_call'
    ) {
      rows[rows.length - 1] = {
        ...previous,
        parts: [...previous.parts, ...message.parts],
        streaming: message.streaming,
        endedAt: message.endedAt,
      };
    } else rows.push(message);
  }
  return rows;
}

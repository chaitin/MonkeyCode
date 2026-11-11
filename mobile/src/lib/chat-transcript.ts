/**
 * [INPUT]: Immutable chat history snapshots.
 * [OUTPUT]: Display rows joining uninterrupted tool batches across assistant records.
 * [POS]: ChatScreen presentation only; protocol messages and persisted history stay intact.
 */
import type { ChatMessage, MessagePart } from '../types';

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

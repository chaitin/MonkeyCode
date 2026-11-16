/**
 * [INPUT]: Immutable chat transcript rows and native message layouts.
 * [OUTPUT]: Response turns, the turn under the viewport, and the top jump distance rule.
 * [POS]: Chat screen presentation; does not mutate messages or scroll state.
 */
import type { ChatMessage } from '../types';
import { t } from '../i18n';

/** 用户消息滚出视口上沿超过该距离后，才显示顶部定位按钮。 */
export const TOP_JUMP_GAP = 72;

export interface ResponseTurn {
  assistantStartIndex: number;
  assistantEndIndex: number;
  assistantStartId: string;
  assistantEndId: string;
  userIndex: number;
  user: ChatMessage;
  label: string;
}

/** 用户消息的一行预览；纯附件消息用文件名兜底，避免出现空胶囊。 */
export function userMessageLabel(message: ChatMessage): string {
  const text = message.parts
    .filter(part => part.type === 'text')
    .map(part => (part.type === 'text' ? part.text : ''))
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (text) return text;
  for (const part of message.parts) {
    if (part.type === 'file' && part.name.trim()) {
      return t('c7.attachment', { name: part.name });
    }
  }
  return t('c7.viewPrompt');
}

/**
 * Build one turn per user message. A single response may span several projected
 * assistant rows (tool batches), so the turn keeps the first and last row.
 */
export function responseTurns(messages: readonly ChatMessage[]): ResponseTurn[] {
  const turns: ResponseTurn[] = [];
  let userIndex = -1;
  for (let index = 0; index < messages.length; index += 1) {
    const message = messages[index];
    if (message.role === 'user') {
      userIndex = index;
      continue;
    }
    if (message.role !== 'assistant' || userIndex < 0) continue;
    const existing = turns.find(turn => turn.userIndex === userIndex);
    if (existing) {
      existing.assistantEndIndex = index;
      existing.assistantEndId = message.id;
      continue;
    }
    const user = messages[userIndex];
    turns.push({
      assistantStartIndex: index,
      assistantEndIndex: index,
      assistantStartId: message.id,
      assistantEndId: message.id,
      userIndex,
      user,
      label: userMessageLabel(user),
    });
  }
  return turns;
}

/** Latest response turn, kept as a convenience wrapper for callers and tests. */
export function currentResponseTurn(
  messages: readonly ChatMessage[],
): (ResponseTurn & { assistantIndex: number }) | null {
  const last = responseTurns(messages).at(-1);
  return last ? { ...last, assistantIndex: last.assistantEndIndex } : null;
}

/** The response whose projected rows contain the viewport's top edge. */
export function responseTurnAt(
  turns: readonly ResponseTurn[],
  layouts: ReadonlyMap<string, { y: number; height: number }>,
  viewportTop: number,
): ResponseTurn | null {
  for (const turn of turns) {
    const start = layouts.get(turn.assistantStartId);
    if (!start) continue;
    const end = layouts.get(turn.assistantEndId) ?? start;
    if (start.y <= viewportTop && end.y + end.height > viewportTop) {
      return turn;
    }
  }
  return null;
}

/** 视口上沿已经越过用户消息底部超过 gap 时显示。 */
export function topJumpShouldShow(
  userBottom: number,
  viewportTop: number,
  gap = TOP_JUMP_GAP,
): boolean {
  return viewportTop > userBottom + gap;
}

/** 视口上沿离响应末尾仍超过 gap 时，定位胶囊才不会被下一条用户消息顶住。 */
export function topJumpClearOfResponseEnd(
  responseBottom: number,
  viewportTop: number,
  gap = TOP_JUMP_GAP,
): boolean {
  return responseBottom - viewportTop > gap;
}

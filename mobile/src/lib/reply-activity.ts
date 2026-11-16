/** Runtime-independent activity facts and desktop-compatible duration formatting. */
import type { ChatMessage, ToolCallDetail } from '../types';
import { t } from '../i18n';

export const ACTIVITY_STALL_MS = 20_000;

export function replyActivity(
  message: ChatMessage | undefined,
  tools: Record<string, ToolCallDetail>,
) {
  let busy = false,
    chars = 0,
    text = '',
    thought = '';
  for (const part of message?.parts ?? []) {
    if (part.type === 'text') {
      chars += part.text.length;
      text = part.text;
    }
    if (part.type === 'thought') {
      chars += part.text.length;
      thought = part.text;
    }
    if (part.type === 'tool_call') {
      const status = tools[part.toolCallId]?.status;
      if (status === 'pending' || status === 'in_progress') busy = true;
    }
  }
  return { busy, chars, text, thought, partCount: message?.parts.length ?? 0 };
}

export function formatActivityDuration(ms: number): string {
  const seconds = Math.max(1, Math.round(ms / 1000));
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const rest = seconds % 60;
  if (hours)
    return minutes
      ? t('c4.hoursMin', { hours, minutes: t('c4.min', { minutes }) })
      : t('c4.hours', { hours });
  if (minutes)
    return rest
      ? t('c4.minMin', { minutes, seconds: t('c4.sec', { seconds: rest }) })
      : t('c4.min', { minutes });
  return t('c4.sec', { seconds });
}

import {
  TOP_JUMP_GAP,
  currentResponseTurn,
  topJumpShouldShow,
  userMessageLabel,
} from '../src/lib/chat-top-jump';
import type { ChatMessage } from '../src/types';

function user(id: string, text: string): ChatMessage {
  return {
    id,
    role: 'user',
    at: 1,
    parts: [{ type: 'text', text }],
  };
}

function assistant(id: string): ChatMessage {
  return {
    id,
    role: 'assistant',
    at: 2,
    parts: [{ type: 'text', text: '回答' }],
  };
}

describe('顶部回到本轮用户消息', () => {
  it('取最后一条助手消息前最近的用户消息', () => {
    const messages = [user('u1', '第一轮'), assistant('a1'), user('u2', '第二轮'), assistant('a2')];
    const turn = currentResponseTurn(messages);
    expect(turn?.user.id).toBe('u2');
    expect(turn?.userIndex).toBe(2);
    expect(turn?.assistantIndex).toBe(3);
    expect(turn?.label).toBe('第二轮');
  });

  it('最后一条还是用户消息时不提供入口', () => {
    expect(currentResponseTurn([user('u1', '刚发出'), assistant('a1')])).toBeTruthy();
    expect(currentResponseTurn([user('u1', '刚发出')])).toBeNull();
    expect(currentResponseTurn([assistant('a1')])).toBeNull();
  });

  it('用户消息只有附件时用文件名兜底', () => {
    const message: ChatMessage = {
      id: 'u1',
      role: 'user',
      at: 1,
      parts: [{ type: 'file', name: '截图.png', uri: 'file:///tmp/a.png' }],
    };
    expect(userMessageLabel(message)).toBe('[附件] 截图.png');
  });

  it('视口上沿超过用户消息底部 72dp 才显示', () => {
    expect(topJumpShouldShow(100, 100 + TOP_JUMP_GAP)).toBe(false);
    expect(topJumpShouldShow(100, 100 + TOP_JUMP_GAP + 1)).toBe(true);
    expect(topJumpShouldShow(100, 0)).toBe(false);
  });
});

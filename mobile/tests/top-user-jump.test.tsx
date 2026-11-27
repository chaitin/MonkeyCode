import React from 'react';
import Renderer, { act } from 'react-test-renderer';
import { ProcessDisclosure } from '../src/lib/process-disclosure';
import { useTopUserJump } from '../src/ui/use-top-user-jump';
import type { ChatMessage } from '../src/types';

function message(id: string, role: ChatMessage['role']): ChatMessage {
  return { id, role, at: 1, parts: [{ type: 'text', text: id }] };
}
const messages = [
  message('u1', 'user'), message('a1', 'assistant'),
  message('u2', 'user'), message('a2', 'assistant'), message('a3', 'assistant'),
];

function mountChat() {
  const disclosure = new ProcessDisclosure();
  const viewportTop = 200;
  let movement = 0;
  const getViewportTop = () => viewportTop;
  const bounds = jest.fn((top: number, bottom: number) => ({
    top: top - movement, bottom: bottom - movement,
  }));
  function mount(id: string, top: number, bottom: number) {
    disclosure.cellViews.set(id, { getBoundingClientRect: () => bounds(top, bottom) });
  }
  mount('u1', -2400, -2000);
  mount('a1', -2000, -500);
  mount('u2', -500, -100);
  mount('a2', -100, 700);
  mount('a3', 700, 1200);
  let controls!: ReturnType<typeof useTopUserJump>;
  function Harness({ enabled = true }: { enabled?: boolean }) {
    controls = useTopUserJump({ messages, disclosure, getViewportTop, enabled });
    return null;
  }
  let tree!: Renderer.ReactTestRenderer;
  act(() => { tree = Renderer.create(<Harness />); });
  const frame = () => act(() => { jest.advanceTimersByTime(20); });
  frame();
  return {
    disclosure, mount, bounds, frame,
    prompt: () => controls.turn?.user.id,
    scroll: () => controls.onScroll(),
    move: (delta: number) => { movement = delta; controls.onScroll(); frame(); },
    disable: () => act(() => { tree.update(<Harness enabled={false} />); }),
    unmount: () => { act(() => tree.unmount()); disclosure.dispose(); },
  };
}

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

it('原生补偿偏移且各行分批重新测量，屏上正文未动时保持原问题；真正滚动后跟随', () => {
  const chat = mountChat();
  try {
    expect(chat.prompt()).toBe('u2');
    chat.bounds.mockClear();
    // 同一段正文仍在标题下方。事件顺序与魅族录屏一致：先来 scroll，再来不同批次的布局。
    chat.scroll();
    chat.disclosure.recordLayout('a1', { index: 3, y: 63500, height: 1500 });
    chat.scroll();
    expect(chat.bounds).not.toHaveBeenCalled();
    chat.frame();
    expect(chat.prompt()).toBe('u2');
    chat.disclosure.recordLayout('a2', { index: 1, y: 59500 + 4523, height: 800 });
    chat.frame();
    expect(chat.prompt()).toBe('u2');
    chat.move(-1300);
    expect(chat.prompt()).toBe('u1');
  } finally { chat.unmount(); }
});

it('72dp 边界按整轮判断，跨助手行不闪退，卸载的正文不再参与命中', () => {
  const chat = mountChat();
  try {
    chat.move(-228); // 用户消息底边距离定位线刚好 72dp。
    expect(chat.prompt()).toBeUndefined();
    chat.move(-227);
    expect(chat.prompt()).toBe('u2');
    chat.move(495); // 在 a2 末尾 5dp，下面的 a3 属于同一轮。
    expect(chat.prompt()).toBe('u2');
    chat.move(928); // 离整轮末尾刚好 72dp。
    expect(chat.prompt()).toBeUndefined();
    chat.move(0);
    chat.disclosure.forgetLayout('a2');
    chat.frame();
    expect(chat.prompt()).toBeUndefined();
    chat.disable();
    chat.bounds.mockClear();
    chat.scroll();
    chat.frame();
    expect(chat.bounds).not.toHaveBeenCalled();
  } finally { chat.unmount(); }
});

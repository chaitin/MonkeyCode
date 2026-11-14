import {
  CHAT_MEMORY_WINDOW,
  splitArchivedWindow,
} from '../src/store/chat';

it('只保留最近的内存窗口，更早的消息留给上翻缓冲', () => {
  const messages = Array.from(
    { length: CHAT_MEMORY_WINDOW + 25 },
    (_, index) => index,
  );
  const { older, current } = splitArchivedWindow(messages);

  expect(older).toHaveLength(25);
  expect(current).toHaveLength(CHAT_MEMORY_WINDOW);
  expect(older[24]).toBe(24);
  expect(current[0]).toBe(25);
  expect(current.at(-1)).toBe(CHAT_MEMORY_WINDOW + 24);
});

it('短会话不裁剪', () => {
  const messages = [1, 2, 3];
  const { older, current } = splitArchivedWindow(messages);

  expect(older).toHaveLength(0);
  expect(current).toEqual(messages);
});

it('恰好等于窗口时也不产生缓冲', () => {
  const messages = Array.from({ length: CHAT_MEMORY_WINDOW }, (_, i) => i);
  const { older, current } = splitArchivedWindow(messages);

  expect(older).toHaveLength(0);
  expect(current).toHaveLength(CHAT_MEMORY_WINDOW);
});

import { countChanges } from '../src/ui/chat-count-toast';

const positions = (ids: string[]) => new Map(ids.map((id, i) => [id, i]));
it('前插历史只计新增 ID，不把移动下标的旧消息计为重挂', () => {
  expect(countChanges(positions(['a','b']), positions(['x','y','a','b']), 'a')).toBe('上方+2');
});
it('窗口长度不变也报告两端分别移入、移出的消息', () => {
  expect(countChanges(positions(['a','b','c']), positions(['b','c','d']), 'b')).toBe('上方−1、下方+1');
});

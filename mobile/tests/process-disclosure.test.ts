import { ProcessDisclosure } from '../src/lib/process-disclosure';

const groups = (...ids: string[]) =>
  ids.map(id => ({ id, messageId: 'reply' }));
let store: ProcessDisclosure;
beforeEach(() => {
  jest.useFakeTimers();
  store = new ProcessDisclosure();
});
afterEach(() => {
  store.dispose();
  jest.useRealTimers();
});

it('opens only the latest live group; the previous group closes three seconds after its successor appears', () => {
  store.sync(groups('a'), ['a']);
  expect(store.isOpen('a')).toBe(true);
  store.sync(groups('a', 'b'), ['a', 'b']);
  expect(store.openCount()).toBe(2);
  jest.advanceTimersByTime(2999);
  expect(store.isOpen('a')).toBe(true);
  // More tools in the same group do not reset the previous group's deadline.
  store.sync(groups('a', 'b'), ['a', 'b']);
  jest.advanceTimersByTime(1);
  expect(store.isOpen('a')).toBe(false);
  expect(store.isOpen('b')).toBe(true);
});

it('preserves manual disclosure across repeated snapshots and older history prepends', () => {
  store.sync(groups('a'), ['a']);
  store.toggle('a', false);
  store.sync(groups('old', 'a'), ['a']);
  expect(store.isOpen('a')).toBe(false);
  store.toggle('old', true);
  store.sync(groups('older', 'old', 'a'), ['a']);
  expect(store.isOpen('old')).toBe(true);
  expect(store.isOpen('older')).toBe(false);
});

it('manual interaction cancels a pending auto-close, while finishing the turn folds its live groups', () => {
  store.sync(groups('a'), ['a']);
  store.sync(groups('a', 'b'), ['a', 'b']);
  store.toggle('a', false);
  store.toggle('a', true);
  jest.advanceTimersByTime(3000);
  expect(store.isOpen('a')).toBe(true);
  store.sync(groups('a', 'b'), []);
  expect(store.openCount()).toBe(0);
  store.toggle('a', true);
  store.sync(groups('a', 'b'), []);
  expect(store.isOpen('a')).toBe(true);
});

it('bulk collapse cancels deadlines and keeps existing groups folded until a new live group appears', () => {
  store.sync(groups('a'), ['a']);
  store.sync(groups('a', 'b'), ['a', 'b']);
  store.collapseAll();
  expect(store.openCount()).toBe(0);
  expect(store.bulkClosing()).toBe(true);
  store.finishBulkClose();
  store.sync(groups('a', 'b'), ['a', 'b']);
  expect(store.openCount()).toBe(0);
  store.sync(groups('a', 'b', 'c'), ['a', 'b', 'c']);
  expect(store.isOpen('c')).toBe(true);
  expect(store.isOpen('a')).toBe(false);
  jest.advanceTimersByTime(3000);
  expect(store.openCount()).toBe(1);
});

it('locked live groups cannot be folded and survive bulk closing (T31)', () => {
  const parent = {
    id: 'process',
    messageId: 'reply',
    kind: 'process' as const,
  };
  const batch = {
    id: 'batch',
    messageId: 'reply',
    parentId: parent.id,
    kind: 'tools' as const,
  };
  // 只有最后出现的那一组是「正在执行」的
  store.sync([parent, batch], ['batch'], [parent.id, batch.id]);
  expect(store.isOpen(parent.id)).toBe(true);
  expect(store.isOpen(batch.id)).toBe(true);
  expect(store.isLocked(batch.id)).toBe(true);
  // 锁定组不计入可收起数量：只剩它展开时不该出现收起入口
  expect(store.openCount()).toBe(0);

  store.toggle(batch.id, false);
  expect(store.isOpen(batch.id)).toBe(true);
  store.collapseAll();
  expect(store.isOpen(parent.id)).toBe(true);
  expect(store.isOpen(batch.id)).toBe(true);

  // 这一轮结束后解锁：既不再被锁，也恢复正常的展开 / 收起语义
  store.finishBulkClose();
  store.sync([parent, batch], [], []);
  expect(store.isLocked(batch.id)).toBe(false);
  // 空 eligible 会把上一轮的展开资格收回
  expect(store.openCount()).toBe(0);
  store.toggle(batch.id, true);
  expect(store.isOpen(batch.id)).toBe(true);
  expect(store.openCount()).toBe(1);
  store.toggle(batch.id, false);
  expect(store.isOpen(batch.id)).toBe(false);
  store.collapseAll();
  expect(store.openCount()).toBe(0);
});

it('locked ids outside the current group set are ignored', () => {
  store.sync(groups('a'), ['a'], ['gone']);
  expect(store.isLocked('gone')).toBe(false);
  expect(store.openCount()).toBe(1);
  store.collapseAll();
  expect(store.isOpen('a')).toBe(false);
});

it('scope disposal cancels delayed changes', () => {
  const listener = jest.fn();
  store.subscribe(listener);
  store.sync(groups('a'), ['a']);
  store.sync(groups('a', 'b'), ['a', 'b']);
  listener.mockClear();
  store.dispose();
  jest.advanceTimersByTime(3000);
  expect(listener).not.toHaveBeenCalled();
});

it('auto-folds only the previous tool card, leaving its outer process expanded', () => {
  const parent = {
    id: 'process',
    messageId: 'reply',
    kind: 'process' as const,
  };
  const a = {
    id: 'a',
    messageId: 'reply',
    parentId: parent.id,
    kind: 'tools' as const,
  };
  const b = { ...a, id: 'b' };
  store.sync([parent, a], [a.id]);
  expect(store.isOpen(parent.id)).toBe(true);
  expect(store.isOpen(a.id)).toBe(true);
  store.sync([parent, a, b], [a.id, b.id]);
  jest.advanceTimersByTime(3000);
  expect(store.isOpen(a.id)).toBe(false);
  expect(store.isOpen(b.id)).toBe(true);
  expect(store.isOpen(parent.id)).toBe(true);
  store.sync([parent, a, b], []);
  expect(store.openCount()).toBe(0);
});

it('opening a historical process reveals the latest inner card; closing it also folds its children', () => {
  store.sync(
    [
      { id: 'process', messageId: 'reply', kind: 'process' },
      { id: 'a', messageId: 'reply', kind: 'tools', parentId: 'process' },
      { id: 'b', messageId: 'reply', kind: 'tools', parentId: 'process' },
    ],
    [],
  );
  store.toggle('process', true);
  expect(store.isOpen('a')).toBe(false);
  expect(store.isOpen('b')).toBe(true);
  store.toggle('a', true);
  store.toggle('process', false);
  expect(store.openCount()).toBe(0);
});

const nested = [
  { id: 'process', messageId: 'reply', kind: 'process' as const },
  { id: 'a', messageId: 'reply', kind: 'tools' as const, parentId: 'process' },
  { id: 'b', messageId: 'reply', kind: 'tools' as const, parentId: 'process' },
];

it.each(['b', 'process'])(
  'entering a running task reopens the latest card when %s was folded',
  folded => {
    store.sync(nested, ['a', 'b']);
    store.toggle(folded, false);
    store.enter();
    store.sync(nested, ['a', 'b']);
    expect(store.isOpen('process')).toBe(true);
    expect(store.isOpen('b')).toBe(true);
    expect(store.isOpen('a')).toBe(false);
    jest.advanceTimersByTime(3000);
    expect(store.isOpen('b')).toBe(true);
    // The entry request is consumed: manual folding during this visit wins over future snapshots.
    store.toggle('b', false);
    store.sync(nested, ['a', 'b']);
    expect(store.isOpen('b')).toBe(false);
  },
);

it('an entry waits for cached/history groups and eligibility; normally completed tasks stay folded', () => {
  store.enter();
  store.sync([], []);
  store.sync(nested, []);
  expect(store.openCount()).toBe(0);
  store.sync(nested, ['a', 'b']);
  expect(store.isOpen('process')).toBe(true);
  expect(store.isOpen('b')).toBe(true);
  store.sync(nested, []);
  store.enter();
  store.sync(nested, []);
  expect(store.openCount()).toBe(0);
});

it('reentering during bulk folding reveals the latest group once the existing animation finishes', () => {
  store.sync(nested, ['a', 'b']);
  store.collapseAll();
  store.enter();
  store.sync(nested, ['a', 'b']);
  expect(store.openCount()).toBe(0);
  store.finishBulkClose();
  expect(store.isOpen('process')).toBe(true);
  expect(store.isOpen('b')).toBe(true);
  expect(store.isOpen('a')).toBe(false);
});

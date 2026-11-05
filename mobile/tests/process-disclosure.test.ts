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

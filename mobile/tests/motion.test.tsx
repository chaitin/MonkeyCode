/** System changes override the saved app preference without persisting accessibility state. */
import React from 'react';
import { AccessibilityInfo, Text } from 'react-native';
import Renderer, { act } from 'react-test-renderer';

let mockPreference = false;
const mockPersist = jest.fn();
jest.mock('../src/store/ui', () => ({
  useUI: () => ({ motionReduced: mockPreference }),
  setMotionReduced: (...args: unknown[]) => mockPersist(...args),
}));
import { useMotionReduced } from '../src/ui/motion';

function Probe({ id = 'motion' }: { id?: string }) {
  const reduced = useMotionReduced();
  return <Text testID={id}>{String(reduced)}</Text>;
}
let nativeChange: (value: boolean) => void;
let resolveQuery: (value: boolean) => void;
let remove: jest.Mock;
const trees = new Set<Renderer.ReactTestRenderer>();
async function mount(element: React.ReactElement) {
  let tree!: Renderer.ReactTestRenderer;
  await act(async () => {
    tree = Renderer.create(element);
  });
  trees.add(tree);
  return tree;
}
function value(tree: Renderer.ReactTestRenderer, id = 'motion') {
  return tree.root.findByProps({ testID: id }).props.children;
}
beforeEach(() => {
  mockPreference = false;
  mockPersist.mockClear();
  remove = jest.fn();
  jest.spyOn(AccessibilityInfo, 'addEventListener').mockImplementation(((
    _event: string,
    listener: (value: boolean) => void,
  ) => {
    nativeChange = listener;
    return { remove };
  }) as unknown as typeof AccessibilityInfo.addEventListener);
  jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled').mockImplementation(
    () =>
      new Promise<boolean>(resolve => {
        resolveQuery = resolve;
      }),
  );
});
afterEach(async () => {
  await act(async () => {
    trees.forEach(tree => tree.unmount());
  });
  trees.clear();
  jest.restoreAllMocks();
});

it('shares one native subscription and updates every consumer live', async () => {
  const tree = await mount(
    <>
      <Probe id="one" />
      <Probe id="two" />
    </>,
  );
  await act(async () => resolveQuery(false));
  expect(value(tree, 'one')).toBe('false');
  expect(AccessibilityInfo.addEventListener).toHaveBeenCalledTimes(1);
  expect(AccessibilityInfo.isReduceMotionEnabled).toHaveBeenCalledTimes(1);
  await act(async () => nativeChange(true));
  expect(value(tree, 'one')).toBe('true');
  expect(value(tree, 'two')).toBe('true');
  expect(mockPreference).toBe(false);
  expect(mockPersist).not.toHaveBeenCalled();
  await act(async () => tree.unmount());
  trees.delete(tree);
  expect(remove).toHaveBeenCalledTimes(1);
});

it('keeps motion reduced when either the app or the system requests it', async () => {
  const tree = await mount(<Probe />);
  await act(async () => resolveQuery(false));
  mockPreference = true;
  await act(async () => tree.update(<Probe />));
  expect(value(tree)).toBe('true');
  await act(async () => nativeChange(true));
  mockPreference = false;
  await act(async () => tree.update(<Probe />));
  expect(value(tree)).toBe('true');
  await act(async () => nativeChange(false));
  expect(value(tree)).toBe('false');
});

it('ignores a stale initial query after a newer native change', async () => {
  const tree = await mount(<Probe />);
  await act(async () => nativeChange(true));
  await act(async () => resolveQuery(false));
  expect(value(tree)).toBe('true');
});

it('ignores an initial query from an unmounted subscription', async () => {
  const first = await mount(<Probe />);
  const oldQuery = resolveQuery;
  await act(async () => first.unmount());
  trees.delete(first);
  const next = await mount(<Probe />);
  await act(async () => resolveQuery(true));
  await act(async () => oldQuery(false));
  expect(value(next)).toBe('true');
});

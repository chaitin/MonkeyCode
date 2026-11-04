import React from 'react';
import Renderer, { act } from 'react-test-renderer';
import { Text } from 'react-native';
import {
  resetTaskAttention,
  setTaskAttention,
  useTaskAttention,
} from '../src/store/attention';

function Counter({ machine }: { machine: string }) {
  const waiting = useTaskAttention(machine);
  return <Text testID="pending">{[...waiting].join(',')}</Text>;
}
let tree: Renderer.ReactTestRenderer;
beforeEach(resetTaskAttention);
afterEach(() => {
  act(() => tree?.unmount());
  resetTaskAttention();
});
it('separates pending decisions by device and clears only the resolved task', () => {
  act(() => {
    tree = Renderer.create(<Counter machine="mac" />);
  });
  act(() => {
    setTaskAttention('mac', 'a', true);
    setTaskAttention('pc', 'b', true);
    setTaskAttention('mac', 'c', true);
  });
  expect(tree.root.findByProps({ testID: 'pending' }).props.children).toBe(
    'a,c',
  );
  act(() => setTaskAttention('mac', 'a', false));
  expect(tree.root.findByProps({ testID: 'pending' }).props.children).toBe('c');
  act(() => tree.update(<Counter machine="pc" />));
  expect(tree.root.findByProps({ testID: 'pending' }).props.children).toBe('b');
});
it('removes previous-account attention when the account scope resets', () => {
  act(() => {
    tree = Renderer.create(<Counter machine="mac" />);
    setTaskAttention('mac', 'private-task', true);
  });
  act(resetTaskAttention);
  expect(tree.root.findByProps({ testID: 'pending' }).props.children).toBe('');
});

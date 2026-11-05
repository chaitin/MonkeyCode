import React from 'react';
import { Text } from 'react-native';
import Renderer, { act } from 'react-test-renderer';
import { useScopedState } from '../src/ui/use-scoped-state';

it('late attachment/cancel completion updates its originating task, while other task controls stay untouched', async () => {
  const callbacks = new Map<string, (value: string) => void>();
  function Controls({ task }: { task: string }) {
    const [value, setValue] = useScopedState(task, 'empty');
    callbacks.set(task, setValue);
    return <Text testID="state">{value}</Text>;
  }
  let tree!: Renderer.ReactTestRenderer;
  await act(async () => {
    tree = Renderer.create(<Controls task="A" />);
  });
  const read = () => tree.root.findByProps({ testID: 'state' }).props.children;
  try {
    const finishA = callbacks.get('A')!;
    await act(async () => {
      tree.update(<Controls task="B" />);
    });
    await act(async () => finishA('A-upload-complete'));
    expect(read()).toBe('empty');
    await act(async () => callbacks.get('B')!('B-draft'));
    await act(async () => {
      tree.update(<Controls task="A" />);
    });
    expect(read()).toBe('A-upload-complete');
    await act(async () => {
      tree.update(<Controls task="B" />);
    });
    expect(read()).toBe('B-draft');
  } finally {
    await act(async () => tree.unmount());
  }
});

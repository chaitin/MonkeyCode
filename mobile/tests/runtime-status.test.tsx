import React from 'react';
import Renderer, { act } from 'react-test-renderer';
import { Text } from 'react-native';
let mockAccount = 'a';
const mockPhase: Record<string, string> = { a: 'ready', b: 'connecting' };
jest.mock('../src/api/settings', () => ({
  accountIdentity: () => mockAccount,
}));
jest.mock('../src/store/sessions', () => ({
  acquireRuntime: jest.fn((id: string) => ({
    client: { phase: () => mockPhase[id] },
  })),
  ensureConnected: jest.fn(async () => {}),
  releaseRuntime: jest.fn(),
}));
import { useRuntimeConnectionStatus } from '../src/store/runtime-status';
import { acquireRuntime, releaseRuntime } from '../src/store/sessions';
function Status({ id }: { id: string | null }) {
  return <Text>{useRuntimeConnectionStatus(id)}</Text>;
}
it('tracks actual runtime phases, changes device/account safely, and releases timers and references', async () => {
  jest.useFakeTimers();
  const cleared = jest.spyOn(global, 'clearInterval');
  let tree!: Renderer.ReactTestRenderer;
  try {
    await act(async () => {
      tree = Renderer.create(<Status id="a" />);
    });
    expect(tree.root.findByType(Text).props.children).toBe('已连接');
    mockPhase.a = 'reconnecting';
    await act(async () => jest.advanceTimersByTime(1500));
    expect(tree.root.findByType(Text).props.children).toBe('重新连接中');
    await act(async () => tree.update(<Status id="b" />));
    expect(releaseRuntime).toHaveBeenCalledWith('a');
    expect(tree.root.findByType(Text).props.children).toBe('连接中');
    mockAccount = 'other';
    await act(async () => tree.update(<Status id="b" />));
    expect(acquireRuntime).toHaveBeenCalledTimes(3);
    await act(async () => tree.update(<Status id={null} />));
    expect(tree.root.findByType(Text).props.children).toBe('未连接');
    expect(cleared).toHaveBeenCalledTimes(3);
  } finally {
    await act(async () => tree?.unmount());
    cleared.mockRestore();
    jest.useRealTimers();
  }
});

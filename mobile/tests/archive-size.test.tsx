jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest'),
);
import React from 'react';
import Renderer, { act } from 'react-test-renderer';
import { Text } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useAccountArchiveSize } from '../src/store/archive-size';
import {
  accountArchiveBytes,
  clearAccountArchives,
  saveSessions,
} from '../src/store/archive';
function Size() {
  const query = useAccountArchiveSize('https://a', 'u');
  return <Text>{query.value}</Text>;
}
it('updates the account total after cache writes and clearing, without counting another account', async () => {
  await AsyncStorage.clear();
  jest.useFakeTimers();
  let tree!: Renderer.ReactTestRenderer;
  try {
    await act(async () => {
      tree = Renderer.create(<Size />);
    });
    expect(tree.root.findByType(Text).props.children).toBe(0);
    await act(async () => {
      await saveSessions('https://a#u#device-1', []);
      await saveSessions('https://a#u#device-2', []);
      await saveSessions('https://b#u#device-1', []);
      jest.advanceTimersByTime(500);
    });
    const expected = await accountArchiveBytes('https://a', 'u');
    expect(expected).toBeGreaterThan(0);
    expect(tree.root.findByType(Text).props.children).toBe(expected);
    await act(async () => {
      await clearAccountArchives('https://a', 'u');
      jest.advanceTimersByTime(500);
    });
    expect(tree.root.findByType(Text).props.children).toBe(0);
    expect(await accountArchiveBytes('https://b', 'u')).toBeGreaterThan(0);
  } finally {
    await act(async () => tree?.unmount());
    jest.useRealTimers();
  }
});

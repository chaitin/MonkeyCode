/** Old async results cannot overwrite a page opened for another account/device. */
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest'),
);
jest.mock('../src/api/settings', () => ({
  readSettingsConfig: jest.fn(),
  assertAccount: jest.fn(),
  accountIdentity: () => 'account',
}));
import React from 'react';
import ReactTestRenderer, { act } from 'react-test-renderer';
import {
  useSettingsQuery,
  useSettingsConfig,
  invalidateSettingsConfig,
} from '../src/store/settings';
import { readSettingsConfig } from '../src/api/settings';
import { settingsResourceCache } from '../src/store/resource-catalogs';
import AsyncStorage from '@react-native-async-storage/async-storage';
const config = {
  viewRevision: 1,
  display: { tool_summaries: true },
  resourcePreferences: {
    enabled: {},
    tool_states: {},
    connector_bindings: {},
    builtin_tools: {},
  },
  server: { experts: [], skills: [], rules: [], connectors: [] },
  resourceRules: [],
  resourceSkills: [],
  expertSummaries: [],
  skills: [],
};
beforeEach(async () => {
  settingsResourceCache.reset();
  await AsyncStorage.clear();
});

test('resource writes refresh mounted home counts and resource lists, and remove listeners on unmount', async () => {
  const read = jest.mocked(readSettingsConfig);
  read.mockResolvedValue(config);
  const values: number[] = [];
  function Page({ index }: { index: number }) {
    const query = useSettingsConfig('machine', 'account');
    values[index] = query.value?.viewRevision ?? 0;
    return null;
  }
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await act(async () => {
    tree = ReactTestRenderer.create(
      <>
        <Page index={0} />
        <Page index={1} />
      </>,
    );
  });
  expect(values).toEqual([1, 1]);
  read.mockResolvedValue({ ...config, viewRevision: 2 });
  await act(async () => invalidateSettingsConfig());
  expect(values).toEqual([2, 2]);
  await act(async () => tree.unmount());
  const calls = read.mock.calls.length;
  invalidateSettingsConfig();
  expect(read).toHaveBeenCalledTimes(calls);
});
test('changing the query key aborts previous loading and discards its late result', async () => {
  let resolveOld!: (v: string) => void;
  let signal: AbortSignal | undefined;
  const old = (s?: AbortSignal) => {
    signal = s;
    return new Promise<string>(resolve => {
      resolveOld = resolve;
    });
  };
  const latest = async () => 'new account';
  let value: string | null = null;
  function Page({
    id,
    load,
  }: {
    id: string;
    load: (s?: AbortSignal) => Promise<string>;
  }) {
    value = useSettingsQuery(id, load).value;
    return null;
  }
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await act(async () => {
    tree = ReactTestRenderer.create(<Page id="old" load={old} />);
  });
  await act(async () => {
    tree.update(<Page id="new" load={latest} />);
  });
  expect(signal?.aborted).toBe(true);
  expect(value).toBe('new account');
  await act(async () => {
    resolveOld('stale account');
  });
  expect(value).toBe('new account');
  await act(async () => tree.unmount());
});

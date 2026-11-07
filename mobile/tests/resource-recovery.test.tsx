jest.mock('../src/store/models', () => ({
  loadModelCatalog: jest.fn(async () => {}),
}));
jest.mock('../src/store/resource-catalogs', () => ({
  loadSettingsCatalog: jest.fn(async () => {}),
}));
import React from 'react';
import { AppState } from 'react-native';
import ReactTestRenderer, { act } from 'react-test-renderer';
import { useResourceRecovery } from '../src/store/resource-recovery';
import { loadModelCatalog } from '../src/store/models';
import { loadSettingsCatalog } from '../src/store/resource-catalogs';

test('checks on startup, foreground recovery and device reconnection, then removes the listener', async () => {
  let change!: (state: 'active' | 'background') => void;
  const remove = jest.fn();
  const listener = jest
    .spyOn(AppState, 'addEventListener')
    .mockImplementation((_type, handler) => {
      change = handler;
      return { remove };
    });
  function App({ online }: { online: boolean }) {
    useResourceRecovery('account', 'machine', online);
    return null;
  }
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await act(async () => {
    tree = ReactTestRenderer.create(<App online={false} />);
  });
  expect(loadModelCatalog).toHaveBeenCalledTimes(1);
  expect(loadSettingsCatalog).not.toHaveBeenCalled();
  await act(async () => tree.update(<App online />));
  expect(loadSettingsCatalog).toHaveBeenCalledWith('machine', 'account');
  await act(async () => {
    change('background');
    change('active');
  });
  expect(loadSettingsCatalog).toHaveBeenCalledTimes(2);
  await act(async () => tree.unmount());
  expect(remove).toHaveBeenCalledTimes(2);
  listener.mockRestore();
});

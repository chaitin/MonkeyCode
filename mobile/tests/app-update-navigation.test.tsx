import React from 'react';
import Renderer, { act } from 'react-test-renderer';
import { AppUpdateSheet } from '../src/components/AppUpdateSheet';
import { IntroScreen } from '../src/screens/IntroScreen';
import { closeSheet, openSheet, resetSheetsForTests, sheetRequest } from '../src/store/sheets';
import { startAutomaticUpdates } from '../src/update/service';
import type { VersionInfo } from '../src/update/protocol';
import App from '../App';

jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);
jest.mock('@react-native-async-storage/async-storage', () => require('@react-native-async-storage/async-storage/jest'));
jest.mock('../src/update/service', () => ({
  setUpdateServer: jest.fn(),
  startAutomaticUpdates: jest.fn(() => jest.fn()),
  checkForUpdates: jest.fn(async () => null),
  useAppUpdate: () => ({ enabled: false }),
}));
jest.mock('../src/auth/session', () => ({ auth: {
  current: jest.fn(() => null),
  restore: jest.fn(async () => null),
  onChange: jest.fn(() => jest.fn()),
  listAccounts: jest.fn(async () => []),
  setPairingHandler: jest.fn(),
} }));
// 只隔离原生导航宿主，保留 App 的真实路由状态、sheet 请求和返回逻辑。
jest.mock('../src/ui/RouteNavigator', () => ({
  RouteNavigator: ({ route, renderScene }: { route: import('../App').Route; renderScene(route: import('../App').Route): React.ReactNode }) => renderScene(route),
  usesSeparateNativePageStack: () => false,
}));

const info: VersionInfo = { version: '26.1111.3', publishedAt: '2026-11-11T08:00:00Z', changelog: { items: ['更新测试。'] } };
let tree: Renderer.ReactTestRenderer;
beforeEach(async () => {
  jest.useFakeTimers();
  resetSheetsForTests();
  jest.mocked(startAutomaticUpdates).mockClear();
  await act(async () => { tree = Renderer.create(<App />); });
  await act(async () => { jest.advanceTimersByTime(250); });
});
afterEach(async () => {
  await act(async () => tree?.unmount());
  closeSheet();
  jest.useRealTimers();
});

function prompt() {
  const calls = jest.mocked(startAutomaticUpdates).mock.calls;
  expect(calls.length).toBeGreaterThan(0);
  return calls[calls.length - 1][0];
}

it('未登录也通过全局 sheet 提醒，稍后关闭后仍留在欢迎页', async () => {
  expect(tree.root.findAllByType(IntroScreen)).toHaveLength(1);
  await act(async () => { expect(prompt()(info)).toBe(true); });
  expect(sheetRequest()).toMatchObject({ kind: 'app-update', info });
  await act(async () => tree.root.findByType(AppUpdateSheet).props.onClose());
  expect(tree.root.findAllByType(IntroScreen)).toHaveLength(1);
  expect(sheetRequest()).toBeNull();
});

it('更新提示只能用右上角关闭：点空白和下滑都不关闭', async () => {
  const { sheetAllowsBackdropDismiss } = require('../src/ui/NativePage') as typeof import('../src/ui/NativePage');
  expect(sheetAllowsBackdropDismiss('sheet:app-update')).toBe(false);
  expect(sheetAllowsBackdropDismiss('sheet:webauth')).toBe(false);
  expect(sheetAllowsBackdropDismiss('sheet:workspace-download')).toBe(true);
  expect(sheetAllowsBackdropDismiss('sheet:device')).toBe(true);
  expect(sheetAllowsBackdropDismiss('sheet:model')).toBe(true);
  await act(async () => { prompt()(info); });
  // 弹层仍在；关闭按钮是唯一出口。
  expect(sheetRequest()).toMatchObject({ kind: 'app-update' });
  await act(async () => tree.root.findByType(AppUpdateSheet).props.onClose());
  expect(sheetRequest()).toBeNull();
});

it('已有其他 sheet 时自动提示不覆盖其请求', async () => {
  const request = { kind: 'server' as const, serverUrl: '', onSubmit: jest.fn() };
  await act(async () => openSheet(request));
  expect(prompt()(info)).toBe(false);
  expect(sheetRequest()).toBe(request);
});

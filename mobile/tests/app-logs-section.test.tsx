/**
 * [INPUT]: 依赖 AppLogsSection 与 mock 掉的原生日志桥。
 * [OUTPUT]: 校验列表、空态、平台隐藏与分享去重。
 * [POS]: 设置页「APP 运行数据」的回归测试；不需要真实原生模块。
 */
import { installLocales } from '../src/i18n/locales';
import { setLocale } from '../src/i18n';
// 文案来自 i18n；这组断言写的是简中原文。
installLocales();
setLocale('zh-CN');

import React from 'react';
import Renderer, { act } from 'react-test-renderer';
import { Text } from 'react-native';

import { AppLogsSection } from '../src/components/AppLogsSection';
import { appLogsSupported, listAppLogs, shareAppLog } from '../src/log';
import { SettingsRow } from '../src/ui/settings/SettingsRow';
import { SettingsScope } from '../src/ui/settings/controls';
import { showToast } from '../src/ui/toast';

jest.mock('../src/log', () => ({
  appLogsSupported: jest.fn(() => true),
  listAppLogs: jest.fn(),
  shareAppLog: jest.fn(),
}));
jest.mock('../src/ui/toast', () => ({ showToast: jest.fn() }));
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);
jest.mock('@react-native-async-storage/async-storage', () => require('@react-native-async-storage/async-storage/jest'));

let tree: Renderer.ReactTestRenderer;
beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(appLogsSupported).mockReturnValue(true);
  jest.mocked(listAppLogs).mockResolvedValue([]);
  jest.mocked(shareAppLog).mockResolvedValue(undefined);
});
afterEach(() => { act(() => tree?.unmount()); });

async function mount() {
  await act(async () => {
    tree = Renderer.create(
      <SettingsScope>
        <AppLogsSection />
      </SettingsScope>,
    );
  });
}

it('无日志时显示空态，不支持的平台隐藏整节', async () => {
  await mount();
  expect(tree.root.findAllByType(SettingsRow)[0].props.label).toBe('暂无运行日志');
  jest.mocked(appLogsSupported).mockReturnValue(false);
  act(() => tree.update(<AppLogsSection />));
  expect(tree.toJSON()).toBeNull();
});

it('列出文件、时间和大小，点击分享且不重复触发', async () => {
  const file = { name: 'app-1700000000000-abcdef12.log', timestamp: 1700000000000, size: 2048 };
  jest.mocked(listAppLogs).mockResolvedValue([file]);
  let finish: () => void = () => {};
  jest.mocked(shareAppLog).mockImplementation(
    () => new Promise<void>(resolve => { finish = resolve; }),
  );
  await mount();
  const row = tree.root.findByType(SettingsRow);
  expect(row.props.subtitle).toContain(file.name);
  expect(row.props.subtitle).toContain('2 KB');
  await act(async () => {
    row.props.onPress();
    row.props.onPress();
  });
  expect(shareAppLog).toHaveBeenCalledTimes(1);
  expect(shareAppLog).toHaveBeenCalledWith(file.name);
  await act(async () => finish());
  // 说明挪到了小标题下方，文案改为面向用户的排查指引
  expect(
    tree.root
      .findAllByType(Text)
      .some(node => String(node.props.children).includes('导出对应时间段的日志文件')),
  ).toBe(true);
});

it('读取失败可重试，分享失败提示错误', async () => {
  jest.mocked(listAppLogs).mockRejectedValueOnce(new Error('disk'));
  await mount();
  expect(tree.root.findByType(SettingsRow).props.label).toContain('重试');
  jest.mocked(listAppLogs).mockResolvedValue([
    { name: 'app-1700000000000-abcdef12.log', size: 1, timestamp: 1 },
  ]);
  await act(async () => tree.root.findByType(SettingsRow).props.onPress());
  jest.mocked(shareAppLog).mockRejectedValueOnce(new Error('share'));
  await act(async () => tree.root.findByType(SettingsRow).props.onPress());
  expect(showToast).toHaveBeenCalledWith('分享失败，请重试');
});

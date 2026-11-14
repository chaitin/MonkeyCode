import React from 'react';
import Renderer, { act } from 'react-test-renderer';
import { CrashLogsSection } from '../src/components/CrashLogsSection';
import { SettingsRow } from '../src/ui/settings/SettingsRow';
import { SettingsScope } from '../src/ui/settings/controls';
import { listCrashArchives, shareCrashArchive, crashLogsSupported } from '../src/native/crash-logs';
import { showToast } from '../src/ui/toast';

jest.mock('../src/native/crash-logs', () => ({
  crashLogsSupported: jest.fn(() => true),
  listCrashArchives: jest.fn(),
  shareCrashArchive: jest.fn(),
}));
jest.mock('../src/ui/toast', () => ({ showToast: jest.fn() }));
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);
jest.mock('@react-native-async-storage/async-storage', () => require('@react-native-async-storage/async-storage/jest'));

let tree: Renderer.ReactTestRenderer;
beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(crashLogsSupported).mockReturnValue(true);
  jest.mocked(listCrashArchives).mockResolvedValue([]);
  jest.mocked(shareCrashArchive).mockResolvedValue(undefined);
});
afterEach(() => { act(() => tree?.unmount()); });
async function mount() {
  await act(async () => { tree = Renderer.create(<SettingsScope><CrashLogsSection /></SettingsScope>); });
}

it('无日志时显示空态，不支持的平台隐藏整节', async () => {
  await mount();
  expect(tree.root.findAllByType(SettingsRow)[0].props.label).toBe('暂无崩溃日志');
  jest.mocked(crashLogsSupported).mockReturnValue(false);
  act(() => tree.update(<CrashLogsSection />));
  expect(tree.toJSON()).toBeNull();
});

it('列出 ZIP、时间和大小，点击通过原生文件分享且不重复触发', async () => {
  const archive = { name: 'crash-1700000000000-abc.zip', timestamp: 1700000000000, size: 2048 };
  jest.mocked(listCrashArchives).mockResolvedValue([archive]);
  let finish: () => void = () => {};
  jest.mocked(shareCrashArchive).mockImplementation(() => new Promise(resolve => { finish = resolve; }));
  await mount();
  const row = tree.root.findByType(SettingsRow);
  expect(row.props.subtitle).toContain(archive.name);
  expect(row.props.subtitle).toContain('2 KB');
  await act(async () => { row.props.onPress(); row.props.onPress(); });
  expect(shareCrashArchive).toHaveBeenCalledTimes(1);
  expect(shareCrashArchive).toHaveBeenCalledWith(archive.name);
  await act(async () => finish());
  // 底部说明（含「最多保留 10 份」）已在 717c4be7 移除，这里只校验分享结果落地。
  expect(shareCrashArchive).toHaveBeenCalledTimes(1);
  expect(tree.root.findByType(SettingsRow).props.showChevron).toBe(true);
});

it('读取失败可重试，分享失败提示错误', async () => {
  jest.mocked(listCrashArchives).mockRejectedValueOnce(new Error('disk'));
  await mount();
  expect(tree.root.findByType(SettingsRow).props.label).toContain('重试');
  jest.mocked(listCrashArchives).mockResolvedValue([{ name: 'a.zip', size: 1, timestamp: 1 }]);
  await act(async () => tree.root.findByType(SettingsRow).props.onPress());
  jest.mocked(shareCrashArchive).mockRejectedValueOnce(new Error('share'));
  await act(async () => tree.root.findByType(SettingsRow).props.onPress());
  expect(showToast).toHaveBeenCalledWith('分享失败，请重试');
});

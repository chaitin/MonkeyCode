jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);
let mockUpdateState = {
  enabled: true, checking: false, available: { version: '26.1111.1', changelog: { items: ['手机更新说明。'] } },
  upgradeNotes: [{ version: '26.1111.1', changelog: { items: ['手机更新说明。'] } }],
  downloading: false, downloadedId: null, progress: 0, notice: null, error: null,
};
jest.mock('../src/update/service', () => ({
  useAppUpdate: () => mockUpdateState,
  checkForUpdates: jest.fn(async () => null), beginUpdate: jest.fn(async () => undefined),
  cancelUpdateDownload: jest.fn(), loadVersionHistory: jest.fn(async () => []),
}));
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { AppUpdateSection } from '../src/components/AppUpdateSection';
import { SettingsPage } from '../src/ui/settings/SettingsPage';
import { SettingsButton } from '../src/ui/settings/controls';
import { beginUpdate, cancelUpdateDownload, checkForUpdates } from '../src/update/service';

async function render() {
  let tree!: TestRenderer.ReactTestRenderer;
  await act(async () => { tree = TestRenderer.create(<SettingsPage title="检查更新" onBack={() => {}} backTestID="back"><AppUpdateSection /></SettingsPage>); });
  return tree;
}
function button(tree: TestRenderer.ReactTestRenderer, label: string) {
  return tree.root.findAllByType(SettingsButton).find(node => JSON.stringify(node.findAllByType(SettingsButton.Label).map(value => value.props.children)).includes(label))!;
}
it('更新页展示条目，手动检查和平台更新动作复用更新服务', async () => {
  const tree = await render();
  expect(JSON.stringify(tree.toJSON())).toContain('手机更新说明。');
  await act(async () => { await button(tree, '检查更新').props.onPress(); });
  expect(checkForUpdates).toHaveBeenCalledWith(true);
  await act(async () => { await button(tree, 'App Store').props.onPress(); });
  expect(beginUpdate).toHaveBeenCalled();
  await act(async () => tree.unmount());
});
it('下载中禁用重复安装并提供取消，不把下载成功当作安装成功', async () => {
  mockUpdateState = { ...mockUpdateState, downloading: true, progress: 0.5 };
  const tree = await render();
  expect(button(tree, 'App Store').props.disabled).toBe(true);
  await act(async () => { button(tree, '取消下载').props.onPress(); });
  expect(cancelUpdateDownload).toHaveBeenCalled();
  await act(async () => tree.unmount());
});
it('空移动日志展示明确说明，不伪造修复条目或阻止更新', async () => {
  const empty = { version: '26.1111.1', changelog: { items: [] } };
  mockUpdateState = { ...mockUpdateState, available: empty, upgradeNotes: [empty], downloading: false };
  const tree = await render();
  expect(JSON.stringify(tree.toJSON())).toContain('此版本没有单列移动端变更。');
  expect(button(tree, 'App Store').props.disabled).toBe(false);
  await act(async () => tree.unmount());
});

it('最近日志入口明确标注五版窗口，不宣称提供完整历史', async () => {
  const tree = await render();
  await act(async () => { await button(tree, '最近更新日志').props.onPress(); });
  expect(JSON.stringify(tree.toJSON())).toContain('仅展示最近 5 个归档版本中当前平台已发布的记录。');
  await act(async () => tree.unmount());
});

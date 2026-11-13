import React from 'react';
import Renderer, { act } from 'react-test-renderer';
import { Platform, StyleSheet, Text } from 'react-native';
import { AppUpdateSheet, updateActionLabel } from '../src/components/AppUpdateSheet';
import { SheetContent } from '../src/components/SheetContent';
import { SheetHeightContext } from '../src/ui/sheet-height';
import type { VersionInfo } from '../src/update/protocol';

jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);

const updateState = {
  enabled: true, checking: false, available: null as VersionInfo | null, upgradeNotes: [],
  artifact: null, downloading: false, progress: 0, downloadedId: null as string | null,
  permissionPending: false, error: null as string | null, notice: null, lastCheckedAt: 0,
};
jest.mock('../src/update/service', () => ({
  useAppUpdate: () => updateState,
  beginUpdate: jest.fn(async () => undefined),
  cancelUpdateDownload: jest.fn(),
}));
const service = jest.requireMock('../src/update/service') as {
  beginUpdate: jest.Mock; cancelUpdateDownload: jest.Mock;
};

const info: VersionInfo = {
  version: '26.1111.3',
  publishedAt: '2026-11-11T08:00:00Z',
  changelog: { items: ['修复更新地址。', '支持更新提醒。', '优化展示。', '更多改进。'] },
  android: { applicationId: 'com.chaitin.monkeyai', versionCode: 26111103, minSdk: 24, artifacts: [] },
};

beforeEach(() => {
  Object.assign(updateState, { downloading: false, progress: 0, downloadedId: null, error: null });
  service.beginUpdate.mockClear();
  service.cancelUpdateDownload.mockClear();
});

/** jest 的 RN mock 里 Platform.OS 是普通属性，不是 getter。 */
function setPlatform(os: string) {
  (Platform as unknown as { OS: string }).OS = os;
}

async function render(onClose = jest.fn()) {
  setPlatform('android');
  let tree!: Renderer.ReactTestRenderer;
  await act(async () => {
    tree = Renderer.create(<AppUpdateSheet info={info} onClose={onClose} />);
  });
  return tree;
}

it('更新提示显示版本和全部日志，日志区限高可滚动，不再有「稍后」', async () => {
  const onClose = jest.fn();
  const tree = await render(onClose);
  const content = tree.root.findByType(SheetContent);
  expect(content.props.title).toBe('发现新版本 26.1111.3');
  expect(content.props.description).toBe('更新说明');
  expect(content.props.descriptionVariant).toBe('section');
  expect(content.props.bodyInset).toBe('header');
  expect(content.props.onClose).toBe(onClose);
  const rendered = JSON.stringify(tree.toJSON());
  expect(rendered).toContain('修复更新地址。');
  expect(rendered).toContain('优化展示。');
  // 不再截断到前三条：全部日志都要在，靠区域限高滚动。
  expect(rendered).toContain('更多改进。');
  expect(rendered).not.toContain('稍后');
  const changelog = tree.root.find(
    node => node.props.testID === 'app-update-changelog' && typeof node.type === 'string',
  );
  const style = StyleSheet.flatten(changelog.props.style);
  expect(style.maxHeight).toBeGreaterThan(0);
  expect(style.maxHeight).toBeLessThanOrEqual(320);
  await act(async () => tree.unmount());
});

it('Android 先下载，下载完成后按钮变为安装并再次点击才交给原生安装器', async () => {
  const tree = await render();
  const label = () => JSON.stringify(tree.root.find(node => node.props.testID === 'app-update-action' && typeof node.props.onPress === 'function').findByType(Text).props.children);
  expect(label()).toContain('下载新版本安装包');
  const button = () => tree.root.find(node => node.props.testID === 'app-update-action' && typeof node.props.onPress === 'function');
  await act(async () => button().props.onPress());
  expect(service.beginUpdate).toHaveBeenCalledTimes(1);

  Object.assign(updateState, { downloadedId: 'downloaded-apk', progress: 1 });
  await act(async () => tree.update(<AppUpdateSheet info={info} onClose={jest.fn()} />));
  expect(label()).toContain('安装新版本');
  await act(async () => button().props.onPress());
  expect(service.beginUpdate).toHaveBeenCalledTimes(2);
  await act(async () => tree.unmount());
});

it('下载中取消在左、进度在右同一行，进度按钮禁用，可取消下载', async () => {
  Object.assign(updateState, { downloading: true, progress: 0.42 });
  const tree = await render();
  // 两个按钮处于同一行容器，不是上下两行。
  const actions = tree.root.find(
    node => typeof node.type === 'string' && StyleSheet.flatten(node.props.style)?.flexDirection === 'row'
      && node.findAll(n => n.props.testID === 'app-update-cancel' && typeof n.type === 'string').length > 0,
  );
  expect(actions).toBeTruthy();
  const cancel = tree.root.find(node => node.props.testID === 'app-update-cancel' && typeof node.props.onPress === 'function');
  const progress = tree.root.find(
    node => node.props.testID === 'app-update-action' && node.findAllByType(Text).length > 0,
  );
  expect(JSON.stringify(progress.findAllByType(Text)[0].props.children)).toContain('42%');
  expect(progress.props.disabled).toBe(true);
  await act(async () => cancel.props.onPress());
  expect(service.cancelUpdateDownload).toHaveBeenCalledTimes(1);
  await act(async () => tree.unmount());
});

it('按钮文案按平台区分：商店只跳转，Android 先下载再安装', () => {
  expect(updateActionLabel('android', false, false, 0)).toBe('下载新版本安装包');
  expect(updateActionLabel('android', true, false, 0.42)).toBe('正在下载 42%');
  expect(updateActionLabel('android', false, true, 1)).toBe('安装新版本');
  expect(updateActionLabel('ios', false, false, 0)).toBe('前往 App Store 更新');
  expect(updateActionLabel('ios', false, false, 0, 'testflight')).toBe('前往 TestFlight 更新');
  expect(updateActionLabel('harmony', false, false, 0)).toBe('前往应用市场更新');
});

it('空手机日志显示兜底文案，有界 sheet 宿主撑满而自适应宿主不撑满', async () => {
  let tree!: Renderer.ReactTestRenderer;
  const renderSheet = (bounded: boolean) => (
    <SheetHeightContext.Provider value={bounded ? jest.fn() : null}>
      <AppUpdateSheet info={{ ...info, changelog: { ...info.changelog, items: [] } }} onClose={jest.fn()} />
    </SheetHeightContext.Provider>
  );
  await act(async () => { tree = Renderer.create(renderSheet(false)); });
  expect(JSON.stringify(tree.toJSON())).toContain('此版本没有单列移动端变更。');
  const scope = () => tree.root.find(node => node.props.testID === 'app-update-sheet-scope');
  expect(StyleSheet.flatten(scope().props.style).flex).toBe(0);
  await act(async () => tree.update(renderSheet(true)));
  expect(StyleSheet.flatten(scope().props.style).flex).toBe(1);
  await act(async () => tree.unmount());
});

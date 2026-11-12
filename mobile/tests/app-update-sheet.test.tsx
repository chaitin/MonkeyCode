import React from 'react';
import Renderer, { act } from 'react-test-renderer';
import { StyleSheet } from 'react-native';
import { AppUpdateSheet } from '../src/components/AppUpdateSheet';
import { SheetContent } from '../src/components/SheetContent';
import { SheetHeightContext } from '../src/ui/sheet-height';
import type { VersionInfo } from '../src/update/protocol';

jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);

const info: VersionInfo = {
  version: '26.1111.3',
  publishedAt: '2026-11-11T08:00:00Z',
  changelog: { items: ['修复更新地址。', '支持更新提醒。', '优化展示。', '更多改进。'] },
};

it('更新提示复用内容自适应 sheet，显示版本和前三条日志，操作仅关闭或查看更新', async () => {
  const onClose = jest.fn(), onViewUpdates = jest.fn();
  let tree!: Renderer.ReactTestRenderer;
  await act(async () => {
    tree = Renderer.create(<AppUpdateSheet info={info} onClose={onClose} onViewUpdates={onViewUpdates} />);
  });
  const content = tree.root.findByType(SheetContent);
  expect(content.props.title).toBe('发现新版本 26.1111.3');
  expect(content.props.onClose).toBe(onClose);
  const rendered = JSON.stringify(tree.toJSON());
  expect(rendered).toContain('修复更新地址。');
  expect(rendered).toContain('优化展示。');
  expect(rendered).not.toContain('更多改进。');
  expect(rendered).not.toContain('下载并安装');
  for (const [id, callback] of [['app-update-later', onClose], ['app-update-view', onViewUpdates]] as const) {
    const button = tree.root.find(node => node.props.testID === id && typeof node.props.onPress === 'function');
    await act(async () => button.props.onPress());
    expect(callback).toHaveBeenCalledTimes(1);
  }
  await act(async () => tree.unmount());
});

it('空手机日志显示兜底文案，有界 sheet 宿主撑满而自适应宿主不撑满', async () => {
  let tree!: Renderer.ReactTestRenderer;
  const render = (bounded: boolean) => (
    <SheetHeightContext.Provider value={bounded ? jest.fn() : null}>
      <AppUpdateSheet info={{ ...info, changelog: { ...info.changelog, items: [] } }} onClose={jest.fn()} onViewUpdates={jest.fn()} />
    </SheetHeightContext.Provider>
  );
  await act(async () => { tree = Renderer.create(render(false)); });
  expect(JSON.stringify(tree.toJSON())).toContain('此版本没有单列移动端变更。');
  const scope = () => tree.root.find(node => node.props.testID === 'app-update-sheet-scope');
  expect(StyleSheet.flatten(scope().props.style).flex).toBe(0);
  await act(async () => tree.update(render(true)));
  expect(StyleSheet.flatten(scope().props.style).flex).toBe(1);
  await act(async () => tree.unmount());
});

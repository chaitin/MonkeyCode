/**
 * [INPUT]: 依赖 RoleConfigScreen 与 store/ui 的背景偏好。
 * [OUTPUT]: 覆盖对话形象页预览框：不再有「消息预览」标题，且铺用户配置的对话背景（含透明度）。
 * [POS]: 预览框要像真实对话页，改动底层配色或背景传递方式时先在这里失败。
 */

jest.mock(
  'react-native-safe-area-context',
  () => require('react-native-safe-area-context/jest/mock').default,
);
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest'),
);

import React from 'react';
import ReactTestRenderer, { act } from 'react-test-renderer';
import { Image, Text } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';

import { RoleConfigScreen } from '../src/screens/RoleConfigScreen';
import { resetAssistantRoleForTests } from '../src/store/role';
import {
  resetUIForTests,
  setChatBackground,
  setChatBackgroundOpacity,
} from '../src/store/ui';

beforeEach(async () => {
  await AsyncStorage.clear();
  resetUIForTests();
  resetAssistantRoleForTests();
});

async function render(): Promise<ReactTestRenderer.ReactTestRenderer> {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await act(async () => {
    tree = ReactTestRenderer.create(
      <RoleConfigScreen onBack={() => undefined} onDone={() => undefined} />,
    );
  });
  return tree;
}

function previewBackgrounds(
  tree: ReactTestRenderer.ReactTestRenderer,
): ReactTestRenderer.ReactTestInstance[] {
  return tree.root.findAll(
    node =>
      typeof node.props.testID === 'string' &&
      node.props.testID.endsWith('-preview-background') &&
      typeof node.type !== 'string',
  );
}

test('预览区不再显示「消息预览」标题，两段都只留内容', async () => {
  const tree = await render();
  const labels = tree.root.findAllByType(Text).map(n => n.props.children);
  expect(labels).not.toContain('消息预览');
  expect(tree.root.findAll(n => n.props.testID === 'role-user-preview')).not.toHaveLength(0);
  expect(
    tree.root.findAll(n => n.props.testID === 'role-assistant-preview'),
  ).not.toHaveLength(0);
  await act(async () => tree.unmount());
});

test('没有自定义背景时预览框不铺图', async () => {
  const tree = await render();
  expect(previewBackgrounds(tree)).toHaveLength(0);
  await act(async () => tree.unmount());
});

test('配置背景后预览框铺同一张图并沿用透明度', async () => {
  setChatBackground('file:///tmp/wallpaper.png');
  setChatBackgroundOpacity(0.24);
  const tree = await render();
  const images = previewBackgrounds(tree);
  expect(images).toHaveLength(2);
  const image = images[0].findByType(Image);
  expect(image.props.source).toEqual({ uri: 'file:///tmp/wallpaper.png' });
  expect(image.props.resizeMode).toBe('cover');
  expect(images[0].props.style).toEqual(
    expect.arrayContaining([expect.objectContaining({ opacity: 0.24 })]),
  );
  await act(async () => tree.unmount());
});

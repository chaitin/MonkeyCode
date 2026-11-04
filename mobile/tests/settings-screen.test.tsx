/**
 * [INPUT]: SettingsScreen 与 react-test-renderer。
 * [OUTPUT]: 验证设置页不再展示能力分组，保留偏好、关于和账号操作。
 * [POS]: 手机端设置页回归。
 * [PROTOCOL]: 界面分组调整时同步本测试。
 */
jest.mock(
  'react-native-safe-area-context',
  () => require('react-native-safe-area-context/jest/mock').default,
);
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest'),
);
jest.mock('../src/store/models', () => ({
  useModelCatalog: () => ({ models: [], ready: true }),
}));
jest.mock('../src/store/role', () => ({
  useRoleConfig: () => ({}),
}));

import React from 'react';
import ReactTestRenderer from 'react-test-renderer';
import { Text } from 'react-native';
import { StyleSheet } from 'react-native';
import { SettingsScreen } from '../src/screens/SettingsScreen';
import { ACCENTS } from '../src/ui/palettes';

test('移除能力分组和占位入口，保留其他设置', async () => {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(
      <SettingsScreen onSignOut={() => undefined} />,
    );
  });
  const labels = tree.root.findAllByType(Text).map(node => node.props.children);
  for (const label of ['能力', '专家', '技能与规则', '连接与 MCP']) {
    expect(labels).not.toContain(label);
  }
  for (const label of [
    '偏好',
    '外观与主题',
    '模型配置',
    '角色配置',
    '关于',
    '退出登录',
  ]) {
    expect(labels).toContain(label);
  }
  expect(
    tree.root.findAllByProps({ testID: 'settings-capabilities' }),
  ).toHaveLength(0);
  expect(
    tree.root.findAllByProps({ testID: 'settings-manage-accounts' }),
  ).toHaveLength(0);
  expect(labels).not.toContain('切换帐号');
  expect(
    tree.root.findAllByProps({ testID: 'settings-identity' }),
  ).toHaveLength(0);
  await ReactTestRenderer.act(async () => tree.unmount());
});

test('外观一行的小字描述可配置项，右侧色点显示当前主题色', async () => {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(
      <SettingsScreen onSignOut={() => undefined} />,
    );
  });
  const texts = tree.root.findAllByType(Text).map(node => node.props.children);
  // 当前值（「浅色 · 墨色强调」）改由色点表达，小字只说能配什么
  expect(texts).toContain('外观模式、主题色、显示比例与动效');
  expect(
    texts.some(text => typeof text === 'string' && text.includes('强调')),
  ).toBe(false);

  const swatch = tree.root.find(
    node =>
      node.props.testID === 'settings-appearance-swatch' &&
      typeof node.type === 'string',
  );
  const style = StyleSheet.flatten(swatch.props.style) as {
    backgroundColor?: string;
  };
  // 测试环境没有系统配色，resolveMode 按深色处理，因此取墨色的深色档
  expect(style.backgroundColor).toBe(ACCENTS.ink.dark);

  // 色名要显示在色点右边，不能只靠颜色本身
  const name = tree.root.find(
    node =>
      node.props.testID === 'settings-appearance-swatch-name' &&
      typeof node.type === 'string',
  );
  expect(name.props.children).toBe('墨色');
  await ReactTestRenderer.act(async () => tree.unmount());
});

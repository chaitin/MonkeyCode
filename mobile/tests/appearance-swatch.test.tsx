
/**
 * [INPUT]: 依赖 AppearanceScreen 与 i18n。
 * [OUTPUT]: 主题色彩块不再带文字，但无障碍标签仍能区分颜色。
 * [POS]: 设置→外观页的回归；彩块是唯一视觉信息，名字只留给读屏。
 * [PROTOCOL]: 彩块不应出现 Text 子节点；读屏标签必须非空且互不相同。
 */
import React from 'react';
import ReactTestRenderer, { act } from 'react-test-renderer';
import { Text } from 'react-native';
import { installLocales } from '../src/i18n/locales';
import { setLocale } from '../src/i18n';

jest.mock(
  'react-native-safe-area-context',
  () => require('react-native-safe-area-context/jest/mock').default,
);
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest'),
);

const { AppearanceScreen } = require('../src/screens/AppearanceScreen');

it('品牌色只替换首档；锁定后整个选择器不渲染', async () => {
  const brandModule = require('../src/oem');
  const brand = { names: { 'zh-CN': '测试', 'en-US': 'Test' }, allowUserAccent: true, allowUserBackground: true, accent: '#995522' };
  const override = jest.replaceProperty(brandModule, 'OEM', brand);
  const { presetColor, ACCENTS } = require('../src/ui/palettes');
  let tree: ReactTestRenderer.ReactTestRenderer | undefined;
  try {
    tree = await mount();
    const swatches = tree.root.findAll(n => typeof n.type === 'string' && String(n.props.testID || '').startsWith('appearance-accent-'));
    expect(swatches).toHaveLength(8);
    expect(swatches[0].props.testID).toBe('appearance-accent-ink');
    expect(presetColor('ink', 'light')).toBe(brand.accent);
    expect(presetColor('blue', 'light')).toBe(ACCENTS.blue.light);
    override.replaceValue({ ...brand, allowUserAccent: false });
    await act(async () => tree!.update(<AppearanceScreen onBack={() => {}} />));
    expect(tree.root.findAllByProps({ testID: 'appearance-section-accent' })).toHaveLength(0);
  } finally {
    override.restore();
    await act(async () => tree?.unmount());
  }
});

installLocales();

async function mount() {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await act(async () => {
    tree = ReactTestRenderer.create(React.createElement(AppearanceScreen, { onBack() {} }));
  });
  return tree;
}

it('彩块下方没有文字，但无障碍标签仍能区分颜色', async () => {
  setLocale('ru-RU');
  const tree = await mount();
  const swatches = tree.root.findAll(
    n => typeof n.type === 'string' && String(n.props.testID || '').startsWith('appearance-accent-'),
  );
  expect(swatches.length).toBe(8);

  const labels = swatches.map(n => n.props.accessibilityLabel);
  // 不能有空标签，也不能全部一样
  expect(labels.every(Boolean)).toBe(true);
  expect(new Set(labels).size).toBe(8);

  // 彩块里不应再有 Text
  for (const node of swatches) {
    expect(node.findAllByType(Text).length).toBe(0);
  }
});

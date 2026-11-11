/**
 * [INPUT]: 依赖 SettingsInput / AppInput 与主题作用域。
 * [OUTPUT]: 断言 textAlignVertical 既落原生属性，也落 style。
 * [POS]: 输入区纵向对齐的回归；鸿蒙只认 style 通道，漏掉就退回居中。
 * [PROTOCOL]: 新增输入组件必须同时给出 prop 与 style，见 docs/UI-COMPOSITION.md。
 */

import React from 'react';
import { StyleSheet } from 'react-native';
import Renderer, { act } from 'react-test-renderer';

import { AppInput, ComposerSurface } from '../src/ui/app-design';
import { SettingsInput, SettingsScope } from '../src/ui/settings/controls';

jest.mock('../src/ui/motion', () => ({ useMotionReduced: () => true }));

const trees = new Set<Renderer.ReactTestRenderer>();
afterEach(async () => {
  await act(async () => trees.forEach(tree => tree.unmount()));
  trees.clear();
});

async function mount(element: React.ReactElement) {
  let tree!: Renderer.ReactTestRenderer;
  await act(async () => {
    tree = Renderer.create(<SettingsScope>{element}</SettingsScope>);
  });
  trees.add(tree);
  return tree;
}

/** 找到真正落到宿主的输入节点（type 为字符串的那个）。 */
function nativeInput(tree: Renderer.ReactTestRenderer) {
  const host = tree.root
    .findAll(
      node =>
        node.props.testID === 'align-input' && typeof node.type === 'string',
    )
    .slice(-1)[0];
  if (!host) throw new Error('找不到原生输入节点');
  return host;
}

describe('输入框纵向对齐', () => {
  it('SettingsInput 把 textAlignVertical 同时写入原生属性与 style', async () => {
    const tree = await mount(
      <SettingsInput testID="align-input" multiline textAlignVertical="top" />,
    );
    const input = nativeInput(tree);
    expect(input.props.textAlignVertical).toBe('top');
    // 鸿蒙的 TextInput viewConfig 没有这个原生属性，只能靠 style 送到原生
    expect(StyleSheet.flatten(input.props.style).textAlignVertical).toBe('top');
  });

  it('AppInput 收起用 center、展开沿用调用方的 top，两条通道一致', async () => {
    function Harness() {
      const [expanded, setExpanded] = React.useState(false);
      return (
        <ComposerSurface compact={!expanded}>
          <AppInput
            testID="align-input"
            multiline
            textAlignVertical="top"
            onFocus={() => setExpanded(true)}
            onBlur={() => setExpanded(false)}
          />
        </ComposerSurface>
      );
    }
    const tree = await mount(<Harness />);
    const align = () => ({
      prop: nativeInput(tree).props.textAlignVertical,
      style: StyleSheet.flatten(nativeInput(tree).props.style).textAlignVertical,
    });
    expect(align()).toEqual({ prop: 'center', style: 'center' });
    await act(async () => nativeInput(tree).props.onFocus({ nativeEvent: {} }));
    expect(align()).toEqual({ prop: 'top', style: 'top' });
    await act(async () => nativeInput(tree).props.onBlur({ nativeEvent: {} }));
    expect(align()).toEqual({ prop: 'center', style: 'center' });
  });
});

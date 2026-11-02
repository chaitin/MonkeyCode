/**
 * [INPUT]: 依赖 ui/Icon 的自绘几何。
 * [OUTPUT]: 覆盖 X 字形两条斜线是否共用中心（弹层关闭按钮显示不全的回归）。
 * [POS]: 自绘图标的形状回归；几何错位在小尺寸下最明显。
 */

import React from 'react';
import { StyleSheet } from 'react-native';
import ReactTestRenderer from 'react-test-renderer';

import { Icon } from '../src/ui/Icon';

async function render(element: React.ReactElement): Promise<ReactTestRenderer.ReactTestRenderer> {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(element);
  });
  return tree;
}

describe('X 字形', () => {
  it('两条斜线绝对定位、中心重合，不会上下错开显示成半个叉', async () => {
    const tree = await render(<Icon name="close" size={14} testID="close-icon" />);
    const host = tree.root.find(
      node => node.props.testID === 'close-icon' && typeof node.type === 'string',
    );
    const lines = host
      .findAll(node => typeof node.type === 'string')
      .map(node => StyleSheet.flatten(node.props.style) as {
        position?: string;
        top?: number;
        left?: number;
        width?: number;
        height?: number;
      })
      .filter(item => item.position === 'absolute');

    expect(lines).toHaveLength(2);
    // 同一个 top/left 才是「绕同一个中心交叉」；错开一个 stroke 就画成错位的叉
    expect(lines[0].top).toBe(lines[1].top);
    expect(lines[0].left).toBe(lines[1].left);
    await ReactTestRenderer.act(async () => tree.unmount());
  });
});

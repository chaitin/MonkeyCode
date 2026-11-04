/**
 * [INPUT]: 依赖 src/ui/IconGlyph 与生成的 MonkeyIcon.ttf 的码点表。
 * [OUTPUT]: 覆盖字形码点与字体族一致性、图标可被无障碍标签读出、装饰模式不说话。
 * [POS]: 图标字体的回归；码点和 ttf 对不上时界面会变成豆腐块，这里先兜住。
 */

import React from 'react';
import ReactTestRenderer from 'react-test-renderer';
import { Text } from 'react-native';

import {
  ICON_FONT_FAMILY,
  ICON_GLYPHS,
  IconGlyph,
  type GlyphName,
} from '../src/ui/IconGlyph';

/** 渲染一次，返回树与所有 Text 节点。 */
async function render(
  element: React.ReactElement,
): Promise<ReactTestRenderer.ReactTestRenderer> {
  let tree: ReactTestRenderer.ReactTestRenderer | undefined;
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(element);
  });
  return tree!;
}

describe('IconGlyph 字形表', () => {
  it('字体族名与三端注册用的名字一致', () => {
    // Android 取 assets/fonts 的文件名，iOS 与鸿蒙由注册表指定，三处都是 MonkeyIcon
    expect(ICON_FONT_FAMILY).toBe('MonkeyIcon');
  });

  it('每个字形都落在私有使用区，不会撞到正常文字', () => {
    for (const [name, code] of Object.entries(ICON_GLYPHS)) {
      expect({ name, inPua: code >= 0xe000 && code <= 0xf8ff }).toEqual({
        name,
        inPua: true,
      });
    }
  });

  it('码点与生成的 ttf 一致', () => {
    // 直接读字体文件的 cmap 太依赖 Node 侧解析，这里锁住与脚本输出的对照值：
    // scripts/generate-icon-font.py 每次运行都会打印同一张表
    expect(ICON_GLYPHS).toEqual({
      'arrow-up': 0xf114,
      check: 0xf12b,
      'chevron-down': 0xf12e,
      'chevron-up': 0xf131,
      circle: 0xf137,
      copy: 0xf147,
      disc: 0xf156,
      edit: 0xf160,
      plus: 0xf1c0,
      retry: 0xf1c8,
      settings: 0xf1d3,
      close: 0xf216,
    });
  });
});

describe('IconGlyph', () => {
  it('用字体族渲染对应码点', async () => {
    const tree = await render(<IconGlyph name="check" size={13} />);
    const text = tree.root.findByType(Text);
    // 样式是 [静态样式, 动态尺寸与颜色] 两段合并的结果
    const style = Object.assign({}, ...[text.props.style].flat());

    expect(text.props.children).toBe(String.fromCodePoint(ICON_GLYPHS.check));
    expect(style.fontFamily).toBe(ICON_FONT_FAMILY);
    // 默认显示比例 100%，字形不能被额外缩小。
    expect(style.fontSize).toBe(13);
    expect(style.lineHeight).toBe(13);
  });

  it('默认 testID 带字形名，便于测试与调试定位', async () => {
    const tree = await render(<IconGlyph name="retry" />);
    expect(
      tree.root.findAll(node => node.props.testID === 'glyph-retry').length,
    ).toBeGreaterThan(0);
  });

  it('传了 label 时可被读屏读到，字形本身不出文字', async () => {
    const tree = await render(<IconGlyph name="copy" label="复制回答" />);
    const wrappers = tree.root.findAll(
      node => node.props.accessibilityLabel === '复制回答',
    );
    expect(wrappers.length).toBeGreaterThan(0);
    // 字形文本不参与无障碍，否则读屏会念一个私有区字符
    expect(tree.root.findByType(Text).props.accessible).toBe(false);
  });

  it('不传 label 时不声明无障碍角色', async () => {
    const tree = await render(<IconGlyph name="plus" />);
    expect(
      tree.root.findAll(node => node.props.accessibilityRole === 'image'),
    ).toHaveLength(0);
  });

  it('全部字形都能渲染，不会因为漏登记码点崩掉', async () => {
    for (const name of Object.keys(ICON_GLYPHS) as GlyphName[]) {
      const tree = await render(<IconGlyph name={name} />);
      expect(tree.root.findByType(Text).props.children).toBeTruthy();
    }
  });
});

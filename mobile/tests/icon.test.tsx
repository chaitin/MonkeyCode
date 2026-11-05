/** Shared icon contract: theme, display scale and accessible names survive the SVG migration. */
import React from 'react';
import { Text } from 'react-native';
import ReactTestRenderer from 'react-test-renderer';
import Svg from 'react-native-svg';
import { Icon } from '../src/ui/Icon';
import { ThemeProvider } from '../src/ui/ThemeProvider';
import { makeTheme } from '../src/ui/theme';

async function render(element: React.ReactElement) {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(element);
  });
  return tree;
}

describe('Lucide operation icons', () => {
  it('renders a complete SVG close icon without font glyph text', async () => {
    const tree = await render(
      <Icon name="close" size={20} color="#123456" testID="sheet-close-icon" />,
    );
    const svg = tree.root.findByType(Svg);
    expect(svg.props.width).toBe(20);
    expect(svg.props.height).toBe(20);
    expect(svg.props.stroke).toBe('#123456');
    expect(svg.props.strokeWidth).toBe(2);
    expect(tree.root.findAllByType(Text)).toHaveLength(0);
    expect(
      tree.root.findAllByProps({ testID: 'sheet-close-icon' }).length,
    ).toBeGreaterThan(0);
    await ReactTestRenderer.act(async () => tree.unmount());
  });

  it('uses the current theme and follows display-scale changes', async () => {
    const tree = await render(
      <ThemeProvider mode="light" displayScale="compact" motionReduced>
        <Icon name="settings" />
      </ThemeProvider>,
    );
    const light = makeTheme('light', 'ink', 'compact');
    expect(tree.root.findByType(Svg).props.stroke).toBe(light.color.text);
    expect(tree.root.findByType(Svg).props.width).toBe(
      Math.round(20 * light.scale),
    );

    await ReactTestRenderer.act(async () => {
      tree.update(
        <ThemeProvider mode="dark" displayScale="large" motionReduced>
          <Icon name="settings" />
        </ThemeProvider>,
      );
    });
    const dark = makeTheme('dark', 'ink', 'large');
    expect(tree.root.findByType(Svg).props.stroke).toBe(dark.color.text);
    expect(tree.root.findByType(Svg).props.width).toBe(
      Math.round(20 * dark.scale),
    );
    await ReactTestRenderer.act(async () => tree.unmount());
  });

  it('keeps decorative icons out of the accessibility tree', async () => {
    const tree = await render(<Icon name="plus" />);
    expect(
      tree.root.findAllByProps({ accessibilityRole: 'image' }),
    ).toHaveLength(0);
    const svg = tree.root.findByType(Svg);
    expect(svg.props.accessible).toBe(false);
    expect(svg.props.accessibilityElementsHidden).toBe(true);
    await ReactTestRenderer.act(async () => tree.unmount());
  });

  it('exposes a single accessible name when used as a standalone image', async () => {
    const tree = await render(<Icon name="copy" label="复制回答" />);
    const image = tree.root.find(
      node =>
        typeof node.type === 'string' &&
        node.props.accessibilityRole === 'image',
    );
    expect(image.props.accessibilityLabel).toBe('复制回答');
    expect(image.props.accessible).toBe(true);
    expect(tree.root.findByType(Svg).props.accessible).toBe(false);
    await ReactTestRenderer.act(async () => tree.unmount());
  });
});

/**
 * [INPUT]: 依赖 Composer 的浮动卡片结构与 ModePicker 的信任等级映射。
 * [OUTPUT]: 覆盖「卡片不再贴底」「权限控件在发送键左侧」「部分信任 / 完全信任」两类文案。
 * [POS]: 输入区改版（参考 Ask anything 卡片）的回归。
 * [PROTOCOL]: 信任等级只做显示层的两档归纳，弹层仍列出服务端全部模式。
 */

import React from 'react';
import { SettingsScope } from '../src/ui/settings/controls';
import { StyleSheet, Text } from 'react-native';
import ReactTestRenderer from 'react-test-renderer';
import Svg from 'react-native-svg';

import {
  COMFORT_WIDTH,
  Composer,
  WIDE_SCREEN_MIN_WIDTH,
} from '../src/components/Composer';
import { ModePicker } from '../src/components/ModePicker';
import type { SessionModes } from '../src/types';
import { makeTheme } from '../src/ui/theme';

jest.mock(
  'react-native-safe-area-context',
  () => require('react-native-safe-area-context/jest/mock').default,
);

async function render(
  element: React.ReactElement,
): Promise<ReactTestRenderer.ReactTestRenderer> {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(<SettingsScope>{element}</SettingsScope>);
  });
  return tree;
}

function host(tree: ReactTestRenderer.ReactTestRenderer, testID: string) {
  return tree.root.find(
    node => node.props.testID === testID && typeof node.type === 'string',
  );
}

function styleOf(node: ReactTestRenderer.ReactTestInstance) {
  return StyleSheet.flatten(node.props.style) as Record<string, unknown>;
}

describe('浮动输入卡片', () => {
  it('离线只淡化内容，不对卡片整组设置透明度', async () => {
    const tree = await render(
      <Composer
        disabled
        sending={false}
        onSend={jest.fn()}
        onCancel={jest.fn()}
      />,
    );
    expect(styleOf(host(tree, 'chat-composer')).opacity).toBeUndefined();
    expect(styleOf(host(tree, 'chat-composer-card')).opacity).toBeUndefined();
    expect(styleOf(host(tree, 'chat-composer-input')).opacity).toBe(0);
    const preview = tree.root.findAll(
      node =>
        node.props.testID === 'chat-composer-input-preview' &&
        typeof node.props.onPress === 'function',
    )[0];
    expect(StyleSheet.flatten(preview.props.style).opacity).toBe(0.7);
    await ReactTestRenderer.act(async () => tree.unmount());
  });
  it('外层留白、内层圆角卡片，不再通栏贴底', async () => {
    const tree = await render(
      <Composer sending={false} onSend={jest.fn()} onCancel={jest.fn()} />,
    );
    const outer = styleOf(host(tree, 'chat-composer'));
    // 四周留白是「浮动」的关键；通栏面板不会有左右内距
    expect(outer.paddingHorizontal).toBeGreaterThan(0);
    expect(outer.paddingBottom).toBeGreaterThan(0);
    // 左右与底部同为一档 lg：与正文、思考状态条的左缘落在同一条竖线上。
    expect(outer.paddingHorizontal).toBe(makeTheme('dark').space.lg);
    expect(outer.paddingBottom).toBe(makeTheme('dark').space.lg);
    expect(outer.backgroundColor).toBeUndefined();
    expect(outer.borderTopLeftRadius).toBeUndefined();

    const card = styleOf(host(tree, 'chat-composer-card'));
    expect(card.borderRadius).toBeGreaterThan(0);
    expect(card.backgroundColor).toBeTruthy();
  });

  it('窄屏铺满整行，宽屏收窄并在未识别握持手时居中', async () => {
    const card = (tree: ReactTestRenderer.ReactTestRenderer) =>
      styleOf(host(tree, 'chat-composer-card'));
    const outer = (tree: ReactTestRenderer.ReactTestRenderer) =>
      styleOf(host(tree, 'chat-composer'));

    // jest 默认视口 750，属于宽屏
    const wide = await render(
      <Composer sending={false} onSend={jest.fn()} onCancel={jest.fn()} />,
    );
    expect(750).toBeGreaterThanOrEqual(WIDE_SCREEN_MIN_WIDTH);
    expect(card(wide).maxWidth).toBe(COMFORT_WIDTH);
    expect(card(wide).width).toBe('100%');
    // 握持适配默认居中，左右对齐由原生握持事件决定。
    expect(outer(wide).alignItems).toBe('center');
  });

  it('发送键宽高一致并显式覆盖最小高度，使用正圆曲线', async () => {
    const tree = await render(
      <Composer sending={false} onSend={jest.fn()} onCancel={jest.fn()} />,
    );
    await ReactTestRenderer.act(async () => {
      host(tree, 'chat-composer-input').props.onFocus({});
    });
    const button = tree.root.find(
      node =>
        node.props.testID === 'chat-send' &&
        typeof node.props.style === 'function',
    );
    const style = StyleSheet.flatten(button.props.style({ pressed: false }));
    expect(style.width).toBe(40);
    expect(style.height).toBe(style.width);
    expect(style.minHeight).toBe(style.height);
    expect(style.minWidth).toBe(style.width);
    expect(style.borderRadius).toBe(style.width / 2);
    expect(style.borderCurve).toBe('circular');
    await ReactTestRenderer.act(async () => tree.unmount());
  });

  it('运行中右侧停止键为红色无边框正圆，保留实心方块', async () => {
    const tree = await render(
      <Composer sending onSend={jest.fn()} onCancel={jest.fn()} />,
    );
    const stop = tree.root.find(
      node =>
        node.props.testID === 'chat-stop' &&
        typeof node.props.style === 'function',
    );
    const style = StyleSheet.flatten(stop.props.style({ pressed: false })) as {
      borderWidth?: number;
      backgroundColor?: string;
      width?: number;
      height?: number;
      minWidth?: number;
      minHeight?: number;
      borderRadius?: number;
      borderCurve?: string;
    };
    expect(style.borderWidth).toBe(0);
    expect(style.width).toBe(40);
    expect(style.height).toBe(style.width);
    expect(style.minWidth).toBe(style.width);
    expect(style.minHeight).toBe(style.height);
    expect(style.borderRadius).toBe(20);
    expect(style.borderCurve).toBe('circular');
    expect([
      makeTheme('light').color.danger,
      makeTheme('dark').color.danger,
    ]).toContain(style.backgroundColor);

    // The shared SVG stays legible and filled without depending on View geometry.
    const square = stop.findByType(Svg);
    expect(square.props.width).toBeGreaterThanOrEqual(20);
    expect(square.props.height).toBe(square.props.width);
    expect(square.props.fill).toBe(square.props.stroke);
    expect(square.props.fill).not.toBe('none');
  });

  it('卡片上下都留出间距，内容一两行时也不贴着键盘', async () => {
    const tree = await render(
      <Composer sending={false} onSend={jest.fn()} onCancel={jest.fn()} />,
    );
    const outer = styleOf(host(tree, 'chat-composer'));
    const theme = makeTheme('dark');
    // 底部留白要比一档间距更大，否则三行保底的卡片会贴在键盘/手势条上
    expect(outer.paddingBottom as number).toBeGreaterThanOrEqual(
      theme.space.sm,
    );
    expect(outer.paddingTop as number).toBeGreaterThanOrEqual(theme.space.sm);
  });

  it('输入框默认紧凑高度，仍容纳至少一行文字', async () => {
    const tree = await render(
      <Composer sending={false} onSend={jest.fn()} onCancel={jest.fn()} />,
    );
    const input = host(tree, 'chat-composer-input');
    const style = StyleSheet.flatten(input.props.style) as {
      minHeight?: number;
      lineHeight?: number;
      fontSize?: number;
    };
    expect(style.minHeight).toBeGreaterThanOrEqual(
      (style.lineHeight ?? style.fontSize) as number,
    );
    expect(style.minHeight).toBeLessThanOrEqual(48);
  });

  it('输入框在卡片内、工具条在输入框下方', async () => {
    const tree = await render(
      <Composer sending={false} onSend={jest.fn()} onCancel={jest.fn()} />,
    );
    await ReactTestRenderer.act(async () =>
      host(tree, 'chat-composer-input').props.onFocus({ nativeEvent: {} }),
    );
    const card = host(tree, 'chat-composer-card');
    const ids = card
      .findAll(node => typeof node.props.testID === 'string')
      .map(node => node.props.testID as string);
    expect(ids).toContain('chat-composer-input');
    expect(ids).toContain('chat-send');
  });

  it('模型项只占内容宽度，剩余空间由 spacer 撑开', async () => {
    const tree = await render(
      <Composer
        sending={false}
        modelControl={<Text>Sonnet</Text>}
        onSend={jest.fn()}
        onCancel={jest.fn()}
      />,
    );
    await ReactTestRenderer.act(async () =>
      host(tree, 'chat-composer-input').props.onFocus({ nativeEvent: {} }),
    );
    // 热区跟着内容走：modelSlot 不再 flex:1，否则点右侧空白也会打开模型列表
    expect(styleOf(host(tree, 'composer-model-slot')).flex).toBeUndefined();
    const toolbar = tree.root.find(
      node =>
        typeof node.type === 'string' &&
        StyleSheet.flatten(node.props.style)?.flexDirection === 'row' &&
        node.findAll(item => item.props.testID === 'chat-send').length > 0,
    );
    const spacers = toolbar.findAll(
      node =>
        typeof node.type === 'string' &&
        StyleSheet.flatten(node.props.style)?.flex === 1,
    );
    expect(spacers.length).toBeGreaterThan(0);
  });

  it('权限控件紧挨在发送键左侧，比附件与模型更靠近发送', async () => {
    const tree = await render(
      <Composer
        sending={false}
        onOpenActions={jest.fn()}
        modelControl={<Text>Sonnet</Text>}
        modeControl={<Text testID="trust-stub">部分信任</Text>}
        onSend={jest.fn()}
        onCancel={jest.fn()}
      />,
    );
    await ReactTestRenderer.act(async () =>
      host(tree, 'chat-composer-input').props.onFocus({ nativeEvent: {} }),
    );
    const toolbar = tree.root.find(
      node =>
        typeof node.type === 'string' &&
        StyleSheet.flatten(node.props.style)?.flexDirection === 'row' &&
        node.findAll(item => item.props.testID === 'chat-send').length > 0,
    );
    const order = toolbar
      .findAll(node => typeof node.props.testID === 'string')
      .map(node => node.props.testID as string);
    const model = order.indexOf('composer-model-slot');
    const mode = order.indexOf('composer-mode-slot');
    const send = order.indexOf('chat-send');
    expect(model).toBeGreaterThan(-1);
    // 权限在模型之后、发送之前：右下角就是它
    expect(mode).toBeGreaterThan(model);
    expect(send).toBeGreaterThan(mode);
    expect(styleOf(host(tree, 'composer-mode-slot')).flexShrink).toBe(0);
  });
});

describe('权限模式控件', () => {
  const modes = (currentModeId: string): SessionModes =>
    ({
      currentModeId,
      availableModes: [
        { id: 'default', name: '默认', description: '改动文件前先询问' },
        { id: 'plan', name: '计划', description: '只读分析' },
        {
          id: 'bypassPermissions',
          name: '免审批',
          description: '全部直接执行',
        },
      ],
    } as unknown as SessionModes);

  it('toggle 的安全档写「自动审批」，不是裸「自动」', async () => {
    const tree = await render(
      <ModePicker modes={modes('default')} onSelect={jest.fn()} />,
    );
    const labels = tree.root
      .findAllByType('Text' as never)
      .map(node => node.props.children)
      .filter((value): value is string => typeof value === 'string');
    expect(labels).toContain('自动审批');
    await ReactTestRenderer.act(async () => tree.unmount());
  });
});

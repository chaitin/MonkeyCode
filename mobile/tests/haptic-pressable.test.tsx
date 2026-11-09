/**
 * [INPUT]: 依赖 ui/HapticPressable 与 src/lib/haptics。
 * [OUTPUT]: 覆盖点击 / 长按的默认震感、feedback=none 与无回调容器不震。
 * [POS]: 全局按钮与列表行的触觉回归；同一次点击震两下比不震更糟，这里兜住。
 * [PROTOCOL]: 震感只在 onPress / onLongPress 触发，不在按下瞬间（列表滚动会误触）。
 *
 *   不去 mock src/lib/haptics 模块：它的 `haptic` 在模块内部是本地绑定，
 *   替换 exports 拦不到组件里的调用（实测 spy 记录不到）。这里换成拦
 *   最底层的 Vibration，顺带把「原生模块缺失时确实会震动」也一起验了。
 */

import React from 'react';
import { Platform, Text, Vibration } from 'react-native';
import ReactTestRenderer, { type ReactTestInstance } from 'react-test-renderer';

import { HapticPressable } from '../src/ui/HapticPressable';
import { FALLBACK_MS } from '../src/lib/haptics';

/*
  拦最底层的 Vibration：haptics 内部调用 `Vibration.vibrate(...)` 是属性访问，
  spy 能拦到；而替换 src/lib/haptics 的 exports 拦不到组件里的调用
  （模块内部的 `haptic` 是本地绑定，实测 spy 记录不到）。
  顺带把「没有原生模块时确实会震」也一起验了。
*/
let vibrate: jest.SpyInstance;

beforeEach(() => {
  jest.replaceProperty(Platform, 'OS', 'android');
  vibrate = jest.spyOn(Vibration, 'vibrate').mockImplementation(() => undefined);
});

afterEach(() => {
  vibrate.mockRestore();
  jest.restoreAllMocks();
});

async function mount(
  node: React.ReactElement,
): Promise<ReactTestRenderer.ReactTestRenderer> {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(node);
  });
  return tree;
}

/**
 * 取组件内部真正的 Pressable。
 *
 * 不能按 testID 直接 findAll：第一个命中的是 <HapticPressable> 这个自定义组件，
 * 它的 props.onPress 是调用方传进来的原始回调，绕过了包装层（震动就在包装里）。
 */
function pressable(
  tree: ReactTestRenderer.ReactTestRenderer,
  testID: string,
): ReactTestInstance {
  // 取最内层那个带 onPress 的节点：外层是 <HapticPressable> 本身，
  // 它的 props.onPress 是调用方原始回调，绕过了包装层（震动就在包装里）。
  const nodes = tree.root
    .findAll(item => item.props.testID === testID && typeof item.props.onPress === 'function');
  const node = nodes[nodes.length - 1];
  if (!node) throw new Error(`找不到可点击节点 ${testID}`);
  return node;
}

it('点击默认震 light，长按默认震 medium', async () => {
  const onPress = jest.fn();
  const onLongPress = jest.fn();
  const tree = await mount(
    <HapticPressable testID="row" onPress={onPress} onLongPress={onLongPress}>
      <Text>一行</Text>
    </HapticPressable>,
  );

  await ReactTestRenderer.act(async () => {
    pressable(tree, 'row').props.onPress();
  });
  expect(vibrate.mock.calls).toEqual([[FALLBACK_MS.light]]);

  vibrate.mockClear();
  await ReactTestRenderer.act(async () => {
    pressable(tree, 'row').props.onLongPress();
  });

  expect(onPress).toHaveBeenCalledTimes(1);
  expect(onLongPress).toHaveBeenCalledTimes(1);
  expect(vibrate.mock.calls).toEqual([[FALLBACK_MS.medium]]);
});

it('feedback="none" 时不震：留给调用方自己给结果反馈', async () => {
  const onPress = jest.fn();
  const tree = await mount(
    <HapticPressable testID="send" feedback="none" onPress={onPress}>
      <Text>发送</Text>
    </HapticPressable>,
  );

  await ReactTestRenderer.act(async () => {
    pressable(tree, 'send').props.onPress();
  });

  expect(onPress).toHaveBeenCalledTimes(1);
  expect(vibrate).not.toHaveBeenCalled();
});

it('可覆盖成更强的档位（危险操作、长按删除等）', async () => {
  const tree = await mount(
    <HapticPressable testID="danger" feedback="warning" onPress={() => undefined}>
      <Text>删除</Text>
    </HapticPressable>,
  );

  await ReactTestRenderer.act(async () => {
    pressable(tree, 'danger').props.onPress();
  });

  expect(vibrate).toHaveBeenCalledWith(FALLBACK_MS.warning);
});

it('没有 onPress 的容器（遮罩等）不震，也不报错', async () => {
  const tree = await mount(
    <HapticPressable testID="backdrop">
      <Text>遮罩</Text>
    </HapticPressable>,
  );

  const nodes = tree.root.findAll(item => item.props.testID === 'backdrop');
  expect(nodes.length).toBeGreaterThan(0);
  // 自定义组件层没有 onPress，包装后的 Pressable 也不该凭空造一个
  expect(nodes[0].props.onPress).toBeUndefined();
  expect(vibrate).not.toHaveBeenCalled();
});

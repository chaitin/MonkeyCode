import React, { useState } from 'react';
import { Modal, StyleSheet, Text, UIManager, View } from 'react-native';
import Renderer, { act } from 'react-test-renderer';
import { State, type PanGesture } from 'react-native-gesture-handler';
import {
  fireGestureHandler,
  getByGestureTestId,
} from 'react-native-gesture-handler/jest-utils';
import * as Reanimated from 'react-native-reanimated';
import {
  ConversationDrawer,
  DrawerPanBoundary,
  drawerShouldOpen,
} from '../src/components/ConversationDrawer';

import { drawerBlurAmount } from '../src/components/ConversationBlur';

let mockReduced = true;
jest.mock('../src/store/ui', () => ({
  useUI: () => ({ motionReduced: mockReduced }),
}));
let tree: Renderer.ReactTestRenderer;
let changed: jest.Mock;
let navigate: jest.Mock;
let mounted: jest.Mock;
beforeEach(() => {
  mockReduced = true;
  jest.spyOn(UIManager, 'hasViewManagerConfig').mockReturnValue(true);
  changed = jest.fn();
  navigate = jest.fn();
  mounted = jest.fn();
});
afterEach(async () => {
  await act(async () => tree?.unmount());
  jest.restoreAllMocks();
});
function Scene() {
  const [draft, setDraft] = useState(() => {
    mounted();
    return '保留的草稿';
  });
  return (
    <DrawerPanBoundary>
      <View>
        <Text testID="draft" onPress={() => setDraft('编辑后的草稿')}>
          {draft}
        </Text>
      </View>
    </DrawerPanBoundary>
  );
}
function Controlled({
  initialOpen = false,
  enabled = true,
  busy = false,
  swipeEnabled = true,
}: {
  initialOpen?: boolean;
  enabled?: boolean;
  busy?: boolean;
  swipeEnabled?: boolean;
}) {
  const [open, setOpen] = useState(initialOpen);
  return (
    <ConversationDrawer
      open={open}
      enabled={enabled}
      busy={busy}
      swipeEnabled={swipeEnabled}
      onOpenChange={next => {
        changed(next);
        setOpen(next);
      }}
      renderSidebar={({ active, close }) => (
        <View testID="sidebar-content" accessibilityElementsHidden={!active}>
          <Text testID="select-task" onPress={() => close(navigate)}>
            选任务
          </Text>
        </View>
      )}
    >
      <Scene />
    </ConversationDrawer>
  );
}
async function mount(props: React.ComponentProps<typeof Controlled> = {}) {
  await act(async () => {
    tree = Renderer.create(<Controlled {...props} />);
  });
  await act(async () =>
    tree.root
      .findByProps({ testID: 'conversation-drawer-shell' })
      .props.onLayout({ nativeEvent: { layout: { width: 402, height: 874 } } }),
  );
}
async function swipe(translationX: number, velocityX = 0, x = 380) {
  await act(async () =>
    fireGestureHandler<PanGesture>(
      getByGestureTestId('conversation-drawer-pan'),
      [
        { state: State.BEGAN, x },
        { state: State.ACTIVE, translationX: 0, x },
        { state: State.ACTIVE, translationX, x },
        { state: State.END, translationX, velocityX, x },
      ],
    ),
  );
}
it('拖动对话浮层露出侧栏，点浮层收回，原对话和草稿保持挂载', async () => {
  await mount();
  await act(async () =>
    tree.root.findByProps({ testID: 'draft' }).props.onPress(),
  );
  expect(
    tree.root.findAllByProps({ testID: 'conversation-surface-blur' }),
  ).toHaveLength(0);
  await swipe(250);
  const surface = tree.root.findByProps({ testID: 'conversation-surface' });
  expect(StyleSheet.flatten(surface.props.style).transform).toContainEqual({
    scale: 0.9,
  });
  expect(
    tree.root.findAllByProps({ testID: 'conversation-surface-blur' }).length,
  ).toBeGreaterThan(0);
  const blur = tree.root.findAll(
    node =>
      node.props.testID === 'conversation-surface-blur' &&
      node.props.animatedProps,
  )[0];
  expect(blur.props.animatedProps.intensity).toBe(0.1);
  expect(changed).toHaveBeenLastCalledWith(true);
  expect(
    tree.root.findByProps({ testID: 'conversation-sidebar' }).props
      .pointerEvents,
  ).toBe('auto');
  expect(tree.root.findAllByType(Modal)).toHaveLength(0);
  const close = tree.root.findAll(
    node =>
      node.props.testID === 'conversation-surface-close' &&
      typeof node.props.onPress === 'function',
  )[0];
  await act(async () => close.props.onPress());
  expect(changed).toHaveBeenLastCalledWith(false);
  expect(tree.root.findByProps({ testID: 'draft' }).props.children).toBe(
    '编辑后的草稿',
  );
  expect(mounted).toHaveBeenCalledTimes(1);
  expect(
    tree.root.findAllByProps({ testID: 'conversation-surface-blur' }),
  ).toHaveLength(0);
  expect(
    StyleSheet.flatten(
      tree.root.findByProps({ testID: 'conversation-surface' }).props.style,
    ).transform,
  ).toContainEqual({ scale: 1 });
});
it.each([220, -220])(
  '侧栏区域横向滑动 %s 可收回对话浮层，保留原页面',
  async distance => {
    await mount({ initialOpen: true });
    let ancestor = tree.root.findByProps({ testID: 'sidebar-content' }).parent;
    while (
      ancestor &&
      ancestor.props.gesture?.config?.testId !== 'conversation-drawer-pan'
    )
      ancestor = ancestor.parent;
    expect(ancestor).not.toBeNull();
    await swipe(distance, 0, 80);
    expect(changed).toHaveBeenLastCalledWith(false);
    expect(
      tree.root.findByProps({ testID: 'conversation-sidebar' }).props
        .pointerEvents,
    ).toBe('none');
    expect(mounted).toHaveBeenCalledTimes(1);
    expect(navigate).not.toHaveBeenCalled();
  },
);
it('侧栏短距离快扫也能收回，较短的慢拖保留展开状态', async () => {
  await mount({ initialOpen: true });
  await swipe(30, 0, 80);
  expect(changed).toHaveBeenLastCalledWith(true);
  await swipe(30, 1000, 80);
  expect(changed).toHaveBeenLastCalledWith(false);
});
it('不足阈值的拖动复位，失败的纵向手势不打开侧栏', async () => {
  await mount();
  await swipe(50);
  expect(changed).toHaveBeenLastCalledWith(false);
  changed.mockClear();
  // RNGH's event filler inserts ACTIVE even for a FAILED sequence; drive
  // the native failure callbacks directly so this models a vertical scroll.
  const pan = getByGestureTestId('conversation-drawer-pan') as PanGesture;
  const event = {
    state: State.BEGAN,
    oldState: State.UNDETERMINED,
    handlerTag: pan.handlerTag,
    numberOfPointers: 1,
    pointerType: 0,
    x: 0,
    y: 0,
    absoluteX: 0,
    absoluteY: 0,
    stylusData: undefined,
    translationX: 0,
    translationY: 120,
    velocityX: 0,
    velocityY: 100,
  };
  await act(async () => {
    pan.handlers.onBegin?.(event);
    pan.handlers.onFinalize?.({ ...event, state: State.FAILED }, false);
  });
  expect(changed).not.toHaveBeenCalled();
});
it('侧栏操作等待浮层回到原位再导航，只执行一次', async () => {
  mockReduced = false;
  let finish: (() => void) | undefined;
  jest
    .spyOn(Reanimated, 'withSpring')
    .mockImplementation((toValue, _config, callback) => {
      finish = () => callback?.(true);
      return toValue;
    });
  await mount({ initialOpen: true });
  await act(async () =>
    tree.root.findByProps({ testID: 'select-task' }).props.onPress(),
  );
  expect(navigate).not.toHaveBeenCalled();
  await act(async () => finish?.());
  expect(changed).toHaveBeenLastCalledWith(false);
  expect(navigate).toHaveBeenCalledTimes(1);
  await act(async () => finish?.());
  expect(navigate).toHaveBeenCalledTimes(1);
});
it('二级页和批量操作期间禁用打开手势', async () => {
  await mount({ enabled: false });
  await swipe(280);
  expect(changed).not.toHaveBeenCalled();
  await act(async () => tree.update(<Controlled busy />));
  await swipe(280);
  await act(async () =>
    tree.root.findByProps({ testID: 'select-task' }).props.onPress(),
  );
  expect(changed).not.toHaveBeenCalled();
  expect(navigate).not.toHaveBeenCalled();
});
it('吸附同时考虑拖动距离和抛动方向', () => {
  expect(drawerShouldOpen(0.3, 0, 338)).toBe(false);
  expect(drawerShouldOpen(0.3, 900, 338)).toBe(true);
  expect(drawerShouldOpen(0.8, -900, 338)).toBe(false);
});

it('设备 sheet 打开时可暂停浮层手势并保持侧栏展开', async () => {
  await mount({ initialOpen: true });
  await act(async () =>
    tree.update(<Controlled initialOpen swipeEnabled={false} />),
  );
  await swipe(-300);
  expect(changed).not.toHaveBeenCalled();
  expect(
    tree.root.findByProps({ testID: 'conversation-sidebar' }).props
      .pointerEvents,
  ).toBe('auto');
  await act(async () => tree.update(<Controlled initialOpen />));
  expect(
    tree.root.findByProps({ testID: 'conversation-sidebar' }).props
      .pointerEvents,
  ).toBe('auto');
});

it('模糊随拖动单调指数增长，起点为零、终点封顶 10%，逆向拖动复用同一曲线', () => {
  const amounts = [0, 0.25, 0.5, 0.75, 1].map(drawerBlurAmount);
  expect(amounts[0]).toBe(0);
  expect(amounts[4]).toBe(10);
  expect(amounts[2]).toBeLessThan(5);
  const deltas = amounts.slice(1).map((value, index) => value - amounts[index]);
  deltas.forEach((value, index) => {
    expect(value).toBeGreaterThan(0);
    if (index > 0) expect(value).toBeGreaterThan(deltas[index - 1]);
  });
  expect(drawerBlurAmount(-0.5)).toBe(0);
  expect(drawerBlurAmount(1.5)).toBe(10);
});

it('手势刚激活但尚未位移时，模糊原生强度与可见度都为零', async () => {
  await mount();
  const pan = getByGestureTestId('conversation-drawer-pan') as PanGesture;
  await act(async () => pan.handlers.onStart?.({} as never));
  const blur = tree.root.findAll(
    node =>
      node.props.testID === 'conversation-surface-blur' &&
      node.props.animatedProps,
  )[0];
  expect(blur.props.intensity).toBe(0);
  expect(blur.props.animatedProps.intensity).toBe(0);
  const frame = tree.root.findByProps({
    testID: 'conversation-blur-visibility',
  });
  expect(StyleSheet.flatten(frame.props.style).opacity).toBe(0);
  expect(drawerBlurAmount(0.001)).toBeGreaterThan(0);
  expect(drawerBlurAmount(0.001)).toBeLessThan(0.01);
});

import React, { useRef, useState } from 'react';
import {
  Modal,
  Platform,
  StyleSheet,
  Text,
  UIManager,
  View,
} from 'react-native';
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
import { drawerEffectProgress } from '../src/ui/drawer-motion';
import { TaskSelectionLoading } from '../src/ui/task-selection';
import { NativePage } from '../src/ui/NativePage';
import {
  publishNativePage,
  clearNativePages,
} from '../src/ui/native-page-store';
import { Markdown } from '../src/components/markdown/Render';
import { HeaderEffectsContext } from '../src/ui/header-effects';
import { useWindowSafeAreaSource } from '../src/ui/window-safe-area';
import {
  SafeAreaFrameContext,
  SafeAreaInsetsContext,
} from 'react-native-safe-area-context';

// The library mock allocates a new SharedValue on every render; native hooks
// keep their identity. Retain that identity while testing stateful transitions.
const mockSharedValue = Reanimated.useSharedValue;
function useStableMockSharedValue<T>(initial: T) {
  return useRef(mockSharedValue(initial)).current;
}
let mockReduced = true;
jest.mock('../src/store/ui', () => ({
  useUI: () => ({ motionReduced: mockReduced }),
}));
let tree: Renderer.ReactTestRenderer;
let changed: jest.Mock;
let navigate: jest.Mock;
let mounted: jest.Mock;
beforeEach(() => {
  jest
    .spyOn(Reanimated, 'useSharedValue')
    .mockImplementation(useStableMockSharedValue);
  mockReduced = true;
  jest.replaceProperty(Platform, 'OS', 'ios');
  jest.spyOn(Platform, 'constants', 'get').mockReturnValue({
    ...Platform.constants,
    interfaceIdiom: 'phone',
  });
  jest
    .spyOn(UIManager, 'hasViewManagerConfig')
    .mockReturnValue(true)
    .mockClear();
  changed = jest.fn();
  navigate = jest.fn();
  mounted = jest.fn();
});
afterEach(async () => {
  await act(async () => tree?.unmount());
  jest.restoreAllMocks();
});
function Scene() {
  const effects = React.useContext(HeaderEffectsContext);
  const [draft, setDraft] = useState(() => {
    mounted();
    return '保留的草稿';
  });
  return (
    <DrawerPanBoundary>
      <View testID="scene-effects" accessibilityState={{ disabled: !effects }}>
        <Text testID="draft" onPress={() => setDraft('编辑后的草稿')}>
          {draft}
        </Text>
        <TaskSelectionLoading />
      </View>
    </DrawerPanBoundary>
  );
}

it('Android caches the persistent content during opening/closing, pauses blur and releases the layer afterwards', async () => {
  jest.replaceProperty(Platform, 'OS', 'android');
  await mount();
  const layer = () => tree.root.findByProps({ testID: 'conversation-content-layer' });
  expect(layer().props.renderToHardwareTextureAndroid).toBe(false);
  await swipe(250);
  expect(layer().props.renderToHardwareTextureAndroid).toBe(true);
  expect(tree.root.findByProps({ testID: 'scene-effects' }).props.accessibilityState.disabled).toBe(true);
  await act(async () => tree.root.findByProps({ testID: 'conversation-surface-close' }).props.onPress());
  expect(layer().props.renderToHardwareTextureAndroid).toBe(false);
  expect(tree.root.findByProps({ testID: 'scene-effects' }).props.accessibilityState.disabled).toBe(false);
  expect(mounted).toHaveBeenCalledTimes(1);
});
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
      renderSidebar={({ active, close, selectTask }) => (
        <View testID="sidebar-content" accessibilityElementsHidden={!active}>
          <Text testID="select-task" onPress={() => close(navigate)}>
            打开设置
          </Text>
          <Text testID="pick-task" onPress={() => selectTask(navigate)}>
            切换任务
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
  await swipe(250);
  const surface = tree.root.findByProps({ testID: 'conversation-surface' });
  expect(StyleSheet.flatten(surface.props.style).transform).toContainEqual({
    scale: 0.9,
  });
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
it('设置等二级页面等待浮层回到原位再导航，只执行一次', async () => {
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

it.each([
  ['iPhone', 'ios', 'phone', true],
  ['iPad', 'ios', 'pad', false],
  ['Android', 'android', undefined, false],
] as const)(
  '%s 展开侧栏时应用对应的模糊或淡出效果',
  async (_label, os, idiom, blur) => {
    jest.replaceProperty(Platform, 'OS', os as typeof Platform.OS);
    jest.spyOn(Platform, 'constants', 'get').mockReturnValue({
      ...Platform.constants,
      interfaceIdiom: idiom,
    } as typeof Platform.constants);
    const opacity = () =>
      Number(
        StyleSheet.flatten(
          tree.root.findByProps({ testID: 'conversation-surface' }).props.style,
        ).opacity,
      );
    await mount();
    expect(
      tree.root.findByProps({ testID: 'conversation-surface' }).props
        .needsOffscreenAlphaCompositing,
    ).toBe(!blur);
    expect(opacity()).toBe(1);
    await swipe(250);
    expect(changed).toHaveBeenLastCalledWith(true);
    expect(opacity()).toBeCloseTo(blur ? 1 : 0.3);
    const hosts = tree.root.findAll(
      node =>
        typeof node.type === 'string' &&
        node.props.testID === 'conversation-surface-blur' &&
        node.props.animatedProps,
    );
    if (blur) {
      expect(hosts).toHaveLength(1);
      expect(hosts[0].props.animatedProps.intensity).toBeCloseTo(0.1);
    } else {
      expect(hosts).toHaveLength(0);
      expect(UIManager.hasViewManagerConfig).not.toHaveBeenCalledWith(
        'MonkeyConversationBlur',
      );
    }
    const close = tree.root.findAll(
      node =>
        node.props.testID === 'conversation-surface-close' &&
        typeof node.props.onPress === 'function',
    )[0];
    await act(async () => close.props.onPress());
    expect(opacity()).toBe(1);
    expect(changed).toHaveBeenLastCalledWith(false);
  },
);

it('指数效果起点为零、终点为一，增加速度逐渐加快且边界钳制', () => {
  const values = [0, 0.25, 0.5, 0.75, 1].map(drawerEffectProgress);
  expect(values[0]).toBe(0);
  expect(values[4]).toBe(1);
  expect(values[2]).toBeLessThan(0.5);
  const deltas = values.slice(1).map((value, index) => value - values[index]);
  deltas.forEach((value, index) => {
    expect(value).toBeGreaterThan(0);
    if (index > 0) expect(value).toBeGreaterThan(deltas[index - 1]);
  });
  expect(drawerEffectProgress(-0.5)).toBe(0);
  expect(drawerEffectProgress(1.5)).toBe(1);
});

it('iPhone 手势激活但尚未位移时原生模糊强度及可见度都为零', async () => {
  await mount();
  const pan = getByGestureTestId('conversation-drawer-pan') as PanGesture;
  await act(async () => pan.handlers.onStart?.({} as never));
  const host = tree.root.findAll(
    node =>
      node.props.testID === 'conversation-surface-blur' &&
      node.props.animatedProps,
  )[0];
  expect(host.props.intensity).toBe(0);
  expect(host.props.animatedProps.intensity).toBe(0);
  expect(
    StyleSheet.flatten(
      tree.root.findByProps({
        testID: 'conversation-blur-visibility',
      }).props.style,
    ).opacity,
  ).toBe(0);
});

it('iPhone 原生模糊不可用时仍可正常展开及收回侧栏', async () => {
  jest.spyOn(UIManager, 'hasViewManagerConfig').mockReturnValue(false);
  await mount();
  await swipe(250);
  expect(changed).toHaveBeenLastCalledWith(true);
  expect(
    tree.root.findAllByProps({ testID: 'conversation-surface-blur' }),
  ).toHaveLength(0);
  await swipe(-250);
  expect(changed).toHaveBeenLastCalledWith(false);
});

it('鸿蒙侧栏改为点击开合：移动缩放对话、保留草稿、不使用 Modal', async () => {
  jest.replaceProperty(Platform, 'OS', 'harmony' as typeof Platform.OS);
  // 鸿蒙端没有拖拽入口，打开态直接用 initialOpen 进入。
  await mount({ initialOpen: true });
  await act(async () =>
    tree.root.findByProps({ testID: 'draft' }).props.onPress(),
  );
  const style = StyleSheet.flatten(
    tree.root.findByProps({ testID: 'conversation-surface' }).props.style,
  );
  expect(style.opacity).toBeCloseTo(0.3);
  expect(style.transform).toContainEqual({ translateX: 338 });
  expect(style.transform).toContainEqual({ scale: 0.9 });
  expect(style.borderRadius).toBe(36);
  expect(tree.root.findAllByType(Modal)).toHaveLength(0);
  // 关闭走点击遮罩——这是鸿蒙端唯一的收起入口。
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
});

it('鸿蒙展开侧栏时应用淡出而非模糊', async () => {
  jest.replaceProperty(Platform, 'OS', 'harmony' as typeof Platform.OS);
  const opacity = () =>
    Number(
      StyleSheet.flatten(
        tree.root.findByProps({ testID: 'conversation-surface' }).props.style,
      ).opacity,
    );
  await mount({ initialOpen: true });
  expect(
    tree.root.findByProps({ testID: 'conversation-surface' }).props
      .needsOffscreenAlphaCompositing,
  ).toBe(true);
  expect(opacity()).toBeCloseTo(0.3);
  expect(UIManager.hasViewManagerConfig).not.toHaveBeenCalledWith(
    'MonkeyConversationBlur',
  );
  const close = tree.root.findAll(
    node =>
      node.props.testID === 'conversation-surface-close' &&
      typeof node.props.onPress === 'function',
  )[0];
  await act(async () => close.props.onPress());
  expect(opacity()).toBe(1);
  expect(changed).toHaveBeenLastCalledWith(false);
});

it('switches tasks only after loading is painted, before closing, and ignores repeated taps', async () => {
  mockReduced = false;
  let finish: (() => void) | undefined;
  const spring = jest
    .spyOn(Reanimated, 'withSpring')
    .mockImplementation((value, _config, callback) => {
      finish = () => callback?.(true);
      return value;
    });
  await mount({ initialOpen: true });
  const press = () =>
    tree.root.findByProps({ testID: 'pick-task' }).props.onPress();
  await act(async () => {
    press();
    press();
  });
  const loading = tree.root.findByProps({
    testID: 'conversation-task-loading',
  });
  expect(navigate).not.toHaveBeenCalled();
  expect(spring).not.toHaveBeenCalled();
  navigate.mockImplementation(() => {
    expect(
      tree.root.findByProps({ testID: 'conversation-task-loading' }),
    ).toBeTruthy();
    expect(spring).not.toHaveBeenCalled();
  });
  await act(async () => loading.props.onLayout());
  expect(navigate).toHaveBeenCalledTimes(1);
  expect(spring).toHaveBeenCalledWith(0, expect.anything(), expect.anything());
  await act(async () => {
    press();
    loading.props.onLayout();
  });
  expect(navigate).toHaveBeenCalledTimes(1);
  expect(
    tree.root.findAllByProps({ testID: 'conversation-task-loading' }).length,
  ).toBeGreaterThan(0);
  await act(async () => finish?.());
  expect(changed).toHaveBeenLastCalledWith(false);
  expect(
    tree.root.findAllByProps({ testID: 'conversation-task-loading' }),
  ).toHaveLength(0);
});

it('遮罩始终没有布局回执时，兜底超时后仍切换并收起，不会锁死侧栏', async () => {
  jest.useFakeTimers();
  try {
    await mount({ initialOpen: true });
    await act(async () => {
      tree.root.findByProps({ testID: 'pick-task' }).props.onPress();
    });
    // 没有调用 onLayout：模拟鸿蒙漏发遮罩首次布局事件。
    expect(navigate).not.toHaveBeenCalled();
    expect(changed).not.toHaveBeenCalled();
    await act(async () => {
      jest.advanceTimersByTime(400);
    });
    expect(navigate).toHaveBeenCalledTimes(1);
    expect(changed).toHaveBeenLastCalledWith(false);
    expect(
      tree.root.findAllByProps({ testID: 'conversation-task-loading' }),
    ).toHaveLength(0);
  } finally {
    jest.useRealTimers();
  }
});

it('cancels an unpainted task switch when leaving the conversation', async () => {
  await mount({ initialOpen: true });
  await act(async () =>
    tree.root.findByProps({ testID: 'pick-task' }).props.onPress(),
  );
  const onLayout = tree.root.findByProps({
    testID: 'conversation-task-loading',
  }).props.onLayout;
  await act(async () =>
    tree.update(<Controlled initialOpen enabled={false} />),
  );
  await act(async () => onLayout());
  expect(navigate).not.toHaveBeenCalled();
  expect(
    tree.root.findAllByProps({ testID: 'conversation-task-loading' }),
  ).toHaveLength(0);
});

// The page is a separate React root just like Android's MonkeyNativePage Surface.
// It cannot inherit the shell's React context or its native gesture arena.
function WindowGeometry({ children }: { children: React.ReactNode }) {
  return (
    <SafeAreaFrameContext.Provider
      value={{ x: 0, y: 0, width: 402, height: 874 }}
    >
      <SafeAreaInsetsContext.Provider
        value={{ top: 48, bottom: 24, left: 0, right: 0 }}
      >
        <WindowSource />
        {children}
      </SafeAreaInsetsContext.Provider>
    </SafeAreaFrameContext.Provider>
  );
}
function WindowSource() {
  useWindowSafeAreaSource();
  return null;
}
function touch(x: number, y: number) {
  const point = { id: 0, x, y, absoluteX: x, absoluteY: y };
  return {
    allTouches: [point],
    changedTouches: [point],
    numberOfTouches: 1,
  } as never;
}
it.each([
  [
    'markdown-table-scroll',
    '| 项目 | 说明 |\n| --- | --- |\n| A | 很长的表格内容 |',
  ],
  ['markdown-code-scroll', '```text\na very long line of source code\n```'],
])(
  '独立页面中的 %s 在边缘也优先接管触摸，普通消息仍可打开侧栏',
  async (id, text) => {
    jest.replaceProperty(Platform, 'OS', 'android');
    await mount();
    publishNativePage('tasks', { name: 'tasks' }, () => (
      <Markdown text={text} />
    ));
    let page!: Renderer.ReactTestRenderer;
    await act(async () => {
      page = Renderer.create(
        <WindowGeometry>
          <NativePage pageKey="tasks" />
        </WindowGeometry>,
      );
    });
    try {
      let detector = page.root.findAll(node => node.props.testID === id)[0]
        .parent;
      while (
        detector &&
        detector.props.gesture?.handlerName !== 'NativeViewGestureHandler'
      )
        detector = detector.parent;
      expect(detector).not.toBeNull();
      const child = detector!.props.gesture;
      const pan = getByGestureTestId('conversation-drawer-pan') as PanGesture;
      expect(child.config.enabled).toBe(true);
      expect(child.config.blocksHandlers).toContain(pan.handlerTag);
      // Do not eagerly activate the horizontal ScrollView and steal vertical drags.
      expect(child.config.shouldActivateOnStart).not.toBe(true);
      const manager = { activate: jest.fn(), fail: jest.fn() };
      for (const dx of [200, -200]) {
        manager.activate.mockClear();
        manager.fail.mockClear();
        await act(async () => {
          // Nested native arenas may dispatch DOWN in either order.
          if (dx > 0) {
            pan.handlers.onTouchesDown?.(touch(100, 300), manager as never);
            child.handlers.onTouchesDown?.(touch(100, 300), manager);
          } else {
            child.handlers.onTouchesDown?.(touch(100, 300), manager);
            pan.handlers.onTouchesDown?.(touch(100, 300), manager as never);
          }
          pan.handlers.onTouchesMove?.(touch(100 + dx, 302), manager as never);
        });
        expect(manager.fail).toHaveBeenCalledTimes(1);
        expect(manager.activate).not.toHaveBeenCalled();
        expect(changed).not.toHaveBeenCalled();
        await act(async () => {
          if (dx > 0)
            child.handlers.onTouchesUp?.(touch(100 + dx, 302), manager);
          else
            child.handlers.onTouchesCancelled?.(touch(100 + dx, 302), manager);
        });
      }
      manager.fail.mockClear();
      await act(async () => {
        pan.handlers.onTouchesDown?.(touch(100, 300), manager as never);
        pan.handlers.onTouchesMove?.(touch(300, 302), manager as never);
      });
      expect(manager.activate).toHaveBeenCalledTimes(1);
      expect(manager.fail).not.toHaveBeenCalled();
      manager.activate.mockClear();
      await act(async () => {
        pan.handlers.onTouchesDown?.(touch(100, 300), manager as never);
        pan.handlers.onTouchesMove?.(touch(102, 400), manager as never);
      });
      expect(manager.activate).not.toHaveBeenCalled();
      expect(manager.fail).toHaveBeenCalledTimes(1);
      // Virtualization/navigation can remove a pressed table before UP arrives.
      await act(async () =>
        child.handlers.onTouchesDown?.(touch(100, 300), manager),
      );
      await act(async () => page.unmount());
      manager.activate.mockClear();
      manager.fail.mockClear();
      await act(async () => {
        pan.handlers.onTouchesDown?.(touch(100, 300), manager as never);
        pan.handlers.onTouchesMove?.(touch(300, 302), manager as never);
      });
      expect(manager.activate).toHaveBeenCalledTimes(1);
      expect(manager.fail).not.toHaveBeenCalled();
    } finally {
      await act(async () => page.unmount());
      clearNativePages();
    }
  },
);

/*
  鸿蒙端不做拖拽：RNGH 的手势状态事件在 RN 0.84 上注册不上，
  按事件派发会抛 Unsupported top level event。改为点击开合后，
  这里必须确认两件事：没有 pan 手势，也没有每个代码块/表格上的边界手势节点。
*/
describe('鸿蒙：侧栏改为点击开合', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('不注册拖拽手势，侧栏仍可由点击收回', async () => {
    jest.replaceProperty(Platform, 'OS', 'harmony' as typeof Platform.OS);
    await mount({ initialOpen: true });
    expect(() =>
      getByGestureTestId('conversation-drawer-pan'),
    ).toThrow();
    // 打开态下遮罩必须能点击收回，这是鸿蒙端唯一的关闭入口。
    const close = tree.root.findAll(
      node =>
        node.props.testID === 'conversation-surface-close' &&
        typeof node.props.onPress === 'function',
    )[0];
    expect(close).toBeTruthy();
    await act(async () => close.props.onPress());
    expect(changed).toHaveBeenLastCalledWith(false);
  });

  it('没有可拖拽侧栏时，边界组件不产生原生手势节点', async () => {
    jest.replaceProperty(Platform, 'OS', 'harmony' as typeof Platform.OS);
    let local!: Renderer.ReactTestRenderer;
    await act(async () => {
      local = Renderer.create(
        <DrawerPanBoundary>
          <View testID="plain-child" />
        </DrawerPanBoundary>,
      );
    });
    expect(local.root.findByProps({ testID: 'plain-child' })).toBeTruthy();
    expect(
      local.root.findAll(
        node => node.props.gesture?.handlerName === 'NativeViewGestureHandler',
      ),
    ).toHaveLength(0);
    await act(async () => local.unmount());
  });
});

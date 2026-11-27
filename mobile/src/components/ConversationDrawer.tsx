/** Sidebar underlay and a persistent, draggable conversation surface. */
import React, {
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Keyboard, Platform, StyleSheet, View } from 'react-native';
import {
  Gesture,
  GestureDetector,
  GestureHandlerRootView,
  type PanGesture,
} from 'react-native-gesture-handler';
import Animated, {
  cancelAnimation,
  runOnJS,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withSpring,
} from 'react-native-reanimated';
import { exitSelection } from '../store/selection';
import {
  drawerFadeProgress,
  drawerSpringConfig,
  drawerUsesBlur,
} from '../ui/drawer-motion';
import {
  DrawerPanContext,
  drawerDragSupported,
  useDrawerGestureSource,
} from '../ui/drawer-gesture';import { useTheme } from '../ui/ThemeProvider';
import { HapticPressable } from '../ui/HapticPressable';
import { ConversationBlur } from './ConversationBlur';
import { t } from '../i18n';
import { HeaderEffectsContext } from '../ui/header-effects';
import {
  showTaskSelectionLoading,
  hideTaskSelectionLoading,
} from '../ui/task-selection';

let nextTouchOwner = 0;

/**
 * 加载遮罩等不到布局回执时的兜底等待。
 * 一帧画完约 16ms，250ms 足够真机把遮罩画上屏；到点仍未收到
 * onLayout 就当作已绘制，直接开始切换。
 */
const TASK_SWITCH_FALLBACK_MS = 250;

/** Editors and horizontal scrollers own their touch stream, even at scroll edges. */
export function DrawerPanBoundary({
  children,
}: {
  children: React.ReactElement;
}) {
  const drawer = useContext(DrawerPanContext);
  const [owner] = useState(() => ++nextTouchOwner);
  const touchOwner = drawer?.touchOwner;
  useEffect(
    () => () => {
      if (touchOwner?.value === owner) touchOwner.value = 0;
    },
    [touchOwner, owner],
  );
  const native = useMemo(() => {
    if (!drawer) return null;
    const { pan, touchOwner: ownership } = drawer;
    const release = () => {
      'worklet';
      if (ownership.value === owner) ownership.value = 0;
    };
    return (
      Gesture.Native()
        // 显式 enabled(true)：默认值是 undefined，下游（含测试与组合逻辑）
        // 都按布尔读，少写一次就会让「是否可交互」变成三态。
        .enabled(true)
        // Native pages may use a different RNGH arena. Claim on the UI thread
        // before movement; do not depend solely on cross-arena failure relations.
        .onTouchesDown(() => {
          'worklet';
          ownership.value = owner;
        })
        .onTouchesUp(release)
        .onTouchesCancelled(release)
        .onFinalize(release)
        .blocksExternalGesture(pan)
        .disallowInterruption(true)
    );
  }, [drawer, owner]);
  /*
    没有可拖拽的侧栏（鸿蒙）时这块没有任何事要做：它存在的唯一目的是
    把手势从侧栏拖拽手里抢过来。仍然挂 GestureDetector 只会让每个代码块、
    每个表格、每个标题菜单各多一个原生手势节点，在长对话里是几十个。
  */
  if (!native) return children;
  return <GestureDetector gesture={native}>{children}</GestureDetector>;
}

/**
 * 只在支持拖拽的平台挂手势。
 *
 * 鸿蒙端整块不渲染 GestureDetector：手势即使 `.enabled(false)`，
 * RNGH 仍然会创建原生手势节点，而它的事件注册在 RN 0.84 上是坏的。
 */
function DrawerPanShell({
  gesture,
  enabled,
  children,
}: {
  gesture: PanGesture;
  enabled: boolean;
  children: React.ReactNode;
}): React.JSX.Element {
  if (!enabled) return <>{children}</>;
  return <GestureDetector gesture={gesture}>{children}</GestureDetector>;
}

export function drawerShouldOpen(  progress: number,
  velocityX: number,
  width: number,
): boolean {
  'worklet';
  return progress + (velocityX * 0.18) / Math.max(1, width) > 0.5;
}

interface DrawerContent {
  active: boolean;
  close(action?: () => void): void;
  selectTask(action: () => void): void;
}

export function ConversationDrawer({
  open,
  enabled,
  busy = false,
  swipeEnabled = true,
  onOpenChange,
  renderSidebar,
  children,
}: {
  open: boolean;
  enabled: boolean;
  busy?: boolean;
  swipeEnabled?: boolean;
  onOpenChange(open: boolean): void;
  renderSidebar(content: DrawerContent): React.ReactNode;
  children: React.ReactNode;
}) {
  const theme = useTheme();
  const headerEffects = useContext(HeaderEffectsContext);
  // 只跟随系统 Reduce Motion；应用内的「精简动效」不压缩侧栏的展开/收起。
  const systemReduced = useReducedMotion();
  const blurEnabled = drawerUsesBlur();
  const [width, setWidth] = useState(0);
  const panelWidth = Math.min(380, Math.max(0, width - 64));
  const [active, setActive] = useState(open && enabled);
  const [switchingTask, setSwitchingTask] = useState(false);
  const selectingTask = useRef(false);
  const taskAction = useRef<(() => void) | undefined>(undefined);
  const progress = useSharedValue(open && enabled ? 1 : 0);
  const startProgress = useSharedValue(0);
  const touchOwner = useSharedValue(0);
  const touchOriginX = useSharedValue(0);
  const touchOriginY = useSharedValue(0);
  const sidebarDrag = useSharedValue(false);
  const started = useSharedValue(false);
  const ended = useSharedValue(false);
  const target = useRef(open && enabled);
  const closing = useRef(false);
  const pendingAction = useRef<(() => void) | undefined>(undefined);
  const mounted = useRef(true);
  const taskSwitchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const options = useRef({ enabled, busy, onOpenChange });
  options.current = { enabled, busy, onOpenChange };

  const clearTaskSwitchTimer = useCallback(() => {
    if (taskSwitchTimer.current === null) return;
    clearTimeout(taskSwitchTimer.current);
    taskSwitchTimer.current = null;
  }, []);

  const finish = useCallback(
    (nextOpen: boolean) => {
      if (!mounted.current) return;
      closing.current = false;
      if (!nextOpen) {
        clearTaskSwitchTimer();
        selectingTask.current = false;
        taskAction.current = undefined;
        setSwitchingTask(false);
        hideTaskSelectionLoading();
      }
      setActive(nextOpen);
      options.current.onOpenChange(nextOpen);
      if (!nextOpen) {
        exitSelection();
        const action = pendingAction.current;
        pendingAction.current = undefined;
        action?.();
      }
    },
    [clearTaskSwitchTimer],
  );
  const animate = useCallback(
    (nextOpen: boolean) => {
      if (!options.current.enabled) nextOpen = false;
      target.current = nextOpen;
      closing.current = !nextOpen;
      if (nextOpen) {
        pendingAction.current = undefined;
        setActive(true);
      }
      Keyboard.dismiss();
      cancelAnimation(progress);
      if (systemReduced) {
        progress.value = nextOpen ? 1 : 0;
        finish(nextOpen);
      } else {
        progress.value = withSpring(
          nextOpen ? 1 : 0,
          drawerSpringConfig(),
          finished => {
            if (finished) runOnJS(finish)(nextOpen);
          },
        );
      }
    },
    [finish, progress, systemReduced],
  );
  const close = useCallback(
    (action?: () => void) => {
      if (options.current.busy || closing.current || selectingTask.current)
        return;
      pendingAction.current = action;
      animate(false);
    },
    [animate],
  );
  // Native onLayout acknowledges that the opaque loading layer is on screen.
  // Only then select the destination and start returning the conversation.
  // 鸿蒙偶发不回调这块绝对定位遮罩的首次 onLayout（实测：遮罩已挂载，但
  // 布局事件再也不会来）。只认这一条回执会把 selectingTask 永久锁住，
  // 侧栏与列表随后全部点不动，所以到点必须自行放行。
  const startTaskSwitch = useCallback(() => {
    clearTaskSwitchTimer();
    const action = taskAction.current;
    if (!action) return;
    taskAction.current = undefined;
    if (!options.current.enabled || options.current.busy) {
      selectingTask.current = false;
      setSwitchingTask(false);
      hideTaskSelectionLoading();
      return;
    }
    action();
    animate(false);
  }, [animate, clearTaskSwitchTimer]);

  /** 遮罩先上屏再切换；正常情况下 onLayout 先到并取消这道兜底。 */
  const scheduleTaskSwitchFallback = useCallback(() => {
    clearTaskSwitchTimer();
    taskSwitchTimer.current = setTimeout(
      startTaskSwitch,
      TASK_SWITCH_FALLBACK_MS,
    );
  }, [clearTaskSwitchTimer, startTaskSwitch]);

  const selectTask = useCallback(
    (action: () => void) => {
      if (
        !options.current.enabled ||
        options.current.busy ||
        closing.current ||
        selectingTask.current
      )
        return;
      selectingTask.current = true;
      pendingAction.current = undefined;
      taskAction.current = action;
      Keyboard.dismiss();
      setSwitchingTask(true);
      showTaskSelectionLoading(startTaskSwitch);
      scheduleTaskSwitchFallback();
    },
    [scheduleTaskSwitchFallback, startTaskSwitch],
  );

  const beginDrag = useCallback(() => {
    closing.current = false;
    pendingAction.current = undefined;
    setActive(true);
    Keyboard.dismiss();
  }, []);

  useEffect(() => {
    if (!enabled) {
      clearTaskSwitchTimer();
      pendingAction.current = undefined;
      taskAction.current = undefined;
      selectingTask.current = false;
      setSwitchingTask(false);
      hideTaskSelectionLoading();
      target.current = false;
      closing.current = false;
      cancelAnimation(progress);
      progress.value = 0;
      setActive(false);
      if (open) options.current.onOpenChange(false);
    } else if (target.current !== open) animate(open);
  }, [animate, clearTaskSwitchTimer, enabled, open, progress]);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      clearTaskSwitchTimer();
      pendingAction.current = undefined;
      taskAction.current = undefined;
      hideTaskSelectionLoading();
      cancelAnimation(progress);
    };
  }, [clearTaskSwitchTimer, progress]);

  const pan = useMemo(() => {
    const gesture = Gesture.Pan()
      .withTestId('conversation-drawer-pan')
      .enabled(
        drawerDragSupported() &&
          enabled &&
          swipeEnabled &&
          !busy &&
          !switchingTask &&
          panelWidth > 0,
      )
      .maxPointers(1)
      .manualActivation(true)
      .onTouchesDown((event, manager) => {
        const touch = event.allTouches[0];
        if (!touch || event.numberOfTouches !== 1) {
          manager.fail();
          return;
        }
        touchOriginX.value = touch.absoluteX;
        touchOriginY.value = touch.absoluteY;
      })
      .onTouchesMove((event, manager) => {
        if (touchOwner.value) {
          manager.fail();
          return;
        }
        if (started.value) return;
        const touch = event.allTouches[0];
        if (!touch || event.numberOfTouches !== 1) {
          manager.fail();
          return;
        }
        const dx = touch.absoluteX - touchOriginX.value;
        const dy = touch.absoluteY - touchOriginY.value;
        if (Math.abs(dy) > 12 || (!open && dx < -12)) {
          manager.fail();
          return;
        }
        if (open ? Math.abs(dx) > 16 : dx > 16) manager.activate();
      })
      .activeOffsetX(open ? [-16, 16] : 16)
      .failOffsetY([-12, 12])
      .onBegin(event => {
        started.value = false;
        ended.value = false;
        sidebarDrag.value =
          progress.value > 0 && event.x < progress.value * panelWidth;
      })
      .onStart(() => {
        started.value = true;
        cancelAnimation(progress);
        startProgress.value = progress.value;
        runOnJS(beginDrag)();
      })
      .onUpdate(event => {
        const distance = sidebarDrag.value
          ? -Math.abs(event.translationX)
          : event.translationX;
        progress.value = Math.max(
          0,
          Math.min(1, startProgress.value + distance / panelWidth),
        );
      })
      .onEnd((event, success) => {
        if (!success) return;
        ended.value = true;
        runOnJS(animate)(
          drawerShouldOpen(
            progress.value,
            sidebarDrag.value ? -Math.abs(event.velocityX) : event.velocityX,
            panelWidth,
          ),
        );
      })
      .onFinalize(() => {
        if (started.value && !ended.value)
          runOnJS(animate)(progress.value > 0.5);
      });
    // A leftward text/code interaction cannot open a sidebar on the left.
    return open ? gesture : gesture.failOffsetX(-12);
  }, [
    animate,
    beginDrag,
    busy,
    enabled,
    ended,
    open,
    panelWidth,
    progress,
    touchOwner,
    touchOriginX,
    touchOriginY,
    startProgress,
    sidebarDrag,
    started,
    swipeEnabled,
    switchingTask,
  ]);
  const gestureScope = useDrawerGestureSource(pan, touchOwner);
  const surfaceStyle = useAnimatedStyle(() => ({
    transform: [
      { translateX: progress.value * panelWidth },
      { scale: 1 - Math.max(0, Math.min(1, progress.value)) * 0.1 },
    ],
    // 模糊与淡出是两套表达：iOS 用模糊，其余平台用淡出。
    // 淡出只从 DRAWER_FADE_START 起算，前八成保持完全清晰（T17）。
    opacity: blurEnabled ? 1 : 1 - drawerFadeProgress(progress.value) * 0.7,
    shadowOpacity: progress.value * 0.18,
    elevation: progress.value * 12,
  }));
  const corners = useAnimatedStyle(() => {
    // Reach the full corner shape early, so a partially revealed page already
    // reads as a floating surface rather than a square panel.
    const radius =
      Math.min(1, Math.max(0, (progress.value * panelWidth) / 24)) * 36;
    return {
      borderRadius: radius,
      borderTopLeftRadius: radius,
      borderTopRightRadius: radius,
      borderBottomLeftRadius: radius,
      borderBottomRightRadius: radius,
    };
  });

  return (
    <GestureHandlerRootView style={styles.root}>
      <DrawerPanContext.Provider value={gestureScope}>
        <DrawerPanShell gesture={pan} enabled={drawerDragSupported()}>
          <View
            collapsable={false}
            testID="conversation-drawer-shell"
            style={[styles.root, { backgroundColor: theme.color.sidebarBg }]}
            onLayout={event => setWidth(event.nativeEvent.layout.width)}
          >
            <View
              testID="conversation-sidebar"
              pointerEvents={active ? 'auto' : 'none'}
              accessibilityElementsHidden={!active}
              importantForAccessibility={
                active ? 'auto' : 'no-hide-descendants'
              }
              style={[styles.sidebar, { width: panelWidth }]}
            >
              {renderSidebar({ active, close, selectTask })}
            </View>
            <Animated.View
              testID="conversation-surface"
              collapsable={false}
              // Fade the page as one layer; per-child alpha reveals covered text.
              needsOffscreenAlphaCompositing={!blurEnabled}
              style={[styles.surface, surfaceStyle, corners]}
            >
              <Animated.View
                collapsable={false}
                style={[
                  styles.clip,
                  corners,
                  { backgroundColor: theme.color.bg },
                ]}
              >
                <View
                  testID="conversation-content-layer"
                  collapsable={false}
                  // Cache the content, not the animated clipping/shadow ancestors.
                  // Release the texture once closed; never retain a full-screen layer at rest.
                  renderToHardwareTextureAndroid={
                    Platform.OS === 'android' && active
                  }
                  style={styles.root}
                  pointerEvents={active ? 'none' : 'auto'}
                  accessibilityElementsHidden={active}
                  importantForAccessibility={
                    active ? 'no-hide-descendants' : 'auto'
                  }
                >
                  <HeaderEffectsContext.Provider
                    value={headerEffects && !active}
                  >
                    {children}
                  </HeaderEffectsContext.Provider>
                </View>
                {active ? (
                  <HapticPressable
                    testID="conversation-surface-close"
                    accessibilityRole="button"
                    accessibilityLabel={t('c7.collapseTasks')}
                    disabled={busy || switchingTask}
                    onPress={() => close()}
                    style={styles.scrimHit}
                  >
                    {blurEnabled ? (
                      <ConversationBlur progress={progress} />
                    ) : null}
                  </HapticPressable>
                ) : null}
              </Animated.View>
            </Animated.View>
          </View>
        </DrawerPanShell>
      </DrawerPanContext.Provider>
    </GestureHandlerRootView>
  );
}
const styles = StyleSheet.create({
  root: { flex: 1 },
  sidebar: { position: 'absolute', top: 0, bottom: 0, left: 0 },
  surface: {
    ...StyleSheet.absoluteFillObject,
    borderCurve: 'continuous',
    // Uniform scaling avoids stretching text; the leading edge still follows the finger.
    transformOrigin: 'left center',
    shadowColor: '#000',
    shadowRadius: 18,
    shadowOffset: { width: -4, height: 0 },
  },
  clip: { flex: 1, overflow: 'hidden', borderCurve: 'continuous' },
  scrimHit: { ...StyleSheet.absoluteFillObject },
});

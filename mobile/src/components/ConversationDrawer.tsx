/** Sidebar underlay and a persistent, draggable conversation surface. */
import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Keyboard, StyleSheet, View } from 'react-native';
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
  useSharedValue,
  withSpring,
} from 'react-native-reanimated';
import { exitSelection } from '../store/selection';
import { useMotionReduced } from '../ui/motion';
import { useTheme } from '../ui/ThemeProvider';
import { HapticPressable } from '../ui/HapticPressable';
import { ConversationBlur } from './ConversationBlur';

const DrawerPanContext = createContext<PanGesture | null>(null);

/** Editors and their controls keep their native touch behavior instead of dragging the page. */
export function DrawerPanBoundary({
  children,
}: {
  children: React.ReactElement;
}) {
  const drawerPan = useContext(DrawerPanContext);
  const native = useMemo(() => {
    const gesture = Gesture.Native().enabled(drawerPan !== null);
    return drawerPan
      ? gesture.blocksExternalGesture(drawerPan).disallowInterruption(true)
      : gesture;
  }, [drawerPan]);
  return <GestureDetector gesture={native}>{children}</GestureDetector>;
}

export function drawerShouldOpen(
  progress: number,
  velocityX: number,
  width: number,
): boolean {
  'worklet';
  return progress + (velocityX * 0.18) / Math.max(1, width) > 0.5;
}

interface DrawerContent {
  active: boolean;
  close(action?: () => void): void;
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
  const blurSourceID = useId();
  const motionReduced = useMotionReduced();
  const [width, setWidth] = useState(0);
  const panelWidth = Math.min(380, Math.max(0, width - 64));
  const [active, setActive] = useState(open && enabled);
  const progress = useSharedValue(open && enabled ? 1 : 0);
  const startProgress = useSharedValue(0);
  const sidebarDrag = useSharedValue(false);
  const started = useSharedValue(false);
  const ended = useSharedValue(false);
  const target = useRef(open && enabled);
  const closing = useRef(false);
  const pendingAction = useRef<(() => void) | undefined>(undefined);
  const mounted = useRef(true);
  const options = useRef({ enabled, busy, onOpenChange });
  options.current = { enabled, busy, onOpenChange };

  const finish = useCallback((nextOpen: boolean) => {
    if (!mounted.current) return;
    closing.current = false;
    setActive(nextOpen);
    options.current.onOpenChange(nextOpen);
    if (!nextOpen) {
      exitSelection();
      const action = pendingAction.current;
      pendingAction.current = undefined;
      action?.();
    }
  }, []);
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
      if (motionReduced) {
        progress.value = nextOpen ? 1 : 0;
        finish(nextOpen);
      } else {
        progress.value = withSpring(
          nextOpen ? 1 : 0,
          {
            damping: 30,
            stiffness: 280,
            mass: 1,
            overshootClamping: true,
          },
          finished => {
            if (finished) runOnJS(finish)(nextOpen);
          },
        );
      }
    },
    [finish, motionReduced, progress],
  );
  const close = useCallback(
    (action?: () => void) => {
      if (options.current.busy || closing.current) return;
      pendingAction.current = action;
      animate(false);
    },
    [animate],
  );
  const beginDrag = useCallback(() => {
    closing.current = false;
    pendingAction.current = undefined;
    setActive(true);
    Keyboard.dismiss();
  }, []);

  useEffect(() => {
    if (!enabled) {
      pendingAction.current = undefined;
      target.current = false;
      closing.current = false;
      cancelAnimation(progress);
      progress.value = 0;
      setActive(false);
      if (open) options.current.onOpenChange(false);
    } else if (target.current !== open) animate(open);
  }, [animate, enabled, open, progress]);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      pendingAction.current = undefined;
      cancelAnimation(progress);
    };
  }, [progress]);

  const pan = useMemo(() => {
    const gesture = Gesture.Pan()
      .withTestId('conversation-drawer-pan')
      .enabled(enabled && swipeEnabled && !busy && panelWidth > 0)
      .maxPointers(1)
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
    startProgress,
    sidebarDrag,
    started,
    swipeEnabled,
  ]);
  const surfaceStyle = useAnimatedStyle(() => ({
    transform: [
      { translateX: progress.value * panelWidth },
      { scale: 1 - Math.max(0, Math.min(1, progress.value)) * 0.1 },
    ],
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
      <DrawerPanContext.Provider value={pan}>
        <GestureDetector gesture={pan}>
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
              {renderSidebar({ active, close })}
            </View>
            <Animated.View
              testID="conversation-surface"
              collapsable={false}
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
                  nativeID={blurSourceID}
                  collapsable={false}
                  style={styles.root}
                  pointerEvents={active ? 'none' : 'auto'}
                  accessibilityElementsHidden={active}
                  importantForAccessibility={
                    active ? 'no-hide-descendants' : 'auto'
                  }
                >
                  {children}
                </View>
                {active ? (
                  <HapticPressable
                    testID="conversation-surface-close"
                    accessibilityRole="button"
                    accessibilityLabel="收起任务列表"
                    disabled={busy}
                    onPress={() => close()}
                    style={styles.scrimHit}
                  >
                    <ConversationBlur
                      progress={progress}
                      sourceNativeID={blurSourceID}
                    />
                  </HapticPressable>
                ) : null}
              </Animated.View>
            </Animated.View>
          </View>
        </GestureDetector>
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

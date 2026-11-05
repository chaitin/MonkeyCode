/**
 * [INPUT]: 任务列表、当前设备/账号、批量操作回调与主题。
 * [OUTPUT]: 独立原生 Surface 平台的 Modal 抽屉兜底，任务先切换，二级页导航在关闭后执行。
 * [POS]: App 的全局导航入口；不改变底层页面和新建任务草稿。
 * [PROTOCOL]: 复用 SessionsScreen 的缓存、分组、刷新和多选；侧滑只接管横向拖动。
 */
import React, { useCallback, useEffect, useRef } from 'react';
import {
  Animated,
  Easing,
  Keyboard,
  Modal,
  PanResponder,
  Platform,
  StyleSheet,
  useWindowDimensions,
  View,
} from 'react-native';
import { TaskSidebar } from './TaskSidebar';
import { useSessionSelection, exitSelection } from '../store/selection';
import { useMotionReduced } from '../ui/motion';
import type { AuthSession } from '../types';
import { HapticPressable } from '../ui/HapticPressable';
import { useStyles } from '../ui/ThemeProvider';
import type { Theme } from '../ui/theme';

export interface TaskDrawerProps {
  visible: boolean;
  session: AuthSession;
  machineId: string;
  deviceLabel: string;
  devicePlatform?: string;
  deviceOnline: boolean;
  deviceLoading?: boolean;
  remoteAccessDisabled?: boolean;
  activeSessionId?: string;
  creating?: boolean;
  createDisabled?: boolean;
  createDisabledHint?: string;
  busy?: boolean;
  onClose(): void;
  onProgressChange?(progress: number): void;
  onOpenSession(sessionId: string, cwd: string, title?: string): void;
  onCreate(): void;
  onSettings(): void;
  onProjects?: () => void;
  onDevice(): void;
  onManageAccounts?(): void;
  onAccountSwitched?(session: AuthSession): void;
  onArchive(): void;
  onDelete(): void;
}

export function TaskDrawer(props: TaskDrawerProps) {
  const { visible, busy = false, onClose, onProgressChange } = props;
  const styles = useStyles(makeStyles);
  const { width } = useWindowDimensions();
  const panelWidth = Math.min(380, width - 44);
  const motionReduced = useMotionReduced();
  const selection = useSessionSelection();
  const progress = useRef(new Animated.Value(0)).current;
  // Modal detaches Animated children when hidden; subscribe again on each opening.
  useEffect(() => {
    onProgressChange?.(0);
    if (!visible || !onProgressChange) return;
    const listener = progress.addListener(({ value }) =>
      onProgressChange(value),
    );
    return () => {
      progress.removeListener(listener);
      onProgressChange(0);
    };
  }, [onProgressChange, progress, visible]);
  const closing = useRef(false);
  const afterClose = useRef<(() => void) | undefined>(undefined);
  const runAfterClose = useCallback(() => {
    const action = afterClose.current;
    afterClose.current = undefined;
    action?.();
  }, []);
  const animate = useCallback(
    (toValue: number, done?: () => void) => {
      progress.stopAnimation();
      Animated.timing(progress, {
        toValue,
        duration: motionReduced ? 0 : toValue ? 260 : 210,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true,
      }).start(({ finished }) => {
        if (finished) done?.();
      });
    },
    [motionReduced, progress],
  );
  useEffect(() => {
    if (!visible) {
      progress.stopAnimation();
      progress.setValue(0);
      return;
    }
    closing.current = false;
    afterClose.current = undefined;
    progress.setValue(0);
    animate(1);
  }, [animate, progress, visible]);

  const close = useCallback(
    (action?: () => void) => {
      if (closing.current || busy) return;
      closing.current = true;
      Keyboard.dismiss();
      afterClose.current = action;
      animate(0, () => {
        exitSelection();
        onClose();
        // iOS 的原生 sheet 必须等 Modal 完成关闭后才能打开。
        if (Platform.OS !== 'ios') runAfterClose();
      });
    },
    [animate, busy, onClose, runAfterClose],
  );
  const selectTask = useCallback(
    (action: () => void) => {
      if (closing.current || busy) return;
      action();
      close();
    },
    [busy, close],
  );
  const closeRef = useRef(close);
  closeRef.current = close;
  const pan = PanResponder.create({
    onMoveShouldSetPanResponder: (_event, gesture) =>
      !busy &&
      Math.abs(gesture.dx) > 12 &&
      Math.abs(gesture.dx) > Math.abs(gesture.dy) * 1.5,
    onPanResponderMove: (_event, gesture) =>
      progress.setValue(
        Math.max(0, Math.min(1, 1 - Math.abs(gesture.dx) / panelWidth)),
      ),
    onPanResponderRelease: (_event, gesture) => {
      if (
        Math.abs(gesture.dx) > panelWidth * 0.22 ||
        Math.abs(gesture.vx) > 0.5
      )
        closeRef.current();
      else animate(1);
    },
    onPanResponderTerminate: () => animate(1),
  });
  const requestClose = () => {
    if (busy) return;
    if (selection.active) exitSelection();
    else close();
  };

  return (
    <Modal
      visible={visible}
      transparent
      animationType="none"
      statusBarTranslucent
      navigationBarTranslucent
      onRequestClose={requestClose}
      onDismiss={runAfterClose}
    >
      <View style={styles.root}>
        <Animated.View style={[styles.backdrop, { opacity: progress }]}>
          <HapticPressable
            accessibilityRole="button"
            accessibilityLabel="关闭任务列表"
            testID="tasks-drawer-backdrop"
            disabled={busy}
            onPress={() => close()}
            style={StyleSheet.absoluteFill}
          />
        </Animated.View>
        <Animated.View
          testID="tasks-drawer"
          accessibilityViewIsModal
          onAccessibilityEscape={requestClose}
          {...pan.panHandlers}
          style={[
            styles.panel,
            {
              width: panelWidth,
              transform: [
                {
                  translateX: progress.interpolate({
                    inputRange: [0, 1],
                    outputRange: [-panelWidth, 0],
                  }),
                },
              ],
            },
          ]}
        >
          <TaskSidebar
            {...props}
            onNavigate={close}
            onSelectTask={selectTask}
            onDevice={() => close(props.onDevice)}
          />
        </Animated.View>
      </View>
    </Modal>
  );
}
const makeStyles = (theme: Theme) =>
  StyleSheet.create({
    root: { flex: 1 },
    backdrop: {
      ...StyleSheet.absoluteFillObject,
      backgroundColor: 'rgba(0,0,0,0.34)',
    },
    panel: {
      flex: 1,
      backgroundColor: theme.color.sidebarBg,
      borderTopRightRadius: 24,
      borderBottomRightRadius: 24,
      overflow: 'hidden',
    },
  });

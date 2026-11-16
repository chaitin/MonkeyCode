/**
 * [INPUT]: 依赖 store/sessions 的会话列表、store/task-reads 的未读游标、
 *          store/reply-alerts 的共享集合与主题 token。
 * [OUTPUT]: 广播任务未读集合；顶部层叠「已完成 · 任务名」通知，支持点击进入与三向划出关闭。
 * [POS]: 新回复提示的唯一写方；页面侧只读 store/reply-alerts。
 * [PROTOCOL]:
 *   1. **为什么不用会话通知**：聊天页的订阅只绑定当前会话（store/chat 的 subscribe +
 *      bindingMatches），别的任务在跑时手机收不到任何事件。所以未读只能来自
 *      会话列表（每 15 秒静默刷新）+ 本地已读游标（T22）。
 *      口径本身还要求「至少一轮已经结束」——运行中的中间过程不弹，见 store/task-reads。
 *   2. **冷启动不补弹**：第一次拿到列表时的未读当基线，只对之后新增的弹；
 *      否则每次冷启动都会把历史上所有未读一股脑弹一遍。
 *   3. 正在看的那个会话不弹——用户就在里面，不需要「去看」。
 *   4. 同一条只弹一次：用户关掉或点进去之后，记进 dismissed，本次运行内不再弹。
 *   5. 多条通知独立计时，最新在前、最多露出三层，后续排队；仅前层接收触摸。
 *      点击主体进入会话，关闭或上／左／右划出仅忽略提示，不改变未读游标。
 *   6. **只在前台订阅会话列表**。这个组件挂在 App 根部，若一直带着 useSessions，
 *      那台设备的 ACP 连接会永久常驻（sessions 的引用计数归零才断开）。
 *      退到后台就卸载内层、放掉引用，回到前台再订阅——
 *      后台弹不出气泡，白白保持一条长连接没有意义。
 */
import React, {
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  Animated,
  AppState,
  Easing,
  PanResponder,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import { SafeAreaInsetsContext } from 'react-native-safe-area-context';

import { archiveScopeFor } from '../store/devices';
import { setTaskUnread } from '../store/reply-alerts';
import { useSessions } from '../store/sessions';
import { useUnreadTasks } from '../store/task-reads';
import type { SessionSummary } from '../types';
import { HapticPressable } from '../ui/HapticPressable';
import { Icon } from '../ui/Icon';
import { useMotionReduced } from '../ui/motion';
import { type Theme } from '../ui/theme';
import { useStyles, useTheme } from '../ui/ThemeProvider';
import { t } from '../i18n';

/** 每条通知独立停留六秒；手动拖动期间暂停计时。 */
export const REPLY_BANNER_MS = 6_000;
const ENTER_MS = 220;

export interface ReplyBannerProps {
  machineId: string;
  /** 当前正在看的会话；它的新回复不弹气泡（用户就在里面） */
  activeSessionId?: string;
  onOpen(sessionId: string, cwd: string, title?: string): void;
}

function titleOf(session: SessionSummary): string {
  const title = session.title?.trim();
  return title || t('c6.untitledTask');
}

/**
 * 是否在前台。
 *
 * 判「不在前台」而不是判「就是 active」：AppState.currentState 在冷启动瞬间
 * 可能还是 undefined（部分平台与测试环境都是），按 === 'active' 判会让
 * 提示在真正的前台状态里也不出现。
 */
function isForeground(state: string | null | undefined): boolean {
  return state !== 'background' && state !== 'inactive';
}

export function ReplyBanner(props: ReplyBannerProps): React.JSX.Element | null {
  const [active, setActive] = useState(() =>
    isForeground(AppState.currentState),
  );
  useEffect(() => {
    const subscription = AppState.addEventListener('change', state =>
      setActive(isForeground(state)),
    );
    return () => subscription.remove();
  }, []);
  if (!active) return null;
  return <ForegroundBanner key={props.machineId} {...props} />;
}

function ForegroundBanner({
  machineId,
  activeSessionId,
  onOpen,
}: ReplyBannerProps): React.JSX.Element | null {
  const theme = useTheme();
  const styles = useStyles(makeStyles);
  // Context 直读 + 缺省 0：没有 Provider 时不该让整棵树抛错（同 ScreenNav 的口径）
  const insets = useContext(SafeAreaInsetsContext) ?? {
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
  };
  const { sessions } = useSessions(machineId);
  const unread = useUnreadTasks(archiveScopeFor(machineId), sessions);

  /*
    把未读结论广播出去：侧栏条目高亮与标题左侧小红点都读这一份，
    不各自再算一遍（口径一旦分叉，红点和列表就会对不上）。
  */
  useEffect(() => {
    setTaskUnread(machineId, unread);
  }, [machineId, unread]);

  /** 基线：第一次拿到列表时就已经未读的那些，不算「新回复」。 */
  const baseline = useRef<ReadonlySet<string> | null>(null);
  /** 本次运行内已经提示过的会话：关掉或点进去后不再弹。 */
  const dismissed = useRef(new Set<string>());
  const [candidates, setCandidates] = useState<SessionSummary[]>([]);
  const [cardHeight, setCardHeight] = useState(44);

  useEffect(() => {
    if (baseline.current === null) {
      // 列表可能先是缓存 / 空；等到有内容再定基线
      if (sessions.length > 0) baseline.current = new Set(unread);
      return;
    }
    const fresh = sessions.filter(
      session =>
        unread.has(session.sessionId) &&
        !baseline.current?.has(session.sessionId) &&
        !dismissed.current.has(session.sessionId) &&
        session.sessionId !== activeSessionId,
    );
    if (fresh.length > 0) {
      fresh.forEach(session => dismissed.current.add(session.sessionId));
      setCandidates(current => [...fresh, ...current]);
    }
  }, [activeSessionId, sessions, unread]);

  const close = useCallback((sessionId: string) => {
    setCandidates(current =>
      current.filter(item => item.sessionId !== sessionId),
    );
  }, []);

  if (candidates.length === 0) return null;

  return (
    <View
      testID="reply-banner"
      pointerEvents="box-none"
      style={[
        styles.root,
        {
          top: insets.top + theme.space.xs,
          height: cardHeight + Math.min(candidates.length - 1, 2) * 8,
        },
      ]}
    >
      {candidates.slice(0, 3).map((target, depth) => (
        <CompletionCard
          key={target.sessionId}
          target={target}
          depth={depth}
          topInset={insets.top + theme.space.xs}
          onDismiss={close}
          onOpen={onOpen}
          onHeight={setCardHeight}
        />
      ))}
    </View>
  );
}

type DismissDirection = 'up' | 'left' | 'right';

/** Each mounted card owns its timer and exit; reordering the stack never resets them. */
function CompletionCard({
  target,
  depth,
  topInset,
  onDismiss,
  onOpen,
  onHeight,
}: {
  target: SessionSummary;
  depth: number;
  topInset: number;
  onDismiss(sessionId: string): void;
  onOpen: ReplyBannerProps['onOpen'];
  onHeight(height: number): void;
}): React.JSX.Element {
  const theme = useTheme();
  const styles = useStyles(makeStyles);
  const reduced = useMotionReduced();
  const { width } = useWindowDimensions();
  const opacity = useRef(new Animated.Value(0)).current;
  const x = useRef(new Animated.Value(0)).current;
  const y = useRef(new Animated.Value(0)).current;
  const layer = useRef(new Animated.Value(depth)).current;
  const cardHeight = useRef(44);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const exiting = useRef(false);
  const sessionId = target.sessionId;
  const title = titleOf(target);
  const clearTimer = useCallback(() => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
  }, []);
  const dismiss = useCallback(
    (direction: DismissDirection = 'up') => {
      if (exiting.current) return;
      exiting.current = true;
      clearTimer();
      if (reduced) {
        onDismiss(sessionId);
        return;
      }
      Animated.parallel([
        Animated.timing(x, {
          toValue:
            direction === 'up' ? 0 : direction === 'left' ? -width : width,
          duration: ENTER_MS,
          useNativeDriver: true,
        }),
        Animated.timing(y, {
          toValue:
            direction === 'up' ? -(topInset + cardHeight.current + 24) : 0,
          duration: ENTER_MS,
          useNativeDriver: true,
        }),
        Animated.timing(opacity, {
          toValue: 0,
          duration: ENTER_MS,
          useNativeDriver: true,
        }),
      ]).start(({ finished }) => {
        if (finished) onDismiss(sessionId);
      });
    },
    [clearTimer, onDismiss, opacity, reduced, sessionId, topInset, width, x, y],
  );
  const startTimer = useCallback(() => {
    clearTimer();
    timer.current = setTimeout(() => dismiss(), REPLY_BANNER_MS);
  }, [clearTimer, dismiss]);

  useEffect(() => {
    exiting.current = false;
    if (reduced) opacity.setValue(1);
    else
      Animated.timing(opacity, {
        toValue: 1,
        duration: ENTER_MS,
        easing: Easing.out(Easing.quad),
        useNativeDriver: true,
      }).start();
    startTimer();
    return () => {
      clearTimer();
      opacity.stopAnimation();
      x.stopAnimation();
      y.stopAnimation();
    };
  }, [clearTimer, opacity, reduced, startTimer, x, y]);

  useEffect(() => {
    if (reduced) layer.setValue(depth);
    else
      Animated.timing(layer, {
        toValue: depth,
        duration: ENTER_MS,
        useNativeDriver: true,
      }).start();
    return () => layer.stopAnimation();
  }, [depth, layer, reduced]);

  const restore = useCallback(() => {
    Animated.parallel([
      Animated.timing(x, {
        toValue: 0,
        duration: reduced ? 0 : ENTER_MS,
        useNativeDriver: true,
      }),
      Animated.timing(y, {
        toValue: 0,
        duration: reduced ? 0 : ENTER_MS,
        useNativeDriver: true,
      }),
    ]).start();
    startTimer();
  }, [reduced, startTimer, x, y]);
  const pan = useMemo(
    () =>
      PanResponder.create({
        onMoveShouldSetPanResponder: (_event, gesture) =>
          !exiting.current && (Math.abs(gesture.dx) > 8 || gesture.dy < -8),
        onPanResponderGrant: () => {
          clearTimer();
          x.stopAnimation();
          y.stopAnimation();
        },
        onPanResponderMove: (_event, gesture) => {
          x.setValue(gesture.dx);
          y.setValue(Math.min(0, gesture.dy));
        },
        onPanResponderRelease: (_event, gesture) => {
          const sideways =
            Math.abs(gesture.dx) >= 56 ||
            (Math.abs(gesture.dx) > 8 && Math.abs(gesture.vx) >= 0.6);
          const upward =
            gesture.dy <= -40 || (gesture.dy < -8 && gesture.vy <= -0.6);
          if (sideways && (!upward || Math.abs(gesture.dx) >= -gesture.dy)) {
            dismiss(gesture.dx < 0 ? 'left' : 'right');
          } else if (upward) dismiss('up');
          else restore();
        },
        onPanResponderTerminate: restore,
        onPanResponderTerminationRequest: () => false,
      }),
    [clearTimer, dismiss, restore, x, y],
  );

  return (
    <Animated.View
      {...pan.panHandlers}
      testID={`reply-banner-card-${sessionId}`}
      pointerEvents={depth === 0 ? 'auto' : 'none'}
      accessibilityElementsHidden={depth > 0}
      importantForAccessibility={depth > 0 ? 'no-hide-descendants' : 'auto'}
      style={[
        styles.layer,
        {
          zIndex: 3 - depth,
          opacity,
          transform: [
            { translateX: x },
            {
              translateY: Animated.add(
                y,
                layer.interpolate({ inputRange: [0, 2], outputRange: [0, 16] }),
              ),
            },
            {
              scale: layer.interpolate({
                inputRange: [0, 2],
                outputRange: [1, 0.92],
              }),
            },
          ],
        },
      ]}
    >
      <View
        style={styles.card}
        onLayout={event => {
          cardHeight.current = event.nativeEvent.layout.height;
          onHeight(cardHeight.current);
        }}
      >
        <HapticPressable
          testID="reply-banner-open"
          accessibilityRole="button"
          accessibilityLabel={t('c6.completedWithTitle', { title })}
          accessibilityHint={t('c7.bannerHint')}
          onPress={() => {
            if (exiting.current) return;
            clearTimer();
            onDismiss(sessionId);
            onOpen(sessionId, target.cwd, title);
          }}
          style={styles.copy}
        >
          <Text numberOfLines={1} style={styles.title}>
            {t('c6.completedWithTitle', { title })}
          </Text>
        </HapticPressable>
        <HapticPressable
          testID="reply-banner-close"
          accessibilityRole="button"
          accessibilityLabel={t('vx.dismissHint', { title })}
          onPress={() => dismiss()}
          hitSlop={6}
          style={styles.close}
        >
          <Icon name="close" size={16.5} color={theme.color.textFaint} />
        </HapticPressable>
      </View>
    </Animated.View>
  );
}

const makeStyles = (theme: Theme) =>
  StyleSheet.create({
    root: {
      position: 'absolute',
      left: 0,
      right: 0,
      alignItems: 'center',
      zIndex: 3,
    },
    layer: {
      position: 'absolute',
      top: 0,
      left: 0,
      right: 0,
      alignItems: 'center',
    },
    card: {
      width: '92%',
      maxWidth: 620,
      minHeight: 44,
      paddingRight: theme.space.xs,
      flexDirection: 'row',
      alignItems: 'center',
      borderRadius: theme.radius.pill,
      borderWidth: theme.hairline,
      borderColor: theme.color.border,
      backgroundColor: theme.color.card,
      ...theme.elevation.field,
    },
    copy: {
      flex: 1,
      minWidth: 0,
      minHeight: 44,
      paddingLeft: theme.space.gap,
      paddingRight: theme.space.sm,
      paddingVertical: theme.space.sm,
      justifyContent: 'center',
    },
    title: { ...theme.typography.description, color: theme.color.text },
    close: {
      width: 36,
      height: 44,
      alignItems: 'center',
      justifyContent: 'center',
    },
  });

export default ReplyBanner;

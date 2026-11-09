/**
 * [INPUT]: 依赖 store/sessions 的会话列表、store/task-reads 的未读游标、
 *          store/reply-alerts 的共享集合与主题 token。
 * [OUTPUT]: ① 把「哪几个任务有新回复」广播给侧栏与标题红点；② 在顶部弹一条
 *           带「查看」按钮的气泡，点它直接进那个会话。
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
 *   5. 这条气泡有按钮，不能复用 InAppToast（它的 PROTOCOL 明确「无交互、自动消失」，
 *      而且是 pointerEvents="none"）。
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
import { Animated, AppState, Easing, StyleSheet, Text, View } from 'react-native';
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

/** 气泡停留时长。比 toast 长：它带一个按钮，用户要有时阅读并决定点不点。 */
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
  return title || '未命名任务';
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
  return <ForegroundBanner {...props} />;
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
  const motionReduced = useMotionReduced();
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
  const [candidate, setCandidate] = useState<string | null>(null);
  const anim = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    if (baseline.current === null) {
      // 列表可能先是缓存 / 空；等到有内容再定基线
      if (sessions.length > 0) baseline.current = new Set(unread);
      return;
    }
    const fresh = sessions.find(
      session =>
        unread.has(session.sessionId) &&
        !baseline.current?.has(session.sessionId) &&
        !dismissed.current.has(session.sessionId) &&
        session.sessionId !== activeSessionId,
    );
    if (fresh) {
      dismissed.current.add(fresh.sessionId);
      setCandidate(fresh.sessionId);
    }
  }, [activeSessionId, sessions, unread]);

  const target = useMemo(
    () => sessions.find(session => session.sessionId === candidate) ?? null,
    [candidate, sessions],
  );

  const close = useCallback(() => setCandidate(null), []);

  // 出现 / 消失的动画；气泡本身是浮层，只有透明度与位移，不改布局
  useEffect(() => {
    if (!target) return;
    if (motionReduced) {
      anim.setValue(1);
    } else {
      anim.setValue(0);
      Animated.timing(anim, {
        toValue: 1,
        duration: ENTER_MS,
        easing: Easing.out(Easing.quad),
        useNativeDriver: true,
      }).start();
    }
    const timer = setTimeout(() => {
      if (motionReduced) {
        setCandidate(null);
        return;
      }
      Animated.timing(anim, {
        toValue: 0,
        duration: ENTER_MS,
        easing: Easing.in(Easing.quad),
        useNativeDriver: true,
      }).start(({ finished }) => {
        if (finished) setCandidate(null);
      });
    }, REPLY_BANNER_MS);
    return () => clearTimeout(timer);
  }, [anim, motionReduced, target]);

  if (!target) return null;

  const title = titleOf(target);
  return (
    <Animated.View
      testID="reply-banner"
      pointerEvents="box-none"
      style={[
        styles.root,
        { top: insets.top + theme.space.xs },
        {
          opacity: anim,
          transform: [
            {
              translateY: anim.interpolate({
                inputRange: [0, 1],
                outputRange: [-8, 0],
              }),
            },
          ],
        },
      ]}
    >
      <View style={styles.card}>
        <View style={styles.copy}>
          <Text numberOfLines={1} style={styles.title}>
            「{title}」有新回复
          </Text>
        </View>
        <HapticPressable
          testID="reply-banner-open"
          accessibilityRole="button"
          accessibilityLabel={`查看任务 ${title}`}
          onPress={() => {
            setCandidate(null);
            onOpen(target.sessionId, target.cwd, titleOf(target));
          }}
          hitSlop={6}
          style={styles.action}
        >
          <Text style={styles.actionText}>查看</Text>
        </HapticPressable>
        <HapticPressable
          testID="reply-banner-close"
          accessibilityRole="button"
          accessibilityLabel="忽略这条提示"
          onPress={close}
          hitSlop={6}
          style={styles.close}
        >
          <Icon name="close" size={11} color={theme.color.textFaint} />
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
    card: {
      maxWidth: '92%',
      minHeight: 44,
      paddingLeft: theme.space.gap,
      paddingRight: theme.space.xs,
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.space.sm,
      borderRadius: theme.radius.pill,
      borderWidth: theme.hairline,
      borderColor: theme.color.border,
      backgroundColor: theme.color.card,
      ...theme.elevation.field,
    },
    copy: { flexShrink: 1, minWidth: 0 },
    title: { ...theme.typography.description, color: theme.color.text },
    action: {
      minHeight: 32,
      paddingHorizontal: theme.space.sm,
      alignItems: 'center',
      justifyContent: 'center',
      borderRadius: theme.radius.pill,
      backgroundColor: theme.color.bgPressed,
    },
    actionText: { ...theme.typography.label, color: theme.color.primary },
    close: {
      width: 28,
      height: 28,
      alignItems: 'center',
      justifyContent: 'center',
    },
  });

export default ReplyBanner;

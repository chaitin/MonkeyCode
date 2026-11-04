/**
 * [INPUT]: 依赖 store/sessions 的列表状态、lib/session-groups 的按时间分组、主题 token。
 * [OUTPUT]: 任务列表页内容区：今天 / 昨天 / 本周 / 本月 / 更早 五组可折叠圆角卡片，
 *           行内是状态方块 + 标题 + 元信息。
 * [POS]: 任务抽屉内的列表；embedded 模式由 TaskDrawer 提供头部和操作区，复用缓存、分组与多选。
 * [PROTOCOL]: 行结构与尺寸对照 .monkeyai 原型 05；分组规则见 src/lib/session-groups.ts。
 */

import React, { useCallback, useEffect, useMemo, useRef } from 'react';
import {
  ActivityIndicator,
  Animated,
  type FlatList,
  RefreshControl,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { HapticPressable } from '../ui/HapticPressable';

import {
  groupSessionsByDay,
  projectName,
  type SessionDayGroup,
} from '../lib/session-groups';
import {
  OFFLINE_READ_ONLY_TEXT,
  UNKNOWN_READ_ONLY_TEXT,
  classifyLinkFailure,
} from '../lib/link-failure';
import { relativeTime } from '../lib/time';
import {
  deviceOnlineState,
  deviceRemoteDisabled,
  useDevices,
} from '../store/devices';
import { useSessions } from '../store/sessions';
import {
  enterSelection,
  exitSelection,
  syncSelectionTargets,
  toggleSelection,
  useSessionSelection,
} from '../store/selection';
import { useUI } from '../store/ui';
import {
  homeScrollY,
  registerTabScrollToTop,
  resetHomeScrollY,
} from '../ui/home-scroll';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Icon } from '../ui/Icon';
import { IconGlyph, type GlyphName } from '../ui/IconGlyph';
import { dockInset, type Theme } from '../ui/theme';
import { useStyles, useTheme } from '../ui/ThemeProvider';
import type { SessionStatus, SessionSummary } from '../types';

export interface SessionsScreenProps {
  machineId: string;
  /** 抽屉已有独立页头与底部操作区，不再为旧 dock 留白。 */
  embedded?: boolean;
  activeSessionId?: string;
  /**
   * 当前设备关闭了远程访问。
   *
   * 与「离线」分开成一档：离线的电脑只是没开机，关掉远程访问的电脑需要用户
   * 回去把开关打开（或换一台）。任务列表此时仍读本机缓存，但新建与发送都不可用。
   */
  remoteAccessDisabled?: boolean;
  /**
   * 设备目录还在加载。
   *
   * 换账号后 activeMachineId 会被清空、目录需要重拉，这期间 machineId 是空串；
   * 不区分的话页面会先闪一下「没有可用的设备」，再跳成加载态。
   */
  deviceLoading?: boolean;
  onOpenSession(sessionId: string, cwd: string, title?: string): void;
}

export { relativeTime };

/**
 * 状态 → 文案。
 *
 * 服务端有五个状态，界面按原型归成四种语气：
 * - running 运行中
 * - idle 已完成（一轮对话结束了，但存档还在，可以接着问）
 * - interrupted / error 已中断 / 出错
 * - created 空闲（刚建出来还没跑过）
 *
 * 把 idle 读成「空闲」会和 created 撞成同一行文案，原型里「已完成」
 * 才是用户对「没在跑的老任务」的实际理解。
 */
export const STATUS_TEXT: Record<SessionStatus, string> = {
  created: '空闲',
  running: '运行中',
  idle: '已完成',
  interrupted: '已中断',
  error: '出错',
};

/** 行元信息的三段内容；缺哪段由调用方决定是否渲染分隔点。 */
export interface SessionMetaParts {
  /** 项目名；cwd 为空时为 null，元信息不要以 `·` 开头 */
  project: string | null;
  /** 相对时间；解析失败是空串 */
  time: string;
  /** 状态文案 */
  status: string;
}

/**
 * 拆出行的元信息：`项目名 · 状态 · 时间`。
 *
 * 拆成结构而不是拼好的字符串，是因为项目名要用等宽字体、时间与状态用常规字体，
 * 页面需要分别渲染；同时空 cwd 时项目段整体消失，不会留下孤零零的分隔点。
 *
 * 顺序是「项目 · 状态 · 时间」：扫视时先看到这条任务在什么状态，
 * 再看它是多久之前动的；时间放最后，因为它是变化最快、也最不重要的信息。
 */
export function sessionMetaParts(
  session: SessionSummary,
  now: number = Date.now(),
): SessionMetaParts {
  const name = projectName(session.cwd.trim());
  return {
    project: name || null,
    time: relativeTime(session.updatedAt, now),
    status: STATUS_TEXT[session.status],
  };
}

/**
 * 拼成一行，方便无障碍标签与测试断言。
 *
 * 项目与状态之间用空格而不是分隔点，与行内渲染一致：
 * 状态前面已经有一颗彩色圆点，再画一个灰点会读成三段并列。
 */
export function sessionMeta(
  session: SessionSummary,
  now: number = Date.now(),
): string {
  const parts = sessionMetaParts(session, now);
  const head = [parts.project, parts.status].filter(Boolean).join(' ');
  return [head, parts.time].filter(Boolean).join(' · ');
}

/** 旧副标题（`状态 · 时间`），保留导出给尚未迁移的调用点。 */
export function sessionSubtitle(session: SessionSummary, now?: number): string {
  const parts = sessionMetaParts(session, now);
  return [parts.status, parts.time].filter(Boolean).join(' · ');
}

/** 标题为空时用占位，避免出现一行空白。 */
export function sessionTitle(session: SessionSummary): string {
  return session.title?.trim() || '未命名会话';
}

/** 状态方块的配色与图标。 */
interface StatusTone {
  /** 26×26 方块的底色 */
  background: string;
  /** 图标与状态点的颜色 */
  color: string;
  /**
   * 字形图标，来自 IconGlyph（字体），不是 Icon（View 几何）。
   *
   * 对勾与叉以前是手画的 View 拼线：两者宽度不一致（勾宽 0.72·size、
   * 叉宽 0.62·size），并排时一个偏大一个偏小；换成同一套字体后
   * 所有字形都画在同一个 24×24 网格里，视觉重量天然一致。
   */
  icon: GlyphName;
}

/**
 * 空闲方块的底色。
 *
 * 以前按 mode 手写两套 alpha（深色白 5.5% / 浅色黑 6%），
 * 现在由色板的 chipBg 统一算：卡片 + 主文字色 6%，
 * 深色主题里变亮、浅色主题里变暗，换主题色也跟着变。
 */
function idleMarkBackground(theme: Theme): string {
  return theme.color.chipBg;
}

/**
 * 状态 → 方块样式。
 *
 * 对勾＝完成，叉＝中断/出错，实心圆＝还在跑，空心圆＝刚建出来还没跑过。
 * 四个字形都取自 Feather 子集（scripts/generate-icon-font.py），
 * 同一套 24×24 网格，粗细与视觉大小一致。
 */
export function statusTone(status: SessionStatus, theme: Theme): StatusTone {
  switch (status) {
    case 'running':
      return {
        background: theme.color.warningBg,
        color: theme.color.warning,
        icon: 'disc',
      };
    case 'idle':
      return {
        background: theme.color.successBg,
        color: theme.color.success,
        icon: 'check',
      };
    case 'interrupted':
    case 'error':
      return {
        background: theme.color.dangerBg,
        color: theme.color.danger,
        icon: 'close',
      };
    default:
      return {
        background: idleMarkBackground(theme),
        color: theme.color.textMuted,
        icon: 'circle',
      };
  }
}

/**
 * 一行任务。
 *
 * 抽出来而不是内联在 renderItem 里：卡片内要按 index 决定有没有上分隔线，
 * 行本身不该知道这件事。
 *
 * 多选态下行内左侧换成选择圈，**状态图标整个让位**：两个勾同时出现时
 * 分不清哪个是「已完成」、哪个是「已选中」（原型 05L 的处理）。
 */
export function SessionRow({
  item,
  divider,
  selecting,
  selected,
  showProject = true,
  compact = false,
  active = false,
  onPress,
  onLongPress,
}: {
  item: SessionSummary;
  /** 是否画上方的分隔线；每组第一行不画 */
  divider: boolean;
  /** 多选态：左侧显示选择圈 */
  selecting: boolean;
  /** 这一行是否被选中 */
  selected: boolean;
  /**
   * 是否在元信息里显示项目名。
   *
   * 任务页要显示（一个列表里有多个项目）；项目页里每行都属于当前项目，
   * 再显示一遍是噪音，传 false。
   */
  showProject?: boolean;
  compact?: boolean;
  active?: boolean;
  onPress(): void;
  /** 长按进入多选；不传表示这一页不支持长按（如项目页的任务列表） */
  onLongPress?(): void;
}): React.JSX.Element {
  const theme = useTheme();
  const styles = useStyles(makeStyles);
  const tone = statusTone(item.status, theme);
  const title = sessionTitle(item);
  const meta = sessionMetaParts(item);
  const label = [title, meta.project, meta.time, meta.status]
    .filter(Boolean)
    .join('，');

  return (
    <HapticPressable
      testID={`session-row-${item.sessionId}`}
      accessibilityRole={selecting ? 'checkbox' : 'button'}
      accessibilityState={
        selecting
          ? { checked: selected }
          : active
          ? { selected: true }
          : undefined
      }
      accessibilityLabel={
        selecting ? `${label}，${selected ? '已选中' : '未选中'}` : label
      }
      onPress={onPress}
      onLongPress={onLongPress}
      // 原型 05L 的 480ms：比系统默认的 500 略短，长按反馈不用等太久
      delayLongPress={480}
      style={({ pressed }) => [
        styles.row,
        compact && styles.drawerRow,
        divider && !compact && styles.rowDivider,
        active && styles.rowSelected,
        selected && styles.rowSelected,
        pressed && (selecting ? styles.rowSelectedPressed : styles.rowPressed),
      ]}
    >
      {selecting ? (
        /*
          选择圈必须占和状态方块一样的 26×26：
          少 4dp 的话整行正文会往左挪一点，长按前后标题跳一下（真机可见）。
          圈本身仍是 22 的圆，居中放进这个 26 的槽里。
        */
        <View
          testID={`session-pick-${item.sessionId}`}
          pointerEvents="none"
          style={styles.pickSlot}
        >
          <View style={[styles.pick, selected && styles.pickSelected]}>
            {selected ? (
              <IconGlyph
                name="check"
                size={11}
                color={theme.color.primaryForeground}
              />
            ) : null}
          </View>
        </View>
      ) : compact ? null : (
        /* 26×26 的状态方块：颜色区分优先级，图标只做形状补充 */
        <View style={[styles.mark, { backgroundColor: tone.background }]}>
          <IconGlyph name={tone.icon} size={14} color={tone.color} />
        </View>
      )}

      <View style={styles.rowBody}>
        {/* 原型允许两行：任务标题经常是整句需求，截成一行会丢掉关键词 */}
        <Text
          numberOfLines={2}
          style={[styles.rowTitle, compact && styles.drawerTitle]}
        >
          {title}
        </Text>

        <View style={styles.meta}>
          {/*
            项目名与状态之间不画分隔点：状态本身带一颗彩色圆点，
            再加一个灰点就是两个点挤在一起，读起来像三个并列标签。
            圆点已经足够分界，项目名靠等宽字体与间距区分。
          */}
          {showProject && meta.project ? (
            <Text numberOfLines={1} style={styles.project}>
              {meta.project}
            </Text>
          ) : null}
          {/*
            状态与时间贴到行尾：每行都在同一列上，纵向扫一眼就能比时间；
            项目名长度不一，以前把状态推着来回跑，看着像没对齐。
          */}
          <View style={styles.metaTail}>
            <View style={styles.statusRow}>
              <View
                style={[styles.statusDot, { backgroundColor: tone.color }]}
              />
              <Text style={[styles.statusText, { color: tone.color }]}>
                {meta.status}
              </Text>
            </View>
            {meta.time ? (
              <>
                <Text style={styles.metaSep}>·</Text>
                <Text style={styles.metaTime}>{meta.time}</Text>
              </>
            ) : null}
          </View>
        </View>
      </View>
    </HapticPressable>
  );
}

/**
 * 一个按时间的分组。
 *
 * 分组名放在卡片**外面**：卡片本身只装任务行。放进去时组名和任务
 * 挤在同一个容器里，视觉上分不清「这是标题」还是「第一条任务」。
 *
 * 组头整行可点，用来展开/收起：右侧是「N 个任务」加一枚箭头，
 * 箭头朝下表示收起、朝上表示展开，与系统列表的折叠区一致。
 */
function DayGroup({
  group,
  collapsed,
  onToggle,
  onOpenSession,
  selecting,
  selectedIds,
  onLongPressSession,
  compact,
  activeSessionId,
}: {
  group: SessionDayGroup;
  compact?: boolean;
  activeSessionId?: string;
  collapsed: boolean;
  onToggle(): void;
  onOpenSession(sessionId: string, cwd: string, title?: string): void;
  /** 多选态：行内换选择圈，点击变成切换选中 */
  selecting: boolean;
  selectedIds: ReadonlySet<string>;
  /** 长按进入多选 */
  onLongPressSession(session: SessionSummary): void;
}): React.JSX.Element {
  const styles = useStyles(makeStyles);
  const theme = useTheme();

  return (
    <View testID={`session-group-${group.kind}`} style={styles.dayGroup}>
      <HapticPressable
        accessibilityRole="button"
        accessibilityState={{ expanded: !collapsed }}
        accessibilityLabel={`${group.title}，${group.caption}`}
        accessibilityHint={collapsed ? '展开这一组' : '收起这一组'}
        testID={`session-group-toggle-${group.kind}`}
        onPress={() => onToggle()}
        style={({ pressed }) => [
          styles.dayHead,
          pressed && styles.dayHeadPressed,
        ]}
      >
        <Text style={styles.dayTitle}>{group.title}</Text>
        <View style={styles.dayMeta}>
          <Text style={styles.dayCount}>{group.caption}</Text>
          <Icon
            name={collapsed ? 'chevron-down' : 'chevron-up'}
            size={12}
            color={theme.color.textFaint}
          />
        </View>
      </HapticPressable>

      {collapsed ? null : (
        <View style={[styles.card, compact && styles.drawerCard]}>
          {group.sessions.map((item, index) => {
            const selected = selectedIds.has(item.sessionId);
            return (
              <SessionRow
                key={item.sessionId}
                item={item}
                compact={compact}
                active={activeSessionId === item.sessionId}
                divider={index > 0}
                selecting={selecting}
                selected={selected}
                // 标题一起带出去：对话页拿它做首屏标题，不必等 session/load 回包
                // 震感由 SessionRow 的 HapticPressable 统一给：点击 light、长按 medium
                onPress={() => {
                  if (selecting) {
                    toggleSelection(item.sessionId);
                    return;
                  }
                  onOpenSession(item.sessionId, item.cwd, sessionTitle(item));
                }}
                // 长按要「有反应」：进入多选这一步本身就是一档中等力度
                onLongPress={() => {
                  onLongPressSession(item);
                }}
              />
            );
          })}
        </View>
      )}
    </View>
  );
}

export function SessionsScreen({
  machineId,
  embedded = false,
  activeSessionId,
  remoteAccessDisabled = false,
  deviceLoading = false,
  onOpenSession,
}: SessionsScreenProps): React.JSX.Element {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const styles = useStyles(makeStyles);
  // machineId 为空表示账号下还没有可选设备
  // 目录还在拉的时候不算「没有设备」，否则换账号会先闪一次空态
  const noDevice = machineId === '' && !deviceLoading;
  const {
    sessions,
    loading,
    error,
    offline,
    phase,
    refresh,
    fromCache,
    linkReason,
  } = useSessions(machineId);

  /*
    订阅设备目录。

    断线时只看 socket 的关闭原因永远是 unknown（设备掉线时服务端就是那样关连接的），
    而目录其实知道这台机器早就不在线了。订阅后目录每 30 秒刷新一次，
    文案会随之纠正——这也正是 T22 里「黄条一直说『连接已断开』」的修法。
  */
  // 订阅设备目录：chip 的灰点与这里的判定用同一份数据，目录刷新就跟着纠正
  useDevices();
  const knownOnline = machineId ? deviceOnlineState(machineId) : undefined;
  const knownRemoteDisabled = machineId
    ? deviceRemoteDisabled(machineId)
    : undefined;

  /*
    故障归属：连不上服务器，还是设备不在线。

    与对话页共用同一套判定（src/lib/link-failure.ts），
    否则同一场故障在两个页面会有两种说法。
    不缓存：纯判断，且缓存会让目录更新后文案停在旧结论上。
  */
  const failure = classifyLinkFailure({
    phase,
    errorCode: error?.code ?? null,
    reason: linkReason ?? null,
    deviceOnline: knownOnline,
    deviceRemoteDisabled: knownRemoteDisabled,
  });

  const showLoading =
    (loading && sessions.length === 0) || (deviceLoading && machineId === '');
  const showEmpty = !showLoading && !offline && sessions.length === 0 && !error;
  /**
   * 真正「设备不在线」：连不上，而且手上是缓存。
   *
   * 与 `offline` 的区别：offline 也包含正在重连的那种短暂断流，
   * 那时条上写「正在重连」是对的；只有拿到缓存、且确实连不上，
   * 才该告诉用户「这就是离线可看的最后一份」。
   */
  const readOnlyOffline = fromCache && sessions.length > 0;

  /*
    按分组而不是按行喂给 FlatList。

    卡片要求「一天一个圆角容器」，按行渲染就没法给每组加外框；
    分组数量是个位数（今天/昨天/更早），按组虚拟化已经足够。
  */
  const groups = useMemo(() => groupSessionsByDay(sessions), [sessions]);

  /*
    折叠状态存在本机偏好里。

    不放在组件 state：用户把「更早」展开之后，切走再回来、
    甚至重启应用，都应该还是展开的样子；只在内存里记，
    每次冷启动都会回到默认收起，等于没记住。
  */
  const { sessionGroupsCollapsed, setSessionGroupCollapsed } = useUI();

  /*
    多选状态放在 store/selection：标题与底栏在 App 层，和这一页不是同一棵子树，
    本地 state 传不出去。这一页只负责「登记可选范围」和「把点击翻译成选中/打开」。
  */
  const selection = useSessionSelection();
  const selectedIds = useMemo(() => new Set(selection.ids), [selection.ids]);

  /*
    登记当前列表与「全选」范围。

    全选只作用于「今天」这一组（原型 05L 的行为）：一天的任务是用户
    真正会一起处理的批量；把「更早」里十几条也选上，一次误删就找不回来。

    必须在列表变化时重跑：被删掉或归档的行要从选中集合里剔除，
    否则编辑条还写着「3 项已选」，批量操作会带上已经不存在的会话。
  */
  useEffect(() => {
    syncSelectionTargets(
      sessions.map(session => session.sessionId),
      groups
        .find(group => group.kind === 'today')
        ?.sessions.map(item => item.sessionId) ?? [],
    );
  }, [sessions, groups]);

  // 换设备等于换一份列表：选择属于上一台设备，不能带过去
  useEffect(() => {
    exitSelection();
  }, [machineId]);

  // 离开这一页（进对话、切设置）时退出多选，否则回来还挂着一排选择圈
  useEffect(() => () => exitSelection(), []);

  /*
    挂载时归零共享的滚动量。
    它是模块级单例，上一屏滚到哪、值就停在哪；不重置的话新页面一进来
    标题就是折叠态，看起来像「标题丢了」。
  */
  useEffect(() => {
    resetHomeScrollY();
  }, []);

  /**
   * 列表实例：点当前 tab 时要真正滚回顶部。
   *
   * 只把共享滚动量置 0 是不够的——列表还停在中间，标题却按 0 回到展开位，
   * 于是标题浮在列表中间、导航底色也消失了。滚动必须由列表自己完成，
   * onScroll 再把共享滚动量推回 0。
   */
  const listRef = useRef<FlatList<SessionDayGroup>>(null);
  useEffect(
    () =>
      registerTabScrollToTop('tasks', () => {
        listRef.current?.scrollToOffset({ offset: 0, animated: true });
      }),
    [],
  );

  /*
    顶部提示的三个开关。

    remoteAccessDisabled 优先：它比「正在重连」「显示缓存」更具体，
    揭示的是根因，而不是断线这件事本身。
  */
  const showReconnecting = !remoteAccessDisabled && offline && !fromCache;
  const showCache = !remoteAccessDisabled && readOnlyOffline;
  const showNotices = remoteAccessDisabled || showReconnecting || showCache;

  /*
    一组都看不见时，自动展开第一组。

    折叠状态是记在本机的：用户上次把「今天」收起来，下次进来整页就是五条组名，
    底下空白一大片，看起来像没加载出来。这里在**本次加载完成后**判一次：
    所有有内容的分组都收着，就把第一组打开。

    只判一次（autoExpandedOnce）：用户自己再折起来是明确的动作，
    不该被这条规则反复掰开。
  */
  const autoExpandedOnce = useRef(false);
  useEffect(() => {
    if (autoExpandedOnce.current) return;
    // 还没加载完就不算数：那一刻的分组可能只是「暂时没有」
    if (loading || deviceLoading) return;
    if (groups.length === 0) return;
    autoExpandedOnce.current = true;
    const allCollapsed = groups.every(
      group => sessionGroupsCollapsed[group.kind] ?? group.defaultCollapsed,
    );
    if (allCollapsed) setSessionGroupCollapsed(groups[0].kind, false);
  }, [
    groups,
    loading,
    deviceLoading,
    sessionGroupsCollapsed,
    setSessionGroupCollapsed,
  ]);

  const renderGroup = useCallback(
    ({ item }: { item: SessionDayGroup }) => {
      // 没被手动改过的组按数据给的默认值（只有「更早」默认收起）
      const collapsed =
        sessionGroupsCollapsed[item.kind] ?? item.defaultCollapsed;
      return (
        <DayGroup
          group={item}
          compact={embedded}
          activeSessionId={activeSessionId}
          collapsed={collapsed}
          onToggle={() => setSessionGroupCollapsed(item.kind, !collapsed)}
          onOpenSession={onOpenSession}
          selecting={selection.active}
          selectedIds={selectedIds}
          onLongPressSession={session => enterSelection(session.sessionId)}
        />
      );
    },
    [
      sessionGroupsCollapsed,
      setSessionGroupCollapsed,
      onOpenSession,
      embedded,
      activeSessionId,
      selection.active,
      selectedIds,
    ],
  );

  /*
    顶部提示分两块：故障横幅（说「为什么连不上」）与错误框（说「服务端报了什么」）。

    分开是为了空态：没有列表时横幅与空态说的是同一件事（T22 的截图里
    黄条写「连接已断开」，空态又写一遍），此时只留空态，横幅不再重复。
  */
  const banners = showNotices ? (
    <View style={styles.notices} testID="sessions-notices">
      {/*
        关了远程访问：设备还在，只是不允许这台手机连。
        文案要说清「为什么连不上」和「怎么办」——用户很容易把它当成网络问题。
        不用「离线」那套词：电脑可能就在旁边开着。
      */}
      {remoteAccessDisabled ? (
        <View style={styles.notice} testID="sessions-remote-disabled-banner">
          <Text style={styles.noticeText}>
            本设备已关闭远程访问，请重新开启或切换其他设备
          </Text>
        </View>
      ) : null}

      {showReconnecting ? (
        <View style={styles.notice} testID="sessions-offline-banner">
          <Text style={styles.noticeText}>
            {failure === 'device'
              ? '设备已离线，正在等待它重新上线…'
              : failure === 'server'
              ? '连不上服务器，正在重试…'
              : '连接已断开，正在重连…'}
          </Text>
        </View>
      ) : null}

      {/*
        离线可读态：列表来自本机缓存。
        文案要说清两件事——为什么能看（是缓存）、怎么恢复（下拉刷新）。
        只说「连接已断开」会让人以为这些任务也点不开。
      */}
      {showCache ? (
        <View
          testID={
            failure === 'server'
              ? 'sessions-server-banner'
              : failure === 'device'
              ? 'sessions-device-banner'
              : 'sessions-cache-banner'
          }
          style={styles.notice}
        >
          <Text style={styles.noticeText}>
            {failure === 'server'
              ? '连不上服务器，显示上次同步的任务 · 恢复后下拉刷新即可查看最新列表'
              : failure === 'device'
              ? OFFLINE_READ_ONLY_TEXT
              : UNKNOWN_READ_ONLY_TEXT}
          </Text>
        </View>
      ) : null}
    </View>
  ) : null;

  const errorBox =
    error && !offline ? (
      <View style={styles.errorBox}>
        <Text style={styles.errorText}>{error.message}</Text>
        <HapticPressable
          accessibilityRole="button"
          testID="sessions-retry"
          onPress={refresh}
          style={styles.retry}
        >
          <Text style={styles.retryText}>重试</Text>
        </HapticPressable>
      </View>
    ) : null;

  /*
    列表有内容时，横幅挂在列表头里跟着滚。

    没有列表时要分两种情况：如果紧接着要显示「离线空态」，横幅与空态说的是
    同一件事（T22 的截图里黄条写「连接已断开」，空态又写一遍），此时只留空态；
    其余情况（加载中、没有设备）横幅仍要能看见。
  */
  const showsOfflineEmpty =
    !showLoading &&
    sessions.length === 0 &&
    (fromCache || offline || failure !== null);
  const notices = (
    <>
      {banners}
      {errorBox}
    </>
  );
  /** 没有列表时固定在页头下方的那一块：空态已经说明故障，横幅就不重复了 */
  const standaloneNotice = (
    <>
      {showsOfflineEmpty ? null : banners}
      {errorBox}
    </>
  );
  const hasList = !noDevice && !showLoading && groups.length > 0;
  const hasStandaloneNotice =
    !hasList && (errorBox !== null || (!showsOfflineEmpty && banners !== null));
  const headerInset = embedded
    ? 0
    : insets.top + theme.navHeight + theme.titleBlock;
  const emptyTop = hasStandaloneNotice ? 0 : headerInset;

  return (
    <View style={styles.screen}>
      <View style={styles.body}>
        {hasStandaloneNotice ? (
          <View style={{ paddingTop: headerInset }}>{standaloneNotice}</View>
        ) : null}
        {!noDevice && showLoading ? (
          <View
            style={[styles.loading, { marginTop: emptyTop }]}
            testID="sessions-loading"
          >
            <ActivityIndicator color={theme.color.textMuted} />
            <Text style={styles.mutedText}>加载中…</Text>
            {[0, 1, 2].map(index => (
              <View key={index} style={styles.skeletonRow} />
            ))}
          </View>
        ) : null}

        {noDevice ? (
          <View
            style={[styles.empty, { marginTop: emptyTop }]}
            testID="sessions-no-device"
          >
            <Text style={styles.emptyTitle}>没有可用的设备</Text>
            <Text style={styles.emptyHint}>
              在电脑上打开 MonkeyAI 并开启远程访问，设备会出现在顶部下拉框里。
            </Text>
          </View>
        ) : sessions.length === 0 &&
          !loading &&
          (fromCache || offline || failure !== null) ? (
          /*
          连不上且没有可显示的任务。
          不能说「还没有任务」——那是「设备在线但确实没有」的意思。
          两类故障给不同的标题与建议。
        */
          <View
            style={[styles.empty, { marginTop: emptyTop }]}
            testID="sessions-offline-empty"
          >
            <Text style={styles.emptyTitle}>
              {failure === 'server'
                ? '连不上服务器'
                : failure === 'device'
                ? '当前设备离线'
                : '连接已断开'}
            </Text>
            <Text style={styles.emptyHint}>
              {failure === 'server'
                ? '检查网络，或确认服务器地址是否可用；恢复后下拉刷新。'
                : failure === 'device'
                ? '恢复在线后下拉刷新即可查看其任务列表。'
                : '下拉刷新重试。'}
            </Text>
          </View>
        ) : showEmpty ? (
          <View
            style={[styles.empty, { marginTop: emptyTop }]}
            testID="sessions-empty"
          >
            <Text style={styles.emptyTitle}>还没有任务</Text>
            {/* 「＋」画成图标而不是打一个字符：它指向的是底部那颗加号按钮，
              字形与那颗按钮用的是同一枚图标，用户能一眼对上 */}
            <View style={styles.emptyHintRow}>
              <Text style={styles.emptyHintText}>
                {embedded ? '点上方的' : '点下面的'}
              </Text>
              <IconGlyph name="plus" size={12} color={theme.color.textMuted} />
              <Text style={styles.emptyHintText}>新建任务</Text>
            </View>
          </View>
        ) : null}

        {hasList ? (
          <Animated.FlatList
            testID="sessions-list"
            ref={listRef}
            data={groups}
            keyExtractor={item => item.kind}
            renderItem={renderGroup}
            style={styles.list}
            onScroll={Animated.event(
              [{ nativeEvent: { contentOffset: { y: homeScrollY } } }],
              { useNativeDriver: true },
            )}
            scrollEventThrottle={16}
            ListHeaderComponent={notices}
            contentContainerStyle={[
              styles.listContent,
              { paddingTop: headerInset + (embedded ? 0 : 12) },
              embedded && styles.drawerContent,
            ]}
            refreshControl={
              <RefreshControl
                refreshing={loading}
                onRefresh={refresh}
                tintColor={theme.color.textMuted}
              />
            }
          />
        ) : null}
      </View>
    </View>
  );
}

const makeStyles = (theme: Theme) =>
  StyleSheet.create({
    // 与 AppHeader 共用同一层底色，内容区不再另铺一层灰
    screen: { flex: 1, backgroundColor: theme.color.bg },
    drawerContent: { paddingHorizontal: 16, paddingBottom: 20 },
    drawerCard: { backgroundColor: 'transparent', borderRadius: 12 },
    drawerRow: {
      minHeight: 62,
      paddingHorizontal: 12,
      paddingVertical: 12,
      borderRadius: 12,
    },
    drawerTitle: {
      ...theme.typography.listTitle,
    },

    /** 内容层：页头是覆盖层，这里单纯让出它的高度 */
    body: { flex: 1 },
    list: { flex: 1 },
    listContent: {
      // 与大标题同一条左边界：卡片、分组名、提示条都从这里起
      paddingHorizontal: theme.gutter,
      /*
        与顶部提示（或大标题）之间留一档。
        分组头自己还有 14 的上边距（dayHead.paddingTop），两段会相加，
        所以这里取 8 而不是 16 —— 否则「提示 → 今天」会空出 30，比「标题 → 提示」还大。
      */
      // 首屏给页头（状态栏 + 导航行 + 大标题）让位：这一段属于滚动内容，
      // 列表往上滚时它就跟着滚走，任务行最终停在导航行下方
      paddingTop: 0,
      /*
        底部胶囊浮在内容上，留出它占的高度，最后一张卡片才能完整滚出来。
        再补一档 sm：末组自己还有 marginBottom，两段相加才是最后的呼吸；
        只靠 dockInset 时最后一行贴着胶囊上沿，滚到底显得很挤。
      */
      paddingBottom: dockInset + theme.space.sm,
    },

    /* 分组名：左侧标题 + 右侧条数，与卡片左右各留 6 的呼吸 */
    /*
      组与组之间的留白。

      组头上下内边距对齐（都是 8）之后不再自带一段大空隙，
      组间节奏改由这里负责：12 刚好把「上一组卡片 → 组名 → 下一组卡片」
      读成三段独立的内容，而不是一片糊在一起。
    */
    dayGroup: { marginBottom: theme.space.gap },

    /*
      组头：整行可点，用来展开/收起。
      上下内边距比普通文字行大一些——它既是标题也是按钮，
      太窄时手指容易点到相邻的任务行。
    */
    /*
      组头：整行可点，用来展开/收起。

      上下内边距取同一个值（8）：之前上 14 下 8，组与组之间的空白全靠上面那档，
      一收一放看起来是「上紧下松」。对齐之后组名在卡片之间居中，
      组与组的呼吸改由下面的组间留白（groupGap）负责，读起来更整齐。
      minHeight 44 保留：它同时是点击区的最小高度，不能只按内边距算。
    */
    dayHead: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      minHeight: 44,
      paddingTop: theme.space.sm,
      // 组名与卡片左边缘同线；以前还缩进 6，比卡片更靠右
      paddingHorizontal: 0,
      paddingBottom: theme.space.sm,
    },
    dayHeadPressed: { opacity: 0.6 },
    dayTitle: {
      ...theme.typography.section,
      color: theme.color.textMuted,
    },
    /** 计数与箭头贴着右边缘，两者之间留 4 才读成一个整体 */
    dayMeta: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 4,
    },
    dayCount: {
      ...theme.typography.caption,
      color: theme.color.textFaint,
    },

    /* 卡片：底色分层、不描边，18 圆角，行分隔线裁在圆角内 */
    card: {
      backgroundColor: theme.color.card,
      borderRadius: theme.radius.card,
      overflow: 'hidden',
    },

    row: {
      flexDirection: 'row',
      // 方块与正文之间 11，原型 .row 的 gap
      gap: 11,
      paddingHorizontal: 14,
      paddingVertical: theme.space.gap,
    },
    rowDivider: {
      borderTopWidth: 0,
      borderTopColor: theme.color.border,
    },
    rowPressed: { backgroundColor: theme.color.cardPressed },
    /* 选中行底色：比按下态更淡，长时间停留也不会盖住文字 */
    rowSelected: { backgroundColor: theme.color.selected },
    rowSelectedPressed: { backgroundColor: theme.color.cardPressed },

    /*
      选择圈槽：与状态方块同宽同高，正文的横向起点因此完全不变。
    */
    pickSlot: {
      width: 26,
      height: 26,
      alignItems: 'center',
      justifyContent: 'center',
      marginTop: 0,
    },
    /*
      圈本体 22：空心描边，选中后填主色 + 白勾（原型 05L）。
    */
    pick: {
      width: 22,
      height: 22,
      borderRadius: 11,
      borderWidth: 1.6,
      borderColor: theme.color.borderStrong,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: theme.color.card,
    },
    pickSelected: {
      backgroundColor: theme.color.primary,
      borderColor: theme.color.primary,
    },

    mark: {
      width: 26,
      height: 26,
      borderRadius: 9,
      alignItems: 'center',
      justifyContent: 'center',
      // 与标题首行的行框中心对齐；多行标题不改变图标位置。
      marginTop: 0,
    },

    rowBody: { flex: 1, minWidth: 0 },
    rowTitle: {
      ...theme.typography.listTitle,
      color: theme.color.text,
    },

    meta: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'flex-start',
      gap: 8,
      marginTop: 5,
      minWidth: 0,
    },
    /**
     * 行尾那一段：状态点 + 状态 + · + 时间。
     *
     * 跟随项目名左对齐；没有项目名时直接落在标题左边界。
     */
    metaTail: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 5,
      flexShrink: 0,
    },
    project: {
      ...theme.typography.caption,
      color: theme.color.textMuted,
      // 长路径只让项目名让位，时间与状态不能被挤掉
      flexShrink: 1,
      maxWidth: '58%',
    },
    metaTime: {
      ...theme.typography.caption,
      color: theme.color.textMuted,
    },
    metaSep: {
      ...theme.typography.caption,
      color: theme.color.textMuted,
      opacity: 0.5,
    },
    statusRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.space.xs,
    },
    statusDot: { width: 4, height: 4, borderRadius: 2 },
    statusText: {
      ...theme.typography.caption,
    },

    /* 提示条与错误框沿用原来的行为，只换配色 */
    /*
      顶部提示容器。

      paddingTop 4 + AppHeader 自己的 paddingBottom 8 = 12，标题与提示之间留一档；
      gap 8 是组内节奏；组外由 listContent 的 paddingTop 16 接手。
    */
    notices: {
      gap: theme.space.sm,
      paddingTop: theme.space.xs,
      // 已经放在列表头里，左右内距由 listContent 统一给，这里不能再加
      paddingHorizontal: 0,
    },
    /** 一条提示：不再是通栏，与列表卡片的左右边界对齐 */
    notice: {
      paddingVertical: theme.space.sm,
      paddingHorizontal: theme.space.gap,
      borderRadius: theme.radius.md,
      backgroundColor: theme.color.warningBg,
    },
    noticeText: {
      ...theme.typography.description,
      color: theme.color.warning,
    },
    errorBox: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingHorizontal: theme.space.md,
      paddingVertical: theme.space.sm,
    },
    errorText: {
      flex: 1,
      ...theme.typography.description,
      color: theme.color.danger,
    },
    retry: {
      paddingHorizontal: theme.space.sm,
      paddingVertical: theme.space.xs,
    },
    retryText: {
      ...theme.typography.label,
      color: theme.color.primary,
    },

    /* 加载骨架 */
    loading: {
      flex: 1,
      alignItems: 'center',
      justifyContent: 'center',
      paddingHorizontal: theme.space.md,
    },
    mutedText: {
      marginTop: theme.space.sm,
      ...theme.typography.description,
      color: theme.color.textMuted,
      textAlign: 'center',
    },
    skeletonRow: {
      alignSelf: 'stretch',
      height: theme.typography.body.fontSize,
      marginTop: theme.space.md,
      borderRadius: theme.radius.sm,
      backgroundColor: theme.color.cardPressed,
    },

    /* 空态：一句说明 + 一句下一步动作 */
    empty: {
      flex: 1,
      alignItems: 'center',
      justifyContent: 'center',
      paddingHorizontal: theme.space.lg,
    },
    emptyTitle: {
      ...theme.typography.listTitle,
      color: theme.color.text,
    },
    emptyHint: {
      marginTop: theme.space.sm,
      ...theme.typography.description,
      color: theme.color.textMuted,
      textAlign: 'center',
    },
    // 图标嵌在文案中间：整行水平排布，图标基线靠轻微下移对齐文字
    emptyHintRow: {
      marginTop: theme.space.sm,
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.space.xxs,
    },
    emptyHintText: {
      ...theme.typography.description,
      color: theme.color.textMuted,
    },
  });

export default SessionsScreen;

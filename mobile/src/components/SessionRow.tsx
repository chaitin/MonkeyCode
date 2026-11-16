/** Shared project task row and presentation helpers; no standalone task-list screen. */
import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { HapticPressable } from '../ui/HapticPressable';
import { projectName } from '../lib/session-groups';
import { relativeTime } from '../lib/time';
import { Icon, type IconName } from '../ui/Icon';
import type { Theme } from '../ui/theme';
import { useStyles, useTheme } from '../ui/ThemeProvider';
import type { SessionStatus, SessionSummary } from '../types';
import { t } from '../i18n';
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
/**
 * 会话状态文案。
 *
 * 必须是取值函数：写成常量会在模块加载时就把文案定下来，之后切语言不会跟着变。
 * 桌面端验过同一个坑：状态行一直显示启动时的语言。
 */
export const STATUS_TEXT: Record<SessionStatus, () => string> = {
  created: () => t('comp.idle'),
  running: () => t('comp.running'),
  idle: () => t('comp.completed'),
  interrupted: () => t('comp.interrupted'),
  error: () => t('comp.sessionError'),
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
    status: STATUS_TEXT[session.status](),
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
  return session.title?.trim() || t('comp.untitledSession');
}

/** 状态方块的配色与图标。 */
interface StatusTone {
  /** 26×26 方块的底色 */
  background: string;
  /** 图标与状态点的颜色 */
  color: string;
  /** Shared Lucide icon for this task state. */
  icon: IconName;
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
 * 状态图标统一使用 Lucide 的 24×24 网格。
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
        selecting
          ? t('c7.selectedState', {
              label,
              state: selected ? t('c7.selected') : t('c7.unselected'),
            })
          : label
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
              <Icon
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
          <Icon name={tone.icon} size={14} color={tone.color} />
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

const makeStyles = (theme: Theme) =>
  StyleSheet.create({
    drawerRow: {
      minHeight: 62,
      paddingHorizontal: 12,
      paddingVertical: 12,
      borderRadius: 12,
    },
    drawerTitle: {
      ...theme.typography.listTitle,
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
    rowSelected: { backgroundColor: theme.color.selected },
    rowSelectedPressed: { backgroundColor: theme.color.cardPressed },
    pickSlot: {
      width: 26,
      height: 26,
      alignItems: 'center',
      justifyContent: 'center',
      marginTop: 0,
    },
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
  });

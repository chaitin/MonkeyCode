/**
 * [INPUT]: 依赖主题 token、Icon 与安全区。
 * [OUTPUT]: 三种头部形态：任务页（大标题 + 设备 chip）、纯标题页、带返回的详情页。
 * [POS]: 所有页面的顶部；深色单层，不再有渐变图与「白纸压头」的叠层。
 * [PROTOCOL]: 布局见 .monkeyai 原型 05 的 header / 07 的 .phead。改高度要同步 App 的路由过渡。
 */

import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { HapticPressable } from '../ui/HapticPressable';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Icon } from '../ui/Icon';
import { useStyles, useTheme } from '../ui/ThemeProvider';
import type { Theme } from '../ui/theme';

/** 任务页头部的固定高度（不含安全区）。 */
export const HEADER_HEIGHT = 52;

/** 详情页头部高度（含标题 + 副标题两行）。 */
export const NAV_HEADER_HEIGHT = 56;

export type HeaderVariant = 'task' | 'title' | 'nav';

export interface AppHeaderProps {
  variant?: HeaderVariant;
  /** 页面标题 */
  title?: string;
  /** 详情页标题下方的状态行，例如 `运行中 · 2 分 41 秒` */
  subtitle?: string;
  /** 副标题前面的状态点颜色 */
  subtitleTone?: 'running' | 'idle' | 'error';
  /** task 形态：当前设备名；为空表示还没有可选设备 */
  deviceLabel?: string;
  /** task 形态：设备是否能连（决定状态点颜色） */
  deviceOnline?: boolean;
  onPressDevice?(): void;
  /** nav 形态：返回 */
  onBack?(): void;
  /** 右侧操作区 */
  trailing?: React.ReactNode;
  /** 标题右侧的补充内容（例如计数） */
  badge?: string;
}

/** 副标题状态点：走主题语义色，不写死色值，浅色主题下会自动压暗。 */
function toneColor(theme: Theme, tone: 'running' | 'idle' | 'error'): string {
  if (tone === 'running') return theme.color.warning;
  if (tone === 'error') return theme.color.danger;
  return theme.color.success;
}

export function AppHeader({
  variant = 'title',
  title,
  subtitle,
  subtitleTone,
  deviceLabel,
  deviceOnline = true,
  onPressDevice,
  onBack,
  trailing,
  badge,
}: AppHeaderProps): React.JSX.Element {
  const theme = useTheme();
  const styles = useStyles(makeStyles);
  const insets = useSafeAreaInsets();

  if (variant === 'nav') {
    return (
      <View style={[styles.navRoot, { paddingTop: insets.top }]}>
        <View style={styles.navRow}>
          <HapticPressable
            testID="header-back"
            accessibilityRole="button"
            accessibilityLabel="返回"
            onPress={onBack}
            hitSlop={8}
            style={({ pressed }) => [styles.backHit, pressed && styles.pressed]}
          >
            <Icon
              name="chevron-left"
              size={16}
              color={theme.color.text}
              strokeWidth={1.6}
            />
          </HapticPressable>

          <View style={styles.navTitle}>
            <Text numberOfLines={1} style={styles.navTitleText}>
              {title}
            </Text>
            {subtitle ? (
              <View style={styles.subtitleRow}>
                {subtitleTone ? (
                  <View
                    style={[
                      styles.subtitleDot,
                      { backgroundColor: toneColor(theme, subtitleTone) },
                    ]}
                  />
                ) : null}
                <Text numberOfLines={1} style={styles.navSubtitle}>
                  {subtitle}
                </Text>
              </View>
            ) : null}
          </View>

          <View style={styles.navTrailing}>{trailing ?? null}</View>
        </View>
      </View>
    );
  }

  return (
    <View style={[styles.root, { paddingTop: insets.top }]}>
      <View style={styles.row}>
        <View style={styles.titleRow}>
          <Text numberOfLines={1} style={styles.pageTitle}>
            {title}
          </Text>
          {badge ? <Text style={styles.badge}>{badge}</Text> : null}
        </View>

        {variant === 'task' && deviceLabel ? (
          <HapticPressable
            testID="header-device-chip"
            accessibilityRole="button"
            accessibilityLabel={`当前设备 ${deviceLabel}，点按切换`}
            onPress={onPressDevice}
            disabled={!onPressDevice}
            style={({ pressed }) => [
              styles.chip,
              pressed && styles.chipPressed,
            ]}
          >
            <View
              style={[
                styles.chipDot,
                {
                  backgroundColor: deviceOnline
                    ? theme.color.online
                    : theme.color.offline,
                },
              ]}
            />
            <Text numberOfLines={1} style={styles.chipText}>
              {deviceLabel}
            </Text>
            <Icon
              name="chevron-down"
              size={9}
              color={theme.color.textMuted}
              strokeWidth={1.6}
            />
          </HapticPressable>
        ) : null}

        {variant === 'title' ? (
          <View style={styles.trailing}>{trailing ?? null}</View>
        ) : null}
      </View>
    </View>
  );
}

const makeStyles = (theme: Theme) =>
  StyleSheet.create({
    root: { backgroundColor: theme.color.bg },
    row: {
      flexDirection: 'row',
      alignItems: 'flex-end',
      justifyContent: 'space-between',
      gap: theme.space.gap,
      // 与列表内容、分组小标题共用同一个左边界：一屏里只留一条竖线
      paddingHorizontal: theme.gutter,
      height: HEADER_HEIGHT,
      paddingBottom: theme.space.sm,
    },
    titleRow: {
      flexDirection: 'row',
      alignItems: 'baseline',
      gap: theme.space.sm,
      flexShrink: 1,
    },
    pageTitle: {
      ...theme.typography.display,
      color: theme.color.text,
    },
    badge: {
      ...theme.typography.caption,
      color: theme.color.textMuted,
    },
    trailing: { alignItems: 'flex-end' },

    /* 设备 chip：32 高胶囊，surface 底 + hairline 描边 */
    chip: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      height: 32,
      maxWidth: '60%',
      paddingLeft: theme.space.gap,
      paddingRight: theme.space.gap,
      borderRadius: theme.radius.pill,
      backgroundColor: theme.color.bgSubtle,
      borderWidth: theme.hairline,
      borderColor: theme.color.border,
    },
    chipPressed: { backgroundColor: theme.color.bgPressed },
    chipDot: { width: 5, height: 5, borderRadius: 3 },
    chipText: {
      flexShrink: 1,
      ...theme.typography.description,
      color: theme.color.textSecondary,
    },

    /* 详情页 */
    navRoot: { backgroundColor: theme.color.bg },
    navRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.space.sm,
      /*
        返回钮不能再贴着屏幕边。左内距 8 时，32 宽的点击区里图标只落在
        约 16dp 处，看起来像被屏幕切掉一半；20 与下钻页（ScreenHeader 的 24）
        视觉上对齐，标题也跟着让出同样的量。
      */
      paddingHorizontal: theme.space.md + 4,
      height: NAV_HEADER_HEIGHT,
    },
    backHit: {
      width: 32,
      height: 32,
      alignItems: 'center',
      justifyContent: 'center',
      borderRadius: theme.radius.pill,
    },
    pressed: { backgroundColor: theme.color.bgPressed },
    navTitle: { flex: 1, minWidth: 0 },
    navTitleText: {
      ...theme.typography.navigation,
      color: theme.color.text,
    },
    subtitleRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 5,
      marginTop: 1,
    },
    subtitleDot: { width: 4, height: 4, borderRadius: 2 },
    navSubtitle: {
      ...theme.typography.caption,
      color: theme.color.textMuted,
    },
    navTrailing: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.space.xs,
    },
  });

export default AppHeader;

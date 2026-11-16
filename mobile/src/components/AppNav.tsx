/**
 * [INPUT]: 依赖主题 token、ui/Icon、safe-area 与 Tab 页的滚动量。
 * [OUTPUT]: Tab 页的折叠头：`AppNav`（吸顶的导航行，右侧设备 chip 或操作区）与
 *           `AppTitle`（随内容滚走的大标题「任务」「设置」）。
 * [POS]: 主界面两个 Tab 的页头；下钻页用 components/ScreenHeader 的那一套。
 * [PROTOCOL]: `AppNav` 在 ScrollView/FlatList **外面**，`AppTitle` 放在内容最上面；
 *             内容要给 `paddingTop: APP_NAV_HEIGHT + insets.top`。滚动量由
 *             `ui/home-scroll` 的单例提供，App 与页面共享同一个 Animated.Value。
 */

import React from 'react';
import { Animated, StyleSheet, Text, View } from 'react-native';
import { HapticPressable } from '../ui/HapticPressable';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { collapsingTitleTransform } from './CollapsingTitle';
import { DeviceChip } from './DeviceChip';
import {
  HeaderBackdrop,
  HEADER_FADE_HEIGHT,
  headerFadeTopOffset,
} from './HeaderBackdrop';
import { Icon } from '../ui/Icon';
import type { IconName } from '../ui/Icon';
import type { Theme } from '../ui/theme';
import { useStyles, useTheme } from '../ui/ThemeProvider';
import { t } from '../i18n';

/** 吸顶导航行的高度（不含状态栏）。 */
export const APP_NAV_HEIGHT = 56;

/** 大标题块占的高度：页面的内容顶部留白要加上它。 */
export const APP_TITLE_HEIGHT = 46;

export interface AppNavChip {
  label: string;
  online: boolean;
  onPress(): void;
}

export interface AppNavProps {
  /** 右侧设备 chip；设置页没有 */
  chip?: AppNavChip;
  onOpenTasks?(): void;
  /**
   * 右侧的次要动作（多选态的「全选」）。
   *
   * 与 chip 互斥：多选时设备 chip 让位给全选，否则一行里挤两个胶囊，
   * 标题「已选择 N 项」就没地方放了。
   */
  action?: AppNavAction;
  /** 页面滚动量；传了底色才会淡入 */
  scrollY?: Animated.Value;
}

export interface AppNavAction {
  label: string;
  onPress(): void;
  testID?: string;
  /** 无障碍状态；全选时用来读「已全选」 */
  selected?: boolean;
  /**
   * 操作前的图标。
   *
   * 默认是对勾（多选态的「全选」用它）；「管理」这类动作要换成语义对的图标，
   * 否则一个对勾摆在「管理」前面，读起来像「已勾选管理」。
   */
  icon?: IconName;
}

export function AppNav({
  chip,
  action,
  scrollY,
  onOpenTasks,
}: AppNavProps): React.JSX.Element {
  const theme = useTheme();
  const styles = useStyles(makeStyles);
  const insets = useSafeAreaInsets();
  // 导航行高度随显示比例缩放；模块常量只是 100% 基准值
  const navHeight = theme.navHeight;
  // 渐隐带相对导航行底部的偏移
  const fadeOffset = headerFadeTopOffset(
    theme.space.gap,
    theme.typography.display.lineHeight,
  );

  /*
    底色跟着滚动淡入。

    未滚动时这条导航行里只有一个 chip，底色若常驻就是一块压在大标题上的实心色块；
    滚动后标题缩进这一行，才需要底色把下面的内容挡住。
  */

  return (
    <View
      testID="app-nav"
      pointerEvents="box-none"
      style={[
        styles.nav,
        {
          // 容纳渐隐尾部；滚动后由背景层阻止点击穿透到被遮挡的列表。
          height: navHeight + insets.top + fadeOffset + HEADER_FADE_HEIGHT,
          paddingTop: insets.top,
        },
      ]}
    >
      <HeaderBackdrop
        scrollY={scrollY}
        topInset={insets.top}
        navHeight={navHeight}
        fadeTopOffset={fadeOffset}
      />
      <View style={styles.navInner}>
        {onOpenTasks ? (
          <HapticPressable
            testID="tasks-drawer-open"
            accessibilityRole="button"
            accessibilityLabel={t('vx.openTaskList')}
            onPress={onOpenTasks}
            style={styles.drawerButton}
          >
            <Icon name="list" size={21} color={theme.color.text} />
          </HapticPressable>
        ) : null}
        {chip ? (
          <View style={styles.deviceSlot}>
            <DeviceChip testID="header-device-chip" {...chip} />
          </View>
        ) : null}

        {/* 多选态：chip 让位给「全选」 */}
        {action ? (
          <HapticPressable
            testID={action.testID ?? 'header-action'}
            accessibilityRole="button"
            accessibilityLabel={action.label}
            accessibilityState={{ selected: action.selected }}
            // 全选的震感在 App 的 onPress 里给（与选中状态一起），这里不重复震
            feedback="none"
            onPress={action.onPress}
            style={({ pressed }) => [
              styles.chip,
              pressed && styles.chipPressed,
            ]}
          >
            <Icon
              name={action.icon ?? 'check'}
              size={13}
              color={
                action.selected ? theme.color.primary : theme.color.textMuted
              }
              strokeWidth={1.9}
            />
            <Text numberOfLines={1} style={styles.chipText}>
              {action.label}
            </Text>
          </HapticPressable>
        ) : null}
      </View>
    </View>
  );
}

export interface AppTitleProps {
  title: string;
  hasLeading?: boolean;
  scrollY?: Animated.Value;
}

/** 大标题块：放在内容最上面，跟着内容一起滚走。 */
export function AppTitle({
  title,
  scrollY,
  hasLeading = false,
}: AppTitleProps): React.JSX.Element {
  const styles = useStyles(makeStyles);
  const theme = useTheme();
  const insets = useSafeAreaInsets();

  /*
    没有返回钮：标题缩上去之后仍贴在页面左边缘，只变小、不右移。
    位置插值与子页面共用 components/CollapsingTitle。
  */
  const collapsed = collapsingTitleTransform(scrollY, {
    hasBack: hasLeading,
    titlePaddingTop: theme.space.gap,
    titleLineHeight: theme.typography.display.lineHeight,
    navHeight: theme.navHeight,
  });

  return (
    <View
      pointerEvents="none"
      style={[styles.titleLayer, { top: insets.top + theme.navHeight }]}
    >
      <Animated.Text numberOfLines={1} style={[styles.title, collapsed]}>
        {title}
      </Animated.Text>
    </View>
  );
}

const makeStyles = (theme: Theme) =>
  StyleSheet.create({
    drawerButton: {
      marginRight: 'auto',
      width: 44,
      height: 44,
      alignItems: 'center',
      justifyContent: 'center',
      borderRadius: 12,
    },
    nav: {
      position: 'absolute',
      left: 0,
      right: 0,
      top: 0,
      // 在标题之下、内容之上：挡住穿过的列表，但不盖住标题
      zIndex: 1,
    },
    navInner: {
      // 只有导航行这么高；下面的标题块由标题自己占，chip 仍然垂直居中在导航行里
      height: theme.navHeight,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'flex-end',
      gap: theme.space.sm,
      paddingHorizontal: theme.gutter,
    },
    chip: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      height: theme.chipHeight,
      maxWidth: '60%',
      paddingLeft: theme.space.gap,
      paddingRight: theme.space.gap,
      borderRadius: theme.radius.pill,
      backgroundColor: theme.color.bgSubtle,
      borderWidth: theme.hairline,
      borderColor: theme.color.border,
    },
    chipPressed: { backgroundColor: theme.color.bgPressed },
    deviceSlot: { maxWidth: '60%' },
    chipText: {
      flexShrink: 1,
      ...theme.typography.description,
      color: theme.color.textSecondary,
    },
    titleLayer: {
      position: 'absolute',
      left: 0,
      right: 0,
      // 最高层：标题缩上去之后要压在导航条底色上
      zIndex: 2,
      paddingHorizontal: theme.gutter,
      paddingTop: theme.space.gap,
      paddingBottom: theme.space.gap,
    },
    title: {
      ...theme.typography.display,
      color: theme.color.text,
    },
  });

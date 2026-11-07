/**
 * [INPUT]: 依赖主题 token、ui/Icon、safe-area 与页面传入的滚动量。
 * [OUTPUT]: 下钻页的三块页头：`ScreenNav`（吸顶的返回钮与底色）、`ScreenTitle`（随滚动缩上去的大标题）、
 *           `ScreenDescription`（跟着内容滚走的说明文字）。
 * [POS]: 设置子页（模型配置、外观与主题、角色配置、模型表单）共用的页头。
 * [PROTOCOL]: 可折叠大标题模式按以下规则布局：
 *             1. `ScreenNav` 与 `ScreenTitle` 都渲染在页面层（ScrollView **外面**），
 *                标题要盖在导航条底色之上，放进 ScrollView 就会被底色挡掉；
 *             2. `ScreenDescription` 放在 ScrollView 内容最上面；
 *             3. 内容的 `paddingTop` 取 `insets.top + SCREEN_NAV_HEIGHT + TITLE_BLOCK_HEIGHT`。
 *                首项为卡片时再加 theme.space.gap，避免内容贴住标题。
 *             固定标题模式：给 ScreenNav 传 title，可选 subtitle 作为第二行；
 *             不再渲染 ScreenTitle，内容让出 insets.top + SCREEN_NAV_HEIGHT；对话用 footer/footerHeight 放独立元信息行，正文让出该高度，渐隐紧接状态行底部。
 */

import React, { useContext } from 'react';
import { Animated, StyleSheet, Text, View } from 'react-native';
import { HapticPressable } from '../ui/HapticPressable';
import {
  SafeAreaInsetsContext,
  useSafeAreaInsets,
} from 'react-native-safe-area-context';

import { collapsingTitleTransform } from './CollapsingTitle';
import {
  HeaderBackdrop,
  HEADER_FADE_HEIGHT,
  headerFadeTopOffset,
} from './HeaderBackdrop';
import { Icon, type IconName } from '../ui/Icon';
import type { Theme } from '../ui/theme';
import { useStyles, useTheme } from '../ui/ThemeProvider';
import type { ConversationBackgroundSource } from './ConversationBackground';

/** 吸顶导航行的高度（不含状态栏）。 */
export const SCREEN_NAV_HEIGHT = 52;

/** 大标题块占的高度（不含说明文字）：页面给内容留白要用它。 */
export const TITLE_BLOCK_HEIGHT = 46;

export interface ScreenNavProps {
  onBack(): void;
  /** 首页/对话可用列表图标打开任务抽屉。 */
  leadingIcon?: IconName;
  backDisabled?: boolean;
  leadingBadge?: number;
  /**
   * 有任务收到新回复时在同一个按钮上再点一颗小圆点（T22）。
   *
   * 与 leadingBadge 分开：那个是「等你确认」的黄色角标，有具体数量；
   * 未读是「有东西可看」，没有数量语义，而且两者可能同时成立。
   * 位置也错开（黄点右上、主色点右下），不然会叠在一起。
   */
  hasUnread?: boolean;
  /** 返回钮的无障碍标签，默认「返回」 */
  backLabel?: string;
  /** 返回钮的 testID，各页测试靠它定位 */
  backTestID?: string;
  /** 页面滚动量；不传则导航条保持透明 */
  scrollY?: Animated.Value;
  /** 导航行右侧内容，例如新建任务的执行设备。 */
  right?: React.ReactNode;
  /** 固定标题模式：标题常驻返回键右侧，不再另画 ScreenTitle。 */
  title?: string;
  /** Optional native context-menu wrapper around the title only. */
  renderTitle?: (title: React.ReactElement) => React.ReactNode;
  /** 固定标题下的第二行，例如主机状态与名称。 */
  subtitle?: React.ReactNode;
  /** 背景模糊只采样指定内容节点，不包含标题自身。 */
  blurSourceNativeID?: string;
  /** Conversation metadata has its own rows, outside the centered title/navigation line. */
  footer?: React.ReactNode;
  footerHeight?: number;
  backgroundSource?: ConversationBackgroundSource;
}

/** 吸顶导航行：返回钮常在，底色在标题缩上来之前淡入。 */
export function ScreenNav({
  onBack,
  backLabel = '返回',
  leadingIcon = 'chevron-left',
  backDisabled = false,
  leadingBadge = 0,
  hasUnread = false,
  backTestID,
  scrollY,
  right,
  title,
  renderTitle,
  subtitle,
  blurSourceNativeID,
  footer,
  footerHeight = 0,
  backgroundSource,
}: ScreenNavProps): React.JSX.Element {
  const theme = useTheme();
  const styles = useStyles(makeStyles);
  const insets = useContext(SafeAreaInsetsContext) ?? {
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
  };
  // 导航行高度随显示比例缩放；模块常量只是 100% 基准值
  const navHeight = theme.navHeight;
  // Conversation fades start directly below metadata, without an opaque gap.
  const fadeHeight = title
    ? Math.max(24, Math.round(32 * theme.scale))
    : HEADER_FADE_HEIGHT;
  const fadeOffset = title
    ? footerHeight > 0
      ? 0
      : 8 * theme.scale
    : headerFadeTopOffset(theme.space.gap, theme.typography.display.lineHeight);

  /*
    底色只负责「挡住从标题下面穿过的列表」，所以它的出现时机跟标题吸附同步：
    滚到 28 时铺满，46 时标题正好落进这一行。
  */

  return (
    <View
      testID="screen-nav"
      pointerEvents="box-none"
      style={[
        styles.navRow,
        {
          // 渐隐尾部也要留在容器内；box-none 保证下方列表仍可点击。
          height:
            navHeight +
            footerHeight +
            insets.top +
            (title && !scrollY ? 0 : fadeOffset + fadeHeight),
          paddingTop: insets.top,
        },
      ]}
    >
      <HeaderBackdrop
        scrollY={scrollY}
        topInset={insets.top}
        navHeight={navHeight + footerHeight}
        fadeTopOffset={fadeOffset}
        fadeHeight={fadeHeight}
        sourceNativeID={blurSourceNativeID}
        backgroundSource={backgroundSource}
      />
      <View style={styles.navInner}>
        <HapticPressable
          testID={backTestID}
          accessibilityRole="button"
          accessibilityLabel={`${backLabel}${
            leadingBadge ? `，${leadingBadge} 个任务待确认` : ''
          }${hasUnread ? '，有任务收到新回复' : ''}`}
          onPress={onBack}
          disabled={backDisabled}
          hitSlop={8}
          style={styles.back}
        >
          <Icon
            name={leadingIcon}
            size={leadingIcon === 'list' ? 21 : 17}
            strokeWidth={1.6}
            color={theme.color.textSecondary}
          />
          {leadingBadge > 0 ? (
            <View
              testID="sidebar-attention-badge"
              style={styles.attentionBadge}
            />
          ) : null}
          {hasUnread ? (
            <View testID="sidebar-unread-badge" style={styles.unreadBadge} />
          ) : null}
        </HapticPressable>
        {title ? (
          <View testID="screen-nav-heading" style={styles.navHeading}>
            {renderTitle ? (
              renderTitle(
                <Text numberOfLines={1} style={styles.navTitle}>
                  {title}
                </Text>,
              )
            ) : (
              <Text numberOfLines={1} style={styles.navTitle}>
                {title}
              </Text>
            )}
            {subtitle ? (
              <View testID="screen-nav-subtitle" style={styles.navSubtitle}>
                {subtitle}
              </View>
            ) : null}
          </View>
        ) : null}
        {right ? (
          <View style={[styles.navRight, title && styles.navRightCompact]}>
            {right}
          </View>
        ) : null}
      </View>
      {footer}
    </View>
  );
}

export interface ScreenTitleProps {
  title: string;
  /** 页面滚动量；不传则标题停在展开位置 */
  scrollY?: Animated.Value;
}

/**
 * 大标题。
 *
 * 它就是标题本身，不是「折叠后才出现的小标题」：随内容上移，滚到 46 时停在
 * 导航行里并缩小到 16 号，同时右移到返回钮右边（返回钮 36 + 间距 6）。
 */
export function ScreenTitle({
  title,
  scrollY,
}: ScreenTitleProps): React.JSX.Element {
  const styles = useStyles(makeStyles);
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const collapsed = collapsingTitleTransform(scrollY, {
    hasBack: true,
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

/** 大标题下方的说明：跟着内容滚走，不参与折叠。 */
export function ScreenDescription({
  text,
}: {
  text: string;
}): React.JSX.Element {
  const styles = useStyles(makeStyles);
  return <Text style={styles.description}>{text}</Text>;
}

const makeStyles = (theme: Theme) =>
  StyleSheet.create({
    navRow: {
      position: 'absolute',
      left: 0,
      right: 0,
      top: 0,
      // 在标题之下、内容之上：挡住穿过去的内容，但不盖住标题
      zIndex: 1,
    },
    navInner: {
      // 只占导航行高度；下面的标题块由标题自己占
      height: theme.navHeight,
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.space.sm,
      // 与 AppHeader、列表内容同一口径：整页只有一条左边界
      paddingHorizontal: theme.gutter,
    },
    back: {
      width: theme.backButton,
      height: theme.backButton,
      borderRadius: theme.radius.md,
      alignItems: 'center',
      justifyContent: 'center',
    },
    attentionBadge: {
      position: 'absolute',
      top: 5,
      right: 4,
      width: 7,
      height: 7,
      borderRadius: 4,
      backgroundColor: theme.color.warning,
    },
    /* 未读用主色、放右下：与右上那颗黄色「等你确认」区分开，可同时出现 */
    unreadBadge: {
      position: 'absolute',
      bottom: 5,
      right: 4,
      width: 7,
      height: 7,
      borderRadius: 4,
      backgroundColor: theme.color.primary,
    },
    navRight: { flex: 1, minWidth: 0, alignItems: 'flex-end' },
    navRightCompact: { flex: 0, flexShrink: 1 },
    navHeading: { flex: 1, minWidth: 0 },
    navTitle: {
      ...theme.typography.navigation,
      color: theme.color.text,
    },
    navSubtitle: { marginTop: 2 },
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
    description: {
      paddingHorizontal: theme.gutter,
      ...theme.typography.description,
      color: theme.color.textMuted,
    },
  });

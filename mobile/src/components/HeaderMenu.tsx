/**
 * [INPUT]: 依赖主题 token、ui/Icon 与安全区。
 * [OUTPUT]: 从头部下沿展开的深色下拉菜单外壳，以及配套的行与分隔线。
 * [POS]: 账号菜单与设备下拉共用的视觉与交互外壳；两处必须长得一样。
 * [PROTOCOL]: 新增头部菜单一律用它，不要各自写 Modal 与面板样式。
 */

import React from 'react';
import {
  Modal,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import { HapticPressable } from '../ui/HapticPressable';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Avatar } from './Avatar';
import { HEADER_HEIGHT } from './AppHeader';
import { Icon } from '../ui/Icon';
import { type Theme } from '../ui/theme';
import { useStyles, useTheme } from '../ui/ThemeProvider';

/** 菜单宽度占屏宽的比例。留出右侧一条，看得出是「从头部展开」。 */
const MENU_WIDTH_RATIO = 0.8;
/**
 * 列表最多占可用高度的比例。
 *
 * 固定 340dp 时，三组设备（可用 / 离线 / 未开启远程）会被截在最后一条上——
 * 菜单看起来像卡住了。按可用高度算才能跟着设备数与屏幕尺寸走。
 */
const MENU_MAX_RATIO = 0.62;

export interface HeaderMenuProps {
  visible: boolean;
  onClose(): void;
  /** 顶部小标题，例如「切换账号」「切换设备」 */
  title: string;
  /** 展开方向：设备在右侧，菜单往右对齐更像从它拉出来的 */
  align?: 'left' | 'right';
  children: React.ReactNode;
  /** 底部固定操作区（如「管理账号」），与列表之间自动加分隔线 */
  footer?: React.ReactNode;
  testID?: string;
}

/**
 * 头部下拉菜单。
 *
 * 用 Modal 而不是内联绝对定位：头部容器有 `overflow: hidden`
 * （渐变要裁在圆角里），菜单从它下面伸出去会被直接剪掉。
 *
 * 位置贴着头部下沿，因此调用方不需要关心状态栏高度。
 */
export function HeaderMenu({
  visible,
  onClose,
  title,
  align = 'left',
  children,
  footer,
  testID,
}: HeaderMenuProps): React.JSX.Element {
  const theme = useTheme();
  const styles = useStyles(makeStyles);
  const insets = useSafeAreaInsets();
  const { height: screenHeight } = useWindowDimensions();
  // 头部以下到屏幕底之间可用的高度，再取一个比例
  const maxListHeight = Math.max(
    240,
    (screenHeight - insets.top - HEADER_HEIGHT - insets.bottom) *
      MENU_MAX_RATIO,
  );

  return (
    <Modal
      transparent
      visible={visible}
      animationType="fade"
      statusBarTranslucent
      onRequestClose={onClose}
    >
      {/*
        遮罩与面板是同级节点，不是父子。

        最初把面板套在遮罩的 Pressable 里用来「阻止点击穿透」，
        结果是那个 Pressable 接管了所有落在面板里的触摸：
        手指按在不可点的行或分组标题上时，ScrollView 收不到滚动
        （真机复现：按着禁用设备滑不动列表）。

        同级结构下，点面板外的区域落到遮罩上 → 关闭；
        点面板内 → 面板是普通 View，不抢 responder，滚动正常。
      */}
      <View style={styles.root}>
        <HapticPressable
          style={styles.backdrop}
          testID={`${testID ?? 'menu'}-backdrop`}
          accessibilityLabel="关闭菜单"
          onPress={onClose}
        />

        <View
          style={[
            styles.menu,
            align === 'right' ? styles.menuRight : styles.menuLeft,
            { top: insets.top + HEADER_HEIGHT - theme.space.sm },
          ]}
          testID={testID}
        >
          <View style={styles.head}>
            <Text style={styles.headTitle}>{title}</Text>
            <HapticPressable
              accessibilityRole="button"
              accessibilityLabel="关闭"
              testID={`${testID ?? 'menu'}-close`}
              onPress={onClose}
              hitSlop={10}
              style={styles.headClose}
            >
              <Icon name="close" size={15} color={theme.color.onDarkFaint} />
            </HapticPressable>
          </View>

          <ScrollView
            style={[styles.list, { maxHeight: maxListHeight }]}
            keyboardShouldPersistTaps="handled"
          >
            {children}
          </ScrollView>

          {footer ? (
            <>
              <View style={styles.separator} />
              {footer}
            </>
          ) : null}
        </View>
      </View>
    </Modal>
  );
}

export interface MenuRowProps {
  title: string;
  subtitle?: string;
  /** 副标题用等宽字体：host 与设备名读起来更像标识符 */
  subtitleMono?: boolean;
  /** 左侧：头像或状态点 */
  leading?: React.ReactNode;
  /** 标题右侧的标记（「当前」「登录已失效」这类） */
  badges?: React.ReactNode;
  /** 右侧：勾、转圈或箭头 */
  trailing?: React.ReactNode;
  /** 选中态：自动在右侧显示勾（trailing 优先） */
  selected?: boolean;
  disabled?: boolean;
  onPress?(): void;
  testID?: string;
  accessibilityLabel?: string;
  accessibilityState?: { selected?: boolean; disabled?: boolean };
}

/** 菜单里的一行：左侧图形 + 标题/副标题 + 右侧尾标。 */
export function MenuRow({
  title,
  subtitle,
  subtitleMono = false,
  leading,
  badges,
  trailing,
  selected = false,
  disabled = false,
  onPress,
  testID,
  accessibilityLabel,
  accessibilityState,
}: MenuRowProps): React.JSX.Element {
  const theme = useTheme();
  const styles = useStyles(makeStyles);
  const interactive = !disabled && typeof onPress === 'function';

  const content = (
    <>
      {leading ? <View style={styles.leading}>{leading}</View> : null}

      <View style={styles.body}>
        <View style={styles.titleLine}>
          <Text
            numberOfLines={1}
            style={[styles.title, disabled && styles.disabledText]}
          >
            {title}
          </Text>
          {badges ?? null}
        </View>
        {subtitle ? (
          <Text
            numberOfLines={1}
            style={[
              styles.subtitle,
              subtitleMono && styles.subtitleMono,
              disabled && styles.disabledText,
            ]}
          >
            {subtitle}
          </Text>
        ) : null}
      </View>

      {trailing ??
        (selected ? (
          <Icon name="check" size={16} color={theme.color.onDark} />
        ) : null)}
    </>
  );

  /*
    不可交互的行必须用 View，不能用 disabled 的 Pressable。

    Pressable 即使 disabled 也仍然参与 RN 的 responder 协商：手指按在它上面，
    ScrollView 就收不到滚动事件，表现为「按着禁用项滑不动列表」（真机复现）。
    View 不参与协商，触摸直接冒泡给外层滚动容器。
  */
  if (!interactive) {
    return (
      <View
        testID={testID}
        accessibilityRole="text"
        accessibilityLabel={accessibilityLabel ?? title}
        accessibilityState={accessibilityState ?? { selected, disabled: true }}
        style={styles.row}
      >
        {content}
      </View>
    );
  }

  return (
    <HapticPressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? title}
      accessibilityState={accessibilityState ?? { selected }}
      onPress={onPress}
      style={({ pressed }) => [styles.row, pressed && styles.rowPressed]}
    >
      {content}
    </HapticPressable>
  );
}

/** 菜单里的标记（「当前」「已退出」）。 */
export function MenuBadge({
  children,
  tone = 'muted',
}: {
  children: string;
  tone?: 'muted' | 'warning';
}): React.JSX.Element {
  const styles = useStyles(makeStyles);
  return (
    <Text style={[styles.badge, tone === 'warning' && styles.badgeWarning]}>
      {children}
    </Text>
  );
}

/**
 * 菜单里的账号头像。
 *
 * 有 avatarUrl 就显示图片，否则用姓名首字——两种情况都走 ui/Avatar，
 * 与头部头像保持同一套尺寸与配色。
 */
export function MenuAvatar({
  name,
  avatarUrl,
  highlighted = false,
}: {
  name: string;
  avatarUrl?: string;
  /** 当前账号：浅色底表示选中 */
  highlighted?: boolean;
}): React.JSX.Element {
  return (
    <Avatar
      userName={name}
      avatarUrl={avatarUrl}
      size={34}
      tone="dark"
      highlighted={highlighted}
    />
  );
}

const makeStyles = (theme: Theme) =>
  StyleSheet.create({
    root: { flex: 1 },
    backdrop: {
      flex: 1,
      backgroundColor: 'rgba(0,0,0,0.45)',
    },
    menu: {
      position: 'absolute',
      width: `${MENU_WIDTH_RATIO * 100}%`,
      borderRadius: theme.radius.lg,
      paddingVertical: theme.space.sm,
      /*
      浮层底色走 overlay 而不是 bgPressed。

      这个菜单内部固定用 onDark 一组文字色（浅色字），底色必须始终是深的；
      bgPressed 会跟着主题变浅，浅色主题下就成了白字白底。
    */
      backgroundColor: theme.color.overlay,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: theme.color.borderStrong,
      shadowColor: '#000',
      shadowOpacity: 0.3,
      shadowRadius: 24,
      shadowOffset: { width: 0, height: 12 },
      elevation: 20,
      overflow: 'hidden',
    },
    menuLeft: { left: theme.space.md },
    menuRight: { right: theme.space.md },
    head: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingHorizontal: theme.space.md,
      paddingBottom: theme.space.xs,
    },
    headTitle: {
      flex: 1,
      ...theme.typography.section,
      color: theme.color.onDarkMuted,
    },
    headClose: { padding: theme.space.xxs },
    // 具体高度由调用处按屏幕算；这里只保留滚动容器的默认行为
    list: {},
    separator: {
      height: 0,
      marginVertical: theme.space.xs,
      marginHorizontal: theme.space.md,
      backgroundColor: theme.color.onDarkBorder,
    },

    row: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.space.gap,
      paddingHorizontal: theme.space.md,
      paddingVertical: theme.space.sm + 2,
    },
    rowPressed: { backgroundColor: theme.color.onDarkSurface },
    leading: { alignItems: 'center', justifyContent: 'center' },
    body: { flex: 1 },
    titleLine: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.space.xs,
    },
    title: {
      flexShrink: 1,
      ...theme.typography.listTitle,
      color: theme.color.onDark,
    },
    subtitle: {
      marginTop: 1,
      ...theme.typography.description,
      color: theme.color.onDarkMuted,
    },
    subtitleMono: {
      ...theme.typography.monospace,
    },
    disabledText: { color: theme.color.onDarkFaint },

    badge: {
      ...theme.typography.caption,
      color: theme.color.onDarkMuted,
      borderWidth: theme.hairline,
      borderColor: theme.color.onDarkBorder,
      borderRadius: theme.radius.xs,
      paddingHorizontal: 4,
      paddingVertical: 1,
      overflow: 'hidden',
    },
    badgeWarning: {
      color: theme.color.warning,
      borderColor: theme.color.warning,
    },
  });

export default HeaderMenu;

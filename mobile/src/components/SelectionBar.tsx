/**
 * [INPUT]: 依赖主题 token、ui/Icon 与多选状态里的数量。
 * [OUTPUT]: 多选时替换底部导航的编辑条：左侧胶囊（归档 / 删除 / N 项已选），
 *           右侧独立的圆形「退出多选」按钮。
 * [POS]: 任务页进入多选后的唯一底部控件；由 App 渲染，与 BottomTabs 同一层，
 *        两者互斥显示。
 * [PROTOCOL]: 对照 .monkeyai 原型 05L：未选中任何项时两个动作都灰掉（opacity .32）
 *             且不可点；数量用等宽字体，避免 1 位与 2 位数字时整条胶囊左右跳。
 *             删除是不可撤销的，调用方负责二次确认；这里只负责把意图交出去。
 *             左右两块都由 FrostedPanel 提供背景（模糊 + 染色 + 阴影），
 *             只差形状与宽度——分开写会一边有模糊一边没有，像两种控件。
 */

import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { HapticPressable } from '../ui/HapticPressable';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Icon, type IconName } from '../ui/Icon';
import { FrostedPanel } from './FrostedPanel';
import { IconGlyph } from '../ui/IconGlyph';
import { dockBottomPadding } from '../ui/dock-spacing';
import { type Theme } from '../ui/theme';
import { useStyles, useTheme } from '../ui/ThemeProvider';

export interface SelectionBarProps {
  /** 已选数量 */
  count: number;
  onArchive(): void;
  onDelete(): void;
  onExit(): void;
  /** 正在执行批量操作：两个动作都不接受点击，避免重复提交 */
  busy?: boolean;
}

/** 编辑条上的一个动作：图标 + 文字（只有一个图标时认不出是什么按钮）。 */
function Action({
  icon,
  short,
  label,
  disabled,
  danger,
  onPress,
  testID,
}: {
  icon: IconName;
  /** 按钮上的文字；与无障碍标签分开，后者要念出数量 */
  short: string;
  label: string;
  disabled: boolean;
  danger?: boolean;
  onPress(): void;
  testID: string;
}): React.JSX.Element {
  const theme = useTheme();
  const styles = useStyles(makeStyles);
  const tone =
    danger && !disabled ? theme.color.danger : theme.color.textSecondary;
  return (
    <HapticPressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      // 归档/删除的震感由 App 里的动作决定（归档 medium、删除 warning），这里不重复震
      feedback="none"
      onPress={onPress}
      style={({ pressed }) => [
        styles.action,
        pressed &&
          !disabled &&
          (danger ? styles.actionDangerPressed : styles.actionPressed),
        disabled && styles.actionDisabled,
      ]}
    >
      <Icon name={icon} size={21} color={tone} strokeWidth={1.8} />
      {/*
        带文字：只有一个图标时，归档盒和垃圾桶在 20dp 下很容易被认成
        「收件箱」「杯子」，配上两个字就不必猜（真机对照过）。
      */}
      <Text style={[styles.actionLabel, { color: tone }]}>{short}</Text>
    </HapticPressable>
  );
}

export function SelectionBar({
  count,
  onArchive,
  onDelete,
  onExit,
  busy = false,
}: SelectionBarProps): React.JSX.Element {
  const styles = useStyles(makeStyles);
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const empty = count === 0;
  const disabled = empty || busy;

  return (
    <View
      testID="selection-bar"
      pointerEvents="box-none"
      style={[
        styles.root,
        {
          paddingBottom: dockBottomPadding(
            insets.bottom,
            undefined,
            theme.dock,
          ),
        },
      ]}
    >
      <View style={styles.row}>
        <FrostedPanel
          testID="selection-bar-glass"
          radius={theme.radius.pill}
          tint={theme.color.dockGlass}
          style={styles.bar}
        >
          <View pointerEvents="none" style={styles.sheen} />
          <Action
            testID="selection-archive"
            icon="archive"
            short="归档"
            label={empty ? '归档' : `归档所选 ${count} 个任务`}
            disabled={disabled}
            onPress={onArchive}
          />
          <Action
            testID="selection-delete"
            icon="trash"
            short="删除"
            label={empty ? '删除' : `删除所选 ${count} 个任务`}
            disabled={disabled}
            danger
            onPress={onDelete}
          />
          {/*
            数量常驻，不随选中数变化而改布局：
            「2 项已选」与「12 项已选」宽度不同，居中文字会让胶囊左右抖。
          */}
          <Text testID="selection-count" style={styles.count} numberOfLines={1}>
            <Text style={styles.countNumber}>{count}</Text>
            {` 项已选`}
          </Text>
        </FrostedPanel>

        <FrostedPanel
          testID="selection-exit-glass"
          radius={theme.dock.height / 2}
          tint={theme.color.dockGlass}
          style={styles.exit}
        >
          <HapticPressable
            testID="selection-exit"
            accessibilityRole="button"
            accessibilityLabel="取消选择，退出多选"
            onPress={onExit}
            style={({ pressed }) => [
              styles.exitHit,
              pressed && styles.exitPressed,
            ]}
          >
            {/*
              用字体字形画叉，不用 Icon 的两根旋转细条：旋转的 View 在
              Android 上会被 elevation 的阴影层带出一圈多边形边（真机看到的是
              「一个白八角形里一个叉」）。字体字形没有这个副作用，粗细也更匀。
            */}
            <IconGlyph
              name="close"
              size={20}
              color={theme.color.textSecondary}
            />
          </HapticPressable>
        </FrostedPanel>
      </View>
    </View>
  );
}

const makeStyles = (theme: Theme) =>
  StyleSheet.create({
    // 与 BottomTabs 同一条基准线：容器透明，只有胶囊浮在内容上
    root: { alignItems: 'center', backgroundColor: 'transparent' },
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.space.gap,
      // 与原型一致：编辑条左右各留 34，比导航胶囊略窄一档
      paddingHorizontal: 30,
      alignSelf: 'stretch',
    },
    bar: {
      flex: 1,
      flexDirection: 'row',
      alignItems: 'center',
      height: theme.dock.height,
      paddingHorizontal: theme.dock.padding,
      /*
        形状与布局；底色、描边、阴影、模糊都由 FrostedPanel 负责。
        这里再写一遍会与 dock 的材质慢慢走样（两处各改一半）。
      */
    },
    // 同 BottomTabs 的顶部高光：半透明底在浅色页面上需要一道亮线交代边界
    sheen: {
      position: 'absolute',
      left: theme.radius.pill,
      right: theme.radius.pill,
      top: 0,
      height: StyleSheet.hairlineWidth * 2,
      borderRadius: theme.radius.pill,
      backgroundColor:
        theme.mode === 'dark'
          ? 'rgba(255,255,255,0.22)'
          : 'rgba(255,255,255,0.75)',
    },
    /*
      图标在上、文字在下：与底部导航的两个 tab 同一套语言
      （图标 22 / 文字 11），用户不用在两套排法之间切换。
      宽度取 54，两个按钮共 108，右侧仍留得下「N 项已选」。
    */
    action: {
      width: 54,
      height: theme.dock.height - theme.dock.padding * 2,
      alignItems: 'center',
      justifyContent: 'center',
      // 图标与文字只留 3：Android 的文本盒子本身还带上下留白，再大就散了
      gap: 3,
      borderRadius: theme.radius.pill,
    },
    actionLabel: {
      ...theme.typography.label,
      // 关掉字体默认的上下留白，否则文字会被推到胶囊底边外
      includeFontPadding: false,
    },
    actionPressed: { backgroundColor: theme.color.bgPressed },
    actionDangerPressed: { backgroundColor: theme.color.dangerBg },
    actionDisabled: { opacity: 0.32 },
    count: {
      flex: 1,
      minWidth: 0,
      textAlign: 'center',
      ...theme.typography.description,
      color: theme.color.textSecondary,
    },
    countNumber: {
      ...theme.typography.label,
      color: theme.color.text,
    },
    exit: {
      // 与胶囊等高：两个控件顶端齐平，不会一大一小
      width: theme.dock.height,
      height: theme.dock.height,
      /*
        形状与胶囊不同，材质相同（都由 FrostedPanel 画）。
        不再自己写 borderRadius：圆角半径由 FrostedPanel 的 radius 参数决定，
        这里再写一遍只是重复。
      */
    },
    /*
      点击层铺满整个圆：图标与背景都在这颗按钮里，
      命中区不能只覆盖那 20dp 的字形，否则手指常常点空。
    */
    exitHit: {
      ...StyleSheet.absoluteFillObject,
      alignItems: 'center',
      justifyContent: 'center',
      borderRadius: theme.dock.height / 2,
    },
    exitPressed: { backgroundColor: theme.color.bgPressed },
  });

export default SelectionBar;

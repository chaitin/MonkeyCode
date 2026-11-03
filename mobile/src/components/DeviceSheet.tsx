/**
 * [INPUT]: 依赖 store/devices 的设备目录、lib/device-groups 的分组规则与主题 token。
 * [OUTPUT]: 设备切换底部 sheet（原型 04）：标题 + 说明 + 在线 / 离线 / 未开启远程访问三组。
 * [POS]: 任务页头部设备 chip 的落点；替代原来的 HeaderMenu 下拉（DevicePicker）。
 * [PROTOCOL]: 只用 availability === 'available' 的行可点；分组规则见 src/lib/device-groups.ts。
 */

import React, { useEffect, useMemo, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { HapticPressable } from '../ui/HapticPressable';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { groupDevices } from '../lib/device-groups';
import { useDevices } from '../store/devices';
import type { DeviceAvailability, DeviceEntry } from '../types';
import { Icon } from '../ui/Icon';
import { monoFont, type Theme } from '../ui/theme';
import { useStyles, useTheme } from '../ui/ThemeProvider';
import { useReportSheetHeight } from '../ui/sheet-height';

export interface DeviceSheetProps {
  /** 当前设备；sheet 里打勾 */
  machineId?: string;
  onSelect(machineId: string): void;
  onClose(): void;
}

/** 不可用原因的文案。与分组标题是两回事：组说「这批设备怎么了」，行说「这一台怎么了」。 */
const STATUS_TEXT: Record<DeviceAvailability, string> = {
  available: '在线',
  offline: '离线',
  revoked: '已撤销',
  remote_disabled: '未开启远程访问',
  no_execution: '不支持远程执行',
  incompatible: '版本不兼容',
};

/**
 * 平台标识 → 展示名。
 *
 * 服务端下发的是 node 的 `process.platform`（darwin / win32 / linux），
 * 直接显示给用户读起来像错误码；认不出的原样展示，不做兜底猜测。
 */
const PLATFORM_TEXT: Record<string, string> = {
  darwin: 'macOS',
  macos: 'macOS',
  osx: 'macOS',
  win32: 'Windows',
  windows: 'Windows',
  linux: 'Linux',
  harmonyos: 'HarmonyOS',
  ohos: 'HarmonyOS',
};

/** 行副标题：`平台 · 状态描述`。 */
function metaText(device: DeviceEntry): string {
  const platform = device.platform
    ? PLATFORM_TEXT[device.platform.toLowerCase()] ?? device.platform
    : '未知系统';
  return `${platform} · ${STATUS_TEXT[device.availability]}`;
}

/**
 * 设备切换弹层的内容。
 *
 * 进出场由 native-stack 的 formSheet 负责（T27）：这一层不再自带 Modal 与
 * 上滑动画，只画「头部 + 分组 + 行」。挂载即订阅设备目录——弹层只在打开时
 * 被路由渲染，收起就卸载，不会让每个页面都白白轮询。
 */
export function DeviceSheet({
  machineId,
  onSelect,
  onClose,
}: DeviceSheetProps): React.JSX.Element {
  const theme = useTheme();
  const styles = useStyles(makeStyles);
  const insets = useSafeAreaInsets();
  const { devices } = useDevices();
  /*
    自然高度 = 头部 + 列表内容。

    外层弹层面板要「内容多高就多高、最多 60% 屏高」，但 ScrollView 在
    自动高度父级里量不出高度（实测面板被压成 0.33dp），只能由内容自己报。
  */
  const reportHeight = useReportSheetHeight();
  const [headHeight, setHeadHeight] = useState(0);
  const [contentHeight, setContentHeight] = useState(0);
  useEffect(() => {
    if (headHeight <= 0 || contentHeight <= 0) return;
    reportHeight(headHeight + contentHeight);
  }, [contentHeight, headHeight, reportHeight]);

  // 分组与组内排序都在 lib 里做，这里只负责渲染
  const groups = useMemo(() => groupDevices(devices), [devices]);

  return (
    <View style={styles.panel} testID="device-sheet">
      <View style={styles.head} onLayout={event => setHeadHeight(event.nativeEvent.layout.height)}>
        <View style={styles.headText}>
          <Text style={styles.title}>切换设备</Text>
          <Text style={styles.description}>
            任务在所选设备上执行，切换后会话列表随之更新。
          </Text>
        </View>
        <HapticPressable
          accessibilityRole="button"
          accessibilityLabel="关闭"
          testID="device-sheet-close"
          hitSlop={8}
          onPress={onClose}
          style={({ pressed }) => [styles.close, pressed && styles.pressed]}>
          <Icon name="close" size={14} color={theme.color.textMuted} />
        </HapticPressable>
      </View>

      <ScrollView
        style={styles.scroll}
        contentContainerStyle={[
          styles.scrollBody,
          { paddingBottom: theme.space.lg * 2 + insets.bottom },
        ]}
        onContentSizeChange={(_w, h) => setContentHeight(h)}
        keyboardShouldPersistTaps="handled">
        {devices.length === 0 ? (
          <Text style={styles.empty} testID="device-sheet-empty">
            还没有设备 · 在电脑上安装并登录 MonkeyAI 后会自动出现在这里
          </Text>
        ) : null}

        {groups.map(group => (
          <View
            key={group.kind}
            style={styles.groupBlock}
            testID={`device-sheet-block-${group.kind}`}>
            <View
              style={styles.groupLabel}
              testID={`device-sheet-group-${group.kind}`}
              pointerEvents="none">
              <Text style={styles.groupTitle}>{group.title}</Text>
              <Text style={styles.groupCount}>{group.caption}</Text>
            </View>

            <View style={styles.group}>
              {group.devices.map((device, index) => (
                <DeviceRow
                  key={device.machineId}
                  device={device}
                  current={device.machineId === machineId}
                  first={index === 0}
                  onSelect={onSelect}
                />
              ))}
            </View>
          </View>
        ))}
      </ScrollView>
    </View>
  );
}

interface DeviceRowProps {
  device: DeviceEntry;
  current: boolean;
  /** 组内第一行不画分隔线 */
  first: boolean;
  onSelect(machineId: string): void;
}

/**
 * 一行设备。
 *
 * 只有真的能连上的设备才可点：其余行虽然保留在列表里（用户要能看见「我有这台机器」），
 * 但灰掉并且不用 Pressable——禁用态的 Pressable 仍会参与 responder 协商，
 * 手指按在上面时外层 ScrollView 收不到滚动（真机复现过）。
 */
function DeviceRow({
  device,
  current,
  first,
  onSelect,
}: DeviceRowProps): React.JSX.Element {
  const theme = useTheme();
  const styles = useStyles(makeStyles);
  const selectable = device.availability === 'available';

  const content = (
    <>
      <View style={[styles.icon, current && styles.iconCurrent]}>
        <Icon
          name="server"
          size={16}
          color={current ? theme.color.text : theme.color.textSecondary}
        />
      </View>

      <View style={styles.body}>
        <Text numberOfLines={1} style={styles.name}>
          {device.displayName || device.machineId}
        </Text>
        <View style={styles.meta}>
          <View
            style={[
              styles.dot,
              { backgroundColor: dotColorFor(theme, device.availability) },
            ]}
          />
          <Text numberOfLines={1} style={styles.metaText}>
            {metaText(device)}
          </Text>
        </View>
      </View>

      <View style={[styles.radio, current && styles.radioCurrent]}>
        {current ? (
          <Icon name="check" size={11} color={theme.color.primaryForeground} />
        ) : null}
      </View>
    </>
  );

  if (!selectable) {
    return (
      <View
        testID={`device-sheet-item-${device.machineId}`}
        accessibilityRole="text"
        accessibilityLabel={`${device.displayName || device.machineId}（${metaText(device)}，不可选择）`}
        accessibilityState={{ selected: current, disabled: true }}
        style={[styles.row, !first && styles.rowDivider, styles.rowDisabled]}>
        {content}
      </View>
    );
  }

  return (
    <HapticPressable
      testID={`device-sheet-item-${device.machineId}`}
      accessibilityRole="radio"
      accessibilityLabel={`切换到 ${device.displayName || device.machineId}`}
      accessibilityState={{ selected: current, disabled: false }}
      onPress={() => onSelect(device.machineId)}
      style={({ pressed }) => [
        styles.row,
        !first && styles.rowDivider,
        pressed && styles.rowPressed,
      ]}>
      {content}
    </HapticPressable>
  );
}

/**
 * 状态点颜色。
 *
 * 按分组取色，而不是按每一种 availability 各配一色：
 * 同一组里出现两种深浅不同的点，会让「组」这件事看起来像出了 bug。
 * 「未开启远程访问 / 已撤销 / 不支持远程执行」都是要用户去处理的，用警示色；
 * 「离线 / 版本不兼容」用灰点——设备当下不可用，不需要人立刻做什么。
 */
function dotColorFor(theme: Theme, availability: DeviceAvailability): string {
  switch (availability) {
    case 'available':
      return theme.color.online;
    case 'remote_disabled':
    case 'revoked':
    case 'no_execution':
      return theme.color.warning;
    default:
      return theme.color.offline;
  }
}

const makeStyles = (theme: Theme) => StyleSheet.create({
  /* 面板由原生 sheet 承载，内容铺满即可；设备多时在面板内滚动 */
  /*
    根面板不要 flex:1。

    flex:1 = flexBasis 0%：父级高度由内容决定时，basis 0 会把整块压成 0 高
    （真机实测：弹层只剩遮罩，面板整个消失）。flexShrink 1 + 自动 basis
    才是「有多高算多高，超了再缩」，配合外层 maxHeight 就是内容自适应。
  */
  panel: { flexShrink: 1 },
  head: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: theme.space.gap,
    paddingTop: theme.space.md - 2,
    paddingHorizontal: theme.space.md + 4,
    paddingBottom: theme.space.gap,
  },
  headText: { flex: 1 },
  title: {
    fontSize: theme.font.title,
    fontWeight: theme.weight.semibold,
    letterSpacing: -0.4,
    color: theme.color.text,
  },
  description: {
    marginTop: theme.space.xs + 1,
    fontSize: theme.font.tiny,
    lineHeight: theme.lineHeight.caption,
    color: theme.color.textMuted,
  },
  close: {
    alignItems: 'center',
    justifyContent: 'center',
    width: 30,
    height: 30,
    borderRadius: theme.radius.md,
    backgroundColor: theme.color.bgPressed,
  },
  pressed: { opacity: 0.6 },

  // 同理：内容比上限矮时按内容高，超了才收缩并滚动
  scroll: { flexShrink: 1 },
  scrollBody: {
    paddingHorizontal: theme.space.gap + 2,
  },
  empty: {
    paddingHorizontal: theme.space.xs,
    paddingVertical: theme.space.lg,
    fontSize: theme.font.caption,
    lineHeight: theme.lineHeight.caption,
    color: theme.color.textMuted,
  },

  groupBlock: { marginBottom: theme.space.md },
  groupLabel: {
    flexDirection: 'row',
    alignItems: 'baseline',
    justifyContent: 'space-between',
    paddingTop: theme.space.sm + 2,
    paddingHorizontal: theme.space.sm - 2,
    paddingBottom: theme.space.sm,
  },
  groupTitle: {
    fontSize: theme.font.micro,
    fontWeight: theme.weight.medium,
    letterSpacing: 0.7,
    color: theme.color.textMuted,
  },
  groupCount: {
    fontFamily: monoFont,
    fontSize: theme.font.micro,
    color: theme.color.textMuted,
  },
  group: {
    borderRadius: theme.radius.card,
    backgroundColor: theme.color.card,
    overflow: 'hidden',
  },

  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.gap - 1,
    padding: theme.space.gap + 1,
  },
  rowDivider: {
    borderTopWidth: theme.hairline,
    borderTopColor: theme.color.border,
  },
  rowPressed: { backgroundColor: theme.color.cardPressed },
  rowDisabled: { opacity: 0.55 },
  icon: {
    alignItems: 'center',
    justifyContent: 'center',
    width: 34,
    height: 34,
    borderRadius: theme.radius.md + 1,
    borderWidth: theme.hairline,
    borderColor: theme.color.border,
    backgroundColor: theme.color.bgSubtle,
  },
  iconCurrent: {
    borderColor: 'transparent',
    backgroundColor: theme.color.borderStrong,
  },
  body: { flex: 1 },
  name: {
    fontSize: theme.font.rowTitle,
    fontWeight: theme.weight.medium,
    letterSpacing: -0.15,
    color: theme.color.text,
  },
  meta: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.sm - 2,
    marginTop: 3,
  },
  dot: { width: 5, height: 5, borderRadius: theme.radius.pill },
  metaText: { flexShrink: 1, fontSize: theme.font.meta, color: theme.color.textMuted },
  radio: {
    alignItems: 'center',
    justifyContent: 'center',
    width: 19,
    height: 19,
    borderRadius: theme.radius.pill,
    borderWidth: theme.hairline * 1.5,
    borderColor: theme.color.borderStrong,
    backgroundColor: 'transparent',
  },
  radioCurrent: {
    borderColor: 'transparent',
    backgroundColor: theme.color.primary,
  },
});

export default DeviceSheet;

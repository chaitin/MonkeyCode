/**
 * [INPUT]: 依赖 store/devices 的设备目录、lib/device-groups 的分组规则与主题 token。
 * [OUTPUT]: 设备切换底部 sheet（原型 04）：标题 + 说明 + 在线 / 离线 / 未开启远程访问三组。
 * [POS]: 任务页头部设备 chip 的落点；替代原来的 HeaderMenu 下拉（DevicePicker）。
 * [PROTOCOL]: 仅展示支持执行的设备，availability === 'available' 的行可点；分组规则见 src/lib/device-groups.ts。
 */

import React, { useMemo } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { HapticPressable } from '../ui/HapticPressable';

import { groupDevices } from '../lib/device-groups';
import { devicePlatformName } from '../lib/device-platform';
import { DevicePlatformIcon } from './DevicePlatformIcon';
import { useDevices } from '../store/devices';
import type { DeviceAvailability, DeviceEntry } from '../types';
import { type Theme } from '../ui/theme';
import { useStyles, useTheme } from '../ui/ThemeProvider';
import { SheetContent } from './SheetContent';
import { SheetSelectionIndicator } from './SheetControls';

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

/** 行副标题：`平台 · 状态描述`。 */
function metaText(device: DeviceEntry): string {
  return `${devicePlatformName(device.platform)} · ${
    STATUS_TEXT[device.availability]
  }`;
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
  const styles = useStyles(makeStyles);
  const { devices } = useDevices();
  // 分组与组内排序都在 lib 里做，这里只负责渲染
  const groups = useMemo(() => groupDevices(devices), [devices]);

  return (
    <SheetContent
      testID="device-sheet"
      title="切换设备"
      description="任务在所选设备上执行，切换后会话列表随之更新。"
      closeTestID="device-sheet-close"
      onClose={onClose}
    >
      {groups.length === 0 ? (
        <Text style={styles.empty} testID="device-sheet-empty">
          还没有可执行设备 · 在电脑上安装并登录 MonkeyAI 后会自动出现在这里
        </Text>
      ) : null}

      {groups.map((group, groupIndex) => (
        <View
          key={group.kind}
          style={[
            styles.groupBlock,
            groupIndex === groups.length - 1 && styles.lastGroup,
          ]}
          testID={`device-sheet-block-${group.kind}`}
        >
          <View
            style={styles.groupLabel}
            testID={`device-sheet-group-${group.kind}`}
            pointerEvents="none"
          >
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
    </SheetContent>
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
        <DevicePlatformIcon
          platform={device.platform}
          size={18}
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

      <SheetSelectionIndicator
        selected={current}
        checkTestID={`device-sheet-check-${device.machineId}`}
      />
    </>
  );

  if (!selectable) {
    return (
      <View
        testID={`device-sheet-item-${device.machineId}`}
        accessibilityRole="text"
        accessibilityLabel={`${
          device.displayName || device.machineId
        }（${metaText(device)}，不可选择）`}
        accessibilityState={{ selected: current, disabled: true }}
        style={[styles.row, !first && styles.rowDivider, styles.rowDisabled]}
      >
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
      ]}
    >
      {content}
    </HapticPressable>
  );
}

/**
 * 状态点颜色。
 *
 * 按分组取色，而不是按每一种 availability 各配一色：
 * 同一组里出现两种深浅不同的点，会让「组」这件事看起来像出了 bug。
 * 「未开启远程访问 / 已撤销」要用户去电脑上处理，用警示色；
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

const makeStyles = (theme: Theme) =>
  StyleSheet.create({
    empty: {
      paddingHorizontal: theme.space.xs,
      paddingVertical: theme.space.lg,
      ...theme.typography.description,
      color: theme.color.textMuted,
    },

    groupBlock: { marginBottom: theme.space.gap },
    lastGroup: { marginBottom: 0 },
    groupLabel: {
      flexDirection: 'row',
      alignItems: 'baseline',
      justifyContent: 'space-between',
      paddingTop: theme.space.sm,
      paddingHorizontal: theme.space.sm - 2,
      paddingBottom: theme.space.sm - theme.space.xxs,
    },
    groupTitle: {
      ...theme.typography.section,
      color: theme.color.textMuted,
    },
    groupCount: {
      ...theme.typography.caption,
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
      minHeight: 54,
      paddingHorizontal: theme.space.gap,
      paddingVertical: theme.space.sm + theme.space.xxs,
    },
    rowDivider: {
      borderTopWidth: 0,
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
      ...theme.typography.listTitle,
      color: theme.color.text,
    },
    meta: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.space.sm - 2,
      marginTop: 3,
    },
    dot: { width: 5, height: 5, borderRadius: theme.radius.pill },
    metaText: {
      flexShrink: 1,
      ...theme.typography.caption,
      color: theme.color.textMuted,
    },
  });

export default DeviceSheet;

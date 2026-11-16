/**
 * [INPUT]: 依赖排队消息列表（store/chat 的 QueuedMessage）、Icon 与主题 token。
 * [OUTPUT]: 输入框上方的「排队待发」清单：每条一行，序号 + 正文 + 上移 / 下移 / 立即发送 / 撤销。
 * [POS]: 对话页 Composer 的附件条之上；只在有排队消息时出现。
 * [PROTOCOL]: 队列由服务端持有（`_monkeyai/session/queue`），这里只是镜像；
 *             四个动作都走服务端（remove / move / sendNow），不能只改界面——
 *             只改界面的话，下次读快照服务端状态会把改动顶回来。
 *             内容由 store/chat 主动 get 与 `queueChanged` 通知对齐。
 */

import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { HapticPressable } from '../ui/HapticPressable';

import type { QueuedMessage } from '../store/chat';
import { Icon } from '../ui/Icon';
import { type Theme } from '../ui/theme';
import { useStyles, useTheme } from '../ui/ThemeProvider';
import { t } from '../i18n';

export interface QueuedBarProps {
  /** 排队消息；缺省按空处理，调用方不必为「没有队列」多写一层判断 */
  items?: QueuedMessage[];
  /** 服务端暂停（占位存不上时会停住）：给出解释，避免用户以为卡死了 */
  paused?: boolean;
  onRemove(id: string): void;
  onMove(id: string, direction: 'up' | 'down'): void;
  /** 立即发送这一条：本轮还在跑时就是插进这一轮 */
  onSendNow(id: string): void;
}

export function QueuedBar({
  items,
  paused = false,
  onRemove,
  onMove,
  onSendNow,
}: QueuedBarProps): React.JSX.Element | null {
  const theme = useTheme();
  const styles = useStyles(makeStyles);
  if (!items || items.length === 0) return null;

  return (
    <View style={styles.bar} testID="queued-bar">
      <Text style={styles.head}>
        {paused
          ? t('uiX.queuedPaused', { count: items.length })
          : t('c7.queued', { count: items.length })}
      </Text>
      {items.map((item, index) => {
        const first = index === 0;
        const last = index === items.length - 1;
        return (
          <View
            key={item.id}
            style={styles.row}
            testID={`queued-item-${item.id}`}
          >
            <Text style={styles.order}>{`${index + 1}`}</Text>
            {item.attachments.length > 0 ? (
              <Icon
                name="file"
                size={11}
                color={theme.color.textFaint}
                strokeWidth={1.8}
              />
            ) : null}
            <Text numberOfLines={1} style={styles.text}>
              {item.text}
            </Text>

            <RowAction
              testID={`queued-up-${item.id}`}
              label={t('uiX.moveUp', { text: item.text })}
              icon="chevron-up"
              disabled={first}
              onPress={() => onMove(item.id, 'up')}
            />
            <RowAction
              testID={`queued-down-${item.id}`}
              label={t('uiX.moveDown', { text: item.text })}
              icon="chevron-down"
              disabled={last}
              onPress={() => onMove(item.id, 'down')}
            />
            <RowAction
              testID={`queued-send-now-${item.id}`}
              label={t('uiX.sendNow', { text: item.text })}
              icon="arrow-up"
              onPress={() => onSendNow(item.id)}
            />
            <RowAction
              testID={`queued-remove-${item.id}`}
              label={t('uiX.revokeQueued', { text: item.text })}
              icon="close"
              onPress={() => onRemove(item.id)}
            />
          </View>
        );
      })}
      <Text style={styles.hint}>
        {t('vx.queueOrderHint')}
      </Text>
    </View>
  );
}

function RowAction({
  testID,
  label,
  icon,
  disabled = false,
  onPress,
}: {
  testID: string;
  label: string;
  icon: 'chevron-up' | 'chevron-down' | 'arrow-up' | 'close';
  disabled?: boolean;
  onPress(): void;
}): React.JSX.Element {
  const theme = useTheme();
  const styles = useStyles(makeStyles);
  return (
    <HapticPressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      testID={testID}
      disabled={disabled}
      onPress={onPress}
      hitSlop={4}
      style={({ pressed }) => [
        styles.action,
        disabled && styles.actionOff,
        pressed && styles.pressed,
      ]}
    >
      <Icon
        name={icon}
        size={12}
        color={disabled ? theme.color.textFaint : theme.color.textMuted}
        strokeWidth={2}
      />
    </HapticPressable>
  );
}

const makeStyles = (theme: Theme) =>
  StyleSheet.create({
    bar: {
      gap: 4,
      marginBottom: theme.space.sm,
    },
    head: {
      ...theme.typography.section,
      color: theme.color.textMuted,
    },
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      paddingHorizontal: theme.space.gap,
      paddingVertical: 6,
      borderRadius: theme.radius.md,
      backgroundColor: theme.color.bgSubtle,
      borderWidth: theme.hairline,
      borderColor: theme.color.border,
    },
    order: {
      ...theme.typography.caption,
      color: theme.color.textFaint,
    },
    text: {
      flex: 1,
      ...theme.typography.description,
      color: theme.color.textSecondary,
    },
    action: {
      width: 22,
      height: 22,
      alignItems: 'center',
      justifyContent: 'center',
    },
    actionOff: { opacity: 0.35 },
    hint: {
      ...theme.typography.caption,
      color: theme.color.textFaint,
    },
    pressed: { opacity: 0.6 },
  });

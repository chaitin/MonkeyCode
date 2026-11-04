/**
 * [INPUT]: 依赖排队消息列表（store/chat 的 QueuedMessage）、Icon 与主题 token。
 * [OUTPUT]: 输入框上方的一行「排队待发」清单：每条一行文字 + 右侧撤销按钮。
 * [POS]: 对话页 Composer 的附件条之上；只在有排队消息时出现。
 * [PROTOCOL]: 队列由服务端持有（`_monkeyai/session/queue`），这里只是镜像；
 *             撤销走 queueRemove，不能只从界面删掉——那样消息照样会发出去。
 */

import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { HapticPressable } from '../ui/HapticPressable';

import type { QueuedMessage } from '../store/chat';
import { Icon } from '../ui/Icon';
import { type Theme } from '../ui/theme';
import { useStyles, useTheme } from '../ui/ThemeProvider';

export interface QueuedBarProps {
  /** 排队消息；缺省按空处理，调用方不必为「没有队列」多写一层判断 */
  items?: QueuedMessage[];
  onRemove(id: string): void;
}

export function QueuedBar({
  items,
  onRemove,
}: QueuedBarProps): React.JSX.Element | null {
  const theme = useTheme();
  const styles = useStyles(makeStyles);
  if (!items || items.length === 0) return null;

  return (
    <View style={styles.bar} testID="queued-bar">
      <Text style={styles.head}>{`排队中 · ${items.length} 条`}</Text>
      {items.map((item, index) => (
        <View
          key={item.id}
          style={styles.row}
          testID={`queued-item-${item.id}`}
        >
          <Text style={styles.order}>{`${index + 1}`}</Text>
          <Text numberOfLines={1} style={styles.text}>
            {item.text}
          </Text>
          <HapticPressable
            accessibilityRole="button"
            accessibilityLabel={`撤销排队消息：${item.text}`}
            testID={`queued-remove-${item.id}`}
            onPress={() => onRemove(item.id)}
            hitSlop={6}
            style={({ pressed }) => [styles.remove, pressed && styles.pressed]}
          >
            <Icon
              name="close"
              size={11}
              color={theme.color.textMuted}
              strokeWidth={2}
            />
          </HapticPressable>
        </View>
      ))}
    </View>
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
      gap: 8,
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
    remove: {
      width: 18,
      height: 18,
      alignItems: 'center',
      justifyContent: 'center',
    },
    pressed: { opacity: 0.6 },
  });

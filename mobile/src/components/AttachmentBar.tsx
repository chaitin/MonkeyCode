/**
 * [INPUT]: 依赖 PendingAttachment 模型、Icon 与主题 token、error-text 的失败文案。
 * [OUTPUT]: 输入框上方的附件条：文件名、大小或上传百分比、删除按钮、失败原因。
 * [POS]: 对话页与新建任务页共用的附件展示；不发起上传，只画传入的列表。
 * [PROTOCOL]: 进度由调用方按上传事件更新；done 之后不再显示百分比。
 */

import React from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { HapticPressable } from '../ui/HapticPressable';

import { errorTextOf } from '../lib/error-text';
import { formatBytes, type PendingAttachment } from '../upload/attachments';
import { Icon } from '../ui/Icon';
import { type Theme } from '../ui/theme';
import { useStyles, useTheme } from '../ui/ThemeProvider';

export interface AttachmentBarProps {
  items: PendingAttachment[];
  onRemove(key: string): void;
  /** 上传中不允许删改，避免传完的文件没有归属 */
  disabled?: boolean;
}

/** 附件状态副标题。 */
export function attachmentMeta(item: PendingAttachment): string {
  if (item.state === 'failed') {
    return errorTextOf(item.error ?? 'upload_transfer_failed');
  }
  if (item.state === 'uploading') {
    return `上传中 ${Math.round(item.progress * 100)}%`;
  }
  if (item.state === 'done') return `${formatBytes(item.size)} · 已附加`;
  return formatBytes(item.size);
}

export function AttachmentBar({
  items,
  onRemove,
  disabled = false,
}: AttachmentBarProps): React.JSX.Element | null {
  const theme = useTheme();
  const styles = useStyles(makeStyles);
  if (items.length === 0) return null;

  return (
    <ScrollView
      testID="attachment-bar"
      horizontal
      showsHorizontalScrollIndicator={false}
      keyboardShouldPersistTaps="handled"
      style={styles.bar}
      contentContainerStyle={styles.barContent}
    >
      {items.map(item => {
        const failed = item.state === 'failed';
        return (
          <View
            key={item.key}
            testID={`attachment-item-${item.key}`}
            style={[styles.item, failed && styles.itemFailed]}
          >
            <View style={styles.iconSlot}>
              <Icon
                name={item.state === 'done' ? 'check' : 'file'}
                size={13}
                color={failed ? theme.color.danger : theme.color.textMuted}
                strokeWidth={1.6}
              />
            </View>
            <View style={styles.body}>
              <Text numberOfLines={1} style={styles.name}>
                {item.name}
              </Text>
              <Text
                numberOfLines={1}
                style={[styles.meta, failed && styles.metaFailed]}
              >
                {attachmentMeta(item)}
              </Text>
            </View>
            <HapticPressable
              accessibilityRole="button"
              accessibilityLabel={`移除附件 ${item.name}`}
              testID={`attachment-remove-${item.key}`}
              disabled={disabled || item.state === 'uploading'}
              onPress={() => onRemove(item.key)}
              hitSlop={6}
              style={({ pressed }) => [
                styles.remove,
                pressed && styles.removePressed,
              ]}
            >
              <Icon name="close" size={11} color={theme.color.textFaint} />
            </HapticPressable>
          </View>
        );
      })}
    </ScrollView>
  );
}

const makeStyles = (theme: Theme) =>
  StyleSheet.create({
    bar: { flexGrow: 0, marginBottom: theme.space.xs },
    barContent: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.space.xs + 2,
      paddingVertical: 1,
      paddingRight: theme.space.xs,
    },
    item: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.space.xs + 2,
      maxWidth: 220,
      paddingVertical: theme.space.xs + 1,
      paddingHorizontal: theme.space.sm,
      borderRadius: theme.radius.md,
      backgroundColor: theme.color.bgPressed,
      borderWidth: theme.hairline,
      borderColor: theme.color.border,
    },
    itemFailed: {
      backgroundColor: theme.color.dangerBg,
      borderColor: theme.color.danger,
    },
    iconSlot: { width: 16, alignItems: 'center' },
    body: { flexShrink: 1, minWidth: 0 },
    name: {
      ...theme.typography.description,
      color: theme.color.text,
    },
    meta: {
      marginTop: 1,
      ...theme.typography.caption,
      color: theme.color.textMuted,
    },
    metaFailed: { color: theme.color.danger },
    remove: {
      width: 20,
      height: 20,
      borderRadius: theme.radius.sm,
      alignItems: 'center',
      justifyContent: 'center',
    },
    removePressed: { backgroundColor: theme.color.bgSubtle },
  });

export default AttachmentBar;

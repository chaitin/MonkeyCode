/**
 * [INPUT]: 依赖 PendingAttachment 模型、Icon 与主题 token、error-text 的失败文案、
 *          ui/app-design 的输入卡圆角。
 * [OUTPUT]: 输入框上方的附件条：文件名、大小或上传百分比、删除按钮、失败原因。
 * [POS]: 对话页与新建任务页共用的附件展示；不发起上传，只画传入的列表。
 * [PROTOCOL]:
 *   1. 进度由调用方按上传事件更新；done 之后不再显示百分比。
 *   2. 卡片圆角跟随输入卡（T10）。输入卡的圆角是 24（收起）/ 32（展开）之间的
 *      动画值，这里直接消费同一个 SharedValue，不再写死 theme.radius.md——
 *      固定 10 的卡片贴在 32 的输入框里就是「两套组件」。不在输入卡里时
 *      （例如别处复用）退回 theme.radius.md。
 */

import React from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import Animated, {
  useAnimatedStyle,
  type SharedValue,
} from 'react-native-reanimated';
import { HapticPressable } from '../ui/HapticPressable';
import { useComposerRadius } from '../ui/app-design';

import { errorTextOf } from '../lib/error-text';
import { formatBytes, type PendingAttachment } from '../upload/attachments';
import { Icon } from '../ui/Icon';
import { type Theme } from '../ui/theme';
import { useStyles, useTheme } from '../ui/ThemeProvider';
import { t } from '../i18n';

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
    return t('c3.uploadingPct', { percent: Math.round(item.progress * 100) });
  }
  if (item.state === 'done') return `${formatBytes(item.size)} · ${t('c3.attached')}`;
  return formatBytes(item.size);
}

export function AttachmentBar({
  items,
  onRemove,
  disabled = false,
}: AttachmentBarProps): React.JSX.Element | null {
  const styles = useStyles(makeStyles);
  const radius = useComposerRadius();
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
      {items.map(item => (
        <AttachmentCard
          key={item.key}
          item={item}
          radius={radius}
          disabled={disabled}
          onRemove={onRemove}
        />
      ))}
    </ScrollView>
  );
}

/**
 * 一张附件卡片。
 *
 * 单独成组件是因为圆角要用 useAnimatedStyle——它是 hook，不能写在 map 里。
 */
function AttachmentCard({
  item,
  radius,
  disabled,
  onRemove,
}: {
  item: PendingAttachment;
  radius: SharedValue<number> | null;
  disabled: boolean;
  onRemove(key: string): void;
}): React.JSX.Element {
  const theme = useTheme();
  const styles = useStyles(makeStyles);
  const failed = item.state === 'failed';
  /*
    跟随输入卡时整卡取同一个圆角值；不在输入卡里就退回原先的 theme.radius.md，
    保证其它复用点（例如以后在别处展示待传文件）不会变成直角。
  */
  const followRadius = useAnimatedStyle(() => ({
    borderRadius: radius?.value ?? theme.radius.md,
  }));

  return (
    <Animated.View
      testID={`attachment-item-${item.key}`}
      style={[
        styles.item,
        failed && styles.itemFailed,
        radius ? followRadius : null,
      ]}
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
        accessibilityLabel={t('c3.removeAttachment', { name: item.name })}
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
    </Animated.View>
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
      borderCurve: 'continuous',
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

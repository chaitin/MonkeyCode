/**
 * [INPUT]: 依赖 src/lib/error-text 的码表、主题 token 与 Icon。
 * [OUTPUT]: 一条可读的错误记录：图标 + 中文说明 + 「详情」展开后的引擎原文（可复制）。
 * [POS]: 聊天正文里 error part 的唯一渲染点；排队/发送等页面级错误仍走各自的提示条。
 * [PROTOCOL]: 原因码由执行设备归一（engine_* / upstream_* …），认不出的原文原样透传；
 *             这里不猜含义，查不到就把码放在正文里，同时始终允许展开看原文。
 */

import React, { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { describeErrorCode } from '../lib/error-text';
import { HapticPressable } from '../ui/HapticPressable';
import { Icon } from '../ui/Icon';
import { type Theme } from '../ui/theme';
import { useStyles, useTheme } from '../ui/ThemeProvider';
import { t } from '../i18n';

export interface ErrorNoticeProps {
  /** 归一后的原因码 */
  reason: string;
  /** 引擎原文；没有就不显示「详情」 */
  rawError?: string;
}

export function ErrorNotice({
  reason,
  rawError,
}: ErrorNoticeProps): React.JSX.Element {
  const theme = useTheme();
  const styles = useStyles(makeStyles);
  const [open, setOpen] = useState(false);
  const fallback = t('comp.turnFailed');
  const text = describeErrorCode(reason, fallback);
  const raw = rawError?.trim() ? rawError.trim() : undefined;
  // 认不出的码：把码留在正文里，用户报障时能念出来。
  // 不能拿中文串反推：切成外文后对不上，永远走——直接比较取到的文案是否就是兜底句。
  const known = text.message !== fallback;
  /*
    reason 有时本身就是一句人话：旧记录直接存了引擎原文（「连接超时」），
    或者原文没归一出码。这种直接显示，不要再套一层「出错了（…）」。
  */
  const plain = !/^[a-z0-9_.:-]+$/i.test(reason);
  const label = plain ? reason : known ? text.message : t('c6.errorWithReason', { reason });
  const hint = plain ? undefined : text.hint;
  /*
    「怎么办」不单独占一行：一条错误在消息流里本来就短，
    再挂一句建议会把正文顶开，连续几条错误更是刷屏。
    信息不丢——它挪进「详情」，需要的用户点开就能看到。
  */
  const expandable = Boolean(raw || hint);

  return (
    <View style={styles.wrap} testID="message-error">
      <View style={styles.line}>
        <Icon
          name="warning"
          size={12}
          color={theme.color.warning}
          strokeWidth={1.9}
        />
        <Text style={styles.message} selectable>
          {label}
        </Text>
        {expandable ? (
          <HapticPressable
            accessibilityRole="button"
            accessibilityLabel={open ? t('comp.collapseError') : t('comp.viewError')}
            accessibilityState={{ expanded: open }}
            testID="message-error-details-toggle"
            onPress={() => setOpen(value => !value)}
            hitSlop={6}
            style={({ pressed }) => [styles.toggle, pressed && styles.pressed]}
          >
            <Text style={styles.toggleText}>{open ? t('comp.collapse') : t('comp.details')}</Text>
            <Icon
              name={open ? 'chevron-up' : 'chevron-right'}
              size={11}
              color={theme.color.textMuted}
              strokeWidth={1.9}
            />
          </HapticPressable>
        ) : null}
      </View>

      {expandable && open ? (
        <View style={styles.details} testID="message-error-details">
          {hint ? <Text style={styles.hint}>{hint}</Text> : null}
          {raw ? (
            <>
              <Text style={styles.detailsLabel}>{t('comp.engineRaw')}</Text>
              <Text style={styles.raw} selectable>
                {raw}
              </Text>
            </>
          ) : null}
          {/* 已知码也给出来：报障时一句话就能定位，不用再截图正文 */}
          <Text style={styles.code}>{t('c6.errorCode', { reason })}</Text>
        </View>
      ) : null}
    </View>
  );
}

const makeStyles = (theme: Theme) =>
  StyleSheet.create({
    wrap: {
      gap: 4,
      paddingVertical: theme.space.xs,
    },
    line: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.space.xs,
    },
    message: {
      flex: 1,
      ...theme.typography.description,
      color: theme.color.textSecondary,
    },
    toggle: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 2,
      paddingVertical: 2,
    },
    toggleText: {
      ...theme.typography.caption,
      color: theme.color.textMuted,
    },
    hint: {
      ...theme.typography.caption,
      color: theme.color.textFaint,
    },
    details: {
      gap: 4,
      marginTop: 2,
      paddingHorizontal: theme.space.gap,
      paddingVertical: theme.space.sm,
      borderRadius: theme.radius.md,
      backgroundColor: theme.color.bgSubtle,
      borderWidth: theme.hairline,
      borderColor: theme.color.border,
    },
    detailsLabel: {
      ...theme.typography.caption,
      color: theme.color.textFaint,
    },
    raw: {
      ...theme.typography.code,
      color: theme.color.textSecondary,
    },
    code: {
      ...theme.typography.caption,
      color: theme.color.textFaint,
    },
    pressed: { opacity: 0.6 },
  });

/**
 * [INPUT]: 依赖主题 token、等宽字体与 hostKeyOf。
 * [OUTPUT]: 等待系统浏览器授权时的说明卡片：host + 浏览器示意 + 两段文案 + 底部声明。
 * [POS]: 登录页「等待浏览器授权」状态的内容区；不发起登录，也不持有任何凭据。
 * [PROTOCOL]: 视觉对照原型 a69385a4 的「已转到系统浏览器」提示；文案里的 host 必须跟着地址走。
 */

import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { HapticPressable } from '../ui/HapticPressable';

import { hostKeyOf } from '../lib/accounts';
import { type Theme } from '../ui/theme';
import { useStyles } from '../ui/ThemeProvider';
import { t } from '../i18n';

export interface AuthWaitCardProps {
  /** 正在登录的服务器地址，用于显示 host */
  serverUrl: string;
  /** 取消等待；不传则不渲染取消按钮 */
  onCancel?(): void;
}

export function AuthWaitCard({
  serverUrl,
  onCancel,
}: AuthWaitCardProps): React.JSX.Element {
  const styles = useStyles(makeStyles);
  // 只显示 host：协议和路径对用户没有信息量，还会把一行撑满
  const host = hostKeyOf(serverUrl) || serverUrl;

  return (
    <View style={styles.card} testID="auth-wait-card">
      <View style={styles.head}>
        <Text style={styles.kicker}>{t('c2.loginServerShort')}</Text>
        <Text numberOfLines={1} style={styles.host}>
          {host}
        </Text>
      </View>

      {/*
        浏览器窗口示意：纯装饰。
        用三条骨架线 + 顶栏模拟浏览器内容，读屏直接跳过这一块。
      */}
      <View style={styles.window} accessible={false}>
        <View style={styles.windowBar}>
          <View style={[styles.trafficDot, styles.trafficDotDim]} />
          <View style={[styles.trafficDot, styles.trafficDotFaint]} />
          <View style={styles.trafficDot} />
          <View style={styles.windowTitle} />
        </View>
        <View style={styles.windowBody}>
          <View style={[styles.line, styles.lineWide]} />
          <View style={[styles.line, styles.lineMedium]} />
          <View style={[styles.line, styles.lineShort]} />
        </View>
      </View>

      <Text style={styles.body}>
        <Text style={styles.bodyStrong}>{t('c2.openedInBrowser')}</Text>
        {t('vx.browserAuthed')}
      </Text>
      <Text style={styles.bodySecondary}>
        {t('vx.backToApp')}
      </Text>

      <View style={styles.divider} />
      <Text style={styles.footer}>
        {t('vx.providedBy', { host })}
      </Text>

      {onCancel ? (
        <HapticPressable
          accessibilityRole="button"
          accessibilityLabel={t('c2.cancelLogin')}
          testID="auth-wait-cancel"
          onPress={onCancel}
          style={({ pressed }) => [styles.cancel, pressed && styles.pressed]}
        >
          <Text style={styles.cancelText}>{t('common.cancel')}</Text>
        </HapticPressable>
      ) : null}
    </View>
  );
}

const makeStyles = (theme: Theme) =>
  StyleSheet.create({
    card: {
      paddingVertical: theme.space.md,
      paddingHorizontal: theme.space.lg - 6,
      backgroundColor: theme.color.card,
      borderRadius: theme.radius.card,
    },
    head: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.space.sm,
    },
    kicker: {
      ...theme.typography.section,
      color: theme.color.textMuted,
      flexShrink: 0,
    },
    host: {
      flexShrink: 1,
      ...theme.typography.codeCaption,
      color: theme.color.textSecondary,
    },
    window: {
      marginTop: theme.space.md,
      borderRadius: theme.radius.md,
      overflow: 'hidden',
      borderWidth: theme.hairline,
      borderColor: theme.color.border,
      backgroundColor: theme.color.bgPressed,
    },
    windowBar: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 4,
      height: 24,
      paddingHorizontal: theme.space.sm,
      borderBottomWidth: 0,
      borderBottomColor: theme.color.border,
    },
    trafficDot: {
      width: 6,
      height: 6,
      borderRadius: theme.radius.pill,
      backgroundColor: theme.color.textMuted,
    },
    trafficDotDim: { backgroundColor: theme.color.borderStrong },
    trafficDotFaint: { backgroundColor: theme.color.textFaint },
    windowTitle: {
      flex: 1,
      height: 6,
      marginLeft: theme.space.xs,
      borderRadius: theme.radius.pill,
      backgroundColor: theme.color.border,
    },
    windowBody: {
      padding: theme.space.gap,
      gap: theme.space.sm,
    },
    line: {
      height: 7,
      borderRadius: theme.radius.pill,
      backgroundColor: theme.color.border,
    },
    lineWide: { width: '72%' },
    lineMedium: { width: '54%' },
    lineShort: { width: '38%' },
    body: {
      marginTop: theme.space.md,
      ...theme.typography.description,
      color: theme.color.textSecondary,
    },
    bodyStrong: {
      ...theme.typography.emphasis,
      color: theme.color.text,
    },
    bodySecondary: {
      marginTop: theme.space.xs,
      ...theme.typography.description,
      color: theme.color.textMuted,
    },
    divider: {
      marginTop: theme.space.md,
      marginBottom: theme.space.sm,
      borderTopWidth: 0,
      borderTopColor: theme.color.border,
      borderStyle: 'dashed',
    },
    footer: {
      ...theme.typography.caption,
      color: theme.color.textFaint,
    },
    cancel: {
      marginTop: theme.space.md,
      height: 44,
      borderRadius: theme.radius.md,
      alignItems: 'center',
      justifyContent: 'center',
      borderWidth: theme.hairline,
      borderColor: theme.color.borderStrong,
    },
    cancelText: {
      ...theme.typography.label,
      color: theme.color.textSecondary,
    },
    pressed: { opacity: 0.72 },
  });

export default AuthWaitCard;

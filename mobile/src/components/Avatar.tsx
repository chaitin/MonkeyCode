/**
 * [INPUT]: 依赖 Image、avatarText 与主题 token。
 * [OUTPUT]: 圆形头像：有 avatarUrl 显示图片，否则显示反色底与反色首字。
 * [POS]: 头部、账号菜单、登录页账号列表共用的唯一头像实现。
 * [PROTOCOL]: 图片加载失败要静默回落到首字——外链头像随时可能失效。
 */

import React, { useEffect, useMemo, useState } from 'react';
import { Image, StyleSheet, Text, View } from 'react-native';

import { avatarText } from '../lib/accounts';
import { type Theme } from '../ui/theme';
import { useStyles, useTheme } from '../ui/ThemeProvider';
import { t } from '../i18n';

export interface AvatarProps {
  userName: string;
  /** 头像地址；缺失或加载失败时用姓名首字 */
  avatarUrl?: string;
  size?: number;
  /**
   * 配色。只影响「无头像图」时的首字块。
   * light / dark：与页面底色相反的姓名首字块。
   * primary：纯黑/纯白反色底（设置页身份卡）。
   *
   * primary 之前是「主题色实心底 + 反白字」，名次看着像一块色斑：
   * 主题色一变整块变成蓝/紫/土黄，比姓名还抢眼。反过来用纯黑白打底、
   * 主题色只落在首字上，色只做点缀，且在任何主题色下都读得清。
   */
  tone?: 'light' | 'dark' | 'primary';
  /** 当前账号：浅色实心底 + 深色字，表示选中 */
  highlighted?: boolean;
  testID?: string;
}

/** 字号按尺寸走：24 的头像用正文号会撑破圆。 */
function fontFor(size: number): number {
  if (size <= 24) return 10;
  if (size <= 32) return 12;
  if (size <= 40) return 14;
  return 16;
}

export function Avatar({
  userName,
  avatarUrl,
  size = 36,
  tone = 'light',
  highlighted = false,
  testID,
}: AvatarProps): React.JSX.Element {
  const styles = useStyles(makeStyles);
  const theme = useTheme();
  const [failed, setFailed] = useState(false);
  const initial = useMemo(() => avatarText(userName), [userName]);

  /*
    换账号时要把失败标记清掉，否则上一个账号的头像 404 之后，
    新账号即使有可用头像也会一直显示首字。
  */
  useEffect(() => {
    setFailed(false);
  }, [avatarUrl]);

  const showImage = Boolean(avatarUrl) && !failed;
  const box = {
    width: size,
    height: size,
    borderRadius: size / 2,
  };

  if (showImage) {
    return (
      <Image
        testID={testID ?? 'avatar-image'}
        source={{ uri: avatarUrl }}
        style={[styles.image, box, tone === 'dark' && styles.imageDark]}
        accessibilityRole="image"
        accessibilityLabel={t('c7.avatarOf', { name: userName })}
        onError={() => setFailed(true)}
      />
    );
  }

  /*
    底色分三档：
    - primary：主色实心（设置页身份卡，原型 10）
    - dark：深色主题下的次级底
    - light：浅色主题下的次级底
    文字色始终取与底色相反的一档，保证不会出现白底白字。
  */
  const solid = tone === 'primary';
  const dark = tone === 'dark' && !highlighted && !solid;

  /*
    无头像时：底色取纯黑 / 纯白，文字取主题色（primary）。

    不写 #0a0a0a / #faf9f7（页面底色）：首字块要能从页面上「浮」出来一点，
    用纯黑纯白才有这个对比；用页面同色会让它糊成一团。
  */
  const background = solid
    ? theme.mode === 'dark'
      ? styles.fallbackSolidDark
      : styles.fallbackSolidLight
    : dark
    ? styles.fallbackDark
    : styles.fallbackLight;
  const textColor = solid
    ? styles.textPrimary
    : dark
    ? styles.textDark
    : styles.textLight;

  return (
    <View
      testID={testID ?? 'avatar-initial'}
      style={[
        styles.fallback,
        box,
        background,
        highlighted && styles.fallbackHighlighted,
      ]}
    >
      <Text
        style={[
          styles.text,
          { fontSize: fontFor(size) },
          textColor,
          // 浅色实心底上的文字要翻深，否则白底白字像没加载出来
          highlighted && styles.textHighlighted,
        ]}
      >
        {initial}
      </Text>
    </View>
  );
}

const makeStyles = (theme: Theme) =>
  StyleSheet.create({
    image: { backgroundColor: theme.color.text },
    imageDark: { backgroundColor: theme.color.text },
    fallback: { alignItems: 'center', justifyContent: 'center' },
    fallbackLight: { backgroundColor: theme.color.text },
    fallbackDark: {
      backgroundColor: theme.color.text,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: theme.color.onDarkBorder,
    },
    /** 纯黑 / 纯白底：与主题色首字形成最大对比，且不随主题色变成一块色斑 */
    fallbackSolidDark: { backgroundColor: '#ffffff' },
    fallbackSolidLight: { backgroundColor: '#000000' },
    fallbackHighlighted: { backgroundColor: theme.color.onDark },
    text: { fontWeight: theme.weight.semibold },
    /** 纯黑白底上的字用主题色：色只落在首字上，做点缀 */
    textPrimary: { color: theme.mode === 'dark' ? '#000000' : '#ffffff' },
    textLight: { color: theme.color.bg },
    textDark: { color: theme.color.bg },
    textHighlighted: { color: theme.color.text },
  });

export default Avatar;

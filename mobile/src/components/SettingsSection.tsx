/**
 * [INPUT]: 依赖主题 token。
 * [OUTPUT]: 设置类页面的分组块：卡片外左上的分组标签 + 可选右侧当前值 + 一张圆角卡片。
 * [POS]: 设置页与它的所有子页共用的版式单元。原型的每一组内容都长这样——
 *        标签在卡片外面，内容整块落在卡片里，页面底色从卡片四周透出来。
 * [PROTOCOL]: 内容必须包在卡片里，不要直接铺在页面底色上：
 *             裸内容与页面底色同色，分组边界消失，整页就读成一堆散落的控件。
 */

import React from 'react';
import { StyleSheet, Text, View } from 'react-native';

import type { Theme } from '../ui/theme';
import { useStyles } from '../ui/ThemeProvider';

export interface SettingsSectionProps {
  label: string;
  /** 标签右侧的当前值，例如「当前：深色」 */
  value?: string;
  children: React.ReactNode;
  testID?: string;
  /** 卡片的内边距；列表型内容（每行自己带 padding）传 0 */
  padded?: boolean;
}

export function SettingsSection({
  label,
  value,
  children,
  testID,
  padded = false,
}: SettingsSectionProps): React.JSX.Element {
  const styles = useStyles(makeStyles);
  return (
    <View testID={testID} style={styles.section}>
      <View style={styles.head}>
        <Text style={styles.label}>{label}</Text>
        {value ? <Text style={styles.value}>{value}</Text> : null}
      </View>
      <View style={[styles.card, padded && styles.cardPadded]}>{children}</View>
    </View>
  );
}

const makeStyles = (theme: Theme) =>
  StyleSheet.create({
    section: {
      marginTop: theme.space.lg,
      // 与页面大标题同一条左边界
      paddingHorizontal: theme.gutter,
    },
    head: {
      flexDirection: 'row',
      alignItems: 'baseline',
      justifyContent: 'space-between',
      // 标签与卡片左边缘对齐；以前这里还有 6 的缩进，标签比卡片更靠右
      paddingHorizontal: 0,
      paddingBottom: theme.space.sm,
    },
    label: {
      fontSize: theme.font.micro,
      fontWeight: theme.weight.medium,
      letterSpacing: 0.7,
      color: theme.color.textMuted,
    },
    value: { fontSize: theme.font.micro, color: theme.color.textFaint },
    card: {
      backgroundColor: theme.color.card,
      borderRadius: theme.radius.group,
      overflow: 'hidden',
    },
    cardPadded: { padding: theme.space.gap },
  });

export default SettingsSection;

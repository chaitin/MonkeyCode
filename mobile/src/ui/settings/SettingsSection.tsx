/**
 * [INPUT]: 依赖主题与 HeroUI 卡片/列表容器。
 * [OUTPUT]: 设置页的分区标题、可单独复用的分区小标题与分区容器。
 * [POS]: 设置页所有分区的统一外壳。
 * [PROTOCOL]: 分区小标题一律用 SettingsSectionHeading 渲染；各页不要自己写 Text，
 *             否则字体、字号、颜色与边距会各自漂移（反馈页曾因此不一致）。
 */
import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import type { SettingsSectionProps } from '../../components/SettingsSection';
import { useStyles, useTheme } from '../ThemeProvider';
import type { Theme } from '../theme';
import { SettingsCard, SettingsListGroup } from './controls';

/**
 * 分区小标题。
 *
 * 单独导出是为了让「不属于分区容器」的小标题（例如反馈页的「问题描述」）
 * 和「APP 运行数据」「崩溃日志」等分区标题长得完全一样：
 * 字体、字号、颜色、水平内缩与下边距都只在这一处定义。
 */
export function SettingsSectionHeading({
  label,
  value,
}: {
  label: string;
  value?: string;
}) {
  const theme = useTheme();
  const styles = useStyles(makeStyles);
  return (
    <View style={styles.heading}>
      <Text
        style={{
          ...theme.typography.section,
          color: theme.color.textSecondary,
        }}
      >
        {label}
      </Text>
      {value ? (
        <Text
          style={{
            ...theme.typography.caption,
            color: theme.color.textMuted,
          }}
        >
          {value}
        </Text>
      ) : null}
    </View>
  );
}

export function SettingsSection({
  label,
  value,
  description,
  children,
  testID,
  padded = false,
  first = true,
  last = true,
}: SettingsSectionProps & { first?: boolean; last?: boolean }) {
  const theme = useTheme();
  const styles = useStyles(makeStyles);
  return (
    <View
      testID={testID}
      style={[styles.section, first && styles.sectionFirst]}
    >
      {first ? <SettingsSectionHeading label={label} value={value} /> : null}
      {/* 说明紧跟标题：先解释这一组是干什么的，再看下面的卡片 */}
      {description ? (
        <Text
          style={[
            styles.description,
            { color: theme.color.textMuted, marginBottom: theme.space.sm },
          ]}
        >
          {description}
        </Text>
      ) : null}
      {padded ? (
        <SettingsCard style={{ padding: theme.space.md }}>
          <SettingsCard.Body>{children}</SettingsCard.Body>
        </SettingsCard>
      ) : (
        <SettingsListGroup
          style={[
            !first && styles.groupNoTopRadius,
            !last && styles.groupNoBottomRadius,
          ]}
        >
          {children}
        </SettingsListGroup>
      )}
    </View>
  );
}

const makeStyles = (theme: Theme) =>
  StyleSheet.create({
    section: { marginHorizontal: theme.gutter },
    sectionFirst: { marginTop: 20 * theme.scale },
    groupNoTopRadius: { borderTopLeftRadius: 0, borderTopRightRadius: 0 },
    groupNoBottomRadius: {
      borderBottomLeftRadius: 0,
      borderBottomRightRadius: 0,
    },
    description: {
      paddingHorizontal: 2,
    },
    heading: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 8,
      marginBottom: 8,
      paddingHorizontal: 2,
    },
  });

/**
 * [INPUT]: 依赖 HeroUI 列表、行标题、说明、可选详情和行尾控件。
 * [OUTPUT]: 提供可读或可点击的设置行，详情随可用宽度换行。
 * [POS]: 手机设置页面与资源目录的共享行布局。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import React from 'react';
import { Text, View, StyleSheet } from 'react-native';
import { SettingsListGroup } from './controls';
import { HapticPressable } from '../HapticPressable';
import { Icon, type IconName } from '../Icon';
import { useStyles, useTheme } from '../ThemeProvider';
import type { Theme } from '../theme';

export function SettingsRow({
  label,
  subtitle,
  subtitleLines,
  detail,
  value,
  icon,
  leading,
  trailing,
  showChevron = true,
  onPress,
  testID,
}: {
  label: string;
  subtitle?: string;
  subtitleLines?: number;
  detail?: React.ReactNode;
  value?: React.ReactNode;
  icon?: IconName;
  leading?: React.ReactNode;
  /** 可点击行里独立于点击区的尾随控件（例如默认开关），放在展开箭头左侧。 */
  trailing?: React.ReactNode;
  showChevron?: boolean;
  onPress?: () => void;
  testID?: string;
}) {
  const styles = useStyles(makeStyles);
  const theme = useTheme();
  const leadingSlot =
    icon || leading ? (
      <SettingsListGroup.ItemPrefix>
        {leading ??
          (icon ? (
            <Icon name={icon} size={19} color={theme.color.textMuted} />
          ) : null)}
      </SettingsListGroup.ItemPrefix>
    ) : null;
  const content = (
    <SettingsListGroup.ItemContent
      style={[styles.body, value != null && !detail && styles.bodyWithValue]}
    >
      <SettingsListGroup.ItemTitle style={styles.label} numberOfLines={1}>
        {label}
      </SettingsListGroup.ItemTitle>
      {subtitle ? (
        <SettingsListGroup.ItemDescription
          style={styles.subtitle}
          numberOfLines={subtitleLines}
          ellipsizeMode="tail"
        >
          {subtitle}
        </SettingsListGroup.ItemDescription>
      ) : null}
      {detail}
    </SettingsListGroup.ItemContent>
  );
  const valueSlot =
    typeof value === 'string' || typeof value === 'number' ? (
      <Text style={styles.value} numberOfLines={1} ellipsizeMode="tail">
        {value}
      </Text>
    ) : (
      value
    );
  const chevron = (
    <SettingsListGroup.ItemSuffix>
      <Icon name="chevron-right" size={14} color={theme.color.textFaint} />
    </SettingsListGroup.ItemSuffix>
  );
  const body = (
    <>
      {leadingSlot}
      {content}
      {valueSlot}
    </>
  );
  /*
    带尾随控件的行不能整行可点：行级 Pressable 会把子元素合并成一个无障碍元素，
    开关就读不到了。所以拆成「可点区 + 尾随控件 + 箭头」，三者各自承担语义。
  */
  if (onPress && trailing) {
    return (
      <View testID={testID} style={styles.row}>
        <HapticPressable
          accessibilityLabel={detail ? undefined : label}
          accessibilityRole="button"
          onPress={onPress}
          style={({ pressed }) => [
            styles.main,
            pressed ? { backgroundColor: theme.color.cardPressed } : null,
          ]}
        >
          {leadingSlot}
          {content}
          {valueSlot}
        </HapticPressable>
        {trailing}
        {showChevron ? chevron : null}
      </View>
    );
  }
  return onPress ? (
    <SettingsListGroup.Item
      testID={testID}
      accessibilityLabel={detail ? undefined : label}
      accessibilityRole="button"
      onPress={onPress}
      style={styles.row}
    >
      {body}
      {trailing}
      {showChevron ? chevron : null}
    </SettingsListGroup.Item>
  ) : (
    <View testID={testID} style={styles.row}>
      {body}
      {trailing}
    </View>
  );
}
const makeStyles = (t: Theme) =>
  StyleSheet.create({
    row: {
      minHeight: Math.max(44, 48 * t.scale),
      flexDirection: 'row',
      alignItems: 'center',
      gap: t.space.gap,
      paddingHorizontal: t.space.md,
      paddingVertical: t.space.gap,
    },
    main: {
      flex: 1,
      minWidth: 0,
      flexDirection: 'row',
      alignItems: 'center',
      alignSelf: 'stretch',
      justifyContent: 'flex-start',
      gap: t.space.gap,
    },
    body: { flex: 1, minWidth: 0 },
    // 字段名保留自然宽度，右侧值只使用剩余空间。
    bodyWithValue: { flex: 0, flexShrink: 0 },
    label: { ...t.typography.listTitle, color: t.color.text },
    subtitle: {
      ...t.typography.description,
      color: t.color.textMuted,
      marginTop: 3,
    },
    value: {
      ...t.typography.description,
      color: t.color.textMuted,
      flex: 1,
      minWidth: 0,
      flexShrink: 1,
      textAlign: 'right',
    },
  });

/** HeroUI list items shared by settings and resource catalogs. */
import React from 'react';
import { Text, View, StyleSheet } from 'react-native';
import { SettingsListGroup } from './controls';
import { Icon, type IconName } from '../Icon';
import { useStyles, useTheme } from '../ThemeProvider';
import type { Theme } from '../theme';

export function SettingsRow({
  label,
  subtitle,
  subtitleLines,
  value,
  icon,
  leading,
  showChevron = true,
  onPress,
  testID,
}: {
  label: string;
  subtitle?: string;
  subtitleLines?: number;
  value?: React.ReactNode;
  icon?: IconName;
  leading?: React.ReactNode;
  showChevron?: boolean;
  onPress?: () => void;
  testID?: string;
}) {
  const styles = useStyles(makeStyles);
  const theme = useTheme();
  const body = (
    <>
      {icon || leading ? (
        <SettingsListGroup.ItemPrefix>
          {leading ??
            (icon ? (
              <Icon name={icon} size={19} color={theme.color.textMuted} />
            ) : null)}
        </SettingsListGroup.ItemPrefix>
      ) : null}
      <SettingsListGroup.ItemContent style={styles.body}>
        <SettingsListGroup.ItemTitle style={styles.label}>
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
      </SettingsListGroup.ItemContent>
      {typeof value === 'string' || typeof value === 'number' ? (
        <Text style={styles.value}>{value}</Text>
      ) : (
        value
      )}
      {onPress && showChevron ? (
        <SettingsListGroup.ItemSuffix>
          <Icon name="chevron-right" size={14} color={theme.color.textFaint} />
        </SettingsListGroup.ItemSuffix>
      ) : null}
    </>
  );
  return onPress ? (
    <SettingsListGroup.Item
      testID={testID}
      accessibilityLabel={label}
      accessibilityRole="button"
      onPress={onPress}
      style={styles.row}
    >
      {body}
    </SettingsListGroup.Item>
  ) : (
    <View testID={testID} style={styles.row}>
      {body}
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
    body: { flex: 1, minWidth: 0 },
    label: { ...t.typography.listTitle, color: t.color.text },
    subtitle: {
      ...t.typography.description,
      color: t.color.textMuted,
      marginTop: 3,
    },
    value: {
      ...t.typography.description,
      color: t.color.textMuted,
      flexShrink: 1,
      textAlign: 'right',
    },
  });

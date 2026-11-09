/** HeroUI cards for settings only; other tabs retain their existing layout. */
import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import type { SettingsSectionProps } from '../../components/SettingsSection';
import { useTheme } from '../ThemeProvider';
import { SettingsCard, SettingsListGroup } from './controls';

export function SettingsSection({
  label,
  value,
  children,
  testID,
  padded = false,
}: SettingsSectionProps) {
  const theme = useTheme();
  return (
    <View
      testID={testID}
      style={{ marginTop: 20 * theme.scale, marginHorizontal: theme.gutter }}
    >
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
      {padded ? (
        <SettingsCard style={{ padding: theme.space.md }}>
          <SettingsCard.Body>{children}</SettingsCard.Body>
        </SettingsCard>
      ) : (
        <SettingsListGroup>{children}</SettingsListGroup>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  heading: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    marginBottom: 8,
    paddingHorizontal: 2,
  },
});

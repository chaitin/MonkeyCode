import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { HapticPressable } from '../ui/HapticPressable';
import { Icon } from '../ui/Icon';
import { type Theme } from '../ui/theme';
import { useStyles, useTheme } from '../ui/ThemeProvider';
import { t } from '../i18n';

/** 设备胶囊：提供 onPress 才显示切换箭头，否则是只读标注。 */
export function DeviceChip({
  label,
  online,
  onPress,
  testID,
}: {
  label: string;
  online: boolean;
  onPress?: () => void;
  testID?: string;
}): React.JSX.Element {
  const theme = useTheme();
  const styles = useStyles(makeStyles);
  const content = (
    <>
      <View
        testID={testID ? `${testID}-status` : undefined}
        style={[
          styles.dot,
          {
            backgroundColor: online ? theme.color.online : theme.color.offline,
          },
        ]}
      />
      <Text numberOfLines={1} style={styles.text}>
        {label}
      </Text>
      {onPress ? (
        <Icon
          name="chevron-down"
          size={9}
          color={theme.color.textMuted}
          strokeWidth={1.6}
        />
      ) : null}
    </>
  );
  return onPress ? (
    <HapticPressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={t('uiX.deviceCurrent', { name: label })}
      onPress={onPress}
      style={({ pressed }) => [styles.chip, pressed && styles.pressed]}
    >
      {content}
    </HapticPressable>
  ) : (
    <View
      testID={testID}
      accessible
      accessibilityLabel={t('uiX.deviceNamed', { name: label })}
      style={styles.chip}
    >
      {content}
    </View>
  );
}

const makeStyles = (theme: Theme) =>
  StyleSheet.create({
    chip: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      height: theme.backButton,
      maxWidth: '100%',
      paddingHorizontal: theme.space.gap,
      borderRadius: theme.radius.pill,
      backgroundColor: theme.color.bgSubtle,
      borderWidth: theme.hairline,
      borderColor: theme.color.border,
    },
    pressed: { backgroundColor: theme.color.bgPressed },
    dot: { width: 5, height: 5, borderRadius: 3 },
    text: {
      flexShrink: 1,
      ...theme.typography.description,
      color: theme.color.textSecondary,
    },
  });

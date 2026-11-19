/** Shared sheet actions: a plain close glyph and a complete, centered selection mark. */
import React from 'react';
import { StyleSheet, View } from 'react-native';
import { HapticPressable } from '../ui/HapticPressable';
import { Icon } from '../ui/Icon';
import { useStyles, useTheme } from '../ui/ThemeProvider';
import type { Theme } from '../ui/theme';
import { t } from '../i18n';

export function SheetCloseButton({
  onPress,
  testID,
  accessibilityLabel = t('vx.close'),
}: {
  onPress(): void;
  testID: string;
  accessibilityLabel?: string;
}) {
  const theme = useTheme();
  return (
    <HapticPressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      iconFeedback
      hitSlop={8}
      onPress={onPress}
      style={({ pressed }) => [styles.close, pressed && styles.pressed]}
    >
      <Icon name="close" size={20} color={theme.color.textMuted} />
    </HapticPressable>
  );
}
export function SheetSelectionIndicator({
  selected,
  checkTestID,
}: {
  selected: boolean;
  checkTestID?: string;
}) {
  const theme = useTheme();
  const themed = useStyles(makeStyles);
  return (
    <View
      accessible={false}
      style={[themed.radio, selected && themed.selected]}
    >
      {selected ? (
        <Icon
          name="check"
          testID={checkTestID}
          size={16}
          color={theme.color.primaryForeground}
        />
      ) : null}
    </View>
  );
}
const styles = StyleSheet.create({
  close: {
    width: 30,
    height: 30,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pressed: { opacity: 0.6 },
});
const makeStyles = (theme: Theme) =>
  StyleSheet.create({
    radio: {
      width: 22,
      height: 22,
      borderRadius: theme.radius.pill,
      borderWidth: theme.hairline * 1.5,
      borderColor: theme.color.borderStrong,
      alignItems: 'center',
      justifyContent: 'center',
    },
    selected: {
      borderColor: 'transparent',
      backgroundColor: theme.color.primary,
    },
  });

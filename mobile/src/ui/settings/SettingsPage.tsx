/** Compact mobile navigation and a shared, keyboard-aware settings layout. */
import React from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Icon } from '../Icon';
import { useStyles, useTheme } from '../ThemeProvider';
import type { Theme } from '../theme';
import { useBottomBarInset } from '../keyboard';
import { SettingsPressable, SettingsScope } from './controls';

/** Bottom actions share one gap above the system navigation area. */
export function useSettingsFooterPadding(): number {
  const theme = useTheme();
  return useBottomBarInset() + theme.space.gap;
}

export function SettingsHeader({
  title,
  onBack,
  backTestID,
}: {
  title: string;
  onBack(): void;
  backTestID: string;
}) {
  const theme = useTheme();
  const styles = useStyles(makeStyles);
  const insets = useSafeAreaInsets();
  return (
    <View style={[styles.header, { paddingTop: insets.top }]}>
      <View style={styles.navigation}>
        <SettingsPressable
          testID={backTestID}
          accessibilityRole="button"
          accessibilityLabel="返回"
          onPress={onBack}
          style={styles.back}
        >
          <Icon name="chevron-left" size={22} color={theme.color.text} />
        </SettingsPressable>
        <Text numberOfLines={1} style={styles.title}>
          {title}
        </Text>
        <View style={styles.balance} />
      </View>
    </View>
  );
}

export function SettingsPage({
  title,
  onBack,
  backTestID,
  description,
  footer,
  children,
}: {
  title: string;
  onBack(): void;
  backTestID: string;
  description?: string;
  footer?: React.ReactNode;
  children: React.ReactNode;
}) {
  const styles = useStyles(makeStyles);
  const insets = useSafeAreaInsets();
  const footerPadding = useSettingsFooterPadding();
  const contentBottom = footer ? 28 : insets.bottom + 28;
  return (
    <SettingsScope style={styles.page}>
      <SettingsHeader title={title} onBack={onBack} backTestID={backTestID} />
      <ScrollView
        style={styles.scroll}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
        contentContainerStyle={[
          styles.content,
          { paddingBottom: contentBottom },
        ]}
      >
        {description ? (
          <Text style={styles.description}>{description}</Text>
        ) : null}
        {children}
      </ScrollView>
      {footer ? (
        <View
          style={[
            styles.footer,
            { paddingBottom: footerPadding },
          ]}
        >
          {footer}
        </View>
      ) : null}
    </SettingsScope>
  );
}

const makeStyles = (theme: Theme) =>
  StyleSheet.create({
    page: { flex: 1, backgroundColor: theme.color.bg },
    header: { backgroundColor: theme.color.bg },
    navigation: {
      height: theme.navHeight,
      paddingHorizontal: theme.gutter - 6,
      flexDirection: 'row',
      alignItems: 'center',
    },
    back: {
      width: 44,
      height: 44,
      alignItems: 'center',
      justifyContent: 'center',
      borderRadius: 12,
    },
    balance: { width: 44 },
    title: {
      flex: 1,
      textAlign: 'left',
      ...theme.typography.navigation,
      color: theme.color.text,
    },
    scroll: { flex: 1 },
    content: { paddingTop: 8 },
    description: {
      marginHorizontal: theme.gutter,
      marginTop: 8,
      ...theme.typography.description,
      color: theme.color.textMuted,
    },
    footer: {
      backgroundColor: theme.color.bg,
      paddingHorizontal: theme.gutter,
      paddingTop: 12,
      borderTopWidth: 0,
      borderTopColor: theme.color.border,
    },
  });

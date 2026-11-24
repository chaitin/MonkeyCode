/** Compact mobile navigation and a shared, keyboard-aware settings layout. */
import React from 'react';
import {
  ScrollView,
  StyleSheet,
  Text,
  View,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Icon } from '../Icon';
import { useStyles, useTheme } from '../ThemeProvider';
import type { Theme } from '../theme';
import { useBottomBarInset } from '../keyboard';
import { SettingsButton, SettingsPressable, SettingsScope } from './controls';
import { ResourceLoading } from './ResourceLoading';
import { showToast } from '../toast';
import { t } from '../../i18n';

/**
 * Bottom actions share one gap above the system navigation area.
 * 底部按钮离屏幕下沿要留出可读的呼吸位：系统导航区已经由 inset 让出，
 * 这里再补一个 lg（24）的间距，比卡片间距更松，手指不会误触系统手势区。
 */
export function useSettingsFooterPadding(): number {
  const theme = useTheme();
  return useBottomBarInset() + theme.space.lg;
}

export function SettingsHeader({
  title,
  onBack,
  backTestID,
  onRefresh,
  refreshing,
}: {
  title: string;
  onBack(): void;
  backTestID: string;
  onRefresh?: () => Promise<void>;
  refreshing?: boolean;
}) {
  const theme = useTheme();
  const styles = useStyles(makeStyles);
  const insets = useSafeAreaInsets();
  return (
    <View style={[styles.header, { paddingTop: insets.top }]}>
      <View style={styles.navigation}>
        <SettingsPressable
          iconFeedback
          testID={backTestID}
          accessibilityRole="button"
          accessibilityLabel={t('uiX.back')}
          onPress={onBack}
          style={styles.back}
        >
          <Icon name="chevron-left" size={22} color={theme.color.text} />
        </SettingsPressable>
        <Text numberOfLines={1} style={styles.title}>
          {title}
        </Text>
        {onRefresh ? (
          <SettingsButton
            variant="ghost"
            isIconOnly
            disabled={refreshing}
            accessibilityLabel={t('c5.refreshResources')}
            testID="resources-refresh"
            onPress={() =>
              onRefresh().catch(error =>
                showToast(
                  error instanceof Error
                    ? error.message
                    : t('c5.refreshFailed'),
                ),
              )
            }
            style={styles.back}
          >
            {refreshing ? (
              <ResourceLoading small />
            ) : (
              <Icon name="retry" size={20} color={theme.color.textMuted} />
            )}
          </SettingsButton>
        ) : (
          <View style={styles.balance} />
        )}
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
  onRefresh,
  refreshing,
  children,
  insetContent = true,
  renderScrollBody,
}: {
  title: string;
  onBack(): void;
  backTestID: string;
  description?: string;
  footer?: React.ReactNode;
  onRefresh?: () => Promise<void>;
  refreshing?: boolean;
  children: React.ReactNode;
  /** Authentication pages reuse the layout while keeping their original margins. */
  insetContent?: boolean;
  renderScrollBody?: (
    header: React.ReactElement,
    contentStyle: StyleProp<ViewStyle>,
  ) => React.ReactNode;
}) {
  const theme = useTheme();
  const styles = useStyles(makeStyles);
  const insets = useSafeAreaInsets();
  const footerPadding = useSettingsFooterPadding();
  const contentBottom = footer ? 28 : insets.bottom + 28;
  const contentInset = insetContent ? 8 * theme.scale : 0;
  const contentStyle = [
    styles.content,
    { paddingBottom: contentBottom, paddingHorizontal: contentInset },
  ];
  const content = (
    <>
      {description ? (
        <Text style={styles.description}>{description}</Text>
      ) : null}
      {children}
    </>
  );
  return (
    <SettingsScope style={styles.page}>
      <SettingsHeader
        title={title}
        onBack={onBack}
        backTestID={backTestID}
        onRefresh={onRefresh}
        refreshing={refreshing}
      />
      {renderScrollBody ? (
        renderScrollBody(content, contentStyle)
      ) : (
        <ScrollView
          style={styles.scroll}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
          contentContainerStyle={contentStyle}
        >
          {content}
        </ScrollView>
      )}
      {footer ? (
        <View
          style={[
            styles.footer,
            {
              paddingBottom: footerPadding,
              paddingHorizontal: theme.gutter + contentInset,
            },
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

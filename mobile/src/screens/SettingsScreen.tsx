/** Settings home: a quiet identity header, clear grouped preferences and separate account actions. */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Alert,
  Animated,
  StyleSheet,
  Text,
  View,
  type ScrollView,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { APP_VERSION } from '../build';
import { useModelCatalog } from '../store/models';
import { useRoleConfig } from '../store/role';
import { useUI } from '../store/ui';
import { Icon, type IconName } from '../ui/Icon';
import { ACCENTS } from '../ui/palettes';
import { useStyles, useTheme } from '../ui/ThemeProvider';
import type { Theme } from '../ui/theme';
import {
  registerTabScrollToTop,
  resetHomeScrollY,
  tabScrollY,
} from '../ui/home-scroll';
import { showToast } from '../ui/toast';
import {
  SettingsButton,
  SettingsListGroup,
  SettingsScope,
} from '../ui/settings/controls';
import { SettingsHeader } from '../ui/settings/SettingsPage';
import { accentLabel } from './AppearanceScreen';

export interface SettingsScreenProps {
  onBack?(): void;
  onSignOut(): void | Promise<void>;
  onOpenAppearance?(): void;
  onOpenModels?(): void;
  onOpenRoleConfig?(): void;
}

function Row({
  icon,
  label,
  hint,
  value,
  tint,
  swatch,
  swatchLabel,
  first,
  testID,
  onPress,
}: {
  icon: IconName;
  label: string;
  hint?: string;
  value?: string;
  tint?: 'violet' | 'blue' | 'green';
  swatch?: string;
  swatchLabel?: string;
  first?: boolean;
  testID?: string;
  onPress?(): void;
}) {
  const theme = useTheme();
  const styles = useStyles(makeStyles);
  return (
    <SettingsListGroup.Item
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={hint ? `${label}，${hint}` : label}
      onPress={onPress}
      style={({ pressed }) => [
        styles.row,
        !hint && styles.rowCompact,
        pressed && styles.pressed,
      ]}
    >
      {!first ? <View style={styles.divider} /> : null}
      <SettingsListGroup.ItemPrefix
        style={[
          styles.icon,
          tint && { backgroundColor: theme.color.bgPressed },
        ]}
      >
        <Icon
          name={icon}
          size={19}
          color={tint ? theme.color.primary : theme.color.textSecondary}
          strokeWidth={1.7}
        />
      </SettingsListGroup.ItemPrefix>
      <SettingsListGroup.ItemContent style={styles.rowBody}>
        <SettingsListGroup.ItemTitle style={styles.rowLabel}>
          {label}
        </SettingsListGroup.ItemTitle>
        {hint ? (
          <SettingsListGroup.ItemDescription style={styles.hint}>
            {hint}
          </SettingsListGroup.ItemDescription>
        ) : null}
      </SettingsListGroup.ItemContent>
      {value ? (
        <Text numberOfLines={1} style={styles.value}>
          {value}
        </Text>
      ) : null}
      {swatch ? (
        <View style={styles.swatchGroup}>
          <View
            testID={`${testID}-swatch`}
            accessibilityLabel={`当前主题色 ${swatchLabel}`}
            style={[styles.swatch, { backgroundColor: swatch }]}
          />
          <Text testID={`${testID}-swatch-name`} style={styles.value}>
            {swatchLabel}
          </Text>
        </View>
      ) : null}
      <SettingsListGroup.ItemSuffix>
        <Icon name="chevron-right" size={14} color={theme.color.textFaint} />
      </SettingsListGroup.ItemSuffix>
    </SettingsListGroup.Item>
  );
}

function Group({
  label,
  testID,
  children,
}: {
  label: string;
  testID: string;
  children: React.ReactNode;
}) {
  const styles = useStyles(makeStyles);
  return (
    <View testID={testID} style={styles.group}>
      <Text style={styles.sectionLabel}>{label}</Text>
      <SettingsListGroup>{children}</SettingsListGroup>
    </View>
  );
}

export function SettingsScreen({
  onBack,
  onSignOut,
  onOpenAppearance,
  onOpenModels,
  onOpenRoleConfig,
}: SettingsScreenProps) {
  const theme = useTheme();
  const styles = useStyles(makeStyles);
  const insets = useSafeAreaInsets();
  const ui = useUI();
  const scrollY = tabScrollY('settings');
  const scrollRef = useRef<ScrollView>(null);
  const [signingOut, setSigningOut] = useState(false);
  const { models, ready } = useModelCatalog();
  const role = useRoleConfig();
  const roleName =
    [role.user?.nickname?.trim(), role.assistant?.nickname?.trim()]
      .filter(Boolean)
      .join(' / ') || '默认';
  useEffect(() => {
    resetHomeScrollY('settings');
  }, []);
  useEffect(
    () =>
      registerTabScrollToTop('settings', () =>
        scrollRef.current?.scrollTo({ y: 0, animated: true }),
      ),
    [],
  );
  const confirmSignOut = useCallback(() => {
    if (signingOut) return;
    Alert.alert('退出登录', '退出后需要重新在浏览器中登录。', [
      { text: '取消', style: 'cancel' },
      {
        text: '退出',
        style: 'destructive',
        onPress: () => {
          setSigningOut(true);
          Promise.resolve(onSignOut())
            .finally(() => setSigningOut(false))
            .catch(() => undefined);
        },
      },
    ]);
  }, [onSignOut, signingOut]);

  return (
    <SettingsScope style={styles.screen}>
      <SettingsHeader
        title="设置"
        onBack={() => onBack?.()}
        backTestID="settings-back"
      />
      <Animated.ScrollView
        ref={scrollRef}
        onScroll={Animated.event(
          [{ nativeEvent: { contentOffset: { y: scrollY } } }],
          { useNativeDriver: true },
        )}
        scrollEventThrottle={16}
        showsVerticalScrollIndicator={false}
        contentContainerStyle={[
          styles.content,
          {
            paddingTop: theme.space.sm,
            paddingBottom: insets.bottom + 24,
          },
        ]}
      >
        <Group label="偏好" testID="settings-prefs">
          <Row
            icon="sun"
            tint="violet"
            label="外观与主题"
            hint="外观模式、主题色、显示比例与动效"
            first
            testID="settings-appearance"
            swatch={ACCENTS[ui.accent][theme.mode]}
            swatchLabel={accentLabel(ui.accent)}
            onPress={onOpenAppearance}
          />
          <Row
            icon="sparkle"
            tint="blue"
            label="模型配置"
            hint="管理可用模型与个人接入"
            value={ready ? `${models.length} 个` : '—'}
            testID="settings-models"
            onPress={onOpenModels}
          />
          <Row
            icon="user"
            tint="green"
            label="角色配置"
            hint="设置你和助手的形象"
            value={roleName}
            testID="settings-role-config"
            onPress={onOpenRoleConfig}
          />
        </Group>
        <Group label="关于" testID="settings-about">
          <Row
            icon="download"
            label="版本与更新"
            value={`v${APP_VERSION}`}
            first
            onPress={() => showToast('检查更新待接入')}
          />
          <Row
            icon="globe"
            label="语言"
            value="简体中文"
            onPress={() => showToast('目前只提供简体中文')}
          />
        </Group>
        <View testID="settings-actions" style={styles.actions}>
          <SettingsButton
            variant="ghost"
            testID="settings-sign-out"
            accessibilityLabel="退出登录"
            accessibilityRole="button"
            disabled={signingOut}
            onPress={confirmSignOut}
            style={styles.signOut}
          >
            <SettingsButton.Label style={styles.signOutText}>
              {signingOut ? '正在退出…' : '退出登录'}
            </SettingsButton.Label>
          </SettingsButton>
        </View>
      </Animated.ScrollView>
    </SettingsScope>
  );
}

const makeStyles = (theme: Theme) =>
  StyleSheet.create({
    screen: { flex: 1, backgroundColor: theme.color.bg },
    content: { paddingHorizontal: theme.gutter },
    group: { marginTop: 20 * theme.scale },
    sectionLabel: {
      paddingHorizontal: 2,
      marginBottom: theme.space.sm,
      ...theme.typography.section,
      color: theme.color.textMuted,
    },
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      minHeight: 68 * theme.scale,
      paddingHorizontal: theme.space.md,
      paddingVertical: theme.space.gap,
      gap: theme.space.gap,
    },
    rowCompact: {
      minHeight: 52 * theme.scale,
      paddingVertical: 10 * theme.scale,
    },
    divider: {
      position: 'absolute',
      left: 68 * theme.scale,
      right: 18 * theme.scale,
      top: 0,
      height: 0,
      backgroundColor: theme.color.border,
    },
    icon: {
      width: 34 * theme.scale,
      height: 34 * theme.scale,
      borderRadius: 11 * theme.scale,
      backgroundColor: theme.color.chipBg,
      justifyContent: 'center',
      alignItems: 'center',
    },
    rowBody: { flex: 1, minWidth: 0 },
    rowLabel: {
      ...theme.typography.listTitle,
      color: theme.color.text,
    },
    hint: {
      ...theme.typography.description,
      marginTop: 3,
      color: theme.color.textMuted,
    },
    value: {
      maxWidth: 110 * theme.scale,
      ...theme.typography.description,
      color: theme.color.textMuted,
    },
    swatchGroup: { flexDirection: 'row', alignItems: 'center', gap: 5 },
    swatch: {
      width: 9,
      height: 9,
      borderRadius: 5,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: theme.color.borderStrong,
    },
    actions: { marginTop: 20 * theme.scale, gap: theme.space.sm },
    signOut: { minHeight: 48, backgroundColor: 'transparent' },
    signOutText: {
      ...theme.typography.label,
      color: theme.color.danger,
    },
    pressed: { backgroundColor: theme.color.cardPressed },
  });
export default SettingsScreen;

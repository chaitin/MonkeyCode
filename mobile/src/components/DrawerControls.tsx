/** Shared device-sheet entry and HeroUI account popup inside the task drawer. */
import React, { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { Popover } from 'heroui-native/popover';
import { auth } from '../auth/session';
import { useAccountGroups } from '../store/account-groups';
import type { AccountSummary } from '../services';
import type { AuthSession } from '../types';
import { HapticPressable, iconInteractionStyle } from '../ui/HapticPressable';
import { useStyles, useTheme } from '../ui/ThemeProvider';
import type { Theme } from '../ui/theme';
import { Icon } from '../ui/Icon';
import { Avatar } from './Avatar';
import { DevicePlatformIcon } from './DevicePlatformIcon';
import { useAppPortalHost } from '../ui/settings/controls';
import { t } from '../i18n';

export function DrawerDeviceButton({
  label,
  platform,
  cloud = false,
  onPress,
}: {
  label: string;
  platform?: string;
  cloud?: boolean;
  onPress(): void;
}) {
  const theme = useTheme();
  const styles = useStyles(makeStyles);
  return (
    <HapticPressable
      testID="drawer-device"
      accessibilityRole="button"
      accessibilityLabel={t('uiX.chooseDeviceA11y', { name: label })}
      onPress={onPress}
      style={({ pressed }) => [styles.deviceTrigger, pressed && styles.pressed]}
    >
      <DevicePlatformIcon
        platform={platform}
        cloud={cloud}
        size={18}
        color={theme.color.textMuted}
      />
      <Text numberOfLines={1} style={styles.deviceText}>
        {label}
      </Text>
      <Icon name="chevron-down" size={14} color={theme.color.textMuted} />
    </HapticPressable>
  );
}

export function DrawerAccountSwitcher({
  active = true,
  session,
  onSwitched,
  onManage,
}: {
  active?: boolean;
  session: AuthSession;
  onSwitched?(session: AuthSession): void;
  onManage(): void;
}) {
  const portalHost = useAppPortalHost();
  const theme = useTheme();
  const styles = useStyles(makeStyles);
  const email = session.userEmail?.trim();
  const [hovered, setHovered] = useState(false);
  const [open, setOpen] = useState(false),
    [accounts, setAccounts] = useState<AccountSummary[]>([]),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  useEffect(() => {
    if (!active) setOpen(false);
  }, [active]);
  useEffect(() => {
    if (!open) return;
    let live = true;
    setError('');
    auth
      .listAccounts()
      .then(items => {
        if (live) setAccounts(items);
      })
      .catch(() => {
        if (live) setError(t('c2.readAccountsFailed'));
      });
    return () => {
      live = false;
    };
  }, [open]);
  const groups = useAccountGroups(accounts, open);
  const pick = async (account: AccountSummary) => {
    if (busy) return;
    if (account.isCurrent) {
      setOpen(false);
      return;
    }
    if (!account.loggedIn) {
      setOpen(false);
      onManage();
      return;
    }
    setBusy(true);
    setError('');
    try {
      const next = await auth.switchTo(account.accountKey);
      if (next) {
        setOpen(false);
        onSwitched?.(next);
      } else setError(t('c2.sessionExpired'));
    } catch {
      setError(t('c2.switchFailed'));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Popover isOpen={open} onOpenChange={setOpen} style={styles.accountRoot}>
      <Popover.Trigger
        testID="drawer-account"
        accessibilityLabel={
          email
            ? t('uiX.switchUserWithEmail', {
                name: session.userName,
                email,
              })
            : t('uiX.switchUserA11y', { name: session.userName })
        }
        onHoverIn={() => setHovered(true)}
        onHoverOut={() => setHovered(false)}
        style={({ pressed }) => [
          styles.accountTrigger,
          iconInteractionStyle(pressed, hovered, theme),
        ]}
      >
        <Avatar
          userName={session.userName}
          avatarUrl={session.avatarUrl}
          size={32}
          tone="primary"
        />
        <View style={styles.optionBody}>
          <Text numberOfLines={1} style={styles.optionText}>
            {session.userName || t('c2.currentAccount')}
          </Text>
          {email ? (
            <Text numberOfLines={1} style={[styles.meta, styles.triggerEmail]}>
              {email}
            </Text>
          ) : null}
        </View>
        <Icon name="swap" size={14} color={theme.color.textMuted} />
      </Popover.Trigger>
      <Popover.Portal hostName={portalHost} disableFullWindowOverlay>
        <Popover.Overlay style={styles.overlay} />
        <Popover.Content
          presentation="popover"
          placement="top"
          align="start"
          width={280}
          style={styles.popup}
        >
          <ScrollView style={styles.accountList}>
            {groups.map(group => (
              <View key={group.host}>
                <Text style={styles.group}>{group.label}</Text>
                {group.accounts.map(account => (
                  <HapticPressable
                    key={account.accountKey}
                    testID={`drawer-account-${account.accountKey}`}
                    accessibilityRole="button"
                    accessibilityLabel={t('c7.switchToAccount', {
                      name: account.userName,
                      group: group.label,
                    })}
                    disabled={busy}
                    onPress={() => {
                      pick(account).catch(() => undefined);
                    }}
                    style={styles.option}
                  >
                    <Avatar
                      userName={account.userName}
                      avatarUrl={account.avatarUrl}
                      size={26}
                    />
                    <Text style={[styles.optionText, styles.optionBody]}>
                      {account.userName}
                    </Text>
                    {account.isCurrent ? (
                      <Icon
                        name="check"
                        size={15}
                        color={theme.color.primary}
                      />
                    ) : null}
                  </HapticPressable>
                ))}
              </View>
            ))}
          </ScrollView>
          {busy ? (
            <ActivityIndicator size="small" color={theme.color.primary} />
          ) : null}
          {error ? (
            <Text accessibilityRole="alert" style={styles.error}>
              {error}
            </Text>
          ) : null}
          <HapticPressable
            testID="drawer-account-manage"
            accessibilityRole="button"
            accessibilityLabel={t('c2.manageAccounts')}
            onPress={() => {
              setOpen(false);
              onManage();
            }}
            style={styles.option}
          >
            <Icon name="user" size={16} color={theme.color.textMuted} />
            <Text style={styles.optionText}>{t('c6.manageAccounts')}</Text>
          </HapticPressable>
        </Popover.Content>
      </Popover.Portal>
    </Popover>
  );
}
const makeStyles = (theme: Theme) =>
  StyleSheet.create({
    deviceTrigger: {
      flexShrink: 1,
      maxWidth: '100%',
      minHeight: 44,
      paddingHorizontal: theme.space.xs,
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.space.sm,
    },
    pressed: { opacity: 0.65 },
    deviceText: {
      flexShrink: 1,
      color: theme.color.text,
      ...theme.typography.listTitle,
      ...theme.typography.emphasis,
    },
    overlay: { backgroundColor: 'transparent' },
    popup: {
      padding: theme.space.sm,
      backgroundColor: theme.color.card,
      borderWidth: 0,
      borderRadius: theme.radius.lg,
    },
    accountList: { maxHeight: 320 },
    option: {
      minHeight: 46,
      paddingHorizontal: theme.space.sm,
      paddingVertical: theme.space.sm,
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.space.sm,
    },
    optionBody: { flex: 1, minWidth: 0 },
    triggerEmail: { marginTop: -theme.space.xxs },
    optionText: {
      ...theme.typography.listTitle,
      color: theme.color.text,
    },
    meta: {
      ...theme.typography.caption,
      color: theme.color.textMuted,
      marginTop: theme.space.xxs,
    },
    accountRoot: { flex: 1 },
    accountTrigger: {
      borderRadius: theme.radius.sm,
      minHeight: 50,
      paddingHorizontal: theme.space.xs,
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.space.sm,
    },
    group: {
      ...theme.typography.section,
      color: theme.color.textMuted,
      margin: theme.space.sm,
    },
    error: {
      ...theme.typography.description,
      color: theme.color.danger,
      padding: theme.space.sm,
    },
  });

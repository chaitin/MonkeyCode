/**
 * [INPUT]: 依赖 auth 服务的账号列表与切换能力、HeaderMenu 外壳。
 * [OUTPUT]: 点头像展开的账号切换菜单：切到其他账号、进账号管理。
 * [POS]: 任务页头部的账号入口；与登录页的账号列表共用同一份本地数据。
 * [PROTOCOL]: 切换语义见 auth.switchTo；已退出的账号不在这里重登，交给账号管理页。
 */

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import { HapticPressable } from '../ui/HapticPressable';

import { auth } from '../auth/session';
import { hostKeyOf } from '../lib/accounts';
import { createLogger, describeError } from '../lib/log';
import { HeaderMenu, MenuAvatar, MenuBadge, MenuRow } from './HeaderMenu';
import { Icon } from '../ui/Icon';
import { type Theme } from '../ui/theme';
import { useStyles, useTheme } from '../ui/ThemeProvider';
import type { AccountHealth, AccountSummary } from '../services';
import type { AuthSession } from '../types';

const log = createLogger('account-menu');

export interface AccountMenuProps {
  visible: boolean;
  onClose(): void;
  /** 切换成功；App 负责把新会话注入各模块 */
  onSwitched(session: AuthSession): void;
  /** 去账号管理页 */
  onManageAccounts(): void;
}

/**
 * 头像账号菜单。
 *
 * 数据每次打开都重拉：用户可能刚在账号管理页登录过新账号。
 */
export function AccountMenu({
  visible,
  onClose,
  onSwitched,
  onManageAccounts,
}: AccountMenuProps): React.JSX.Element {
  const theme = useTheme();
  const styles = useStyles(makeStyles);
  const [accounts, setAccounts] = useState<AccountSummary[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [health, setHealth] = useState<Record<string, AccountHealth>>({});
  const [pendingKey, setPendingKey] = useState<string | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!visible) return;
    let cancelled = false;
    setError('');
    auth
      .listAccounts()
      .catch(cause => {
        log.warn('读取账号列表失败', describeError(cause));
        return [] as AccountSummary[];
      })
      .then(list => {
        if (cancelled) return;
        setAccounts(list);
        setLoaded(true);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [visible]);

  /**
   * 打开时并发探测每个账号。
   *
   * 与登录页同一套规则：探到 expired 才标「登录已失效」，
   * unreachable 什么都不标——网络不好不代表账号没了。
   */
  useEffect(() => {
    if (!visible || accounts.length === 0) return;
    let cancelled = false;
    for (const account of accounts) {
      auth
        .probeAccount(account.accountKey)
        .then(result => {
          if (cancelled || result === 'unreachable') return;
          setHealth(prev =>
            prev[account.accountKey] === result
              ? prev
              : { ...prev, [account.accountKey]: result },
          );
        })
        .catch(() => undefined);
    }
    return () => {
      cancelled = true;
    };
  }, [visible, accounts]);

  const pick = useCallback(
    async (account: AccountSummary) => {
      if (account.isCurrent || pendingKey) return;

      // 已退出的账号没有凭据，switchTo 会返回 null。
      // 与其在这里再走一遍浏览器授权（需要输服务器地址），不如交给账号管理页。
      if (!account.loggedIn) {
        onClose();
        onManageAccounts();
        return;
      }

      setPendingKey(account.accountKey);
      setError('');
      try {
        const session = await auth.switchTo(account.accountKey);
        if (!session) {
          setError('该账号的登录已失效，请到账号管理里重新登录');
          return;
        }
        log.info('已切换账号', { userId: session.userId });
        onSwitched(session);
        onClose();
      } catch (cause) {
        log.error('切换账号失败', describeError(cause));
        setError('切换失败，请重试');
      } finally {
        setPendingKey(null);
      }
    },
    [onClose, onManageAccounts, onSwitched, pendingKey],
  );

  const others = useMemo(
    () => accounts.filter(account => !account.isCurrent),
    [accounts],
  );
  const current = useMemo(
    () => accounts.find(account => account.isCurrent),
    [accounts],
  );
  const busy = pendingKey !== null;

  return (
    <HeaderMenu
      visible={visible}
      onClose={onClose}
      title="切换账号"
      testID="account-menu"
      footer={
        <HapticPressable
          testID="account-menu-manage"
          accessibilityRole="button"
          accessibilityLabel="管理账号"
          onPress={() => {
            onClose();
            onManageAccounts();
          }}
          style={({ pressed }) => [
            styles.action,
            pressed && styles.actionPressed,
          ]}
        >
          <Icon name="server" size={15} color={theme.color.onDarkMuted} />
          <Text style={styles.actionText}>管理账号</Text>
          <Icon
            name="chevron-right"
            size={14}
            color={theme.color.onDarkFaint}
          />
        </HapticPressable>
      }
    >
      {!loaded ? (
        <View style={styles.loading}>
          <ActivityIndicator size="small" color={theme.color.onDarkMuted} />
        </View>
      ) : null}

      {current ? (
        <MenuRow
          testID="account-menu-current"
          title={current.userName}
          subtitle={hostKeyOf(current.serverUrl)}
          subtitleMono
          leading={
            <MenuAvatar
              name={current.userName}
              avatarUrl={current.avatarUrl}
              highlighted
            />
          }
          badges={<MenuBadge>当前</MenuBadge>}
          selected
          // 当前账号不可点：点了也没反应，不如明确禁用
          onPress={undefined}
          accessibilityLabel={`${current.userName}（当前账号）`}
          accessibilityState={{ selected: true }}
        />
      ) : null}

      {others.map(account => {
        const pending = pendingKey === account.accountKey;
        const expired = health[account.accountKey] === 'expired';
        return (
          <MenuRow
            key={account.accountKey}
            testID={`account-menu-item-${account.accountKey}`}
            title={account.userName}
            subtitle={hostKeyOf(account.serverUrl)}
            subtitleMono
            leading={
              <MenuAvatar
                name={account.userName}
                avatarUrl={account.avatarUrl}
              />
            }
            badges={
              !account.loggedIn ? (
                <MenuBadge>已退出</MenuBadge>
              ) : expired ? (
                <MenuBadge tone="warning">登录已失效</MenuBadge>
              ) : undefined
            }
            trailing={
              pending ? (
                <ActivityIndicator
                  size="small"
                  color={theme.color.onDarkMuted}
                />
              ) : null
            }
            disabled={busy}
            onPress={() => pick(account)}
            accessibilityLabel={`切换到 ${account.userName}`}
          />
        );
      })}

      {loaded && accounts.length === 0 ? (
        <Text style={styles.empty}>本机还没有其他账号</Text>
      ) : null}

      {error ? <Text style={styles.error}>{error}</Text> : null}
    </HeaderMenu>
  );
}

const makeStyles = (theme: Theme) =>
  StyleSheet.create({
    loading: { paddingVertical: theme.space.lg, alignItems: 'center' },
    empty: {
      paddingHorizontal: theme.space.md,
      paddingVertical: theme.space.md,
      ...theme.typography.description,
      color: theme.color.onDarkMuted,
    },
    error: {
      paddingHorizontal: theme.space.md,
      paddingVertical: theme.space.xs,
      ...theme.typography.description,
      color: theme.color.warning,
    },
    action: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.space.sm + 2,
      paddingHorizontal: theme.space.md,
      paddingVertical: theme.space.sm + 2,
    },
    actionPressed: { backgroundColor: theme.color.onDarkSurface },
    actionText: {
      flex: 1,
      ...theme.typography.label,
      color: theme.color.onDark,
    },
  });

export default AccountMenu;

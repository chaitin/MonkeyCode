/**
 * [INPUT]: 依赖 AccountSummary、分组函数与主题 token。
 * [OUTPUT]: 按服务器分组的账号列表：组头是 host，组内是账号行。
 * [POS]: 登录页卡片里的账号区；只负责展示与上抛事件，不持有登录状态。
 * [PROTOCOL]: 分组规则见 src/lib/accounts.ts；文案与状态见 docs/IMPLEMENTATION-PLAN.md 的登录页一节。
 */

import React from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import { HapticPressable } from '../ui/HapticPressable';

import { type AccountGroup } from '../lib/accounts';
import { Avatar } from './Avatar';
import { relativeFromMs } from '../lib/time';
import type { AccountHealth, AccountSummary } from '../services';
import { Icon } from '../ui/Icon';
import { type Theme } from '../ui/theme';
import { useStyles, useTheme } from '../ui/ThemeProvider';

export interface AccountListProps {
  groups: AccountGroup[];
  /** 正在切换的账号键；用于只在这一行显示转圈 */
  pendingKey: string | null;
  /** 全局忙碌（正在登录 / 切换中），此时所有行不可点 */
  busy: boolean;
  onPick(account: AccountSummary): void;
  onRemove(account: AccountSummary): void;
  /**
   * 点当前账号时做什么。
   *
   * 平时的登录页里当前账号不需要点（点了也没意义，所以禁用）；
   * 独立账号管理允许点当前账号回到进入前的对话，
   * 所以这个回调只在那种场景传。
   */
  onCurrentPress?(): void;
  /**
   * 各账号的探测结果。
   *
   * 先渲染列表、再异步补这个 map：探测要走网络，同步等它会把首屏拖慢。
   * 没有条目 = 还没探到（或探不到），此时不显示任何标注。
   */
  health?: Record<string, AccountHealth>;
}

/** 一行账号：头像 + 名字 + 邮箱 + 右侧箭头，末尾一个轻量的移除按钮。 */
function AccountRow({
  account,
  pending,
  disabled,
  onPress,
  onRemove,
  onCurrent,
  health,
}: {
  account: AccountSummary;
  pending: boolean;
  disabled: boolean;
  onPress(): void;
  onRemove(): void;
  /** 当前账号被点时的动作；不传则当前账号不可点 */
  onCurrent?(): void;
  health?: AccountHealth;
}): React.JSX.Element {
  const theme = useTheme();
  const styles = useStyles(makeStyles);
  // 当前账号只在给了 onCurrent 时才可点。
  // 平时它不可点：点了也没有意义，静默无反应会让人以为没点上。
  const currentTappable = account.isCurrent && onCurrent !== undefined;
  const inactive =
    (!currentTappable && account.isCurrent) || pending || disabled;

  return (
    <View style={styles.row}>
      <HapticPressable
        accessibilityRole="button"
        accessibilityLabel={
          account.isCurrent
            ? currentTappable
              ? `${account.userName}（当前账号），点按离开账号管理`
              : `${account.userName}（当前账号）`
            : account.loggedIn
            ? `切换到 ${account.userName}`
            : `重新登录 ${account.userName}`
        }
        accessibilityState={{ disabled: inactive }}
        testID={`account-row-${account.accountKey}`}
        disabled={inactive}
        onPress={currentTappable ? onCurrent : onPress}
        style={({ pressed }) => [styles.main, pressed && styles.pressed]}
      >
        <Avatar
          userName={account.userName}
          avatarUrl={account.avatarUrl}
          size={32}
        />

        <View style={styles.body}>
          <View style={styles.nameLine}>
            <Text numberOfLines={1} style={styles.name}>
              {account.userName}
            </Text>
            {account.isCurrent ? (
              <Text style={styles.badgeCurrent}>当前</Text>
            ) : null}
            {!account.loggedIn ? (
              <Text style={styles.badgeSignedOut}>已退出</Text>
            ) : health === 'expired' ? (
              <Text
                style={styles.badgeExpired}
                testID={`account-expired-${account.accountKey}`}
              >
                登录已失效
              </Text>
            ) : null}
          </View>
          {account.userEmail ? (
            <Text numberOfLines={1} style={styles.meta}>
              {account.userEmail}
            </Text>
          ) : null}
        </View>

        {pending ? (
          <ActivityIndicator size="small" color={theme.color.textMuted} />
        ) : account.isCurrent && !currentTappable ? null : (
          <Icon name="chevron-right" size={16} color={theme.color.textFaint} />
        )}
      </HapticPressable>

      <HapticPressable
        accessibilityRole="button"
        accessibilityLabel={`移除 ${account.userName}`}
        testID={`account-remove-${account.accountKey}`}
        onPress={onRemove}
        hitSlop={10}
        style={({ pressed }) => [styles.remove, pressed && styles.pressed]}
      >
        <Icon name="close" size={14} color={theme.color.textFaint} />
      </HapticPressable>
    </View>
  );
}

/**
 * 账号列表。
 *
 * 组头不用「服务器」这类标签，直接显示 host：用户认的是地址，
 * 一个「服务器」标题占一行高度却不提供信息。
 */
export function AccountList({
  groups,
  pendingKey,
  busy,
  onPick,
  onRemove,
  onCurrentPress,
  health,
}: AccountListProps): React.JSX.Element {
  const theme = useTheme();
  const styles = useStyles(makeStyles);
  const healthMap = health ?? {};
  return (
    <View style={styles.list}>
      {groups.map((group, groupIndex) => (
        <View
          key={group.host}
          style={groupIndex > 0 ? styles.groupGap : undefined}
        >
          <View style={styles.groupHeader}>
            <Icon name="server" size={13} color={theme.color.textFaint} />
            <Text numberOfLines={1} style={styles.groupHost}>
              {group.host}
            </Text>
            <Text style={styles.groupTime}>
              {relativeFromMs(group.lastUsedAt)}
            </Text>
          </View>

          {group.accounts.map(account => (
            <AccountRow
              key={account.accountKey}
              account={account}
              pending={pendingKey === account.accountKey}
              disabled={busy || pendingKey !== null}
              onPress={() => onPick(account)}
              onRemove={() => onRemove(account)}
              onCurrent={account.isCurrent ? onCurrentPress : undefined}
              health={healthMap[account.accountKey]}
            />
          ))}
        </View>
      ))}
    </View>
  );
}

const makeStyles = (theme: Theme) =>
  StyleSheet.create({
    list: { marginTop: theme.space.xxs },
    groupGap: { marginTop: theme.space.gap },
    groupHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.space.xs,
      paddingBottom: theme.space.xs,
    },
    groupHost: {
      flex: 1,
      ...theme.typography.codeCaption,
      color: theme.color.textMuted,
    },
    groupTime: {
      ...theme.typography.caption,
      color: theme.color.textFaint,
    },
    row: { flexDirection: 'row', alignItems: 'center' },
    main: {
      flex: 1,
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.space.gap,
      paddingVertical: theme.space.gap,
      paddingRight: theme.space.xs,
    },
    body: { flex: 1 },
    nameLine: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.space.xs,
    },
    name: {
      flexShrink: 1,
      ...theme.typography.listTitle,
      color: theme.color.text,
    },
    badgeCurrent: {
      ...theme.typography.caption,
      color: theme.color.primaryForeground,
      backgroundColor: theme.color.primary,
      borderRadius: theme.radius.xs,
      paddingHorizontal: 4,
      paddingVertical: 1,
      overflow: 'hidden',
    },
    badgeExpired: {
      ...theme.typography.caption,
      // 失效不是错误（重登即可），用警示色而不是危险色
      color: theme.color.warning,
      borderWidth: theme.hairline,
      borderColor: theme.color.warning,
      borderRadius: theme.radius.xs,
      paddingHorizontal: 4,
      paddingVertical: 1,
      overflow: 'hidden',
    },
    badgeSignedOut: {
      ...theme.typography.caption,
      color: theme.color.textMuted,
      borderWidth: theme.hairline,
      borderColor: theme.color.borderStrong,
      borderRadius: theme.radius.xs,
      paddingHorizontal: 4,
      paddingVertical: 1,
      overflow: 'hidden',
    },
    meta: {
      marginTop: 1,
      ...theme.typography.caption,
      color: theme.color.textMuted,
    },
    remove: {
      width: 32,
      height: 32,
      alignItems: 'center',
      justifyContent: 'center',
    },
    pressed: { opacity: 0.6 },
  });

export default AccountList;

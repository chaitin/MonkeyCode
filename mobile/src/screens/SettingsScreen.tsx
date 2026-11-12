/** Settings home composed with HeroUI cards, list groups and account-scoped queries. */
import React, { useCallback, useMemo } from 'react';
import { Linking, StyleSheet, Text, View } from 'react-native';
import { Avatar } from 'heroui-native/avatar';
import { APP_VERSION } from '../build';
import type { AuthSession } from '../types';
import type { AccountSummary } from '../services';
import { avatarText } from '../lib/accounts';
import { useAccountGroups } from '../store/account-groups';
import { useUI } from '../store/ui';
import {
  useAccountArchiveSize,
  formatArchiveBytes,
} from '../store/archive-size';
import { useRuntimeConnectionStatus } from '../store/runtime-status';
import { useCommunityLink } from '../store/community-link';
import { useModelCatalog } from '../store/models';
import { useSettingsConfig, useSettingsQuery } from '../store/settings';
import { useRoleConfig, roleDisplayName, userDisplayName } from '../store/role';
import {
  settingsResourceLists,
  resourceCounts,
  modelCounts,
} from '../lib/settings-resources';
import {
  fetchCreditAccount,
  fetchTodayConsumption,
  formatCredit,
  formatLocalDeadline,
  accountIdentity,
} from '../api/settings';
import { SettingsPage } from '../ui/settings/SettingsPage';
import { SettingsSection } from '../ui/settings/SettingsSection';
import { SettingsRow } from '../ui/settings/SettingsRow';
import { SettingsCard, SettingsButton } from '../ui/settings/controls';
import { useStyles } from '../ui/ThemeProvider';
import type { Theme } from '../ui/theme';
import { showToast } from '../ui/toast';
import { ResourceLoading } from '../ui/settings/ResourceLoading';
import { openSheet } from '../store/sheets';
import { checkForUpdates, useAppUpdate } from '../update/service';
import { themeModeLabel } from './AppearanceScreen';
import type { SettingsDetailPage } from './SettingsDetailScreen';

export interface SettingsScreenProps {
  session?: AuthSession | null;
  machineId?: string | null;
  onBack?(): void;
  onOpenAppearance?(): void;
  onOpenModels?(): void;
  onOpenRoleConfig?(): void;
  onOpenPage?(page: SettingsDetailPage): void;
}

function AccountOverview({ session }: { session: AuthSession }) {
  const styles = useStyles(makeStyles);
  const accounts = useMemo<AccountSummary[]>(
    () => [
      {
        accountKey: `${session.serverUrl}#${session.userId}`,
        serverUrl: session.serverUrl,
        userId: session.userId,
        userName: session.userName,
        userEmail: session.userEmail,
        loggedIn: true,
        isCurrent: true,
        lastUsedAt: 0,
      },
    ],
    [session.serverUrl, session.userId, session.userName, session.userEmail],
  );
  const groups = useAccountGroups(accounts, true);
  const load = useCallback(async (signal?: AbortSignal) => {
    const [account, today] = await Promise.allSettled([
      fetchCreditAccount(signal),
      fetchTodayConsumption(signal),
    ]);
    return {
      account: account.status === 'fulfilled' ? account.value : null,
      today: today.status === 'fulfilled' ? today.value : null,
    };
  }, []);
  const query = useSettingsQuery(
    `${session.serverUrl}:${session.userId}`,
    load,
  );
  const account = query.value?.account;
  return (
    <View style={styles.identity} testID="settings-identity">
      <SettingsCard testID="settings-account-card">
        <SettingsCard.Body>
          <View style={styles.profile}>
            <Avatar alt={session.userName} size="md" style={styles.avatar}>
              {session.avatarUrl ? (
                <Avatar.Image source={{ uri: session.avatarUrl }} />
              ) : null}
              <Avatar.Fallback>{avatarText(session.userName)}</Avatar.Fallback>
            </Avatar>
            <View style={styles.grow}>
              <Text style={styles.name}>{session.userName}</Text>
              {session.userEmail ? (
                <Text style={styles.muted}>{session.userEmail}</Text>
              ) : null}
            </View>
          </View>
          <View style={styles.context}>
            <View style={styles.metric}>
              <Text style={styles.label}>所属团队</Text>
              <Text style={[styles.label, styles.teamName]}>
                {groups[0]?.label || '团队信息读取中…'}
              </Text>
            </View>
            <Text selectable style={[styles.muted, styles.teamText]}>
              {session.serverUrl}
            </Text>
          </View>
        </SettingsCard.Body>
      </SettingsCard>
      <SettingsCard testID="settings-credit-card">
        <SettingsCard.Body>
          <View style={styles.credit}>
            <View style={styles.metric}>
              <Text style={styles.label}>今日消耗</Text>
              <Text style={styles.label}>
                {query.loading ? '读取中…' : query.value?.today ?? '暂不可用'}
              </Text>
            </View>
            <View style={styles.metric}>
              <Text style={styles.label}>本周期额度</Text>
              <Text style={styles.label}>
                {account
                  ? `${formatCredit(account.balance)} / ${formatCredit(
                      account.quota,
                    )}`
                  : query.loading
                  ? '读取中…'
                  : '暂不可用'}
              </Text>
            </View>
            {account ? (
              <Text style={styles.deadline}>
                截止于: {formatLocalDeadline(account.period_end_at)}
              </Text>
            ) : null}
            <Text style={styles.muted}>用量明细请在电脑端查看</Text>
            {!query.loading && (!account || query.value?.today === null) ? (
              <SettingsButton variant="ghost" onPress={() => query.reload()}>
                <SettingsButton.Label>重新读取积分</SettingsButton.Label>
              </SettingsButton>
            ) : null}
          </View>
        </SettingsCard.Body>
      </SettingsCard>
    </View>
  );
}

export function SettingsScreen({
  session,
  machineId,
  onBack,
  onOpenAppearance,
  onOpenModels,
  onOpenRoleConfig,
  onOpenPage,
}: SettingsScreenProps) {
  const ui = useUI();
  const styles = useStyles(makeStyles);
  const communityLink = useCommunityLink();
  const cache = useAccountArchiveSize(session?.serverUrl, session?.userId);
  const runtimeStatus = useRuntimeConnectionStatus(
    machineId ?? ui.activeMachineId,
  );
  const role = useRoleConfig();
  const { models, ready } = useModelCatalog();
  const resources = useSettingsConfig(
    machineId ?? ui.activeMachineId,
    accountIdentity(),
  );
  const lists = resources.value ? settingsResourceLists(resources.value) : null;
  const countFor = (page: keyof NonNullable<typeof lists>) =>
    lists ? (
      resourceCounts(lists[page], session?.userId)
    ) : resources.loading ? (
      <ResourceLoading small />
    ) : (
      '暂不可用'
    );
  const open = (page: SettingsDetailPage) => () => onOpenPage?.(page);
  const update = useAppUpdate();
  const updating = Boolean(update.available);
  /*
    更新不再有二级页：有候选就直接弹提示；没有就先手动检查一次，
    查到再弹，查不到只提示已是最新。手动检查不受 12 小时提示限频影响。
  */
  const checkUpdates = () => {
    if (!update.enabled) {
      showToast('此安装包未配置应用内更新');
      return;
    }
    if (update.available) {
      openSheet({ kind: 'app-update', info: update.available });
      return;
    }
    checkForUpdates(true, true)
      .then(info => {
        if (info) openSheet({ kind: 'app-update', info });
        else showToast('当前已是最新版本');
      })
      .catch((error: unknown) =>
        showToast(error instanceof Error ? error.message : '检查更新失败'),
      );
  };
  return (
    <SettingsPage
      title="设置"
      onBack={() => onBack?.()}
      backTestID="settings-back"
    >
      {session ? (
        <AccountOverview
          key={`${session.serverUrl}:${session.userId}`}
          session={session}
        />
      ) : null}
      <SettingsSection label="偏好" testID="settings-prefs">
        <SettingsRow
          icon="palette"
          label="外观与显示"
          value={themeModeLabel(ui.themeMode)}
          onPress={onOpenAppearance}
          testID="settings-appearance"
        />
        <SettingsRow
          icon="messages-square"
          label="对话展示"
          onPress={open('conversation')}
          testID="settings-conversation"
        />
        <SettingsRow
          icon="user"
          label="对话形象"
          value={`${userDisplayName(role.user ?? null)} / ${roleDisplayName(
            role.assistant ?? null,
          )}`}
          onPress={onOpenRoleConfig}
          testID="settings-role-config"
        />
        <SettingsRow
          icon="pointer"
          label="交互反馈"
          onPress={open('interaction')}
        />
        <SettingsRow
          icon="globe"
          label="语言"
          value="简体中文"
          onPress={open('language')}
        />
      </SettingsSection>
      <SettingsSection label="AI 资源" testID="settings-resources">
        <SettingsRow
          icon="sparkle"
          label="模型"
          value={ready ? modelCounts(models) : <ResourceLoading small />}
          onPress={onOpenModels}
          testID="settings-models"
        />
        <SettingsRow
          icon="bot"
          label="专家"
          value={countFor('experts')}
          onPress={open('experts')}
        />
        <SettingsRow
          icon="puzzle"
          label="技能"
          value={countFor('skills')}
          onPress={open('skills')}
        />
        <SettingsRow
          icon="shield"
          label="规则"
          value={countFor('rules')}
          onPress={open('rules')}
        />
        <SettingsRow
          icon="link"
          label="连接器"
          value={countFor('connectors')}
          onPress={open('connectors')}
        />
      </SettingsSection>
      <SettingsSection label="诊断和反馈" testID="settings-diagnostics">
        <SettingsRow
          icon="database"
          label="本机缓存"
          value={
            cache.value === null
              ? cache.error
                ? '暂不可用'
                : '读取中…'
              : formatArchiveBytes(cache.value)
          }
          onPress={open('cache')}
        />
        <SettingsRow
          icon="network"
          label="连接状态"
          value={`Runtime ${runtimeStatus}`}
          onPress={open('connection')}
        />
        <SettingsRow
          icon="messages-square"
          label="反馈问题"
          onPress={open('feedback')}
        />
        {communityLink ? (
          <SettingsRow
            icon="link"
            label="加入交流群"
            onPress={() =>
              Linking.openURL(communityLink).catch(() =>
                showToast('无法打开加群链接，请确认已安装对应 App'),
              )
            }
          />
        ) : null}
      </SettingsSection>
      <SettingsSection label="关于与更新" testID="settings-about">
        <SettingsRow
          icon="info"
          testID="settings-update"
          label="检查更新"
          value={
            updating && update.available ? (
              <View testID="settings-update-badge" style={styles.updateValue}>
                <View style={styles.updateDot} />
                <Text style={styles.updateText} numberOfLines={1}>
                  新版本 {update.available.version}
                </Text>
              </View>
            ) : update.checking ? (
              '正在检查…'
            ) : (
              APP_VERSION
            )
          }
          onPress={checkUpdates}
        />
        <SettingsRow
          icon="globe"
          label="产品官网"
          value="work.baizhi.cloud"
          onPress={() =>
            Linking.openURL('https://work.baizhi.cloud/').catch(() =>
              showToast('无法打开网页'),
            )
          }
        />
      </SettingsSection>
    </SettingsPage>
  );
}
const makeStyles = (t: Theme) =>
  StyleSheet.create({
    // 有更新时行尾显示「小红点 + 新版本号」；小红点与侧栏设置图标共用同一颜色。
    updateValue: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'flex-end',
      flex: 1,
      minWidth: 0,
      gap: 6,
    },
    updateDot: {
      width: 6,
      height: 6,
      borderRadius: 3,
      backgroundColor: t.color.danger,
    },
    updateText: {
      ...t.typography.description,
      color: t.color.textMuted,
      flexShrink: 1,
      textAlign: 'right',
    },
    identity: {
      marginHorizontal: t.gutter,
      marginTop: t.space.sm,
      gap: t.space.gap,
    },
    avatar: {
      borderRadius: t.radius.group / 2,
      borderTopLeftRadius: t.radius.group / 2,
      borderTopRightRadius: t.radius.group / 2,
      borderBottomLeftRadius: t.radius.group / 2,
      borderBottomRightRadius: t.radius.group / 2,
      overflow: 'hidden',
    },
    profile: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: t.space.gap,
      padding: t.space.md,
    },
    grow: { flex: 1, minWidth: 0 },
    name: { ...t.typography.navigation, color: t.color.text },
    muted: { ...t.typography.description, color: t.color.textMuted },
    context: {
      paddingHorizontal: t.space.md,
      paddingBottom: t.space.md,
      gap: 3,
    },
    teamName: { flex: 1, minWidth: 0, textAlign: 'right' },
    teamText: { textAlign: 'right' },
    credit: {
      padding: t.space.md,
      gap: t.space.sm,
    },
    metric: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      gap: t.space.gap,
    },
    label: { ...t.typography.listTitle, color: t.color.text },
    deadline: {
      ...t.typography.description,
      color: t.color.textMuted,
      textAlign: 'right',
    },
  });
export default SettingsScreen;

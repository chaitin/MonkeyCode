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
import { LOCALES, currentLocale, t } from '../i18n';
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
import { Markdown } from '../components/markdown/Render';
import { OEM, oemSupport } from '../oem';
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
              <Text style={styles.label}>{t('settingsHome.team')}</Text>
              <Text style={[styles.label, styles.teamName]}>
                {groups[0]?.label || t('settingsHome.teamLoading')}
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
              <Text style={styles.label}>{t('settingsHome.todayUsage')}</Text>
              <Text style={styles.label}>
                {query.loading
                  ? t('settingsHome.loading')
                  : query.value?.today ?? t('settingsHome.unavailable')}
              </Text>
            </View>
            <View style={styles.metric}>
              <Text style={styles.label}>{t('settingsHome.periodQuota')}</Text>
              <Text style={styles.label}>
                {account
                  ? `${formatCredit(account.balance)} / ${formatCredit(
                      account.quota,
                    )}`
                  : query.loading
                  ? t('settingsHome.loading')
                  : t('settingsHome.unavailable')}
              </Text>
            </View>
            {account ? (
              <Text style={styles.deadline}>
                {t('settingsHome.periodDeadline', {
                  time: formatLocalDeadline(account.period_end_at),
                })}
              </Text>
            ) : null}
            <Text style={styles.muted}>{t('settingsHome.usageHint')}</Text>
            {!query.loading && (!account || query.value?.today === null) ? (
              <SettingsButton variant="ghost" onPress={() => query.reload()}>
                <SettingsButton.Label>
                  {t('settingsHome.reloadCredits')}
                </SettingsButton.Label>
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
  // OEM 支持信息存在时新增一个分区；不替换原有「反馈问题」与「加入交流群」——
  // 那两行分别是产品功能与社群入口，与客户的「技术支持」语义不同。
  const supportMarkdown = oemSupport(currentLocale());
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
      t('settingsHome.unavailable')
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
      showToast(t('settingsHome.noInAppUpdate'));
      return;
    }
    if (update.available) {
      openSheet({ kind: 'app-update', info: update.available });
      return;
    }
    checkForUpdates(true, true)
      .then(info => {
        if (info) openSheet({ kind: 'app-update', info });
        else showToast(t('settingsHome.alreadyLatest'));
      })
      .catch((error: unknown) =>
        showToast(
          error instanceof Error
            ? error.message
            : t('settingsHome.checkUpdateFailed'),
        ),
      );
  };
  return (
    <SettingsPage
      title={t('settingsHome.title')}
      onBack={() => onBack?.()}
      backTestID="settings-back"
    >
      {session ? (
        <AccountOverview
          key={`${session.serverUrl}:${session.userId}`}
          session={session}
        />
      ) : null}
      <SettingsSection
        label={t('settingsHome.prefs')}
        testID="settings-prefs"
      >
        <SettingsRow
          icon="palette"
          label={t('settingsHome.appearance')}
          value={themeModeLabel(ui.themeMode)}
          onPress={onOpenAppearance}
          testID="settings-appearance"
        />
        <SettingsRow
          icon="messages-square"
          label={t('settingsHome.conversation')}
          onPress={open('conversation')}
          testID="settings-conversation"
        />
        <SettingsRow
          icon="user"
          label={t('settingsHome.roleConfig')}
          value={`${userDisplayName(role.user ?? null)} / ${roleDisplayName(
            role.assistant ?? null,
          )}`}
          onPress={onOpenRoleConfig}
          testID="settings-role-config"
        />
        <SettingsRow
          icon="pointer"
          label={t('settings.interaction')}
          onPress={open('interaction')}
        />
        <SettingsRow
          icon="globe"
          label={t('settings.language')}
          value={LOCALES.find(x => x.value === (ui.locale ?? 'zh-CN'))?.label}
          onPress={open('language')}
          testID="settings-language"
        />
      </SettingsSection>
      <SettingsSection
        label={t('settingsHome.aiResources')}
        testID="settings-resources"
      >
        <SettingsRow
          icon="sparkle"
          label={t('settingsHome.models')}
          value={ready ? modelCounts(models) : <ResourceLoading small />}
          onPress={onOpenModels}
          testID="settings-models"
        />
        <SettingsRow
          icon="bot"
          label={t('settingsHome.experts')}
          value={countFor('experts')}
          onPress={open('experts')}
        />
        <SettingsRow
          icon="puzzle"
          label={t('settingsHome.skills')}
          value={countFor('skills')}
          onPress={open('skills')}
        />
        <SettingsRow
          icon="shield"
          label={t('settingsHome.rules')}
          value={countFor('rules')}
          onPress={open('rules')}
        />
        <SettingsRow
          icon="link"
          label={t('settingsHome.connectors')}
          value={countFor('connectors')}
          onPress={open('connectors')}
        />
      </SettingsSection>
      <SettingsSection
        label={t('settingsHome.diagnostics')}
        testID="settings-diagnostics"
      >
        <SettingsRow
          icon="database"
          label={t('settingsHome.localCache')}
          value={
            cache.value === null
              ? cache.error
                ? t('settingsHome.unavailable')
                : t('settingsHome.loading')
              : formatArchiveBytes(cache.value, cache.partial)
          }
          onPress={open('cache')}
        />
        <SettingsRow
          icon="network"
          label={t('settingsHome.connection')}
          value={`Runtime ${runtimeStatus}`}
          onPress={open('connection')}
        />
        <SettingsRow
          icon="messages-square"
          label={t('settingsHome.feedback')}
          onPress={open('feedback')}
        />
        {ui.chatDebug?.visible ? (
          <SettingsRow icon="code" label="Debug 参数" onPress={open('chatDebug')} />
        ) : null}
        {communityLink && !supportMarkdown ? (
          <SettingsRow
            icon="link"
            label={t('settingsHome.joinGroup')}
            onPress={() =>
              Linking.openURL(communityLink).catch(() =>
                showToast(t('settingsHome.groupLinkFailed')),
              )
            }
          />
        ) : null}
      </SettingsSection>
      {supportMarkdown ? (
        <SettingsSection label={t('settingsHome.contact')} testID="settings-oem-support">
          <View style={styles.supportBlock}>
            <Markdown text={supportMarkdown} />
          </View>
        </SettingsSection>
      ) : null}
      <SettingsSection
        label={t('settingsHome.about')}
        testID="settings-about"
      >
        <SettingsRow
          icon="info"
          testID="settings-update"
          label={t('settingsHome.checkUpdate')}
          value={
            updating && update.available ? (
              <View testID="settings-update-badge" style={styles.updateValue}>
                <View style={styles.updateDot} />
                <Text style={styles.updateText} numberOfLines={1}>
                  {t('settingsHome.newVersion', {
                    version: update.available.version,
                  })}
                </Text>
              </View>
            ) : update.checking ? (
              t('settingsHome.checking')
            ) : (
              APP_VERSION
            )
          }
          onPress={checkUpdates}
        />
        <SettingsRow
          icon="globe"
          label={t('settingsHome.officialSite')}
          value="work.baizhi.cloud"
          onPress={() =>
            Linking.openURL('https://work.baizhi.cloud/').catch(() =>
              showToast(t('settingsHome.openWebFailed')),
            )
          }
        />
      </SettingsSection>
    </SettingsPage>
  );
}
const makeStyles = (th: Theme) =>
  StyleSheet.create({
    supportBlock: { paddingHorizontal: th.gutter, paddingVertical: th.space.md },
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
      backgroundColor: th.color.danger,
    },
    updateText: {
      ...th.typography.description,
      color: th.color.textMuted,
      flexShrink: 1,
      textAlign: 'right',
    },
    identity: {
      marginHorizontal: th.gutter,
      marginTop: th.space.sm,
      gap: th.space.gap,
    },
    avatar: {
      borderRadius: th.radius.group / 2,
      borderTopLeftRadius: th.radius.group / 2,
      borderTopRightRadius: th.radius.group / 2,
      borderBottomLeftRadius: th.radius.group / 2,
      borderBottomRightRadius: th.radius.group / 2,
      overflow: 'hidden',
    },
    profile: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: th.space.gap,
      padding: th.space.md,
    },
    grow: { flex: 1, minWidth: 0 },
    name: { ...th.typography.navigation, color: th.color.text },
    muted: { ...th.typography.description, color: th.color.textMuted },
    context: {
      paddingHorizontal: th.space.md,
      paddingBottom: th.space.md,
      gap: 3,
    },
    teamName: { flex: 1, minWidth: 0, textAlign: 'right' },
    teamText: { textAlign: 'right' },
    credit: {
      padding: th.space.md,
      gap: th.space.sm,
    },
    metric: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      gap: th.space.gap,
    },
    label: { ...th.typography.listTitle, color: th.color.text },
    deadline: {
      ...th.typography.description,
      color: th.color.textMuted,
      textAlign: 'right',
    },
  });
export default SettingsScreen;

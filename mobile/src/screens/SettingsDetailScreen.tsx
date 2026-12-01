/**
 * [INPUT]: 依赖设置子页路由、执行设备与显示偏好。
 * [OUTPUT]: 打开指定设置页，将审核记录交给账号查询页。
 * [POS]: 设置导航的二级入口。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Alert,
  Platform,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { APP_VERSION } from '../build';
import { auth } from '../auth/session';
import { fetchMe } from '../api/me';
import {
  accountIdentity,
  assertAccount,
  requestSettings,
} from '../api/settings';
import { loadOrCreateMachineId } from '../lib/endpoint-id';
import { copyText } from '../lib/clipboard';
import { describeMobileClient } from '../lib/client-info';
import { devicePlatformName } from '../lib/device-platform';
import { DevicePlatformIcon } from '../components/DevicePlatformIcon';
import { haptic, supportsHaptics } from '../lib/haptics';
import { clearAccountArchives, recalculateAccountArchiveSize } from '../store/archive';
import {
  cacheStatsSupported,
  clearCache,
  readCacheUsage,
  type CacheCategory,
  type CacheUsage,
} from '../lib/cache-stats';
import {
  useAccountArchiveSize,
  formatArchiveBytes,
} from '../store/archive-size';
import { useRuntimeConnectionStatus } from '../store/runtime-status';
import {
  setChatAlignTop,
  setChatDebug,
  CHAT_DEBUG_DEFAULTS,
  uiSnapshot,
  setHaptics,
  setMessageAnchorBubble,
  setMotionReduced,
  setUserMarkdown,
  useUI,
} from '../store/ui';
import { useDevices } from '../store/devices';
import { useSettingsConfig, useSettingsQuery } from '../store/settings';
import { ResourceReviewsScreen } from './ResourceReviewsScreen';
import { SettingsPage } from '../ui/settings/SettingsPage';
import { LanguageSettings } from './LanguageSettings';
import {
  SettingsSection,
  SettingsSectionHeading,
} from '../ui/settings/SettingsSection';
import { SettingsRow } from '../ui/settings/SettingsRow';
import {
  SettingsButton,
  SettingsControlField,
  SettingsInput,
  SettingsSelect,
} from '../ui/settings/controls';
import { useStyles } from '../ui/ThemeProvider';
import type { Theme } from '../ui/theme';
import { showToast } from '../ui/toast';
import { uuidV4 } from '../lib/id';
import {
  FEEDBACK_CATEGORIES,
  FEEDBACK_CATEGORY_LABELS,
  FEEDBACK_CONTENT_MAX,
  submitFeedback,
  type FeedbackCategory,
} from '../api/feedback';
import { AppLogsSection } from '../components/AppLogsSection';
import { CrashLogsSection } from '../components/CrashLogsSection';
import { t } from '../i18n';
import {
  QueryState,
  ResourceSettingsScreen,
  type ResourcePage,
} from './ResourceSettingsScreen';

export type SettingsDetailPage =
  | 'reviews'
  | 'conversation'
  | 'interaction'
  | 'language'
  | 'notifications'
  | 'cache'
  | 'connection'
  | 'feedback'
  | 'chatDebug'
  | ResourcePage;
/** 页面标题。用取值函数：写成常量会在模块加载时就定下文案。 */
const titles: Record<SettingsDetailPage, () => string> = {
  reviews: () => t('reviews.title'),
  chatDebug: () => 'Debug 参数',
  conversation: () => t('settingsX.conversation'),
  interaction: () => t('settingsX.interaction'),
  language: () => t('settingsX.language'),
  notifications: () => t('settingsX.notifications'),
  cache: () => t('settingsX.cache'),
  connection: () => t('settingsX.connection'),
  // main 已移除独立的「检查更新」页，只保留标题改动
  feedback: () => t('settingsX.feedback'),
  experts: () => t('settingsX.experts'),
  skills: () => t('settingsX.skills'),
  rules: () => t('settingsX.rules'),
  connectors: () => t('settingsX.connectors'),
};
export function SettingsDetailScreen({
  page,
  machineId,
  resourceId,
  onBack,
  onOpen,
}: {
  page: SettingsDetailPage;
  machineId: string | null;
  resourceId?: string;
  onBack(): void;
  onOpen(page: SettingsDetailPage, id?: string): void;
}) {
  const ui = useUI();
  const styles = useStyles(makeStyles);
  const { devices } = useDevices();
  const deviceName =
    devices.find(x => x.machineId === machineId)?.displayName ||
    t('settingsX.noDevice');
  if (page === 'reviews') return <ResourceReviewsScreen onBack={onBack} />;
  if (['experts', 'skills', 'rules', 'connectors'].includes(page))
    return (
      <ResourceSettingsScreen
        key={`${accountIdentity()}:${machineId}:${page}:${resourceId}`}
        page={page as ResourcePage}
        machineId={machineId}
        deviceName={deviceName}
        resourceId={resourceId}
        onBack={onBack}
        onSelect={id => onOpen(page, id)}
      />
    );
  return (
    <SettingsPage
      title={titles[page]()}
      onBack={onBack}
      backTestID={`settings-${page}-back`}
    >
      {page === 'notifications' ? (
        <Text style={styles.note}>{t('settingsX.noPush')}</Text>
      ) : null}
      {page === 'conversation' ? (
        <>
          <SettingsSection label={t('settingsX.localDisplay')}>
            <SettingsControlField
              testID="settings-user-markdown"
              label={t('settingsX.userMarkdown')}
              description={t('settingsX.userMarkdownHint')}
              value={ui.userMarkdown}
              onValueChange={setUserMarkdown}
            />
            <SettingsControlField
              testID="settings-chat-align-top"
              label={t('settingsX.chatAlignTop')}
              description={t('settingsX.chatAlignTopHint')}
              value={ui.chatAlignTop}
              onValueChange={setChatAlignTop}
            />
            <SettingsControlField
              testID="settings-message-anchor-bubble"
              label={t('settingsX.messageAnchorBubble')}
              description={t('settingsX.messageAnchorBubbleHint')}
              value={ui.messageAnchorBubble}
              onValueChange={setMessageAnchorBubble}
            />
          </SettingsSection>
          <ToolSummaryPreference
            machineId={machineId}
            deviceName={deviceName}
          />
        </>
      ) : null}
      {page === 'interaction' ? (
        <>
          <SettingsSection label={t('settingsX.interaction')}>
            <SettingsControlField
              testID="settings-motion"
              label={t('settingsX.motionReduced')}
              description={t('settingsX.motionReducedHint')}
              value={ui.motionReduced}
              onValueChange={setMotionReduced}
            />
            {supportsHaptics() ? (
              <SettingsControlField
                testID="settings-haptics"
                label={t('settingsX.haptics')}
                description={t('settingsX.hapticsHint')}
                value={ui.haptics}
                onValueChange={v => {
                  setHaptics(v);
                  if (v) haptic('light');
                }}
              />
            ) : null}
          </SettingsSection>
          <Text style={styles.note}>
            {t('settingsX.motionNote')}
          </Text>
        </>
      ) : null}
      {page === 'language' ? <LanguageSettings /> : null}
      {page === 'cache' ? <CachePreference /> : null}
      {page === 'connection' ? (
        <ConnectionDetails machineId={machineId} deviceName={deviceName} />
      ) : null}
      {page === 'feedback' ? <FeedbackForm /> : null}
      {page === 'chatDebug' && ui.chatDebug.visible ? (
        <SettingsSection label="对话列表自动滚动">
          {([
            ['geometry', '跟随底部时调整位置', '内容增高或视口缩小时滚到底部。'],
            ['lifecycle', '进入、恢复及消息更新时贴底', '包括首屏定位和流式尾部更新。'],
            ['interaction', '新提问或权限卡出现时贴底', '允许新交互重新开启底部跟随。'],
            ['history', '顶部补入历史时保持阅读位置', '允许原生列表补偿偏移，不影响加载历史。'],
            ['logging', '输出 ChatView 主动滚动日志', '记录主动滚动、虚拟窗口和消息数据增减、索引与视口参数；无需开启 Toast，不含正文。'],
            ['countToast', '提示列表消息数量变化', '区分消息数据和虚拟窗口，显示上方、下方增加或减少的条数。'],
            ['disableVirtualScroll', '禁用虚拟滚动', '进入时只显示最近五轮；点击加载历史补充，已显示的消息不会因滚出屏幕而卸载。'],
          ] as const).map(([key, label, description]) => (
            <SettingsControlField key={key} testID={`settings-debug-${key}`} label={label}
              description={description + debugDefaultSuffix(CHAT_DEBUG_DEFAULTS[key])} value={ui.chatDebug[key]}
              onValueChange={value => setChatDebug(key, value)} />
          ))}
          {Platform.OS === 'android' ? (
            <SettingsControlField testID="settings-debug-disableAndroidBlur" label="禁用实时背景模糊"
              description={'暂停 Android 背景模糊采样，保留布局和侧栏动画。' + debugDefaultSuffix(CHAT_DEBUG_DEFAULTS.disableAndroidBlur)}
              value={ui.chatDebug.disableAndroidBlur}
              onValueChange={value => setChatDebug('disableAndroidBlur', value)} />
          ) : null}
        </SettingsSection>
      ) : null}
    </SettingsPage>
  );
}
function debugDefaultSuffix(enabled: boolean): string {
  return enabled ? ' (默认开)' : ' (默认关)';
}

function ToolSummaryPreference({
  machineId,
  deviceName,
}: {
  machineId: string | null;
  deviceName: string;
}) {
  const styles = useStyles(makeStyles);
  const query = useSettingsConfig(machineId, accountIdentity());
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const update = async (tool_summaries: boolean) => {
    if (saving) return;
    setSaving(true);
    setError(null);
    try {
      await requestSettings(
        machineId,
        '_monkeyai/config/display/set',
        { tool_summaries },
        true,
      );
      await query.reload();
    } catch (e) {
      setError(
        e instanceof Error ? e.message : t('settingsX.saveFailed'),
      );
    } finally {
      setSaving(false);
    }
  };
  return (
    <>
      <SettingsSection
        label={t('settingsX.deviceSection')}
        value={deviceName}
      >
        <SettingsControlField
          testID="settings-tool-summary"
          label={t('settingsX.toolSummary')}
          description={t('settingsX.toolSummaryHint')}
          value={query.value?.display?.tool_summaries === true}
          disabled={!query.value || saving}
          onValueChange={v => update(v)}
        />
      </SettingsSection>
      <Text style={styles.note}>
        {t('settingsX.toolSummaryNote', { device: deviceName })}
      </Text>
      <QueryState
        loading={query.loading}
        error={error || query.error}
        reload={query.reload}
      />
    </>
  );
}
function CachePreference() {
  const styles = useStyles(makeStyles);
  const session = auth.current();
  const key = accountIdentity();
  const serverUrl = session?.serverUrl;
  const userId = session?.userId;
  const query = useAccountArchiveSize(serverUrl, userId);
  /*
    文件缓存（图片副本、日志、更新包…）在原生文件系统里，AsyncStorage 的
    归档统计扫不到。两类语义不同：一个是会话正文，一个是磁盘上的副本，
    所以分开列，各自清理。
  */
  const [files, setFiles] = useState<CacheUsage | null>(null);
  const [filesError, setFilesError] = useState<string | null>(null);
  const [clearingFiles, setClearingFiles] = useState(false);
  const loadFiles = useCallback(() => {
    if (!cacheStatsSupported()) return;
    readCacheUsage()
      .then(usage => {
        setFiles(usage);
        setFilesError(null);
      })
      .catch(() => setFilesError(t('uiX.readFailed')));
  }, []);
  useEffect(() => {
    loadFiles();
  }, [loadFiles]);
  const clearFiles = (category?: CacheCategory) =>
    Alert.alert(
      t('settingsX.clearFileCacheTitle'),
      category
        ? t('settingsX.clearFileCacheOneConfirm', { name: cacheCategoryLabel(category) })
        : t('settingsX.clearFileCacheConfirm'),
      [
        { text: t('settingsX.cancel'), style: 'cancel' },
        {
          text: t('settingsX.clear'),
          style: 'destructive',
          onPress: () => {
            if (clearingFiles) return;
            setClearingFiles(true);
            clearCache(category ? [category] : undefined)
              .then(ok => {
                showToast(ok ? t('settingsX.cacheCleared') : t('settingsX.clearFailed'));
                loadFiles();
              })
              .finally(() => setClearingFiles(false));
          },
        },
      ],
    );
  const [clearing, setClearing] = useState(false);
  const [calculating, setCalculating] = useState(false);
  const calculationActive = useRef(false);
  const calculate = async () => {
    if (!session || clearing || calculationActive.current) return;
    calculationActive.current = true;
    setCalculating(true);
    setError(null);
    try {
      assertAccount(key);
      await recalculateAccountArchiveSize(session.serverUrl, session.userId);
      assertAccount(key);
      await query.reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : t('c7.readFailed'));
    } finally {
      calculationActive.current=false;
      setCalculating(false);
    }
  };
  const [error, setError] = useState<string | null>(null);
  const clear = () =>
    Alert.alert(
      t('settingsX.clearCacheTitle'),
      t('settingsX.clearCacheConfirm'),
      [
        { text: t('settingsX.cancel'), style: 'cancel' },
        {
          text: t('settingsX.clear'),
          style: 'destructive',
          onPress: () => {
            if (!session || clearing) return;
            setClearing(true);
            setError(null);
            Promise.resolve()
              .then(() => {
                assertAccount(key);
                return clearAccountArchives(session.serverUrl, session.userId);
              })
              .then(() => {
                showToast(t('settingsX.cacheCleared'));
                return query.reload();
              })
              .catch(e =>
                setError(
                  e instanceof Error ? e.message : t('settingsX.clearFailed'),
                ),
              )
              .finally(() => setClearing(false));
          },
        },
      ],
    );
  return (
    <>
      <SettingsSection label={t('settingsX.localCache')}>
        <SettingsRow
          label={t('settingsX.archiveCache')}
          subtitle={t('settingsX.archiveCacheHint')}
          value={
            query.value === null
              ? t('settingsX.reading')
              : formatArchiveBytes(query.value, query.partial)
          }
        />
      </SettingsSection>
      <Text style={styles.note}>
        {t('settingsX.cacheNote')}
      </Text>
      <QueryState
        loading={query.loading}
        error={error || query.error}
        reload={query.reload}
      />
      <View style={styles.actions}>
        <SettingsButton
          variant="secondary"
          disabled={!session || clearing || calculating || query.loading}
          testID="cache-calculate"
          onPress={calculate}
        >
          <SettingsButton.Label>{calculating ? t('settingsX.calculatingCache') : t('settingsX.calculateCache')}</SettingsButton.Label>
        </SettingsButton>
        <SettingsButton
          variant="secondary"
          disabled={clearing || calculating || query.loading}
          onPress={clear}
        >
          <SettingsButton.Label>
            {clearing ? t('settingsX.clearing') : t('settingsX.clearCache')}
          </SettingsButton.Label>
        </SettingsButton>
      </View>

      {cacheStatsSupported() ? (
        <>
          <SettingsSection label={t('settingsX.fileCache')}>
            {(files?.categories ?? []).map(item => (
              <SettingsRow
                key={item.category}
                testID={`cache-category-${item.category}`}
                label={cacheCategoryLabel(item.category)}
                subtitle={t('settingsX.fileCacheCount', { count: item.files })}
                value={formatArchiveBytes(item.bytes, false)}
                onPress={() => clearFiles(item.category)}
              />
            ))}
            {files === null && !filesError ? (
              <SettingsRow label={t('settingsX.reading')} />
            ) : null}
          </SettingsSection>
          <Text style={styles.note}>
            {files?.partial
              ? t('settingsX.fileCachePartialNote')
              : t('settingsX.fileCacheNote')}
          </Text>
          {filesError ? (
            <Text style={styles.errorText}>{filesError}</Text>
          ) : null}
          <View style={styles.actions}>
            <SettingsButton
              variant="secondary"
              disabled={clearingFiles}
              testID="cache-clear-files"
              onPress={() => clearFiles()}
            >
              <SettingsButton.Label>
                {clearingFiles ? t('settingsX.clearing') : t('settingsX.clearFileCache')}
              </SettingsButton.Label>
            </SettingsButton>
          </View>
        </>
      ) : null}
    </>
  );
}

/** 缓存类目 → 文案；未知类目原样显示，至少不是空白。 */
function cacheCategoryLabel(category: CacheCategory): string {
  const key = `settingsX.cacheCategory_${category}` as const;
  const text = t(key);
  return text === key ? category : text;
}

function ConnectionDetails({
  machineId,
  deviceName,
}: {
  machineId: string | null;
  deviceName: string;
}) {
  const styles = useStyles(makeStyles);
  const { devices, stale, error: devicesError } = useDevices();
  const device = devices.find(x => x.machineId === machineId);
  const [clientId, setClientId] = useState<string | null>(null);
  const phase = useRuntimeConnectionStatus(machineId);
  const key = accountIdentity();
  const session = auth.current();
  const info = describeMobileClient({ version: APP_VERSION });
  const systemName = devicePlatformName(info?.platform);
  const probe = useCallback(async () => {
    const s = auth.current();
    if (!s) throw new Error(t('settingsX.needLogin'));
    const token = await auth.accessToken();
    assertAccount(key);
    await fetchMe({ serverUrl: s.serverUrl, accessToken: token });
    assertAccount(key);
    return t('settingsX.ok');
  }, [key]);
  const server = useSettingsQuery(key, probe);
  useEffect(() => {
    let live = true;
    loadOrCreateMachineId()
      .then(id => {
        if (live) setClientId(id);
      })
      .catch(() => {
        if (live) setClientId(null);
      });
    return () => {
      live = false;
    };
  }, []);
  // 诊断信息按行拼：一行一个短句，翻译时不会搞乱换行与冒号的位置。
  const diagnostic = [
    `${t('settingsX.diagnosticClient')}：${info?.device_name || t('settingsX.phone')}`,
    `${t('settingsX.diagnosticVersion')}：${APP_VERSION}`,
    `${t('settingsX.diagnosticSystem')}：${systemName} ${info?.os_version || ''}`.trim(),
    `${t('settingsX.diagnosticClientId')}：${clientId || t('settingsX.unavailable')}`,
    `${t('settingsX.diagnosticServer')}：${session?.serverUrl || t('settingsX.notSignedIn')}`,
    `${t('settingsX.server')}：${
      server.value || (server.loading ? t('settingsX.checking') : t('settingsX.connectFailed'))
    }`,
    `${t('settingsX.diagnosticDevice')}：${deviceName}`,
    `${t('settingsX.diagnosticDeviceState')}：${
      stale || devicesError
        ? t('settingsX.notUpdated')
        : device?.status || t('settingsX.notSelected')
    }`,
    `${t('settingsX.diagnosticRemote')}：${
      device?.accessState || t('settingsX.unknown')
    }`,
    `ACP：${phase}`,
  ].join('\n');
  return (
    <>
      <SettingsSection label={t('settingsX.thisPhone')}>
        <SettingsRow
          testID="connection-client"
          label={`${systemName} ${info?.os_version || ''}`.trim()}
          subtitle={info?.device_name || t('settingsX.deviceNameUnavailable')}
          leading={<DevicePlatformIcon platform={info?.platform} size={21} />}
        />
        <SettingsRow
          label={t('settingsX.appVersion')}
          value={APP_VERSION}
        />
        <SettingsRow
          label="Client ID"
          testID="connection-client-id"
          subtitle={clientId || t('settingsX.unavailable')}
          showChevron={false}
          onPress={
            clientId
              ? () => {
                  try {
                    copyText(clientId);
                    showToast(t('settingsX.clientIdCopied'));
                  } catch {
                    showToast(t('common.copyUnsupported'));
                  }
                }
              : undefined
          }
        />
      </SettingsSection>
      <SettingsSection label={t('settingsX.server')}>
        <SettingsRow
          label={session?.serverUrl || t('settingsX.notSignedIn')}
          value={
            server.value ||
            (server.loading
              ? t('settingsX.checkingEllipsis')
              : t('settingsX.connectFailed'))
          }
        />
      </SettingsSection>
      <SettingsSection label={t('settingsX.deviceSection')}>
        <SettingsRow
          label={deviceName}
          subtitle={`${device?.platform || ''} · ${t('settingsX.diagnosticRemote')}${device?.accessState === 'enabled'
            ? t('settingsX.remoteAccessOn')
            : device?.accessState === 'disabled'
            ? t('settingsX.remoteAccessOff')
            : t('settingsX.unknown')}`}
          value={
            stale || devicesError
              ? t('settingsX.notUpdated')
              : device?.status === 'online'
              ? t('settingsX.online')
              : t('settingsX.offline')
          }
        />
        <SettingsRow
          label={t('settingsX.runtimeState')}
          value={phase}
        />
      </SettingsSection>
      <QueryState loading={false} error={server.error} reload={server.reload} />
      <View style={styles.actions}>
        <SettingsButton
          variant="secondary"
          onPress={() => {
            try {
              copyText(diagnostic);
              showToast(t('settingsX.diagnosticCopied'));
            } catch {
              showToast(t('common.copyUnsupported'));
            }
          }}
        >
          <SettingsButton.Label>
            {t('settingsX.copyDiagnostic')}
          </SettingsButton.Label>
        </SettingsButton>
      </View>
    </>
  );
}
function FeedbackForm() {
  const styles = useStyles(makeStyles);
  const [category, setCategory] = useState<FeedbackCategory>('bug');
  const [content, setContent] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /*
    幂等键：同一条内容的重试沿用同一个 id，服务端据此只建一条；
    内容变了（用户改了正文或分类）才换新键。
  */
  const submission = useRef({ draft: '', id: uuidV4() });
  const draftKey = `${category}|${content.trim()}`;
  const canSend = !sending && content.trim().length > 0;
  const send = async () => {
    if (!canSend) return;
    if (content.trim() === '/toggleDebug') {
      const visible = !uiSnapshot().chatDebug.visible;
      setChatDebug('visible', visible);
      setError(null);
      setContent('');
      showToast(visible ? '已显示 Debug 参数' : '已隐藏 Debug 参数');
      return;
    }
    setSending(true);
    setError(null);
    try {
      if (submission.current.draft !== draftKey) {
        submission.current = { draft: draftKey, id: uuidV4() };
      }
      await submitFeedback({ category, content }, submission.current.id);
      setContent('');
      showToast(t('settingsX.feedbackSubmitted'));
    } catch (e) {
      setError(
        e instanceof Error ? e.message : t('settingsX.submitFailed'),
      );
    } finally {
      setSending(false);
    }
  };
  return (
    <>
      <View style={styles.feedbackField}>
        <SettingsSectionHeading label={t('settingsX.category')} />
        <SettingsSelect
          testID="feedback-category"
          label={t('settingsX.category')}
          value={category}
          options={FEEDBACK_CATEGORIES.map(value => ({
            value,
            label: FEEDBACK_CATEGORY_LABELS[value](),
          }))}
          onChange={next => {
            setError(null);
            setCategory(next);
          }}
        />
      </View>
      <View style={styles.feedbackField}>
        {/*
          小标题必须和「APP 运行数据」「崩溃日志」同源，
          这里用 SettingsSectionHeading 而不是 SettingsField 的 label：
          后者是表单标签，颜色与边距都不同。
          输入框自己带 accessibilityLabel，标签与控件的关联不丢。
        */}
        <SettingsSectionHeading label={t('settingsX.description')} />
        <SettingsInput
          accessibilityLabel={t('settingsX.description')}
          multiline
          placeholder={t('settingsX.descriptionPlaceholder')}
          value={content}
          onChangeText={setContent}
          editable={!sending}
          maxLength={FEEDBACK_CONTENT_MAX}
          style={styles.editor}
        />
        <Text style={styles.counter}>
          {[...content].length}/{FEEDBACK_CONTENT_MAX}
        </Text>
      </View>
      {error ? (
        <Text accessibilityRole="alert" style={styles.note}>
          {error}
        </Text>
      ) : null}
      <View style={styles.actions}>
        <SettingsButton disabled={!canSend} onPress={() => send()}>
          <SettingsButton.Label>
            {sending ? t('settingsX.submitting') : t('settingsX.submitFeedback')}
          </SettingsButton.Label>
        </SettingsButton>
      </View>
      <AppLogsSection />
      <CrashLogsSection />
    </>
  );
}
const makeStyles = (theme: Theme) =>
  StyleSheet.create({
    feedbackField: {
      marginHorizontal: theme.gutter,
      marginTop: 20 * theme.scale,
    },
    counter: {
      marginTop: 6,
      textAlign: 'right',
      ...theme.typography.caption,
      color: theme.color.textMuted,
    },
    note: {
      marginHorizontal: theme.gutter,
      marginTop: theme.space.md,
      ...theme.typography.description,
      color: theme.color.textMuted,
    },
    /** 读取失败时的提示；与 QueryState 的错误样式一致 */
    errorText: {
      marginHorizontal: theme.gutter,
      marginTop: theme.space.md,
      ...theme.typography.description,
      color: theme.color.danger,
    },
    actions: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: theme.space.sm,
      margin: theme.gutter,
    },
    editor: { minHeight: 180, textAlignVertical: 'top' },
  });

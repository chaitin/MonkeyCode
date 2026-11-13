/** Secondary settings pages reuse HeroUI fields, list groups, cards and buttons. */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Alert,
  Clipboard,
  Pressable,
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
import { describeMobileClient } from '../lib/client-info';
import { devicePlatformName } from '../lib/device-platform';
import { DevicePlatformIcon } from '../components/DevicePlatformIcon';
import { haptic, supportsHaptics } from '../lib/haptics';
import { clearAccountArchives } from '../store/archive';
import {
  useAccountArchiveSize,
  formatArchiveBytes,
} from '../store/archive-size';
import { useRuntimeConnectionStatus } from '../store/runtime-status';
import {
  setHaptics,
  setMotionReduced,
  setUserMarkdown,
  useUI,
} from '../store/ui';
import { useDevices } from '../store/devices';
import { useSettingsConfig, useSettingsQuery } from '../store/settings';
import { SettingsPage } from '../ui/settings/SettingsPage';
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
import { useStyles, useTheme } from '../ui/ThemeProvider';
import type { Theme } from '../ui/theme';
import { showToast } from '../ui/toast';
import { uuidV4 } from '../lib/id';
import {
  FEEDBACK_CATEGORIES,
  FEEDBACK_CATEGORY_LABELS,
  FEEDBACK_CONTENT_MAX,
  FEEDBACK_RATING_MAX,
  submitFeedback,
  type FeedbackCategory,
} from '../api/feedback';
import { Icon } from '../ui/Icon';
import { AppLogsSection } from '../components/AppLogsSection';
import { CrashLogsSection } from '../components/CrashLogsSection';
import {
  QueryState,
  ResourceSettingsScreen,
  type ResourcePage,
} from './ResourceSettingsScreen';

export type SettingsDetailPage =
  | 'conversation'
  | 'interaction'
  | 'language'
  | 'notifications'
  | 'cache'
  | 'connection'
  | 'feedback'
  | ResourcePage;
const titles: Record<SettingsDetailPage, string> = {
  conversation: '对话展示',
  interaction: '交互反馈',
  language: '语言',
  notifications: '任务通知',
  cache: '本机缓存',
  connection: '连接状态',
  // main 已移除独立的「检查更新」页，只保留标题改动
  feedback: '反馈问题',
  experts: '专家',
  skills: '技能',
  rules: '规则',
  connectors: '连接器',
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
    '未选择执行设备';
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
      title={titles[page]}
      onBack={onBack}
      backTestID={`settings-${page}-back`}
    >
      {page === 'notifications' ? (
        <Text style={styles.note}>目前暂不支持通知推送。</Text>
      ) : null}
      {page === 'conversation' ? (
        <>
          <SettingsSection label="本机显示">
            <SettingsControlField
              testID="settings-user-markdown"
              label="用户消息 Markdown"
              description="显示加粗、代码与列表等排版。"
              value={ui.userMarkdown}
              onValueChange={setUserMarkdown}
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
          <SettingsSection label="交互反馈">
            <SettingsControlField
              testID="settings-motion"
              label="精简动效"
              description="减少页面切换与内容收展动画。"
              value={ui.motionReduced}
              onValueChange={setMotionReduced}
            />
            {supportsHaptics() ? (
              <SettingsControlField
                testID="settings-haptics"
                label="震动反馈"
                description="长按、选择、发送时提供触觉提示。"
                value={ui.haptics}
                onValueChange={v => {
                  setHaptics(v);
                  if (v) haptic('light');
                }}
              />
            ) : null}
          </SettingsSection>
          <Text style={styles.note}>
            系统开启减少动态效果时，优先遵循系统设置。
          </Text>
        </>
      ) : null}
      {page === 'language' ? (
        <>
          <SettingsSection label="界面语言">
            <SettingsRow label="简体中文" value="当前使用" />
          </SettingsSection>
          <Text style={styles.note}>目前仅支持简体中文。</Text>
        </>
      ) : null}
      {page === 'cache' ? <CachePreference /> : null}
      {page === 'connection' ? (
        <ConnectionDetails machineId={machineId} deviceName={deviceName} />
      ) : null}
      {page === 'feedback' ? <FeedbackForm /> : null}
    </SettingsPage>
  );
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
      setError(e instanceof Error ? e.message : '保存失败');
    } finally {
      setSaving(false);
    }
  };
  return (
    <>
      <SettingsSection label="执行设备" value={deviceName}>
        <SettingsControlField
          testID="settings-tool-summary"
          label="工具小结"
          description="控制执行设备是否生成工具小结。"
          value={query.value?.display?.tool_summaries === true}
          disabled={!query.value || saving}
          onValueChange={v => update(v)}
        />
      </SettingsSection>
      <Text style={styles.note}>
        此项作用于 {deviceName}，其他连接这台设备的客户端也会受影响。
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
  const [clearing, setClearing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const clear = () =>
    Alert.alert(
      '清除本机对话缓存',
      '再次打开对话时会重新加载，不删除远端任务，也不会退出账号。',
      [
        { text: '取消', style: 'cancel' },
        {
          text: '清除',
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
                showToast('本机对话缓存已清除');
                return query.reload();
              })
              .catch(e => setError(e instanceof Error ? e.message : '清理失败'))
              .finally(() => setClearing(false));
          },
        },
      ],
    );
  return (
    <>
      <SettingsSection label="本机对话缓存">
        <SettingsRow
          label="缓存大小"
          value={
            query.value === null ? '读取中…' : formatArchiveBytes(query.value)
          }
        />
      </SettingsSection>
      <Text style={styles.note}>
        当前账号在这台手机上缓存的对话内容。清除不会删除远端任务、账号资料或外观偏好。
      </Text>
      <QueryState
        loading={query.loading}
        error={error || query.error}
        reload={query.reload}
      />
      <View style={styles.actions}>
        <SettingsButton
          variant="secondary"
          disabled={clearing || query.loading}
          onPress={clear}
        >
          <SettingsButton.Label>
            {clearing ? '正在清理…' : '清除缓存'}
          </SettingsButton.Label>
        </SettingsButton>
      </View>
    </>
  );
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
    if (!s) throw new Error('请先登录');
    const token = await auth.accessToken();
    assertAccount(key);
    await fetchMe({ serverUrl: s.serverUrl, accessToken: token });
    assertAccount(key);
    return '正常';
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
  const diagnostic = `客户端：${
    info?.device_name || '手机'
  }\n版本：${APP_VERSION}\n系统：${systemName} ${
    info?.os_version || ''
  }\nClient ID：${clientId || '暂不可用'}\n服务器：${
    session?.serverUrl || '未登录'
  }\n服务器连接：${
    server.value || (server.loading ? '检测中' : '连接失败')
  }\n执行设备：${deviceName}\n设备状态：${
    stale || devicesError ? '未更新' : device?.status || '未选择'
  }\n远程访问：${device?.accessState || '未知'}\nACP：${phase}`;
  return (
    <>
      <SettingsSection label="这台手机">
        <SettingsRow
          testID="connection-client"
          label={`${systemName} ${info?.os_version || ''}`.trim()}
          subtitle={info?.device_name || '设备名称暂不可用'}
          leading={<DevicePlatformIcon platform={info?.platform} size={21} />}
        />
        <SettingsRow label="应用版本" value={APP_VERSION} />
        <SettingsRow
          label="Client ID"
          testID="connection-client-id"
          subtitle={clientId || '暂不可用'}
          showChevron={false}
          onPress={
            clientId
              ? () => {
                  Clipboard.setString(clientId);
                  showToast('Client ID 已复制');
                }
              : undefined
          }
        />
      </SettingsSection>
      <SettingsSection label="服务器">
        <SettingsRow
          label={session?.serverUrl || '未登录'}
          value={server.value || (server.loading ? '检测中…' : '连接失败')}
        />
      </SettingsSection>
      <SettingsSection label="执行设备">
        <SettingsRow
          label={deviceName}
          subtitle={`${device?.platform || ''} · 远程访问${
            device?.accessState === 'enabled'
              ? '已开启'
              : device?.accessState === 'disabled'
              ? '未开启'
              : '未知'
          }`}
          value={
            stale || devicesError
              ? '状态未更新'
              : device?.status === 'online'
              ? '在线'
              : '离线'
          }
        />
        <SettingsRow label="Runtime 连接状态" value={phase} />
      </SettingsSection>
      <QueryState loading={false} error={server.error} reload={server.reload} />
      <View style={styles.actions}>
        <SettingsButton
          variant="secondary"
          onPress={() => {
            Clipboard.setString(diagnostic);
            showToast('诊断信息已复制');
          }}
        >
          <SettingsButton.Label>复制诊断信息</SettingsButton.Label>
        </SettingsButton>
      </View>
    </>
  );
}
function FeedbackForm() {
  const styles = useStyles(makeStyles);
  const [category, setCategory] = useState<FeedbackCategory>('bug');
  const [rating, setRating] = useState<number | undefined>(undefined);
  const [content, setContent] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /*
    幂等键：同一条内容的重试沿用同一个 id，服务端据此只建一条；
    内容变了（用户改了正文/分类/评分）才换新键。
  */
  const submission = useRef({ draft: '', id: uuidV4() });
  const draftKey = `${category}|${rating ?? ''}|${content.trim()}`;
  const canSend = !sending && (content.trim().length > 0 || rating !== undefined);
  const send = async () => {
    if (!canSend) return;
    setSending(true);
    setError(null);
    try {
      if (submission.current.draft !== draftKey) {
        submission.current = { draft: draftKey, id: uuidV4() };
      }
      await submitFeedback(
        { category, content, ...(rating !== undefined ? { rating } : {}) },
        submission.current.id,
      );
      setContent('');
      setRating(undefined);
      showToast('反馈已提交');
    } catch (e) {
      setError(e instanceof Error ? e.message : '提交失败');
    } finally {
      setSending(false);
    }
  };
  return (
    <>
      <View style={styles.feedbackField}>
        <SettingsSectionHeading label="类型" />
        <SettingsSelect
          testID="feedback-category"
          label="类型"
          value={category}
          options={FEEDBACK_CATEGORIES.map(value => ({
            value,
            label: FEEDBACK_CATEGORY_LABELS[value],
          }))}
          onChange={next => {
            setError(null);
            setCategory(next);
          }}
        />
      </View>
      <View style={styles.feedbackField}>
        <SettingsSectionHeading label="满意度（可选）" />
        <RatingStars value={rating} disabled={sending} onChange={setRating} />
      </View>
      <View style={styles.feedbackField}>
        {/*
          小标题必须和「APP 运行数据」「崩溃日志」同源，
          这里用 SettingsSectionHeading 而不是 SettingsField 的 label：
          后者是表单标签，颜色与边距都不同。
          输入框自己带 accessibilityLabel，标签与控件的关联不丢。
        */}
        <SettingsSectionHeading label="问题描述" />
        <SettingsInput
          accessibilityLabel="问题描述"
          multiline
          placeholder="发生了什么？希望它怎样？"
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
            {sending ? '正在提交…' : '提交反馈'}
          </SettingsButton.Label>
        </SettingsButton>
      </View>
      <AppLogsSection />
      <CrashLogsSection />
    </>
  );
}
/**
 * 满意度星级。
 *
 * 与桌面端一致：1–5 星，点同一颗可清除（未评分是可选状态）。
 * 用图标而不是字符，避免不同平台字体把 ★ 渲染成不同大小。
 */
function RatingStars({
  value,
  disabled,
  onChange,
}: {
  value: number | undefined;
  disabled: boolean;
  onChange(next: number | undefined): void;
}) {
  const styles = useStyles(makeStyles);
  const theme = useTheme();
  const stars = Array.from({ length: FEEDBACK_RATING_MAX }, (_, i) => i + 1);
  return (
    <View accessibilityRole="radiogroup" style={styles.stars}>
      {stars.map(star => {
        const filled = value !== undefined && star <= value;
        return (
          <Pressable
            key={star}
            testID={`feedback-rating-${star}`}
            accessibilityRole="radio"
            accessibilityState={{ checked: value === star, disabled }}
            accessibilityLabel={`${star} 星`}
            disabled={disabled}
            hitSlop={6}
            onPress={() => {
              if (disabled) return;
              haptic('light');
              // 再点同一颗＝取消评分，与服务端「满意度可选」一致
              onChange(value === star ? undefined : star);
            }}
            style={styles.starButton}
          >
            <Icon
              name="star"
              size={26}
              filled={filled}
              color={filled ? theme.color.warning : theme.color.textMuted}
            />
          </Pressable>
        );
      })}
    </View>
  );
}

const makeStyles = (t: Theme) =>
  StyleSheet.create({
    feedbackField: { marginHorizontal: t.gutter, marginTop: 20 * t.scale },
    stars: { flexDirection: 'row', alignItems: 'center', gap: 6 },
    starButton: { padding: 2 },
    counter: {
      marginTop: 6,
      textAlign: 'right',
      ...t.typography.caption,
      color: t.color.textMuted,
    },
    note: {
      marginHorizontal: t.gutter,
      marginTop: t.space.md,
      ...t.typography.description,
      color: t.color.textMuted,
    },
    actions: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: t.space.sm,
      margin: t.gutter,
    },
    editor: { minHeight: 180, textAlignVertical: 'top' },
  });

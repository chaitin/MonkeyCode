/**
 * [INPUT]: 依赖 store/models 的 saveModel/removeModel/loadUserModel 与 src/api/models 的校验。
 * [OUTPUT]: 新增/编辑个人模型表单：名称、上游型号、协议、地址、密钥、Token 能力。
 * [POS]: 模型页的下钻页；保存直连服务端，连接测试由选中的执行设备代理。
 * [PROTOCOL]: 新建 POST /api/v1/models，修改 PUT /api/v1/models/{id}，
 *             删除 DELETE /api/v1/models/{id}；api_key 修改时留空表示保留。
 */

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Alert, StyleSheet, Text, View } from 'react-native';
import {
  SettingsInput,
  SettingsControlField,
  SettingsField,
  SettingsButton,
  SettingsStepSlider,
  SettingsSelect,
} from '../ui/settings/controls';

import {
  CHAT_PROTOCOL_ORDER,
  OUTPUT_PRESETS,
  CONTEXT_PRESETS,
  TOKEN_UNIT,
  resolveEndpoint,
  validateModelDraftIssue,
  type ChatProtocol,
  type ModelDraft,
} from '../api/models';
import { SettingsSection } from '../ui/settings/SettingsSection';
import { SettingsPage } from '../ui/settings/SettingsPage';
import { ApiError } from '../api/http';
import { errorTextOf } from '../lib/error-text';
import { formatContextWindow } from '../lib/model-text';
import { loadUserModel, removeModel, saveModel } from '../store/models';
import { type Theme } from '../ui/theme';
import { useStyles, useTheme } from '../ui/ThemeProvider';
import { showToast } from '../ui/toast';
import { requestSettings, type ModelTestResult } from '../api/settings';
import { useUI } from '../store/ui';

/** 最大输出档位文字：8000 → 「8K」，6000 → 「6K」。上下文走 formatContextWindow。 */
function kOf(tokens: string | number): string {
  const value = Number(tokens);
  if (!Number.isFinite(value) || value <= 0) return '0';
  if (value >= 1_000_000 && value % 1_000_000 === 0)
    return `${value / 1_000_000}M`;
  return `${value / 1000}K`;
}

/** 协议的中文名；服务端只接受这三个值。 */
const PROTOCOL_LABELS: Record<ChatProtocol, string> = {
  anthropic: 'Anthropic',
  openai_chat_completions: 'OpenAI Chat',
  openai_responses: 'OpenAI Responses',
};

export interface ModelFormScreenProps {
  /** 为空表示新建；否则编辑自己的模型 */
  modelId?: string | null;
  onBack(): void;
  /** 保存或删除成功后返回列表 */
  onDone(): void;
}

export function ModelFormScreen({
  modelId,
  onBack,
  onDone,
}: ModelFormScreenProps): React.JSX.Element {
  const theme = useTheme();
  const styles = useStyles(makeStyles);
  const creating = !modelId;

  const [displayName, setDisplayName] = useState('');
  const [upstream, setUpstream] = useState('');
  const [protocol, setProtocol] = useState<ChatProtocol>('anthropic');
  const [baseUrl, setBaseUrl] = useState('');
  const [apiKey, setApiKey] = useState('');
  // Keep exact saved token counts until the user explicitly selects a preset.
  // 上下文按 1024 折算（T32）：192K 档是 196608，和上游给的二进制值一致
  const [contextWindow, setContextWindow] = useState(192 * TOKEN_UNIT);
  const [maxOutput, setMaxOutput] = useState(8_000);
  const [supportsVision, setSupportsVision] = useState(false);
  const contextSteps = CONTEXT_PRESETS.map(k => k * TOKEN_UNIT);
  const outputSteps = OUTPUT_PRESETS.map(k => k * 1000);

  const [loading, setLoading] = useState(Boolean(modelId));
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const { activeMachineId } = useUI();
  const [probing, setProbing] = useState(false);
  const [probeResult, setProbeResult] = useState<string | null>(null);
  const probe = async () => {
    if (probing) return;
    if (!activeMachineId) {
      setProbeResult('请先选择在线执行设备');
      return;
    }
    if ((!modelId || apiKey.trim()) && (!baseUrl.trim() || !apiKey.trim())) {
      setProbeResult('请填写上游地址与密钥');
      return;
    }
    setProbing(true);
    setProbeResult(null);
    try {
      const input = {
        protocol,
        base_url: baseUrl.trim(),
        api_key: apiKey.trim(),
      };
      const result = await requestSettings<ModelTestResult>(
        activeMachineId,
        '_monkeyai/config/models/test',
        modelId && !apiKey.trim()
          ? { id: modelId }
          : { ...input, model_id: upstream.trim() },
        true,
      );
      setProbeResult(
        result.ok ? '连接成功' : result.message || result.reason || '连接失败',
      );
    } catch (e) {
      setProbeResult(e instanceof Error ? e.message : '请求失败');
    } finally {
      setProbing(false);
    }
  };

  /** 编辑时回填：目录里没有 model_id 与密钥状态，必须读一次详情。 */
  useEffect(() => {
    if (!modelId) return undefined;
    let cancelled = false;
    setLoading(true);
    loadUserModel(modelId)
      .then(model => {
        if (cancelled) return;
        setDisplayName(model.displayName);
        setUpstream(model.modelId);
        setProtocol(model.protocol);
        setBaseUrl(model.baseUrl);
        setContextWindow(model.contextWindow);
        setMaxOutput(model.maxOutputTokens);
        setSupportsVision(model.supportsVision);
      })
      .catch(error => {
        if (cancelled) return;
        const code = error instanceof ApiError ? error.code : null;
        showToast(errorTextOf(code, '读取模型失败'));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [modelId]);

  const [validationAttempted, setValidationAttempted] = useState(false);
  const draft = useMemo<ModelDraft>(
    () => ({
      displayName: displayName.trim(),
      modelId: upstream.trim(),
      protocol,
      baseUrl: baseUrl.trim(),
      apiKey: apiKey.trim(),
      contextWindow,
      maxOutputTokens: maxOutput,
      supportsVision,
    }),
    [
      displayName,
      upstream,
      protocol,
      baseUrl,
      apiKey,
      contextWindow,
      maxOutput,
      supportsVision,
    ],
  );
  const issue = validationAttempted
    ? validateModelDraftIssue(draft, { creating })
    : null;

  const submit = useCallback(async (): Promise<void> => {
    if (saving || deleting || loading) return;

    const problem = validateModelDraftIssue(draft, { creating });
    setValidationAttempted(true);
    if (problem) {
      showToast(problem.message);
      return;
    }

    setSaving(true);
    try {
      await saveModel(modelId ?? null, draft);
      showToast(creating ? '模型已添加' : '模型已保存');
      onDone();
    } catch (error) {
      const code = error instanceof ApiError ? error.code : null;
      showToast(errorTextOf(code, '保存失败，请稍后重试'));
    } finally {
      setSaving(false);
    }
  }, [creating, deleting, draft, loading, modelId, onDone, saving]);

  const confirmDelete = useCallback(() => {
    if (!modelId || saving || deleting) return;
    Alert.alert(
      '删除模型',
      '删除后该模型不再出现在账号目录，正在使用它的会话会失去它。',
      [
        { text: '取消', style: 'cancel' },
        {
          text: '删除',
          style: 'destructive',
          onPress: () => {
            setDeleting(true);
            removeModel(modelId)
              .then(() => {
                showToast('模型已删除');
                onDone();
              })
              .catch(error => {
                const code = error instanceof ApiError ? error.code : null;
                showToast(errorTextOf(code, '删除失败，请稍后重试'));
              })
              .finally(() => setDeleting(false));
          },
        },
      ],
    );
  }, [deleting, modelId, onDone, saving]);

  return (
    <SettingsPage
      title={creating ? '添加模型' : '编辑模型'}
      onBack={onBack}
      backTestID="model-form-back"
      description="连接你常用的模型服务。密钥仅保存到服务器。"
      footer={
        !loading ? (
          <View style={styles.footerActions}>
            {creating ? null : (
              <SettingsButton
                variant="danger-soft"
                testID="model-form-delete"
                accessibilityRole="button"
                accessibilityLabel="删除模型"
                disabled={saving || deleting}
                onPress={confirmDelete}
                style={({ pressed }) => [
                  styles.delete,
                  (saving || deleting) && styles.disabled,
                  pressed && styles.pressed,
                ]}
              >
                <SettingsButton.Label style={styles.deleteText}>
                  {deleting ? '删除中…' : '删除模型'}
                </SettingsButton.Label>
              </SettingsButton>
            )}
            <SettingsButton
              testID="model-form-save"
              accessibilityRole="button"
              accessibilityLabel={creating ? '添加模型' : '保存模型'}
              disabled={saving || deleting}
              onPress={() => {
                submit().catch(() => undefined);
              }}
              style={({ pressed }) => [
                styles.save,
                (saving || deleting) && styles.disabled,
                pressed && styles.pressed,
              ]}
            >
              <SettingsButton.Label style={styles.saveText}>
                {saving ? '保存中…' : creating ? '添加模型' : '保存'}
              </SettingsButton.Label>
            </SettingsButton>
          </View>
        ) : undefined
      }
    >
      {loading ? (
        <View style={styles.loadingBox} testID="model-form-loading">
          <ActivityIndicator color={theme.color.textMuted} />
          <Text style={styles.hintText}>正在读取模型…</Text>
        </View>
      ) : (
        <>
          <SettingsSection label="基本信息" padded testID="model-form-basic">
            <View style={styles.stack}>
              <Field
                label="展示名称"
                error={
                  issue?.field === 'displayName' ? issue.message : undefined
                }
              >
                <SettingsInput
                  testID="model-form-name"
                  value={displayName}
                  onChangeText={setDisplayName}
                  placeholder="例如 我的 Claude"
                  placeholderTextColor={theme.color.textFaint}
                  autoCorrect={false}
                  style={styles.input}
                />
              </Field>
              <Field
                label="上游模型 ID"
                error={issue?.field === 'modelId' ? issue.message : undefined}
              >
                <SettingsInput
                  testID="model-form-upstream"
                  value={upstream}
                  onChangeText={setUpstream}
                  placeholder="例如 claude-sonnet-4-20250514"
                  placeholderTextColor={theme.color.textFaint}
                  autoCorrect={false}
                  autoCapitalize="none"
                  style={styles.input}
                />
              </Field>
              <Field label="协议">
                <SettingsSelect<ChatProtocol>
                  testID="model-form-protocol"
                  label="协议"
                  value={protocol}
                  options={CHAT_PROTOCOL_ORDER.map(value => ({
                    value,
                    label: PROTOCOL_LABELS[value],
                  }))}
                  onChange={setProtocol}
                />
              </Field>
            </View>
          </SettingsSection>

          <SettingsSection label="接入配置" padded testID="model-form-access">
            <View style={styles.stack}>
              <Field
                label="上游地址"
                error={issue?.field === 'baseUrl' ? issue.message : undefined}
              >
                <SettingsInput
                  testID="model-form-base-url"
                  value={baseUrl}
                  onChangeText={setBaseUrl}
                  placeholder="https://api.example.com/v1"
                  placeholderTextColor={theme.color.textFaint}
                  autoCorrect={false}
                  autoCapitalize="none"
                  keyboardType="url"
                  style={styles.input}
                />
                <EndpointPreview baseUrl={baseUrl} protocol={protocol} />
              </Field>
              <Field
                label="上游密钥"
                error={issue?.field === 'apiKey' ? issue.message : undefined}
                hint={creating ? undefined : '留空表示保留原密钥'}
              >
                <SettingsInput
                  testID="model-form-api-key"
                  value={apiKey}
                  onChangeText={setApiKey}
                  placeholder={creating ? 'sk-...' : '不修改就不填'}
                  placeholderTextColor={theme.color.textFaint}
                  autoCorrect={false}
                  autoCapitalize="none"
                  secureTextEntry
                  style={styles.input}
                />
              </Field>
            </View>
            <View style={styles.probeActions}>
              <SettingsButton
                testID="model-form-test-connection"
                variant="secondary"
                disabled={probing || saving || deleting}
                onPress={() => probe()}
                style={styles.probeButton}
              >
                <SettingsButton.Label>
                  {probing ? '测试中…' : '测试连接'}
                </SettingsButton.Label>
              </SettingsButton>
            </View>
            {probeResult ? (
              <Text accessibilityRole="alert" style={styles.hintText}>
                {probeResult}
              </Text>
            ) : null}
          </SettingsSection>

          <SettingsSection label="模型能力" padded testID="model-form-capacity">
            <View style={styles.stack}>
              <Field
                label="上下文窗口"
                error={
                  issue?.field === 'contextWindow' ? issue.message : undefined
                }
              >
                <View style={styles.sliderBlock}>
                  <SettingsStepSlider
                    testID="model-form-context"
                    label="上下文窗口"
                    logarithmic
                    steps={contextSteps}
                    value={contextWindow}
                    onChange={index => setContextWindow(contextSteps[index])}
                    formatStep={formatContextWindow}
                  />
                  {!contextSteps.includes(contextWindow) ? (
                    <Text style={styles.sliderNote}>
                      当前 {formatContextWindow(contextWindow)}{' '}
                      不在预设档位中，调整前保留原值。
                    </Text>
                  ) : null}
                </View>
              </Field>
              <Field
                label="最大输出"
                error={
                  issue?.field === 'maxOutputTokens' ? issue.message : undefined
                }
              >
                <View style={styles.sliderBlock}>
                  <SettingsStepSlider
                    testID="model-form-output"
                    label="最大输出 Token"
                    logarithmic
                    steps={outputSteps}
                    value={maxOutput}
                    onChange={index => setMaxOutput(outputSteps[index])}
                    formatStep={kOf}
                  />
                  {!outputSteps.includes(maxOutput) ? (
                    <Text style={styles.sliderNote}>
                      当前 {kOf(maxOutput)} 不在预设档位中，调整前保留原值。
                    </Text>
                  ) : null}
                </View>
              </Field>
              <SettingsControlField
                testID="model-form-vision"
                label="支持图片输入"
                description="关闭时对话里不能发截图，也不会把图片送给上游"
                value={supportsVision}
                onValueChange={setSupportsVision}
                style={styles.switchRow}
              />
            </View>
          </SettingsSection>
        </>
      )}
    </SettingsPage>
  );
}

/**
 * 实际请求端点预览。
 *
 * 三种协议的拼接规则不同（anthropic 会补 `/v1`，OpenAI 两档不补），
 * 用户只填 base URL 根本看不出最后打在哪个路径上——填错要等第一次发消息才暴露。
 *
 * 地址为空时不渲染：显示 `POST /messages` 这种半成品只会让人误以为填对了。
 */
function EndpointPreview({
  baseUrl,
  protocol,
}: {
  baseUrl: string;
  protocol: ChatProtocol;
}): React.JSX.Element | null {
  const styles = useStyles(makeStyles);
  const resolved = resolveEndpoint(baseUrl, protocol);
  if (!resolved) return null;

  if ('error' in resolved) {
    return (
      <Text testID="model-form-endpoint" style={styles.endpointError}>
        {resolved.error}
      </Text>
    );
  }

  return (
    <View style={styles.endpointBlock}>
      {/*
        只有「地址 + 方法」不带前缀标签时，用户容易把这一行当成输入框的附注；
        带上「实际请求」四个字，才知道这是拼好之后真正会打出去的地址。
      */}
      <Text style={styles.endpointLabel}>实际请求</Text>
      <Text
        testID="model-form-endpoint"
        style={styles.endpoint}
        numberOfLines={2}
      >
        {`${resolved.method} ${resolved.url}`}
      </Text>
      {resolved.warning ? (
        <Text
          testID="model-form-endpoint-warning"
          style={styles.endpointWarning}
        >
          {resolved.warning}
        </Text>
      ) : null}
    </View>
  );
}

function Field({
  label,
  hint,
  error,
  children,
}: {
  label: string;
  hint?: string;
  error?: string;
  children: React.ReactNode;
}): React.JSX.Element {
  return (
    <SettingsField label={label} description={hint} error={error}>
      {children}
    </SettingsField>
  );
}

const makeStyles = (theme: Theme) =>
  StyleSheet.create({
    probeButton: { flex: 1 },
    probeActions: {
      flexDirection: 'row',
      gap: theme.space.sm,
      marginTop: theme.space.md,
    },
    screen: { flex: 1, backgroundColor: theme.color.bg },
    body: { paddingTop: theme.space.sm },

    stack: { gap: 22 * theme.scale },
    footerActions: { flexDirection: 'row', alignItems: 'center', gap: 12 },
    loadingBox: {
      alignItems: 'center',
      gap: theme.space.sm,
      paddingVertical: theme.space.xl,
    },
    hintText: {
      ...theme.typography.description,
      color: theme.color.textFaint,
    },

    field: { gap: theme.space.xs + 2 },
    fieldHead: {
      flexDirection: 'row',
      alignItems: 'baseline',
      justifyContent: 'space-between',
    },
    fieldLabel: {
      ...theme.typography.section,
      color: theme.color.textSecondary,
    },
    fieldHint: {
      ...theme.typography.description,
      color: theme.color.textMuted,
    },
    input: {
      minHeight: 48 * theme.scale,
      borderRadius: 12 * theme.scale,
      borderWidth: 0,
      backgroundColor: theme.color.bgSubtle,
      paddingHorizontal: 16 * theme.scale,
      paddingVertical: 10 * theme.scale,
      ...theme.typography.inputSingleLine,
      color: theme.color.text,
    },
    /** 端点预览区：标签 + 地址 + 可选的误配提示 */
    endpointBlock: { marginTop: theme.space.xs + 2, gap: 2 },
    endpointLabel: {
      ...theme.typography.caption,
      color: theme.color.textFaint,
    },
    /*
      endpointError 用 danger，这里用 textSecondary 而不是 textFaint：
      这行是用户核对配置的唯一依据，灰到读不清就等于没显示。
    */
    endpoint: {
      ...theme.typography.codeCaption,
      color: theme.color.textSecondary,
    },
    endpointWarning: {
      ...theme.typography.description,
      color: theme.color.warning,
    },
    endpointError: {
      marginTop: 2,
      ...theme.typography.description,
      color: theme.color.danger,
    },
    /** 滑块区：滑块 + 档位标签 + 旧值提示，三段之间留 8 */
    sliderBlock: { gap: theme.space.sm },
    sliderNote: {
      ...theme.typography.caption,
      color: theme.color.textFaint,
    },

    switchRow: {
      paddingHorizontal: 0,
      paddingLeft: 0,
      paddingRight: 0,
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.space.gap,
    },
    switchBody: { flex: 1, minWidth: 0 },
    switchTitle: {
      ...theme.typography.listTitle,
      color: theme.color.text,
    },
    switchDesc: {
      marginTop: 2,
      ...theme.typography.description,
      color: theme.color.textMuted,
    },

    save: {
      flex: 1,
      marginTop: 0,
      marginHorizontal: 0,
      height: Math.max(48, theme.pillHeight),
      alignItems: 'center',
      justifyContent: 'center',
      borderRadius: 18 * theme.scale,
      backgroundColor: theme.color.primary,
    },
    saveText: {
      ...theme.typography.label,
      color: theme.color.primaryForeground,
    },
    delete: {
      width: 104,
      marginTop: 0,
      marginHorizontal: 0,
      height: 44,
      alignItems: 'center',
      justifyContent: 'center',
      borderRadius: 18 * theme.scale,
      borderWidth: 0,
    },
    deleteText: {
      ...theme.typography.label,
      color: theme.color.danger,
    },
    disabled: { opacity: 0.5 },
    pressed: { opacity: 0.7 },
  });

export default ModelFormScreen;

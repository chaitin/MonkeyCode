/**
 * [INPUT]: 按成员写入策略校验保存，删除独立。 依赖 store/models 的读写、src/api/models 的校验与共享对话容量和思考预设。
 * [OUTPUT]: 新增/编辑个人模型表单：名称、上游型号、协议、地址、密钥、Token 能力与账号模型的思考档位。
 * [POS]: 模型页的下钻页。切换思考开关保留档位草稿，关闭时省略档位。普通编辑省略未改的思考配置；连接测试绑定发起请求时的设备、凭据和型号。
 * 新建 POST /api/v1/models，修改 PUT /api/v1/models/{id}，
 * 删除 DELETE /api/v1/models/{id}；api_key 修改时留空表示保留。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */

import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { DEFAULT_CHAT_TOKEN_LIMITS, THINKING_EFFORTS, defaultReasoningConfig, sameReasoningConfig, toggleReasoningEffort, type ReasoningConfig } from '@monkeyai/protocol/models';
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
  CONTEXT_TOKEN_PRESETS,
  modelDraftAddress,
  resolveEndpoint,
  validateModelDraftIssue,
  type ChatProtocol,
  type ModelDraft,
} from '../api/models';
import { SettingsSection } from '../ui/settings/SettingsSection';
import { SettingsPage } from '../ui/settings/SettingsPage';
import { ApiError } from '../api/http';
import { errorTextOf } from '../lib/error-text';
import { formatContextWindow, formatTokenCount } from '../lib/model-text';
import { loadUserModel, removeModel, saveModel } from '../store/models';
import { useMemberResourceWritePolicy } from '../store/settings';
import { type Theme } from '../ui/theme';
import { useStyles, useTheme } from '../ui/ThemeProvider';
import { showToast } from '../ui/toast';
import { requestSettings, type ModelTestResult } from '../api/settings';
import { useUI } from '../store/ui';
import { ReviewFeedback } from '../ui/settings/ReviewFeedback';
import { useT } from '../i18n/LocaleProvider';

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
  const t = useT();
  const styles = useStyles(makeStyles);
  const creating = !modelId;

  const [displayName, setDisplayName] = useState('');
  const [upstream, setUpstream] = useState('');
  const [protocol, setProtocol] = useState<ChatProtocol>('anthropic');
  const [baseUrl, setBaseUrl] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [contextWindow, setContextWindow] = useState<number>(DEFAULT_CHAT_TOKEN_LIMITS.context_window_tokens);
  const [maxOutput, setMaxOutput] = useState<number>(DEFAULT_CHAT_TOKEN_LIMITS.max_output_tokens);
  const [supportsVision, setSupportsVision] = useState(false);
  const outputSteps = OUTPUT_PRESETS.map(k => k * 1000);

  const [loading, setLoading] = useState(Boolean(modelId));
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const { activeMachineId } = useUI();
  const [supportsReasoning, setSupportsReasoning] = useState(creating);
  const [reasoning, setReasoning] = useState<ReasoningConfig | undefined>(() => creating ? defaultReasoningConfig() : undefined);
  const shown = reasoning ?? defaultReasoningConfig();
  const [probing, setProbing] = useState(false);
  const [probeResult, setProbeResult] = useState<string | null>(null);
  const probeRevision = useRef(0);
  const [savedModel, setSavedModel] = useState<Awaited<ReturnType<typeof loadUserModel>> | null>(null);
  const policy = useMemberResourceWritePolicy('model');
  const canSave = policy.canWrite && !saving && !deleting && !loading && (creating || savedModel?.id === modelId);
  useLayoutEffect(() => {
    setProbing(false);
    setProbeResult(null);
    return () => { probeRevision.current += 1; };
  }, [activeMachineId, modelId, protocol, baseUrl, apiKey, upstream]);

  const probe = async () => {
    if (probing) return;
    if (!activeMachineId) {
      setProbeResult(t('modelForm.needDevice'));
      return;
    }
    const address = modelDraftAddress(baseUrl);
    if (address.error !== undefined) {
      setProbeResult(address.error);
      return;
    }
    const saved = savedModel;
    const canUseSavedKey = modelId && saved && saved.protocol === protocol &&
      modelDraftAddress(saved.baseUrl).url === address.url && saved.modelId === upstream.trim();
    if (!apiKey.trim() && !canUseSavedKey) {
      setProbeResult(t('api.mod.needKey'));
      return;
    }
    if (!upstream.trim()) {
      setProbeResult(t('api.mod.needModel'));
      return;
    }
    const revision = ++probeRevision.current;
    setProbing(true);
    setProbeResult(null);
    try {
      const input = {
        protocol,
        base_url: address.url,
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
      if (revision !== probeRevision.current) return;
      setProbeResult(
        result.ok
          ? t('modelForm.connectOk')
          : result.message || result.reason || t('modelForm.connectFailed'),
      );
    } catch (e) {
      if (revision !== probeRevision.current) return;
      setProbeResult(
        e instanceof Error ? e.message : t('modelForm.requestFailed'),
      );
    } finally {
      if (revision === probeRevision.current) setProbing(false);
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
        setSavedModel(model);
        setDisplayName(model.displayName);
        setUpstream(model.modelId);
        setProtocol(model.protocol);
        setBaseUrl(model.baseUrl);
        setContextWindow(model.contextWindow);
        setMaxOutput(model.maxOutputTokens);
        setSupportsVision(model.supportsVision);
        setSupportsReasoning(model.supportsReasoning);
        setReasoning(model.supportsReasoning ? model.reasoning : defaultReasoningConfig());
      })
      .catch(error => {
        if (cancelled) return;
        const code = error instanceof ApiError ? error.code : null;
        showToast(errorTextOf(code, t('modelForm.readFailed')));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [modelId, t]);

  const [validationAttempted, setValidationAttempted] = useState(false);
  const draft = useMemo<ModelDraft>(
    () => ({
      displayName: displayName.trim(),
      modelId: upstream.trim(),
      protocol,
      baseUrl: baseUrl.trim(),
      baseUrlRedacted: savedModel?.baseUrlRedacted,
      draftApprovalId: savedModel?.draftApprovalId,
      apiKey: apiKey.trim(),
      contextWindow,
      maxOutputTokens: maxOutput,
      supportsVision,
      supportsReasoning,
      reasoning: supportsReasoning ? reasoning : undefined,
    }),
    [
      displayName,
      upstream,
      protocol,
      baseUrl,
      savedModel?.baseUrlRedacted,
      savedModel?.draftApprovalId,
      apiKey,
      contextWindow,
      maxOutput,
      supportsVision,
      supportsReasoning,
      reasoning,
    ],
  );
  const issue = validationAttempted
    ? validateModelDraftIssue(draft, { creating })
    : null;

  const submit = useCallback(async (): Promise<void> => {
    if (!canSave) return;

    const problem = validateModelDraftIssue(draft, { creating });
    setValidationAttempted(true);
    if (problem) {
      showToast(problem.message);
      return;
    }

    setSaving(true);
    try {
      const unchanged = !creating && savedModel && draft.supportsReasoning === savedModel.supportsReasoning
        && sameReasoningConfig(draft.reasoning, savedModel.reasoning);
      const result = await saveModel(modelId ?? null, unchanged ? { ...draft, supportsReasoning: undefined, reasoning: undefined } : draft);
      if (result && 'approval_id' in result) {
        showToast(t('modelForm.reviewPending') + ' (' + result.approval_id + ')');
      } else if (result?.reasoning_saved === false) {
        showToast(t('modelForm.reasoningUnconfirmed'));
      } else {
        showToast(creating ? t('modelForm.added') : t('modelForm.saved'));
      }
      onDone();
    } catch (error) {
      const code = error instanceof ApiError ? error.code : null;
      showToast(errorTextOf(code, t('modelForm.saveFailed')));
    } finally {
      setSaving(false);
    }
  }, [canSave, creating, draft, modelId, onDone, savedModel, t]);

  const confirmDelete = useCallback(() => {
    if (!modelId || saving || deleting) return;
    Alert.alert(
      t('modelForm.deleteTitle'),
      t('modelForm.deleteConfirm'),
      [
        { text: t('common.cancel'), style: 'cancel' },
        {
          text: t('common.delete'),
          style: 'destructive',
          onPress: () => {
            setDeleting(true);
            removeModel(modelId)
              .then(() => {
                showToast(t('modelForm.deleted'));
                onDone();
              })
              .catch(error => {
                const code = error instanceof ApiError ? error.code : null;
                showToast(errorTextOf(code, t('modelForm.deleteFailed')));
              })
              .finally(() => setDeleting(false));
          },
        },
      ],
    );
  }, [deleting, modelId, onDone, saving, t]);

  return (
    <SettingsPage
      title={creating ? t('modelForm.addTitle') : t('modelForm.editTitle')}
      onBack={onBack}
      backTestID="model-form-back"
      onRefresh={policy.refresh}
      refreshing={policy.loading}
      description={policy.hint || t('modelForm.intro')}
      footer={
        !loading ? (
          <View style={styles.footerActions}>
            {creating ? null : (
              <SettingsButton
                variant="danger-soft"
                testID="model-form-delete"
                accessibilityRole="button"
                accessibilityLabel={t('modelForm.deleteAction')}
                disabled={saving || deleting}
                onPress={confirmDelete}
                style={({ pressed }) => [
                  styles.delete,
                  (saving || deleting) && styles.disabled,
                  pressed && styles.pressed,
                ]}
              >
                <SettingsButton.Label style={styles.deleteText}>
                  {deleting ? t('modelForm.deleting') : t('modelForm.deleteAction')}
                </SettingsButton.Label>
              </SettingsButton>
            )}
            <SettingsButton
              testID="model-form-save"
              accessibilityRole="button"
              accessibilityLabel={creating ? t('modelForm.addAction') : t('modelForm.saveModel')}
              disabled={!canSave}
              onPress={() => {
                submit().catch(() => undefined);
              }}
              style={({ pressed }) => [
                styles.save,
                !canSave && styles.disabled,
                pressed && styles.pressed,
              ]}
            >
              <SettingsButton.Label style={styles.saveText}>
                {saving
                  ? t('modelForm.saving')
                  : creating
                  ? t('modelForm.addAction')
                  : t('modelForm.save')}
              </SettingsButton.Label>
            </SettingsButton>
          </View>
        ) : undefined
      }
    >
      {loading ? (
        <View style={styles.loadingBox} testID="model-form-loading">
          <ActivityIndicator color={theme.color.textMuted} />
          <Text style={styles.hintText}>{t('modelForm.loading')}</Text>
        </View>
      ) : (
        <>
          <SettingsSection
          label={t('modelForm.basic')}
          padded
          testID="model-form-basic"
        >
            <View style={styles.stack}>
              {savedModel?.review && <ReviewFeedback {...savedModel.review} />}
              <Field
                label={t('modelForm.displayName')}
                error={
                  issue?.field === 'displayName' ? issue.message : undefined
                }
              >
                <SettingsInput
                  testID="model-form-name"
                  value={displayName}
                  onChangeText={setDisplayName}
                  placeholder={t('modelForm.displayNameExample')}
                  placeholderTextColor={theme.color.textFaint}
                  autoCorrect={false}
                  style={styles.input}
                />
              </Field>
              <Field
                label={t('modelForm.upstreamId')}
                error={issue?.field === 'modelId' ? issue.message : undefined}
              >
                <SettingsInput
                  testID="model-form-upstream"
                  value={upstream}
                  onChangeText={setUpstream}
                  placeholder={t('modelForm.upstreamIdExample')}
                  placeholderTextColor={theme.color.textFaint}
                  autoCorrect={false}
                  autoCapitalize="none"
                  style={styles.input}
                />
              </Field>
              <Field label={t('modelForm.protocol')}>
                <SettingsSelect<ChatProtocol>
                  testID="model-form-protocol"
                  label={t('modelForm.protocol')}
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

          <SettingsSection
          label={t('modelForm.access')}
          padded
          testID="model-form-access"
        >
            <View style={styles.stack}>
              <Field
                label={t('modelForm.baseUrl')}
                error={issue?.field === 'baseUrl' ? issue.message : undefined}
              >
                <SettingsInput
                  testID="model-form-base-url"
                  value={baseUrl}
                  onChangeText={setBaseUrl}
                  placeholder={savedModel?.baseUrlRedacted ? t('reviews.keepRedacted') : 'https://api.example.com/v1'}
                  placeholderTextColor={theme.color.textFaint}
                  autoCorrect={false}
                  autoCapitalize="none"
                  keyboardType="url"
                  style={styles.input}
                />
                <EndpointPreview baseUrl={baseUrl} protocol={protocol} />
              </Field>
              <Field
                label={t('modelForm.apiKey')}
                error={issue?.field === 'apiKey' ? issue.message : undefined}
                hint={creating ? undefined : t('modelForm.keepKeyHint')}
              >
                <SettingsInput
                  testID="model-form-api-key"
                  value={apiKey}
                  onChangeText={setApiKey}
                  placeholder={
                    creating
                      ? t('modelForm.keyPlaceholderNew')
                      : t('modelForm.keyPlaceholderKeep')
                  }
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
                  {probing ? t('modelForm.testing') : t('modelForm.testConnection')}
                </SettingsButton.Label>
              </SettingsButton>
            </View>
            {probeResult ? (
              <Text accessibilityRole="alert" style={styles.hintText}>
                {probeResult}
              </Text>
            ) : null}
          </SettingsSection>

          <SettingsSection
          label={t('modelForm.capacity')}
          padded
          testID="model-form-capacity"
        >
            <View style={styles.stack}>
              <Field
                label={t('modelForm.contextWindow')}
                error={
                  issue?.field === 'contextWindow' ? issue.message : undefined
                }
              >
                <View style={styles.sliderBlock}>
                  <SettingsStepSlider
                    testID="model-form-context"
                    label={t('modelForm.contextWindow')}
                    logarithmic
                    steps={CONTEXT_TOKEN_PRESETS}
                    value={contextWindow}
                    onChange={index => setContextWindow(CONTEXT_TOKEN_PRESETS[index])}
                    formatStep={formatContextWindow}
                  />
                  {!CONTEXT_TOKEN_PRESETS.includes(contextWindow) ? (
                    <Text style={styles.sliderNote}>
                      {t('vx.customContext', {
                        value: formatTokenCount(contextWindow),
                      })}
                    </Text>
                  ) : null}
                </View>
              </Field>
              <Field
                label={t('modelForm.maxOutput')}
                error={
                  issue?.field === 'maxOutputTokens' ? issue.message : undefined
                }
              >
                <View style={styles.sliderBlock}>
                  <SettingsStepSlider
                    testID="model-form-output"
                    label={t('modelForm.maxOutputTokens')}
                    logarithmic
                    steps={outputSteps}
                    value={maxOutput}
                    onChange={index => setMaxOutput(outputSteps[index])}
                    formatStep={kOf}
                  />
                  {!outputSteps.includes(maxOutput) ? (
                    <Text style={styles.sliderNote}>
                      {t('vx.customContext', { value: kOf(maxOutput) })}
                    </Text>
                  ) : null}
                </View>
              </Field>
              <SettingsControlField
                testID="model-form-vision"
                label={t('uiX.visionOn')}
                description={t('uiX.visionHint')}
                value={supportsVision}
                onValueChange={setSupportsVision}
                style={styles.switchRow}
              />
              <SettingsControlField testID="model-form-reasoning" label={t('modelForm.supportsReasoning')} description=""
                value={supportsReasoning} onValueChange={setSupportsReasoning} />
              {supportsReasoning && !reasoning && <SettingsButton onPress={() => setReasoning(shown)}>
                <SettingsButton.Label>{t('modelForm.configureReasoning')}</SettingsButton.Label>
              </SettingsButton>}
              {supportsReasoning && reasoning && <Field label={t('modelForm.supportedEfforts')}>
                {THINKING_EFFORTS.map(effort => <SettingsControlField key={effort} testID={'model-form-effort-' + effort}
                  label={effort} description="" value={shown.supported_efforts.includes(effort)}
                  onValueChange={on => setReasoning(toggleReasoningEffort(shown, effort, on))} />)}
                <SettingsSelect<ReasoningConfig['default_effort']> testID="model-form-default-effort" label={t('modelForm.defaultEffort')}
                  value={shown.default_effort} options={(['none', ...shown.supported_efforts] as const).map(value => ({ value, label: value === 'none' ? t('modelForm.effortOff') : value }))}
                  onChange={default_effort => setReasoning({ ...shown, default_effort })} />
              </Field>}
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
  const t = useT();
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
      <Text style={styles.endpointLabel}>{t('modelForm.actualRequest')}</Text>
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

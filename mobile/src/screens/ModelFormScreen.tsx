/**
 * [INPUT]: 依赖 store/models 的 saveModel/removeModel/loadUserModel 与 src/api/models 的校验。
 * [OUTPUT]: 新增/编辑个人模型表单：名称、上游型号、协议、地址、密钥、Token 能力。
 * [POS]: 模型配置页的下钻页；保存即写服务端，不经过设备。
 * [PROTOCOL]: 新建 POST /api/v1/models，修改 PUT /api/v1/models/{id}，
 *             删除 DELETE /api/v1/models/{id}；api_key 修改时留空表示保留。
 */

import React, { useCallback, useEffect, useMemo, useState, useRef } from 'react';
import {
  ActivityIndicator,
  Alert,
  Animated,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native';
import { HapticPressable } from '../ui/HapticPressable';

import {
  CHAT_PROTOCOL_ORDER,
  OUTPUT_PRESETS,
  kToTokens,
  resolveEndpoint,
  tokensToK,
  validateModelDraft,
  type ChatProtocol,
  type ModelDraft,
} from '../api/models';
import {
  ScreenDescription,
  ScreenNav,
  ScreenTitle,
} from '../components/ScreenHeader';
import { SettingsSection } from '../components/SettingsSection';
import { StepSlider } from '../components/StepSlider';
import { ApiError } from '../api/http';
import { errorTextOf } from '../lib/error-text';
import { loadUserModel, removeModel, saveModel } from '../store/models';
import { monoFont, type Theme } from '../ui/theme';
import { useStyles, useTheme } from '../ui/ThemeProvider';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { showToast } from '../ui/toast';

/** token 数 → 档位文字：8000 → 「8K」，6000 → 「6K」。换算与上下文输入共用一套。 */
function kOf(tokens: string | number): string {
  const value = Number(tokens);
  if (!Number.isFinite(value) || value <= 0) return '0';
  const k = tokensToK(value);
  return k ? `${k}K` : '0';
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
  const insets = useSafeAreaInsets();
  /** 页头的折叠动画由它驱动 */
  const scrollY = useRef(new Animated.Value(0)).current;
  const creating = !modelId;

  const [displayName, setDisplayName] = useState('');
  const [upstream, setUpstream] = useState('');
  const [protocol, setProtocol] = useState<ChatProtocol>('anthropic');
  const [baseUrl, setBaseUrl] = useState('');
  const [apiKey, setApiKey] = useState('');
  /*
    上下文按 K 输入：界面存的是「千」的字符串，提交时才乘回 1000。
    存 token 原值会让输入框里出现 200000 这种六位数，改一次要数零。
  */
  const [contextK, setContextK] = useState('200');
  /** 最大输出选档位（单位 token）；值是 token 数，不是 K。默认 8K，是档位里最小的一档 */
  const [maxOutput, setMaxOutput] = useState('8000');
  /** 编辑旧模型时原值不在档位里，单独记住它，保证不改就原样提交 */
  const [presetExtra, setPresetExtra] = useState<number | null>(null);
  const [supportsVision, setSupportsVision] = useState(false);

  /**
   * 滑块可选的档位（token 数）。
   *
   * 旧值不在标准档里时把它插进来并保持升序：滑块不能停在两档之间，
   * 不插这一档的话打开编辑页就会把原值悄悄改成最近的档位。
   */
  const outputSteps = useMemo(() => {
    const base = OUTPUT_PRESETS.map(k => k * 1000);
    if (presetExtra === null) return base;
    return [...base, presetExtra].sort((a, b) => a - b);
  }, [presetExtra]);

  const [loading, setLoading] = useState(Boolean(modelId));
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);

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
        setContextK(tokensToK(model.contextWindow));
        /*
          原输出值不在档位里（例如 6000）时插一项「当前」，默认选它：
          用户只是想改个名字，不该被迫把输出限制也改掉。
        */
        const preset = OUTPUT_PRESETS.includes(
          (model.maxOutputTokens / 1000) as (typeof OUTPUT_PRESETS)[number],
        );
        setMaxOutput(String(model.maxOutputTokens));
        setPresetExtra(preset ? null : model.maxOutputTokens);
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

  const submit = useCallback(async (): Promise<void> => {
    if (saving || deleting || loading) return;
    const draft: ModelDraft = {
      displayName: displayName.trim(),
      modelId: upstream.trim(),
      protocol,
      baseUrl: baseUrl.trim(),
      apiKey: apiKey.trim(),
      contextWindow: kToTokens(contextK),
      maxOutputTokens: Number(maxOutput),
      supportsVision,
    };
    const problem = validateModelDraft(draft, { creating });
    if (problem) {
      showToast(problem);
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
  }, [
    apiKey,
    baseUrl,
    contextK,
    creating,
    deleting,
    displayName,
    loading,
    maxOutput,
    modelId,
    onDone,
    protocol,
    saving,
    supportsVision,
    upstream,
  ]);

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
    <View style={styles.screen}>
      <Animated.ScrollView
        onScroll={Animated.event(
          [{ nativeEvent: { contentOffset: { y: scrollY } } }],
          { useNativeDriver: true },
        )}
        scrollEventThrottle={16}
        contentContainerStyle={[
          styles.body,
          {
            paddingTop: theme.navHeight + theme.titleBlock + insets.top,
            paddingBottom: theme.space.xl,
          },
        ]}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        <ScreenDescription text="上游地址与密钥只写入服务端，手机端不保存。" />

        {loading ? (
          <View style={styles.loadingBox} testID="model-form-loading">
            <ActivityIndicator color={theme.color.textMuted} />
            <Text style={styles.hintText}>正在读取模型…</Text>
          </View>
        ) : (
          <>
            <SettingsSection label="基本信息" padded testID="model-form-basic">
              <View style={styles.stack}>
                <Field label="展示名称">
                  <TextInput
                    testID="model-form-name"
                    value={displayName}
                    onChangeText={setDisplayName}
                    placeholder="例如 我的 Claude"
                    placeholderTextColor={theme.color.textFaint}
                    autoCorrect={false}
                    style={styles.input}
                  />
                </Field>
                <Field label="上游模型 ID">
                  <TextInput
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
                  <View style={styles.segments}>
                    {CHAT_PROTOCOL_ORDER.map(item => {
                      const active = item === protocol;
                      return (
                        <HapticPressable
                          key={item}
                          testID={`model-form-protocol-${item}`}
                          accessibilityRole="button"
                          accessibilityState={{ selected: active }}
                          onPress={() => setProtocol(item)}
                          style={({ pressed }) => [
                            styles.segment,
                            active && styles.segmentActive,
                            pressed && styles.pressed,
                          ]}
                        >
                          <Text
                            style={[
                              styles.segmentText,
                              active && styles.segmentTextActive,
                            ]}
                            numberOfLines={1}
                          >
                            {PROTOCOL_LABELS[item]}
                          </Text>
                        </HapticPressable>
                      );
                    })}
                  </View>
                </Field>
              </View>
            </SettingsSection>

            <SettingsSection label="接入" padded testID="model-form-access">
              <View style={styles.stack}>
                <Field label="上游地址">
                  <TextInput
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
                  hint={creating ? undefined : '留空表示保留原密钥'}
                >
                  <TextInput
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
            </SettingsSection>

            <SettingsSection label="能力" padded testID="model-form-capacity">
              <View style={styles.stack}>
                <Field label="上下文窗口">
                  <View style={styles.unitInput}>
                    <TextInput
                      testID="model-form-context"
                      value={contextK}
                      onChangeText={setContextK}
                      keyboardType="decimal-pad"
                      placeholder="200"
                      placeholderTextColor={theme.color.textFaint}
                      style={[styles.input, styles.inputGrow]}
                    />
                    <Text style={styles.unit}>K</Text>
                  </View>
                </Field>
                <Field label="最大输出" hint={`相当于 ${maxOutput} Token`}>
                  {/*
                    只留滑块，不再铺一排档位按钮。

                    档位是离散的（8K ~ 1000K 共 8 档），拖动时吸附到最近一档；
                    下面那排 8K/16K/… 按钮在窄屏上占掉三行，
                    而滑块本身已经能停到每一档，点按钮只是重复同一件事。

                    旧模型的输出值不在档位里时（例如 6000），仍把这一档插进来：
                    滑块不能表示「档位之间」的位置，插一档才能既不丢原值、
                    又让人看得出当前不在标准档上。
                  */}
                  <View style={styles.sliderBlock}>
                    <StepSlider
                      testID="model-form-output"
                      steps={outputSteps}
                      value={Number(maxOutput)}
                      onChange={index => setMaxOutput(String(outputSteps[index]))}
                      formatStep={kOf}
                    />
                    {presetExtra !== null ? (
                      <Text style={styles.sliderNote}>
                        当前 {kOf(presetExtra)} 不在常用档位上，可继续保留或选一个标准档
                      </Text>
                    ) : null}
                  </View>
                </Field>
                <View style={styles.switchRow}>
                  <View style={styles.switchBody}>
                    <Text style={styles.switchTitle}>支持图片输入</Text>
                    <Text style={styles.switchDesc}>
                      关闭时对话里不能发截图，也不会把图片送给上游
                    </Text>
                  </View>
                  <Switch
                    testID="model-form-vision"
                    accessibilityLabel="支持图片输入"
                    value={supportsVision}
                    onValueChange={setSupportsVision}
                    trackColor={{
                      false: theme.color.switchTrack,
                      true: theme.color.primary,
                    }}
                    thumbColor={
                      supportsVision
                        ? theme.color.primaryForeground
                        : theme.color.switchThumb
                    }
                    ios_backgroundColor={theme.color.switchTrack}
                  />
                </View>
              </View>
            </SettingsSection>

            <HapticPressable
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
              <Text style={styles.saveText}>
                {saving ? '保存中…' : creating ? '添加模型' : '保存'}
              </Text>
            </HapticPressable>

            {creating ? null : (
              <HapticPressable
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
                <Text style={styles.deleteText}>
                  {deleting ? '删除中…' : '删除模型'}
                </Text>
              </HapticPressable>
            )}
          </>
        )}
      </Animated.ScrollView>

      <ScreenTitle title={creating ? '添加模型' : '编辑模型'} scrollY={scrollY} />

      <ScreenNav
        backTestID="model-form-back"
        onBack={onBack}
        scrollY={scrollY}
      />
    </View>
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
      <Text testID="model-form-endpoint" style={styles.endpoint} numberOfLines={2}>
        {`${resolved.method} ${resolved.url}`}
      </Text>
      {resolved.warning ? (
        <Text testID="model-form-endpoint-warning" style={styles.endpointWarning}>
          {resolved.warning}
        </Text>
      ) : null}
    </View>
  );
}

function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: React.ReactNode;
}): React.JSX.Element {
  const styles = useStyles(makeStyles);
  return (
    <View style={styles.field}>
      <View style={styles.fieldHead}>
        <Text style={styles.fieldLabel}>{label}</Text>
        {hint ? <Text style={styles.fieldHint}>{hint}</Text> : null}
      </View>
      {children}
    </View>
  );
}

const makeStyles = (theme: Theme) =>
  StyleSheet.create({
    screen: { flex: 1, backgroundColor: theme.color.bg },
    body: { paddingTop: theme.space.sm },

    stack: { gap: theme.space.md },
    loadingBox: {
      alignItems: 'center',
      gap: theme.space.sm,
      paddingVertical: theme.space.xl,
    },
    hintText: { fontSize: theme.font.meta, color: theme.color.textFaint },

    field: { gap: theme.space.xs + 2 },
    fieldHead: {
      flexDirection: 'row',
      alignItems: 'baseline',
      justifyContent: 'space-between',
    },
    fieldLabel: { fontSize: theme.font.micro, color: theme.color.textMuted },
    fieldHint: { fontSize: theme.font.micro, color: theme.color.textFaint },
    input: {
      minHeight: 40,
      borderRadius: theme.radius.md,
      borderWidth: theme.hairline,
      borderColor: theme.color.border,
      backgroundColor: theme.color.bgSubtle,
      paddingHorizontal: theme.space.gap,
      paddingVertical: theme.space.sm,
      fontSize: theme.font.body,
      color: theme.color.text,
    },
    /** 端点预览区：标签 + 地址 + 可选的误配提示 */
    endpointBlock: { marginTop: theme.space.xs + 2, gap: 2 },
    endpointLabel: {
      fontSize: theme.font.micro,
      color: theme.color.textFaint,
    },
    /*
      endpointError 用 danger，这里用 textSecondary 而不是 textFaint：
      这行是用户核对配置的唯一依据，灰到读不清就等于没显示。
    */
    endpoint: {
      fontFamily: monoFont,
      fontSize: theme.font.micro,
      lineHeight: 15,
      color: theme.color.textSecondary,
    },
    endpointWarning: {
      fontSize: theme.font.micro,
      lineHeight: 15,
      color: theme.color.warning,
    },
    endpointError: {
      marginTop: 2,
      fontSize: theme.font.micro,
      color: theme.color.danger,
    },
    /** 带单位的输入：框体仍是一整条，单位贴在右端，不单独占一行 */
    unitInput: {
      flexDirection: 'row',
      alignItems: 'center',
      borderRadius: theme.radius.md,
      borderWidth: theme.hairline,
      borderColor: theme.color.border,
      backgroundColor: theme.color.bgSubtle,
      paddingRight: theme.space.gap,
    },
    inputGrow: {
      flex: 1,
      minWidth: 0,
      borderWidth: 0,
      backgroundColor: 'transparent',
    },
    unit: {
      fontFamily: monoFont,
      fontSize: theme.font.caption,
      color: theme.color.textMuted,
    },
    /** 滑块区：滑块 + 档位标签 + 旧值提示，三段之间留 8 */
    sliderBlock: { gap: theme.space.sm },
    sliderNote: {
      fontSize: theme.font.micro,
      lineHeight: theme.lineHeight.caption,
      color: theme.color.textFaint,
    },

    segments: {
      flexDirection: 'row',
      gap: 3,
      padding: 3,
      borderRadius: theme.radius.md,
      backgroundColor: theme.color.bgPressed,
    },
    segment: {
      flex: 1,
      height: 32,
      borderRadius: theme.radius.sm,
      alignItems: 'center',
      justifyContent: 'center',
      paddingHorizontal: 2,
    },
    segmentActive: { backgroundColor: theme.color.borderStrong },
    segmentText: { fontSize: theme.font.micro, color: theme.color.textMuted },
    segmentTextActive: {
      color: theme.color.text,
      fontWeight: theme.weight.medium,
    },

    switchRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.space.gap,
    },
    switchBody: { flex: 1, minWidth: 0 },
    switchTitle: { fontSize: theme.font.rowTitle, color: theme.color.text },
    switchDesc: {
      marginTop: 2,
      fontSize: theme.font.micro,
      lineHeight: theme.lineHeight.caption,
      color: theme.color.textMuted,
    },

    save: {
      marginTop: theme.space.lg,
      marginHorizontal: theme.space.md,
      height: theme.pillHeight,
      alignItems: 'center',
      justifyContent: 'center',
      borderRadius: theme.radius.lg,
      backgroundColor: theme.color.primary,
    },
    saveText: {
      fontSize: theme.font.body,
      fontWeight: theme.weight.medium,
      color: theme.color.primaryForeground,
    },
    delete: {
      marginTop: theme.space.gap,
      marginHorizontal: theme.space.md,
      height: 44,
      alignItems: 'center',
      justifyContent: 'center',
      borderRadius: theme.radius.lg,
      borderWidth: theme.hairline,
      borderColor: theme.color.danger,
    },
    deleteText: { fontSize: theme.font.rowTitle, color: theme.color.danger },
    disabled: { opacity: 0.5 },
    pressed: { opacity: 0.7 },
  });

export default ModelFormScreen;

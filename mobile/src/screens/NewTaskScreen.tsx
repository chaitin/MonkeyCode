/**
 * [INPUT]: 依赖 store/sessions 的运行时与 createSession、store/devices 的设备名、
 *          session/models 的模型目录、主题 token 与 toast。
 * [OUTPUT]: 新建任务页（原型 06）：项目/目录二选一、描述、能力 chips、附件、
 *           模型行、底部权限提示与「开始任务」。
 * [POS]: 底部「＋ 新建任务」的落地页；提交后建会话、把描述作为首条消息发出，再进对话页。
 * [PROTOCOL]: 项目与目录互斥，最终都落到 session/new 的 cwd（项目取 project.cwd，
 *             目录取所选绝对路径）；选了项目时同时把 project.id 透传到
 *             `_meta.projectId`，会话才会归入该项目的视图；描述走 session/prompt。
 *             见 docs/UI-REFACTOR-PLAN.md §P5。
 */

import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  Animated,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { HapticPressable } from '../ui/HapticPressable';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useBottomBarInset } from '../ui/keyboard';

import { createLogger, describeError } from '../lib/log';
import { errorTextOf } from '../lib/error-text';
import { ApiError } from '../api/http';
import { AttachmentBar } from '../components/AttachmentBar';
import { ModelPicker } from '../components/ModelPicker';
import { DeviceChip } from '../components/DeviceChip';
import { isConnectable } from '../lib/contract';
import { ScreenNav, ScreenTitle } from '../components/ScreenHeader';
import { fileTransferSupported } from '../native/file-transfer';
import { toModelOption } from '../api/models';
import { formatContextWindow } from '../lib/model-text';
import type { ModelOption } from '../session/models';
import { useModelCatalog } from '../store/models';
import {
  MAX_ATTACHMENTS_PER_MESSAGE,
  chooseAttachment,
  uploadAttachment,
  type PendingAttachment,
  type UploadedAttachment,
} from '../upload/attachments';
import { useDevices } from '../store/devices';
import {
  acquireRuntime,
  createSession,
  ensureConnected,
  releaseRuntime,
  useSessions,
} from '../store/sessions';
import { Icon } from '../ui/Icon';
import { IconGlyph } from '../ui/IconGlyph';
import { monoFont, type Theme } from '../ui/theme';
import { useStyles, useTheme } from '../ui/ThemeProvider';
import { showToast } from '../ui/toast';

const log = createLogger('new-task');

/** 本阶段能力选择未接入，统一用同一句提示，避免假装有数据。 */
const CAPABILITY_HINT = '能力选择待接入';

/** 底部固定提示：权限模式由执行设备控制，本页只展示。 */
export const PERMISSION_HINT = '权限模式：自动执行 · 可在输入框左下角调整';

/** 描述框占位文案（与原型一致）。 */
export const DESCRIPTION_PLACEHOLDER =
  '描述你想让 Agent 完成的事，或粘贴一段报错';

/** 能力行：本阶段只有标签，不带数字——数字必须来自真实选择，不能编。 */
const CAPABILITY_CHIPS = [
  { label: '专家' },
  { label: '技能' },
  { label: '规则' },
  // 「更多」前面是图标而不是全角加号：全角「＋」在不同系统字体里宽度差一倍
  { label: '更多', glyph: 'plus' as const },
];

export interface NewTaskScreenProps {
  machineId: string;
  /** 已选项目（从 ProjectScreen 回来时由 App 注入） */
  project?: { id: string; name: string; cwd: string };
  /** 已选工作目录（从 DirectoryScreen 回来时由 App 注入） */
  directory?: string;
  /** 任务描述草稿；由 App 持有，跨页面往返不丢 */
  draft: string;
  onDraftChange(next: string): void;
  /** 已选附件；同样由 App 持有，去选项目/目录再回来不会丢 */
  attachments: PendingAttachment[];
  onAttachmentsChange(next: PendingAttachment[]): void;
  onBack(): void;
  /** 打开选择项目 */
  onPickProject(): void;
  /** 打开选择工作目录 */
  onPickDirectory(): void;
  /** 清掉当前的项目/目录选择 */
  onClearPick(): void;
  /** 会话建好 */
  onCreated(sessionId: string, cwd: string): void;
}

/** 模型行副标题：`200K 上下文 · 工具调用`；没有窗口信息时只留「工具调用」。 */
export function modelSubtitle(model: ModelOption | null): string {
  const window = formatContextWindow(model?.contextWindow);
  return window ? `${window} 上下文 · 工具调用` : '工具调用';
}

/**
 * 最终工作目录。
 *
 * 项目优先：选了项目就不再使用目录（App 侧两者也互斥）。
 * 都没有时给空串，让执行设备建默认工作区。
 */
export function resolveCwd(
  project?: { cwd: string },
  directory?: string,
): string {
  if (project && project.cwd) return project.cwd;
  if (directory) return directory;
  return '';
}

export function NewTaskScreen({
  machineId,
  project,
  directory,
  draft,
  onDraftChange,
  attachments,
  onAttachmentsChange,
  onBack,
  onPickProject,
  onPickDirectory,
  onClearPick,
  onCreated,
}: NewTaskScreenProps): React.JSX.Element {
  const theme = useTheme();
  const styles = useStyles(makeStyles);
  const insets = useSafeAreaInsets();
  // 根容器只让键盘；贴底的操作区自己让出系统导航区。
  const barInset = useBottomBarInset();
  const scrollY = useRef(new Animated.Value(0)).current;

  // 列表页与新建页共用同一条 ACP 连接：hook 负责把「当前活动运行时」挂上，
  // createSession 依赖的正是这个模块级 active。
  const { creating } = useSessions(machineId);

  const { devices } = useDevices();
  const deviceName = useMemo(() => {
    const found = devices.find(item => item.machineId === machineId);
    const label = found?.displayName?.trim();
    return label || machineId || '执行设备';
  }, [devices, machineId]);

  /*
    描述受控于 App：用户去选项目/选目录时这一页会被卸载，
    把文本存在页面 state 里回来就丢了——那正好是他刚写完的一段需求。
  */
  const description = draft;
  const setDescription = onDraftChange;
  const [busy, setBusy] = useState(false);

  /** 附件存在 App：本页卸载（去选项目）后回来还要有原来的列表。 */
  const setAttachments = useCallback(
    (update: (prev: PendingAttachment[]) => PendingAttachment[]) => {
      onAttachmentsChange(update(attachments));
    },
    [attachments, onAttachmentsChange],
  );
  /*
    模型来自服务端账号目录，不依赖设备在线。
    选中后随 session/new 的 _meta.model 提交；不选则用设备默认模型。
  */
  const {
    models: catalogModels,
    loading: loadingModels,
    reload: reloadModels,
  } = useModelCatalog();
  const modelOptions = useMemo(
    () => catalogModels.map(toModelOption),
    [catalogModels],
  );
  const [modelId, setModelId] = useState<string | null>(null);
  const model = modelOptions.find(item => item.id === modelId) ?? null;

  /*
    建会话与发消息拆成两步后，上传失败会停在「会话已建、消息没发」。
    留着这个引用，用户重试时就不会又建出第二个空会话。
  */
  const createdRef = useRef<{ sessionId: string; cwd: string } | null>(null);

  const cwd = resolveCwd(project, directory);
  const trimmed = description.trim();
  const canSubmit = trimmed.length > 0 && !busy && !creating;
  const activeUpload = attachments.find(entry => entry.state === 'uploading');
  const submitLabel =
    busy && activeUpload
      ? `上传 ${Math.round(activeUpload.progress * 100)}%`
      : busy || creating
      ? '创建中…'
      : '开始任务';

  // 换了项目或目录就是另一个会话，之前建的不能复用
  useEffect(() => {
    createdRef.current = null;
  }, [cwd]);

  /*
    上传是页面上的异步动作；中途返回会把组件连同上传播放一起丢掉，
    而附件列表还存在 App 里。重进时把「上传中」退回「待上传」，
    否则这一条永远停在百分比上、按钮也永远点不动。
  */
  const normalized = useRef(false);
  useEffect(() => {
    if (normalized.current) return;
    normalized.current = true;
    if (!attachments.some(entry => entry.state === 'uploading')) return;
    onAttachmentsChange(
      attachments.map(entry =>
        entry.state === 'uploading'
          ? { ...entry, state: 'ready', progress: 0 }
          : entry,
      ),
    );
  }, [attachments, onAttachmentsChange]);

  const addAttachment = useCallback(async (): Promise<void> => {
    if (!fileTransferSupported()) {
      showToast('当前平台还不支持附件上传');
      return;
    }
    if (attachments.length >= MAX_ATTACHMENTS_PER_MESSAGE) {
      showToast(`一次最多 ${MAX_ATTACHMENTS_PER_MESSAGE} 个附件`);
      return;
    }
    try {
      const picked = await chooseAttachment();
      if (picked) setAttachments(prev => [...prev, picked]);
    } catch (error) {
      const code =
        error instanceof ApiError ? error.code : 'upload_source_unavailable';
      showToast(errorTextOf(code, '添加附件失败'));
    }
  }, [attachments.length, setAttachments]);

  const removeAttachment = useCallback(
    (key: string): void => {
      setAttachments(prev => prev.filter(entry => entry.key !== key));
    },
    [setAttachments],
  );

  /**
   * 上传所有还没传完的附件。
   *
   * 必须等会话建好：槽位绑定 sessionId，先传无处可落。
   * 进度直接写回列表，按钮文案同时显示百分比。
   */
  const uploadAll = useCallback(
    async (
      sessionId: string,
      client: Parameters<typeof uploadAttachment>[1],
    ): Promise<UploadedAttachment[]> => {
      const uploaded: UploadedAttachment[] = [];
      for (const item of attachments) {
        if (item.state === 'done' && item.uploadId) {
          uploaded.push({ uploadId: item.uploadId, name: item.name });
          continue;
        }
        setAttachments(prev =>
          prev.map(entry =>
            entry.key === item.key
              ? { ...entry, state: 'uploading', progress: 0, error: undefined }
              : entry,
          ),
        );
        try {
          const result = await uploadAttachment(
            machineId,
            client,
            sessionId,
            { uri: item.uri, name: item.name, size: item.size },
            progress => {
              setAttachments(prev =>
                prev.map(entry =>
                  entry.key === item.key ? { ...entry, progress } : entry,
                ),
              );
            },
          );
          setAttachments(prev =>
            prev.map(entry =>
              entry.key === item.key
                ? {
                    ...entry,
                    state: 'done',
                    progress: 1,
                    uploadId: result.uploadId,
                  }
                : entry,
            ),
          );
          uploaded.push(result);
        } catch (error) {
          const code =
            error instanceof ApiError ? error.code : 'upload_transfer_failed';
          setAttachments(prev =>
            prev.map(entry =>
              entry.key === item.key
                ? { ...entry, state: 'failed', error: code }
                : entry,
            ),
          );
          throw new ApiError(code, 0, errorTextOf(code, '附件上传失败'));
        }
      }
      return uploaded;
    },
    [attachments, machineId, setAttachments],
  );

  const submit = useCallback(async (): Promise<void> => {
    if (!trimmed || busy || creating) return;
    if (!machineId) {
      showToast('没有可用的设备');
      return;
    }
    setBusy(true);
    try {
      /*
        选了模型才需要先同步：刚在手机上添加/修改的模型，
        设备侧目录可能还没有，session/new 带过去会被拒。
        同步失败不挡创建——设备缓存里可能已经有这个模型。
      */
      if (modelId) {
        const syncRuntime = acquireRuntime(machineId);
        try {
          await ensureConnected(syncRuntime);
          await syncRuntime.models.sync();
        } catch (error) {
          log.info('同步模型目录失败，沿用设备缓存', describeError(error));
        } finally {
          releaseRuntime(machineId);
        }
      }

      let created = createdRef.current;
      if (!created) {
        const next = await createSession({
          cwd,
          model: modelId ?? undefined,
          // 带上项目 id，会话才会出现在桌面端的项目视图里（服务端会校验 cwd）
          projectId: project?.id,
        });
        if (!next) {
          showToast('新建任务失败，请重试');
          return;
        }
        created = { sessionId: next.sessionId, cwd: next.cwd || cwd };
        createdRef.current = created;
      }
      const sessionId = created.sessionId;
      const targetCwd = created.cwd || cwd;

      /*
        描述作为首条消息。
        额外拿一个引用再跳转：本页卸载会释放 hook 与 useEffect 的引用，
        但发送要等这一轮受理（无附件时是整轮结束，可能几分钟），
        连接不能在这期间被回收。消息发出后即释放。
      */
      const hold = acquireRuntime(machineId);
      let handedOff = false;
      try {
        const uploaded = attachments.length
          ? await uploadAll(sessionId, hold.client)
          : [];
        onCreated(sessionId, targetCwd);
        // 带附件只能走队列；纯文本仍用 prompt，行为与之前一致
        const sending = uploaded.length
          ? hold.writer.queueAdd(sessionId, trimmed, uploaded)
          : hold.writer.prompt(sessionId, trimmed);
        handedOff = true;
        sending
          .catch(error => log.warn('首条消息发送失败', describeError(error)))
          .finally(() => releaseRuntime(machineId));
      } finally {
        if (!handedOff) releaseRuntime(machineId);
      }
    } catch (error) {
      log.error('新建任务失败', describeError(error));
      const code = error instanceof ApiError ? error.code : 'unknown_error';
      showToast(errorTextOf(code, '新建任务失败，请重试'));
    } finally {
      // 成功时页面已经被 onCreated 换走，这里只是让失败态恢复按钮
      setBusy(false);
    }
  }, [
    attachments.length,
    busy,
    creating,
    cwd,
    machineId,
    modelId,
    onCreated,
    project?.id,
    trimmed,
    uploadAll,
  ]);

  /** 项目与工作目录互斥：选了项目就不显示目录，反之亦然。 */
  const mode: 'project' | 'directory' | 'none' = project
    ? 'project'
    : directory
    ? 'directory'
    : 'none';

  return (
    <View style={styles.screen}>
      <ScreenNav
        onBack={onBack}
        backLabel="返回任务列表"
        backTestID="new-task-back"
        scrollY={scrollY}
        right={
          <DeviceChip testID="new-task-device" label={deviceName}
            online={devices.some(device => device.machineId === machineId && isConnectable(device))} />
        }
      />
      <ScreenTitle title="新建任务" scrollY={scrollY} />

      <Animated.ScrollView
        style={styles.scroll}
        contentContainerStyle={[styles.content, {
          paddingTop: insets.top + theme.navHeight + theme.titleBlock + theme.space.gap,
        }]}
        onScroll={Animated.event(
          [{ nativeEvent: { contentOffset: { y: scrollY } } }],
          { useNativeDriver: true },
        )}
        scrollEventThrottle={16}
        keyboardShouldPersistTaps="handled"
      >
        <View style={styles.pickRow}>
          {mode !== 'directory' ? (
            <HapticPressable
              testID="new-task-pick-project"
              accessibilityRole="button"
              accessibilityLabel={
                project ? `选择项目，当前为 ${project.name}` : '选择项目'
              }
              onPress={onPickProject}
              style={({ pressed }) => [
                styles.field,
                mode === 'none' && styles.fieldCompact,
                pressed && styles.fieldPressed,
              ]}
            >
              <View style={styles.fieldIcon}>
                <Icon name="folder" size={15} color={theme.color.textMuted} />
              </View>
              <View style={styles.fieldBody}>
                <Text numberOfLines={1} style={styles.fieldLabel}>
                  选择项目
                </Text>
                {project ? (
                  <Text numberOfLines={1} style={styles.fieldValue}>
                    {project.name}
                  </Text>
                ) : null}
              </View>
              {mode === 'none' ? null : (
                <Icon
                  name="chevron-right"
                  size={12}
                  color={theme.color.textFaint}
                />
              )}
            </HapticPressable>
          ) : null}

          {mode !== 'project' ? (
            <HapticPressable
              testID="new-task-pick-directory"
              accessibilityRole="button"
              accessibilityLabel={
                directory ? `选择工作目录，当前为 ${directory}` : '选择工作目录'
              }
              onPress={onPickDirectory}
              style={({ pressed }) => [
                styles.field,
                mode === 'none' && styles.fieldCompact,
                pressed && styles.fieldPressed,
              ]}
            >
              <View style={styles.fieldIcon}>
                <Icon name="folder" size={15} color={theme.color.textMuted} />
              </View>
              <View style={styles.fieldBody}>
                <Text numberOfLines={1} style={styles.fieldLabel}>
                  选择工作目录
                </Text>
                {directory ? (
                  <Text numberOfLines={1} style={styles.fieldValuePath}>
                    {directory}
                  </Text>
                ) : null}
              </View>
              {mode === 'none' ? null : (
                <Icon
                  name="chevron-right"
                  size={12}
                  color={theme.color.textFaint}
                />
              )}
            </HapticPressable>
          ) : null}

          {mode === 'none' ? null : (
            <HapticPressable
              testID="new-task-clear-pick"
              accessibilityRole="button"
              accessibilityLabel="撤销当前选择"
              onPress={onClearPick}
              hitSlop={4}
              style={({ pressed }) => [
                styles.clear,
                pressed && styles.clearPressed,
              ]}
            >
              <Icon name="close" size={13} color={theme.color.textSecondary} />
            </HapticPressable>
          )}
        </View>

        <View style={styles.composer}>
          <TextInput
            testID="new-task-description"
            value={description}
            onChangeText={setDescription}
            multiline
            placeholder={DESCRIPTION_PLACEHOLDER}
            placeholderTextColor={theme.color.textFaint}
            textAlignVertical="top"
            style={styles.input}
          />
          <AttachmentBar
            items={attachments}
            onRemove={removeAttachment}
            disabled={busy || creating}
          />
          <View style={styles.composerRow}>
            <HapticPressable
              testID="new-task-attach"
              accessibilityRole="button"
              accessibilityLabel="添加附件"
              onPress={() => {
                addAttachment().catch(() => undefined);
              }}
              disabled={busy || creating}
              hitSlop={4}
              style={({ pressed }) => [
                styles.attach,
                pressed && styles.attachPressed,
              ]}
            >
              <Icon name="plus" size={12} color={theme.color.textSecondary} />
              <Text style={styles.attachText}>附件</Text>
            </HapticPressable>
          </View>
        </View>

        <View style={styles.chipsRow} accessibilityRole="toolbar">
          {CAPABILITY_CHIPS.map(chip => (
            <HapticPressable
              key={chip.label}
              testID={`new-task-chip-${chip.label}`}
              accessibilityRole="button"
              accessibilityLabel={chip.label}
              onPress={() => showToast(CAPABILITY_HINT)}
              style={({ pressed }) => [
                styles.chip,
                pressed && styles.chipPressed,
              ]}
            >
              {chip.glyph ? (
                <IconGlyph name={chip.glyph} size={11} color={theme.color.textSecondary} />
              ) : null}
              <Text style={styles.chipText}>{chip.label}</Text>
            </HapticPressable>
          ))}
        </View>

        <View testID="new-task-model" style={styles.modelRow}>
          <View style={styles.modelBody}>
            <Text numberOfLines={1} style={styles.modelName}>
              {model ? model.displayName : '使用默认模型'}
            </Text>
            <Text numberOfLines={1} style={styles.modelMeta}>
              {model ? modelSubtitle(model) : '不选则用执行设备的默认模型'}
            </Text>
          </View>
          <ModelPicker
            variant="chip"
            current={modelId}
            models={modelOptions}
            loading={loadingModels}
            onLoad={() => {
              reloadModels().catch(() => undefined);
            }}
            onSelect={setModelId}
          />
        </View>
      </Animated.ScrollView>

      {/* 底部固定区：导航栏让位由这一层自己做，根容器只让键盘 */}
      <View style={[styles.footer, { paddingBottom: theme.space.lg + barInset }]}>
        <Text style={styles.hint}>{PERMISSION_HINT}</Text>
        <View style={styles.sendRow}>
          <HapticPressable
            testID="new-task-submit"
            accessibilityRole="button"
            accessibilityLabel="开始任务"
            accessibilityState={{ disabled: !canSubmit }}
            disabled={!canSubmit}
            onPress={() => {
              submit().catch(() => undefined);
            }}
            style={({ pressed }) => [
              styles.send,
              !canSubmit && styles.sendIdle,
              pressed && canSubmit && styles.sendPressed,
            ]}
          >
            <Text style={[styles.sendText, !canSubmit && styles.sendTextIdle]}>
              {submitLabel}
            </Text>
            <Icon
              name="chevron-right"
              size={14}
              strokeWidth={2}
              color={
                canSubmit
                  ? theme.color.primaryForeground
                  : theme.color.textMuted
              }
            />
          </HapticPressable>
        </View>
      </View>
    </View>
  );
}

const makeStyles = (theme: Theme) =>
  StyleSheet.create({
    screen: { flex: 1, backgroundColor: theme.color.bg },


    scroll: { flex: 1 },
    content: {
      paddingHorizontal: theme.gutter,
      paddingBottom: theme.space.lg,
      gap: theme.space.gap + theme.space.xxs,
    },

    /* 项目 / 工作目录：未选时并排，选中后撑满并出现撤销 */
    pickRow: {
      flexDirection: 'row',
      alignItems: 'stretch',
      gap: theme.space.sm + 1,
    },
    field: {
      flex: 1,
      minWidth: 0,
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.space.sm + theme.space.xxs,
      paddingVertical: theme.space.gap,
      paddingHorizontal: theme.space.gap + theme.space.xxs,
      borderRadius: theme.radius.lg,
      backgroundColor: theme.color.bgSubtle,
      borderWidth: theme.hairline,
      borderColor: theme.color.border,
    },
    fieldCompact: {
      paddingVertical: theme.space.gap,
      paddingHorizontal: theme.space.gap,
    },
    fieldPressed: { backgroundColor: theme.color.bgPressed },
    fieldIcon: {
      width: 28,
      height: 28,
      borderRadius: 9,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: theme.color.bgPressed,
    },
    fieldBody: { flex: 1, minWidth: 0 },
    fieldLabel: { fontSize: theme.font.meta, color: theme.color.textMuted },
    fieldValue: {
      marginTop: theme.space.xxs,
      fontSize: theme.font.tiny,
      color: theme.color.text,
    },
    fieldValuePath: {
      marginTop: theme.space.xxs,
      fontFamily: monoFont,
      fontSize: theme.font.micro,
      color: theme.color.text,
    },
    clear: {
      width: 40,
      height: 40,
      alignSelf: 'center',
      borderRadius: 12,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: theme.color.bgSubtle,
      borderWidth: theme.hairline,
      borderColor: theme.color.border,
    },
    clearPressed: {
      backgroundColor: theme.color.bgPressed,
      borderColor: theme.color.borderStrong,
    },

    /* 描述框：本页给足空间的一块 */
    composer: {
      backgroundColor: theme.color.bgSubtle,
      borderRadius: theme.radius.card,
      borderWidth: theme.hairline,
      borderColor: theme.color.border,
      padding: theme.space.gap + theme.space.xxs,
    },
    input: {
      minHeight: 78,
      padding: 0,
      fontSize: theme.font.body,
      lineHeight: theme.lineHeight.body,
      color: theme.color.text,
    },
    composerRow: {
      flexDirection: 'row',
      alignItems: 'center',
      marginTop: theme.space.sm,
      paddingTop: theme.space.gap,
      borderTopWidth: theme.hairline,
      borderTopColor: theme.color.border,
    },
    attach: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.space.xs,
      height: 28,
      paddingHorizontal: theme.space.gap,
      borderRadius: theme.radius.pill,
      backgroundColor: theme.color.bgPressed,
    },
    attachPressed: { opacity: 0.8 },
    attachText: { fontSize: theme.font.meta, color: theme.color.textSecondary },

    /* 专家 / 技能 / 规则 / 更多 */
    chipsRow: {
      flexDirection: 'row',
      alignItems: 'center',
      flexWrap: 'wrap',
      gap: theme.space.sm,
      paddingHorizontal: theme.space.xxs,
    },
    chip: {
      height: 32,
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.space.xxs,
      justifyContent: 'center',
      paddingHorizontal: theme.space.gap - 1,
      borderRadius: theme.radius.pill,
      backgroundColor: theme.color.bgSubtle,
      borderWidth: theme.hairline,
      borderColor: theme.color.border,
    },
    chipPressed: {
      backgroundColor: theme.color.bgPressed,
      borderColor: theme.color.borderStrong,
    },
    chipText: { fontSize: theme.font.tiny, color: theme.color.textSecondary },

    modelPressed: { backgroundColor: theme.color.bgPressed },

    /* 模型行 */
    modelRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.space.sm + theme.space.xxs,
      paddingVertical: theme.space.gap,
      paddingHorizontal: theme.space.gap + theme.space.xxs,
      borderRadius: theme.radius.lg,
      backgroundColor: theme.color.bgSubtle,
      borderWidth: theme.hairline,
      borderColor: theme.color.border,
    },
    modelBody: { flex: 1, minWidth: 0 },
    modelName: {
      fontSize: theme.font.caption + 0.5,
      fontWeight: theme.weight.medium,
      color: theme.color.text,
    },
    modelMeta: {
      marginTop: 1,
      fontSize: theme.font.micro,
      color: theme.color.textMuted,
    },
    think: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.space.xs,
      paddingVertical: 3,
      paddingHorizontal: theme.space.sm - 1,
      borderRadius: 7,
      backgroundColor: theme.color.warningBg,
    },
    thinkText: { fontSize: theme.font.micro, color: theme.color.warning },

    /* 底部固定区 */
    footer: {
      flexShrink: 0,
      gap: theme.space.sm,
      paddingHorizontal: theme.space.md + theme.space.xxs,
      paddingTop: theme.space.gap + theme.space.xxs,
      paddingBottom: theme.space.lg,
      borderTopWidth: theme.hairline,
      borderTopColor: theme.color.border,
      backgroundColor: theme.color.bg,
    },
    hint: { fontSize: theme.font.meta, color: theme.color.textMuted },
    sendRow: { flexDirection: 'row', justifyContent: 'flex-end' },
    send: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 7,
      height: 44,
      paddingHorizontal: theme.space.lg - 4,
      borderRadius: theme.radius.pill,
      backgroundColor: theme.color.primary,
    },
    sendPressed: { opacity: 0.88 },
    sendIdle: { backgroundColor: theme.color.bgPressed },
    sendText: {
      fontSize: theme.font.caption + 1,
      fontWeight: theme.weight.semibold,
      color: theme.color.primaryForeground,
    },
    sendTextIdle: { color: theme.color.textMuted },
  });

export default NewTaskScreen;

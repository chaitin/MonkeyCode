/**
 * [INPUT]: 依赖 store/sessions 的运行时与 createSession、store/devices 的设备名、
 *          session/models 的模型目录、主题 token 与 toast。
 * [OUTPUT]: 新对话首页：启动文案与品牌、近期任务或配图推荐、返回任务入口、设备选择与输入卡片。
 * [POS]: 主界面的新建任务表单；提交后建会话、把描述作为首条消息发出，再进对话页。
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
  Keyboard,
  StyleSheet,
  Text,
  View,
  type TextInput,
} from 'react-native';
import {
  AppUIScope,
  AppInput,
  AppButton,
  ComposerSurface,
  ComposerFrame,
  ComposerBackdropFrame,
  COMPOSER_MAX_WIDTH,
  ComposerModelSlot,
  ComposerReveal,
  useComposerBottomInset,
} from '../ui/app-design';
import { useTaskAttention } from '../store/attention';
import { isHarmony } from '../lib/harmony-device-info';
import { HapticPressable } from '../ui/HapticPressable';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { codeOf, createLogger, describeError } from '../lib/log';
import { logEvent } from '../log';
import { errorTextOf } from '../lib/error-text';
import { ApiError } from '../api/http';
import { AttachmentBar } from '../components/AttachmentBar';
import { ModelPicker } from '../components/ModelPicker';
import { ScreenNav } from '../components/ScreenHeader';
import {
  HeaderBackdrop,
  HEADER_FADE_HEIGHT,
} from '../components/HeaderBackdrop';
import {
  ConversationBackground,
  useConversationBackground,
} from '../components/ConversationBackground';
import { TaskHomeContent } from '../components/TaskHomeContent';
import { DevicePlatformIcon } from '../components/DevicePlatformIcon';
import { appName } from '../lib/app-name';
import { TaskSelectionLoading } from '../ui/task-selection';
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
import { type Theme } from '../ui/theme';
import { useStyles, useTheme } from '../ui/ThemeProvider';
import { t } from '../i18n';
import { showToast } from '../ui/toast';

const log = createLogger('new-task');

/** 描述框占位文案（与原型一致）。 */
export const DESCRIPTION_PLACEHOLDER =
  t('newTask.composerPlaceholder');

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
  /** 主界面左侧任务抽屉入口。 */
  onOpenTasks?(): void;
  onPressDevice?(): void;
  /** Continue an existing task without creating a session or modifying the draft. */
  onOpenSession(sessionId: string, cwd: string, title?: string): void;
  unavailableHint?: string;
  /** 打开选择项目 */
  onPickProject(): void;
  /** 打开选择工作目录 */
  onPickDirectory(): void;
  /** 清掉当前的项目/目录选择 */
  onClearPick(): void;
  /** 会话建好 */
  onCreated(sessionId: string, cwd: string): void;
  /**
   * 刚从对话页按返回进来的那个任务（T13）。
   *
   * 返回键直接落到本页时，用户真正的意图往往是「回去接着看」，
   * 而不是重新描述一遍。带这一份信息渲染一个胶囊，一点就回原任务。
   * 只存在路由里，不落盘：冷启动后没有「刚才那个任务」可言。
   */
  resumeTask?: { sessionId: string; cwd?: string; title?: string };
}

/** 模型行副标题：`200K 上下文 · 工具调用`；没有窗口信息时只留「工具调用」。 */
export function modelSubtitle(model: ModelOption | null): string {
  const window = formatContextWindow(model?.contextWindow);
  return window
    ? t('newTask.modelSubtitle', { window })
    : t('newTask.toolCalls');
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
  onOpenTasks,
  onPressDevice,
  onOpenSession,
  unavailableHint,
  onPickProject,
  onPickDirectory,
  onClearPick,
  onCreated,
  resumeTask,
}: NewTaskScreenProps): React.JSX.Element {
  const theme = useTheme();
  const styles = useStyles(makeStyles);
  const insets = useSafeAreaInsets();
  const harmony = isHarmony();
  // 根容器只让键盘；贴底的操作区自己让出系统导航区。
  const barInset = useComposerBottomInset();
  const [composerHeight, setComposerHeight] = useState(barInset + 64);
  const composerBackdropHeight = Math.max(
    0,
    composerHeight - theme.space.sm + theme.typography.body.lineHeight,
  );
  const composerFadeHeight = Math.min(
    HEADER_FADE_HEIGHT,
    composerBackdropHeight,
  );

  // 列表页与新建页共用同一条 ACP 连接：hook 负责把「当前活动运行时」挂上，
  // createSession 依赖的正是这个模块级 active。
  const { creating, sessions } = useSessions(machineId);
  const attention = useTaskAttention(machineId);

  const { devices } = useDevices();
  const device = devices.find(item => item.machineId === machineId);
  const deviceName = useMemo(() => {
    const found = devices.find(item => item.machineId === machineId);
    const label = found?.displayName?.trim();
    return label || machineId || t('newTask.device');
  }, [devices, machineId]);

  /*
    描述受控于 App：用户去选项目/选目录时这一页会被卸载，
    把文本存在页面 state 里回来就丢了——那正好是他刚写完的一段需求。
  */
  const description = draft;
  const setDescription = onDraftChange;
  const [busy, setBusy] = useState(false);
  const [focused, setFocused] = useState(false);
  const descriptionInput = useRef<TextInput>(null);
  const expanded = focused;
  const [presentationCompact, setPresentationCompact] = useState(true);
  const [welcomeHeight, setWelcomeHeight] = useState<number>();
  const welcomeTopInset = insets.top + theme.navHeight;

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
  /**
   * 设备侧的「账号默认模型」（T19）。
   *
   * 服务端 HTTP 目录（store/models）没有默认模型字段，设备目录才有
   * （config/get 的 models.default_model_id）。这里在挂载后读一次设备目录，
   * 没手动选过模型时预填，进页面就能看到当前默认，而不是一个空白的「选择模型」。
   * 设备离线 / 读失败就保持空白——那时候也确实拿不到，不让它挡住新建。
   */
  useEffect(() => {
    if (!machineId) return;
    const runtime = acquireRuntime(machineId);
    let live = true;
    ensureConnected(runtime)
      .then(() => runtime.models.directory())
      .then(view => {
        if (!live || !view.defaultModelId) return;
        // 用户已经手动选过模型就不要覆盖他的选择
        setModelId(current => current ?? view.defaultModelId);
      })
      .catch(error => log.info('读取默认模型失败', describeError(error)))
      .finally(() => releaseRuntime(machineId));
    return () => {
      live = false;
    };
  }, [machineId]);

  /*
    建会话与发消息拆成两步后，上传失败会停在「会话已建、消息没发」。
    留着这个引用，用户重试时就不会又建出第二个空会话。
  */
  const createdRef = useRef<{ sessionId: string; cwd: string } | null>(null);

  const cwd = resolveCwd(project, directory);
  const trimmed = description.trim();
  const canSubmit =
    trimmed.length > 0 && !busy && !creating && !unavailableHint;
  const activeUpload = attachments.find(entry => entry.state === 'uploading');
  const submitLabel =
    busy && activeUpload
      ? t('newTask.uploading', {
          percent: Math.round(activeUpload.progress * 100),
        })
      : busy || creating
      ? t('newTask.creating')
      : t('newTask.startTask');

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
      showToast(t('newTask.attachmentsUnsupported'));
      return;
    }
    if (attachments.length >= MAX_ATTACHMENTS_PER_MESSAGE) {
      showToast(
        t('newTask.attachmentLimit', { max: MAX_ATTACHMENTS_PER_MESSAGE }),
      );
      return;
    }
    try {
      const picked = await chooseAttachment();
      if (picked) setAttachments(prev => [...prev, picked]);
    } catch (error) {
      const code =
        error instanceof ApiError ? error.code : 'upload_source_unavailable';
      showToast(errorTextOf(code, t('newTask.addAttachmentFailed')));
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
          throw new ApiError(code, 0, errorTextOf(code, t('newTask.uploadFailed')));
        }
      }
      return uploaded;
    },
    [attachments, machineId, setAttachments],
  );

  const submit = useCallback(async (): Promise<void> => {
    if (!trimmed || busy || creating || unavailableHint) {
      logEvent('task.create.skip', 'info', {
        scope: 'new-task',
        reason: unavailableHint ? 'unavailable' : 'creating_busy',
      });
      return;
    }
    if (!machineId) {
      logEvent('task.create.skip', 'info', {
        scope: 'new-task',
        reason: 'no_machine',
      });
      showToast(t('newTask.noDevices'));
      return;
    }
    setBusy(true);
    const startedAt = Date.now();
    // cwd 里有用户名与目录名，只记目录来源
    const projectId = project?.id;
    const cwdKind = projectId ? 'project' : cwd ? 'directory' : 'default';
    logEvent('task.create.start', 'info', {
      scope: 'new-task',
      trigger: projectId ? 'project' : 'newTask',
      cwd_kind: cwdKind,
      model: modelId ?? undefined,
      project_id: projectId,
      has_attachments: attachments.length > 0,
      attachment_count: attachments.length || undefined,
    });
    try {
      /*
        选了模型才需要先同步：刚在手机上添加/修改的模型，
        设备侧目录可能还没有，session/new 带过去会被拒。
        同步失败不挡创建——设备缓存里可能已经有这个模型。
      */
      if (modelId) {
        const syncRuntime = acquireRuntime(machineId);
        const syncStartedAt = Date.now();
        try {
          await ensureConnected(syncRuntime);
          await syncRuntime.models.sync();
        } catch (error) {
          log.info('同步模型目录失败，沿用设备缓存', describeError(error));
          // 同步失败不阻断创建，但要在时间线上留下这一段
          logEvent('task.create.stage', 'info', {
            scope: 'new-task',
            stage: 'sync_models',
            ms: Date.now() - syncStartedAt,
            error,
          });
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
          // createSession 内部已记 task.create.fail，这里只补「页面侧看到的失败」
          logEvent('task.create.fail', 'error', {
            scope: 'new-task',
            stage: 'request',
            ms: Date.now() - startedAt,
            model: modelId ?? undefined,
            cwd_kind: cwdKind,
          });
          showToast(t('newTask.createFailed'));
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
      logEvent('task.create.fail', 'error', {
        scope: 'new-task',
        stage: codeOf(error) ? 'upload' : 'request',
        ms: Date.now() - startedAt,
        model: modelId ?? undefined,
        cwd_kind: cwdKind,
        error,
      });
      showToast(errorTextOf(code, t('newTask.createFailed')));
    } finally {
      // 成功时页面已经被 onCreated 换走，这里只是让失败态恢复按钮
      setBusy(false);
    }
  }, [
    attachments.length,
    unavailableHint,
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
  const { background } = useConversationBackground();
  const resumeTaskTitle = resumeTask?.title?.trim() || t('newTask.untitled');

  return (
    <AppUIScope style={styles.screen} onTouchStart={Keyboard.dismiss}>
      <View
        nativeID="new-task-blur-source"
        collapsable={false}
        pointerEvents="none"
        style={styles.backgroundSurface}
      >
        <ConversationBackground source={background} />
      </View>
      <ScreenNav
        title={appName()}
        backgroundSource={background}
        onBack={onOpenTasks ?? onBack}
        leadingIcon={onOpenTasks ? 'list' : undefined}
        leadingBadge={onOpenTasks ? attention.size : 0}
        backDisabled={busy || creating}
        backLabel={onOpenTasks ? t('newTask.openTaskList') : t('newTask.backToTasks')}
        backTestID={onOpenTasks ? 'tasks-drawer-open' : 'new-task-back'}
      />
      <View
        testID="new-task-welcome-viewport"
        style={styles.scroll}
        onLayout={event => {
          const height = event.nativeEvent.layout.height;
          if (Number.isFinite(height) && height >= 0) setWelcomeHeight(height);
        }}
      >
        <Animated.ScrollView
          testID="new-task-welcome-scroll"
          style={styles.scroll}
          keyboardShouldPersistTaps="handled"
          /*
            鸿蒙关掉中间区域的边界回弹。

            RNOH 把 bounces 直接映射成 ArkUI 的弹簧边缘效果：滑到上下边界会
            来回弹几段，看起来像「滑一下弹来弹去」。overScrollMode 是 RNOH
            里的优先路径，两个都写。只在鸿蒙改，iOS 的橡皮筋与 Android 的
            光晕都保持原手感。
          */
          bounces={!harmony}
          overScrollMode={harmony ? 'never' : 'auto'}
          contentContainerStyle={[
            styles.welcomeContent,
            { paddingTop: welcomeTopInset },
          ]}
        >
          <TaskHomeContent
            machineId={machineId}
            sessions={sessions}
            expanded={expanded}
            availableHeight={
              welcomeHeight === undefined
                ? undefined
                : Math.max(0, welcomeHeight - welcomeTopInset)
            }
            hasDraft={Boolean(description.trim()) || attachments.length > 0}
            disabled={busy || creating}
            onChoosePrompt={prompt => {
              setDescription(prompt);
              setFocused(true);
              descriptionInput.current?.focus();
            }}
            onOpenSession={onOpenSession}
          />
        </Animated.ScrollView>
        <TaskSelectionLoading style={{ top: insets.top + theme.navHeight }} />
      </View>
      <HeaderBackdrop
        edge="bottom"
        BottomFrame={ComposerBackdropFrame}
        topInset={0}
        navHeight={composerBackdropHeight}
        fadeHeight={composerFadeHeight}
        fadeTopOffset={-composerFadeHeight}
        sourceNativeID="new-task-blur-source"
      />
      <ComposerFrame
        testID="new-task-composer-frame"
        onLayout={event => {
          const height = event.nativeEvent.layout.height;
          if (Number.isFinite(height) && height > 0)
            setComposerHeight(Math.ceil(height));
        }}
        style={[
          styles.compactFooter,
          // 与左右留白同一档：输入卡到屏幕底的距离和它到屏幕左边的距离一致。
          { paddingBottom: Math.max(theme.space.lg, barInset) },
        ]}
      >
        {/* 返回任务入口随输入区排版，键盘展开时一起上移。 */}
        {resumeTask ? (
          <View style={styles.resumeRow} pointerEvents="box-none">
            <HapticPressable
              testID="new-task-resume"
              accessibilityRole="button"
              accessibilityLabel={t('uiX.backToTask', { title: resumeTaskTitle })}
              onPress={() =>
                onOpenSession(
                  resumeTask.sessionId,
                  resumeTask.cwd ?? '',
                  resumeTask.title,
                )
              }
              disabled={busy || creating}
              style={styles.resumePill}
            >
              <Icon name="chevron-left" size={12} color={theme.color.primary} />
              <View style={styles.resumeLabel}>
                <Text style={styles.resumeText}>{t('newTask.backToLabel')}</Text>
                <Text
                  numberOfLines={1}
                  ellipsizeMode="tail"
                  style={[styles.resumeText, styles.resumeTitle]}
                >
                  {resumeTaskTitle}
                </Text>
                <Text style={styles.resumeText}>{'"'}</Text>
              </View>
            </HapticPressable>
          </View>
        ) : null}
        {onPressDevice ? (
          <View style={styles.deviceRow}>
            <HapticPressable
              testID="new-task-device"
              accessibilityRole="button"
              accessibilityLabel={t('uiX.chooseDeviceNamed', { name: deviceName })}
              onPress={onPressDevice}
              disabled={busy || creating}
              style={styles.deviceChoice}
            >
              <DevicePlatformIcon
                platform={device?.platform}
                cloud={device?.cloud}
                size={16 * theme.scale}
                color={theme.color.textMuted}
              />
              <Text numberOfLines={1} style={styles.deviceName}>
                {deviceName}
              </Text>
              <Icon
                name="chevron-down"
                size={12}
                color={theme.color.textMuted}
              />
            </HapticPressable>
          </View>
        ) : null}
        {unavailableHint ? (
          <Text testID="new-task-unavailable" style={styles.unavailableHint}>
            {unavailableHint}
          </Text>
        ) : null}
        <View
          style={[
            styles.compactContext,
            presentationCompact && mode === 'none' && styles.hidden,
          ]}
        >
          {mode !== 'directory' ? (
            <HapticPressable
              testID="new-task-pick-project"
              accessibilityRole="button"
              accessibilityLabel={
                project
                  ? t('newTask.chooseProjectCurrent', { name: project.name })
                  : t('newTask.chooseProject')
              }
              onPress={onPickProject}
              style={styles.contextChoice}
            >
              <Icon name="folder" size={14} color={theme.color.textMuted} />
              <Text numberOfLines={1} style={styles.contextText}>
                {project?.name || t('newTask.chooseProject')}
              </Text>
              <Icon
                name="chevron-down"
                size={10}
                color={theme.color.textMuted}
              />
            </HapticPressable>
          ) : null}
          {mode !== 'project' ? (
            <HapticPressable
              testID="new-task-pick-directory"
              accessibilityRole="button"
              accessibilityLabel={
                directory
                  ? t('newTask.chooseDirectoryCurrent', { path: directory })
                  : t('newTask.chooseDirectory')
              }
              onPress={onPickDirectory}
              style={styles.contextChoice}
            >
              <Text numberOfLines={1} style={styles.contextText}>
                {directory || t('newTask.workingDirectory')}
              </Text>
              <Icon
                name="chevron-down"
                size={10}
                color={theme.color.textMuted}
              />
            </HapticPressable>
          ) : null}
          {mode !== 'none' ? (
            <HapticPressable
              testID="new-task-clear-pick"
              accessibilityRole="button"
              accessibilityLabel={t('newTask.clearSelection')}
              onPress={onClearPick}
              style={styles.contextIcon}
            >
              <Icon name="close" size={13} color={theme.color.textMuted} />
            </HapticPressable>
          ) : null}
        </View>
        <ComposerSurface
          style={styles.compactComposer}
          testID="new-task-composer-card"
          compact={!expanded}
          onPresentationChange={setPresentationCompact}
        >
          {surfaceCompact => (
            <>
              <AppInput
                ref={descriptionInput}
                testID="new-task-description"
                value={description}
                onChangeText={setDescription}
                multiline
                placeholder={
                  !surfaceCompact ? DESCRIPTION_PLACEHOLDER : t('newTask.descriptionPlaceholder')
                }
                onFocus={() => setFocused(true)}
                onBlur={() => setFocused(false)}
                textAlignVertical="top"
                style={styles.compactInput}
              />
              <ComposerReveal testID="new-task-pending-content">
                <AttachmentBar
                  items={attachments}
                  onRemove={removeAttachment}
                  disabled={busy || creating}
                />
              </ComposerReveal>
              <View
                pointerEvents={!surfaceCompact ? 'auto' : 'box-none'}
                style={[
                  styles.compactToolbar,
                  surfaceCompact && styles.collapsedToolbar,
                ]}
              >
                <AppButton
                  isIconOnly
                  variant="ghost"
                  testID="new-task-attach"
                  accessibilityRole="button"
                  accessibilityLabel={t('newTask.addAttachment')}
                  disabled={busy || creating}
                  onPress={() => {
                    addAttachment().catch(() => undefined);
                  }}
                  style={[styles.contextIcon, styles.attachmentButton]}
                >
                  <Icon name="plus" size={18} color={theme.color.textMuted} />
                </AppButton>
                <ComposerModelSlot
                  testID="new-task-model"
                  style={[
                    styles.compactModel,
                    surfaceCompact && styles.collapsedModel,
                  ]}
                >
                  <ModelPicker
                    variant="bar"
                    current={modelId}
                    models={modelOptions}
                    loading={loadingModels}
                    onLoad={() => {
                      reloadModels().catch(() => undefined);
                    }}
                    onSelect={setModelId}
                  />
                </ComposerModelSlot>
                <View
                  pointerEvents="none"
                  style={[
                    styles.compactSpacer,
                    surfaceCompact && styles.hidden,
                  ]}
                />
                <ComposerReveal testID="new-task-expanded-actions">
                  <AppButton
                    isIconOnly={!busy && !creating}
                    testID="new-task-submit"
                    accessibilityLabel={submitLabel}
                    accessibilityRole="button"
                    disabled={!canSubmit}
                    onPress={() => {
                      submit().catch(() => undefined);
                    }}
                    style={[
                      styles.compactSend,
                      !busy && !creating && styles.compactSendIcon,
                    ]}
                  >
                    {busy || creating ? (
                      <AppButton.Label style={styles.compactSendLabel}>
                        {submitLabel}
                      </AppButton.Label>
                    ) : (
                      <Icon
                        name="arrow-up"
                        size={18}
                        color={theme.color.primaryForeground}
                      />
                    )}
                  </AppButton>
                </ComposerReveal>
              </View>
            </>
          )}
        </ComposerSurface>
      </ComposerFrame>
    </AppUIScope>
  );
}

const makeStyles = (theme: Theme) =>
  StyleSheet.create({
    screen: { flex: 1, backgroundColor: theme.color.bg },
    backgroundSurface: {
      ...StyleSheet.absoluteFillObject,
      backgroundColor: theme.color.bg,
    },
    welcomeContent: { flexGrow: 1 },
    resumeRow: {
      width: '100%',
      maxWidth: COMPOSER_MAX_WIDTH,
      alignItems: 'center',
      marginBottom: theme.space.xs,
    },
    resumePill: {
      maxWidth: '70%',
      minHeight: 32,
      paddingHorizontal: theme.space.gap,
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.space.xxs,
      borderRadius: theme.radius.pill,
      backgroundColor: theme.color.bgPressed,
    },
    resumeLabel: {
      flexDirection: 'row',
      flexShrink: 1,
      minWidth: 0,
      alignItems: 'center',
    },
    resumeText: {
      ...theme.typography.caption,
      color: theme.color.primary,
    },
    resumeTitle: { flexShrink: 1, minWidth: 0 },
    deviceRow: {
      width: '100%',
      maxWidth: COMPOSER_MAX_WIDTH,
      marginBottom: theme.space.xs,
    },
    deviceChoice: {
      alignSelf: 'flex-start',
      maxWidth: '100%',
      minHeight: 44,
      paddingHorizontal: theme.space.sm,
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.space.sm,
    },
    deviceName: {
      ...theme.typography.description,
      color: theme.color.textMuted,
      flexShrink: 1,
    },
    compactFooter: {
      paddingTop: theme.space.sm,
    },
    compactContext: {
      width: '100%',
      maxWidth: COMPOSER_MAX_WIDTH,
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.space.sm,
      marginBottom: theme.space.xs,
    },
    contextChoice: {
      minHeight: 36,
      maxWidth: '75%',
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.space.xs,
      paddingHorizontal: theme.space.sm,
    },
    contextText: {
      flexShrink: 1,
      ...theme.typography.description,
      color: theme.color.textMuted,
    },
    contextIcon: {
      width: 40,
      height: 44,
      alignItems: 'center',
      justifyContent: 'center',
    },
    attachmentButton: {
      width: 44,
      height: 44,
      minWidth: 44,
      flexShrink: 0,
      borderRadius: 22,
      borderCurve: 'circular',
      overflow: 'hidden',
    },
    compactComposer: {
      backgroundColor: theme.color.card,
      borderRadius: theme.radius.xl,
      paddingHorizontal: theme.space.sm,
      paddingTop: theme.space.sm,
      paddingBottom: theme.space.xs,
    },
    compactInput: {
      minHeight: 42,
      maxHeight: 120,
      paddingHorizontal: theme.space.sm,
      paddingVertical: theme.space.xs,
      ...theme.typography.input,
      backgroundColor: 'transparent',
      borderWidth: 0,
    },
    hidden: { display: 'none' },
    collapsedToolbar: {
      position: 'absolute',
      left: 4,
      right: 4,
      top: 2,
      height: 44,
    },
    collapsedModel: {
      position: 'absolute',
      right: 0,
      width: 44,
      maxWidth: 44,
      height: 44,
      alignItems: 'center',
      justifyContent: 'center',
    },
    compactToolbar: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.space.xs,
    },
    compactModel: { flexShrink: 1, maxWidth: '60%' },
    compactSpacer: { flex: 1 },
    compactSend: {
      minHeight: 40,
      height: 40,
      minWidth: 40,
      borderRadius: 20,
      borderCurve: 'circular',
      paddingHorizontal: theme.space.gap,
    },
    compactSendIcon: { width: 40, paddingHorizontal: 0, paddingVertical: 0 },
    compactSendLabel: {
      ...theme.typography.label,
      color: theme.color.primaryForeground,
    },
    unavailableHint: {
      width: '100%',
      maxWidth: COMPOSER_MAX_WIDTH,
      // ComposerFrame 的左右内距已经与正文同宽，这里不再补。
      ...theme.typography.description,
      color: theme.color.textMuted,
      marginBottom: 12,
    },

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
      backgroundColor: theme.color.card,
    },
    fieldCompact: {
      paddingVertical: theme.space.gap,
      paddingHorizontal: theme.space.gap,
    },
    fieldPressed: { backgroundColor: theme.color.bgPressed },
    fieldIcon: {
      width: 28,
      height: 28,
      borderRadius: theme.radius.lg / 2,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: theme.color.bgPressed,
    },
    fieldBody: { flex: 1, minWidth: 0 },
    fieldLabel: {
      ...theme.typography.section,
      color: theme.color.textMuted,
    },
    fieldValue: {
      marginTop: theme.space.xxs,
      ...theme.typography.listTitle,
      color: theme.color.text,
    },
    fieldValuePath: {
      marginTop: theme.space.xxs,
      ...theme.typography.code,
      color: theme.color.text,
    },
    clear: {
      width: 40,
      height: 40,
      alignSelf: 'center',
      borderRadius: theme.radius.lg / 2,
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
      backgroundColor: theme.color.card,
      borderRadius: theme.radius.card,
      padding: theme.space.gap + theme.space.xxs,
    },
    input: {
      minHeight: 78,
      padding: 0,
      ...theme.typography.input,
      color: theme.color.text,
    },
    composerRow: {
      flexDirection: 'row',
      alignItems: 'center',
      marginTop: theme.space.sm,
      paddingTop: theme.space.gap,
    },
    attach: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.space.xs,
      height: 28,
      paddingHorizontal: theme.space.gap,
      borderRadius: theme.radius.card / 2,
      backgroundColor: theme.color.bgPressed,
    },
    attachPressed: { opacity: 0.8 },
    attachText: {
      ...theme.typography.label,
      color: theme.color.textSecondary,
    },

    modelPressed: { backgroundColor: theme.color.bgPressed },

    /* 模型行 */
    modelRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.space.sm + theme.space.xxs,
      paddingVertical: theme.space.gap,
      paddingHorizontal: theme.space.gap + theme.space.xxs,
      borderRadius: theme.radius.lg,
      backgroundColor: theme.color.card,
    },
    modelBody: { flex: 1, minWidth: 0 },
    modelName: {
      ...theme.typography.listTitle,
      color: theme.color.text,
    },
    modelMeta: {
      marginTop: 1,
      ...theme.typography.caption,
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
    thinkText: {
      ...theme.typography.description,
      color: theme.color.warning,
    },

    /* 底部固定区 */
    footer: {
      flexShrink: 0,
      gap: theme.space.sm,
      paddingHorizontal: theme.space.md + theme.space.xxs,
      paddingTop: theme.space.gap + theme.space.xxs,
      paddingBottom: theme.space.lg,
      backgroundColor: theme.color.bg,
    },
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
      ...theme.typography.label,
      color: theme.color.primaryForeground,
    },
    sendTextIdle: { color: theme.color.textMuted },
  });

export default NewTaskScreen;

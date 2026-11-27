/**
 * [INPUT]: 依赖 store/chat 的会话状态、UserMessage / AssistantMessage、ModelPicker / ModePicker 与 theme token。
 * [OUTPUT]: 渲染聊天页：页头（标题 + 状态副标题 + 工作区入口）、启动信息条、可滚动消息流、
 *           底部 Composer 与一键收起；后续用户消息前保留轮次留白，turn 结束后提供复制原文；
 *           运行中及异常终止的最新轮次自动展开过程，活动状态仅在运行时的消息流末尾显示一次；附件选中即上传。
 * [POS]: M5 的会话详情页；历史分页在原生布局中保持可见消息，不触发贴底或整体位移动画；连接状态放在固定顶栏，消息排版等侧栏转场完成后进行。
 * [PROTOCOL]: 布局见 docs/IMPLEMENTATION-PLAN.md 13.3 ChatScreen 与原型 07 的 .phead / .sysbar；
 *             头部高度与 AppHeader 的 NAV_HEADER_HEIGHT（56 + 安全区）保持一致。
 */

import React, {
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import {
  ActivityIndicator,
  Animated,
  FlatList,
  type FlatListProps,
  Keyboard,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import { HapticPressable } from '../ui/HapticPressable';
import {
  CollapseProcessesButton,
  ProcessDisclosure,
  ProcessDisclosureProvider,
  processGroupId,
  useProcessDisclosure,
} from '../ui/process-disclosure';
import { useProcessJump } from '../ui/use-process-jump';
import { useTopUserJump } from '../ui/use-top-user-jump';
import { FadePresence } from '../ui/FadePresence';
import { useScopedState } from '../ui/use-scoped-state';
import {
  TaskSelectionLoading,
  useTaskSelectionPending,
} from '../ui/task-selection';
import { SafeAreaInsetsContext } from 'react-native-safe-area-context';

import { ApiError } from '../api/http';
import AssistantMessage, {
  groupParts,
  splitProcessEntries,
} from '../components/AssistantMessage';
import type { ProcessGroupRef } from '../lib/process-disclosure';
import { AttachmentBar } from '../components/AttachmentBar';
import { QueuedBar } from '../components/QueuedBar';
import { ModelPicker } from '../components/ModelPicker';
import { ModePicker } from '../components/ModePicker';
import { CompactionNotice } from '../components/CompactionNotice';
import {
  ChatStatusBar,
  chatMetadataHeight,
  type ChatStatusBarProps,
} from '../components/ChatStatusBar';
import { Composer } from '../components/Composer';
import {
  AppUIScope,
  ComposerBackdropFrame,
  useComposerBottomInset,
} from '../ui/app-design';
import { useTaskAttention } from '../store/attention';
import { useTaskUnread } from '../store/reply-alerts';
import { TaskTitleMenu } from '../components/TaskTitleMenu';
import { ActivityText } from '../components/ActivityText';
import { ThinkingActivity } from '../components/ThinkingActivity';
import { TranscriptPill } from '../ui/TranscriptPill';
import { ScreenNav, titleFadeHeight } from '../components/ScreenHeader';
import { HeaderBackdrop } from '../components/HeaderBackdrop';
import {
  ConversationBackground,
  useConversationBackground,
  type ConversationBackgroundSource,
} from '../components/ConversationBackground';
import {
  AnsweredCard,
  PermissionCard,
  QuestionCard,
  type AnsweredInteraction,
} from '../components/InteractionSheet';
import UserMessage from '../components/UserMessage';
import {
  offlineReadOnlyText,
  remoteDisabledReadOnlyText,
  classifyLinkFailure,
  linkFailureText,
  type LinkFailure,
} from '../lib/link-failure';
import { t } from '../i18n';
import { deliveryCardsByMessage } from '../lib/deliveries';
import { errorTextOf } from '../lib/error-text';
import { relativeFromMs } from '../lib/time';
import { createChatTranscript, recentTurnStart } from '../lib/chat-transcript';
import { haptic } from '../lib/haptics';
import { useChatScroll } from '../ui/use-chat-scroll';
import { fileTransferSupported } from '../native/file-transfer';
import { toModelOption } from '../api/models';
import { useChat } from '../store/chat';
import { readSession } from '../api/session-reads';
import { useUI } from '../store/ui';
import { useMarkTaskRead } from '../store/task-reads';
import { acquireRuntime, ensureConnected, releaseRuntime, reportTaskRead, type SessionRuntime } from '../store/sessions';
import { openSheet } from '../store/sheets';
import { workspaceDownloadUrl } from '../api/workspace';
import {
  archiveScopeFor,
  deviceOnlineState,
  deviceService,
  deviceRemoteDisabled,
  useDevices,
} from '../store/devices';
import { useModelCatalog } from '../store/models';
import type { ModelOption } from '../session/models';
import { useAssistantRole } from '../store/role';
import {
  MAX_ATTACHMENTS_PER_MESSAGE,
  chooseAttachment,
  type AttachmentSource,
  type PendingAttachment,
} from '../upload/attachments';
import { Icon } from '../ui/Icon';
import { uploadErrorCode } from '../api/uploads';
import { type Theme } from '../ui/theme';
import { useStyles, useTheme } from '../ui/ThemeProvider';
import { showToast } from '../ui/toast';
import { ChatCountContext, ChatCountObserver } from '../ui/chat-count-toast';
import { showWorkspaceRow } from '../lib/chat-status';
import type { ChatMessage, SessionStatus } from '../types';

/** Preserve VirtualizedList measurements and focus bookkeeping while neighboring rows move. */
const MessageCell: NonNullable<
  FlatListProps<ChatMessage>['CellRendererComponent']
> = ({ children, style, onLayout, onFocusCapture, index, cellKey }) => {
  const counts = useContext(ChatCountContext);
  useLayoutEffect(() => {
    if (!counts) return;
    counts.cell(cellKey, index);
    return () => counts.cell(cellKey);
  }, [counts, cellKey, index]);
  const disclosure = useProcessDisclosure();
  const bindCell = useCallback((node: View | null) => {
    if (node) disclosure?.cellViews.set(cellKey, node);
    else disclosure?.forgetLayout(cellKey);
  }, [cellKey, disclosure]);
  const measure = useCallback<NonNullable<typeof onLayout>>(
    event => {
      onLayout?.(event);
      disclosure?.recordLayout(cellKey, { index, ...event.nativeEvent.layout });
    },
    [cellKey, disclosure, index, onLayout],
  );
  // Native anchoring must see the same geometry that is painted, including folds.
  return (
    <View
      ref={bindCell}
      collapsable={false}
      style={style}
      onLayout={measure}
      {...{ onFocusCapture }}
    >
      {children}
    </View>
  );
};

const INITIAL_CHAT_ROWS = 8;
const VISIBLE_MESSAGE_POSITION = { minIndexForVisible: 0 };

/** Let two to three lines gradually soften before reaching the floating composer. */
const COMPOSER_FADE_HEIGHT = 64;

/** 详情页页头高度（不含安全区）；随显示比例缩放，读 theme.navHeight。 */

export interface ChatScreenProps {
  /** Native navigation keeps covered pages mounted; only the visible task is read. */
  active?: boolean;
  serverUrl?: string;
  machineId: string;
  sessionId: string;
  /** 会话工作目录（来自列表页）；不传则 store 自己问列表 */
  cwd?: string;
  onBack(): void;
  onOpenTasks?(): void;
  onNewTask?(): void;
  /** 打开工作区（原型 07 头部右侧按钮）；工作目录未知时传空串 */
  onOpenWorkspace?(cwd: string): void;
  /**
   * 列表页带过来的标题。
   *
   * 首屏先用它，避免「点进去标题变成『会话』、几百毫秒后才出现真名」
   * 那种闪烁；session/load 回来之后以 store 里的值为准。
   */
  initialTitle?: string;
}

/** 断网错误码：与 ApiError 的 network/timeout 对应。 */
const OFFLINE_CODES = new Set(['network_error', 'request_timeout']);

/* ---------------- 头部文案 ---------------- */

type Tone = 'running' | 'idle' | 'error';

/** 状态副标题的输入；全部是绝对时间点，不含任何「估算」。 */
export interface StatusSubtitleInput {
  status: SessionStatus;
  /** 本轮请求还在等回包：通知里的 status 可能滞后一步 */
  sending: boolean;
  /** 当前时间（毫秒），由页面按 30 秒节拍刷新 */
  now: number;
  /** 最后一条助手消息的 endedAt：服务端落盘的「停止接收内容」时刻 */
  lastAssistantEndedAt?: number;
  /** store 记录的完成时刻；endedAt 缺失时的兜底 */
  completedAt?: number | null;
  /** 本轮起点：最后一条用户消息的 at（或助手 startedAt，取更晚的） */
  turnStartedAt?: number;
  /** 会话更新时间；前两者都缺失时的最后兜底 */
  updatedAt?: number;
}

export interface StatusSubtitle {
  text: string;
  tone: Tone;
}

/**
 * 起跑后多久才把「本轮已耗时」写出来。
 *
 * 刚开始几秒显示「0 分钟」没有任何信息量，反而让人以为卡住不动。
 * 1 分钟以内只说「进行中」，过了门槛再报耗时。
 */
export const ELAPSED_SHOW_AFTER_MS = 60_000;

/** 毫秒 → 「8 分钟」/「2 小时 5 分钟」；不足 1 分钟单独说。 */
export function formatElapsed(ms: number): string {
  const minutes = Math.floor(Math.max(0, ms) / 60_000);
  if (minutes < 1) return t('chat.lessThanMinute');
  if (minutes < 60) return t('chat.elapsedMinutes', { minutes });
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest === 0
    ? t('chat.elapsedHours', { hours })
    : t('chat.elapsedHoursMinutes', { hours, minutes: rest });
}

/**
 * 标题下方的状态文案。
 *
 * 不再用「首条消息到末条消息的跨度」估算——那不是耗时，而且缓存与网络
 * 消息合并后集合一变，数字就跟着变（TODOS 里的「时间漂移」）。
 * 改成引用两个绝对时间点：
 * - 已完成：最后一条助手消息的 endedAt（服务端落盘，重进不变）
 * - 进行中：最后一条用户消息的 at 到现在
 */
export function statusSubtitle(input: StatusSubtitleInput): StatusSubtitle {
  const running = input.sending || input.status === 'running';
  if (running) {
    if (!input.turnStartedAt)
      return { text: t('home.statusRunning'), tone: 'running' };
    const elapsed = input.now - input.turnStartedAt;
    // 不足 1 分钟不报耗时：一开始就写「0 分钟」只是噪音
    if (elapsed < ELAPSED_SHOW_AFTER_MS)
      return { text: t('home.statusRunning'), tone: 'running' };
    return {
      text: t('chat.runningElapsed', { elapsed: formatElapsed(elapsed) }),
      tone: 'running',
    };
  }

  if (input.status === 'interrupted' || input.status === 'error') {
    const at =
      input.lastAssistantEndedAt ?? input.completedAt ?? input.updatedAt;
    const ago = typeof at === 'number' ? relativeFromMs(at, input.now) : '';
    return {
      text: ago ? t('chat.interruptedAgo', { ago }) : t('home.statusInterrupted'),
      tone: 'error',
    };
  }

  if (input.status === 'created')
    return { text: t('home.statusCreated'), tone: 'idle' };

  const at = input.lastAssistantEndedAt ?? input.completedAt ?? input.updatedAt;
  const ago = typeof at === 'number' ? relativeFromMs(at, input.now) : '';
  return {
    text: ago ? t('chat.completedAgo', { ago }) : t('home.statusIdle'),
    tone: 'idle',
  };
}

function statusTone(subtitle: StatusSubtitle): Tone {
  return subtitle.tone;
}

/* ---------------- 页头 ---------------- */

interface ChatHeaderProps {
  machineId: string;
  sessionId: string;
  attentionCount: number;
  /** 有任务收到新回复：在同一个按钮上点一颗主色小圆点（T22） */
  hasUnread: boolean;
  scrollY: Animated.Value;
  title: string;
  subtitle: string;
  connection?: { text: string; detail: string; retry(): Promise<void> };
  tone: Tone;
  statusBar: Pick<
    ChatStatusBarProps,
    | 'branch'
    | 'plan'
    | 'tasks'
    | 'usage'
    | 'syncing'
    | 'waiting'
    | 'projectId'
    | 'projectName'
    | 'isDefaultWorkspace'
    | 'git'
  >;
  onBack(): void;
  onOpenTasks?(): void;
  onNewTask?(): void;
  onOpenWorkspace?: (cwd: string) => void;
  cwd?: string;
  backgroundSource?: ConversationBackgroundSource;
}

function ChatHeader({
  machineId,
  sessionId,
  attentionCount,
  hasUnread,
  scrollY,
  title,
  subtitle,
  connection,
  tone,
  statusBar,
  onBack,
  onOpenTasks,
  onNewTask,
  onOpenWorkspace,
  cwd,
  backgroundSource,
}: ChatHeaderProps): React.JSX.Element {
  const theme = useTheme();
  const styles = useStyles(makeStyles);

  return (
    <ScreenNav
      onBack={onOpenTasks ?? onBack}
      leadingIcon={onOpenTasks ? 'list' : undefined}
      backLabel={onOpenTasks ? t('chat.openTaskList') : t('common.back')}
      leadingBadge={onOpenTasks ? attentionCount : 0}
      hasUnread={Boolean(onOpenTasks) && hasUnread}
      backTestID={onOpenTasks ? 'tasks-drawer-open' : 'chat-back'}
      title={title}
      renderTitle={heading => (
        <TaskTitleMenu
          machineId={machineId}
          sessionId={sessionId}
          title={title}
        >
          {heading}
        </TaskTitleMenu>
      )}
      scrollY={scrollY}
      blurSourceNativeID="chat-blur-source"
      backgroundSource={backgroundSource}
      footerHeight={chatMetadataHeight(theme, showWorkspaceRow(statusBar))}
      footer={
        <ChatStatusBar
          machineId={machineId}
          sessionId={sessionId}
          cwd={cwd}
          statusText={subtitle}
          tone={tone}
          connection={connection}
          {...statusBar}
        />
      }
      right={
        <View style={styles.headerActions}>
          {onNewTask ? (
            <HapticPressable
              testID="chat-new-task"
              accessibilityRole="button"
              accessibilityLabel={t('uiX.newConversation')}
              onPress={onNewTask}
              style={styles.newTaskButton}
            >
              <Icon name="message-circle-plus" size={20} color={theme.color.textSecondary} />
            </HapticPressable>
          ) : null}
          {onOpenWorkspace ? (
            <HapticPressable
              testID="chat-workspace"
              accessibilityRole="button"
              accessibilityLabel={t('uiX.openWorkspace')}
              onPress={() => onOpenWorkspace(cwd ?? '')}
              style={styles.newTaskButton}
            >
              <Icon name="folder" size={20} color={theme.color.textSecondary} />
            </HapticPressable>
          ) : null}
        </View>
      }
    />
  );
}

/* ---------------- 页面 ---------------- */

export function ChatScreen({
  active = true,
  serverUrl,
  machineId,
  sessionId,
  cwd,
  onBack,
  onOpenTasks,
  onNewTask,
  onOpenWorkspace,
  initialTitle,
}: ChatScreenProps): React.JSX.Element {
  const theme = useTheme();
  /*
    消息少时从顶部排还是贴底，是纯阅读偏好（设置 → 对话展示 → 本机显示）。
    只在列表内容不满一屏时起作用：内容超出一屏后两者完全一样，
    滚动与「跟随新消息」照旧。
  */
  const { chatAlignTop, messageAnchorBubble, chatDebug } = useUI();
  const { width: viewportWidth } = useWindowDimensions();
  const attention = useTaskAttention(machineId);
  /*
    角标不把「当前这条」算进去：任务列表里它自己也不标（见 DrawerTasks），
    角标却还在数它，就会出现「点进去看什么都没有」的红点。
  */
  const attentionCount = useMemo(() => {
    let count = 0;
    for (const id of attention) if (id !== sessionId) count += 1;
    return count;
  }, [attention, sessionId]);
  /*
    新回复的小红点（T22）。这里读的是 ReplyBanner 广播出来的共享集合，
    不自己重算未读：口径必须与侧栏高亮、气泡提示完全一致。
  */
  const unread = useTaskUnread(machineId);
  const hasUnread = useMemo(() => {
    for (const id of unread) if (id !== sessionId) return true;
    return false;
  }, [unread, sessionId]);
  const taskScope = JSON.stringify([machineId, sessionId]);
  const disclosure = useMemo(
    () => new ProcessDisclosure(taskScope),
    [taskScope],
  );
  const bulkClosing = useSyncExternalStore(
    disclosure.subscribe,
    disclosure.bulkClosing,
    disclosure.bulkClosing,
  );
  useEffect(() => () => disclosure.dispose(), [disclosure]);
  const [stopping, setStopping] = useScopedState(taskScope, false);
  const manualHistory = !!chatDebug?.disableVirtualScroll;
  const inverted = !manualHistory;
  const listScope = JSON.stringify([taskScope, manualHistory]);
  const [initialBottomReady, setInitialBottomReady] = useScopedState(listScope, false);
  const { background } = useConversationBackground();
  const styles = useStyles(makeStyles);
  // useSafeAreaInsets 在 Provider 外会抛错（测试直接渲染本页），这里按上下文取值并退回 0
  const insets = useContext(SafeAreaInsetsContext);
  const topInset = insets?.top ?? 0;
  const deferTaskContent = useTaskSelectionPending();
  const listRef = useRef<FlatList<ChatMessage>>(null);
  // 初次布局也可能到达分页边界，只有用户拖到历史端才允许自动翻页。
  const autoLoadOlderRef = useRef(false);
  const nearStartRef = useRef(false);
  const {
    stickToBottom,
    following,
    awayFromBottom,
    scrollingByTouch,
    scrollGeometry,
    auditScroll,
    cancelFrame,
    scrollToBottom,
    stopFollowing,
    onScrollTracking,
    onScroll,
    onViewport,
    onContent,
  } = useChatScroll(listScope, active && !deferTaskContent, listRef, chatDebug, inverted);
  // 根容器只让键盘；输入卡片自己让出系统导航区，内容才能铺到屏幕底。
  const barInset = useComposerBottomInset();
  const [composerHeight, setComposerHeight] = useState(barInset + 64);
  const [composerDockHeight, setComposerDockHeight] = useState(barInset + 64);
  const composerClearance = composerHeight;
  const composerSpacerHeight = composerClearance + theme.space.gap;
  // Lift the fade by one body line above the input card; keep scroll clearance unchanged.
  const composerBackdropHeight = Math.max(
    0,
    composerDockHeight - theme.space.sm + theme.typography.body.lineHeight,
  );
  const composerFadeHeight = Math.min(
    COMPOSER_FADE_HEIGHT,
    composerBackdropHeight,
  );
  const headerScrollY = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    headerScrollY.setValue(0);
  }, [headerScrollY, sessionId]);

  const {
    phase,
    modelId,
    messages: sourceMessages,
    deliveries,
    toolCalls,
    title,
    status,
    loading,
    loadingOlder,
    hasOlder: hasRemoteOlder,
    error,
    sending,
    queued,
    queuePaused,
    pendingInteraction,
    plan,
    compaction,
    completedAt,
    updatedAt,
    usage,
    tasks,
    branch,
    git,
    projectId,
    projectName: projectTitle,
    isDefaultWorkspace,
    syncing,
    cwd: sessionCwd,
    fromCache,
    linkReason,
    retry,
    loadOlder,
    send,
    removeQueued,
    moveQueued,
    sendQueuedNow,
    resolveFileLink,
    uploadAttachment,
    cancel,
    answerPermission,
    answerQuestion,
    dismissInteraction,
    models,
    loadingModels,
    loadModels,
    selectModel,
    modes,
    selectMode,
  } = useChat(machineId, sessionId, cwd);
  // Rendering, disclosure IDs and scroll targets share the same projected rows.
  // The projection owns observed pagination boundaries and must reset per task.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const projectTranscript = useMemo(() => createChatTranscript(), [taskScope]);
  const transcript = useMemo(
    () => projectTranscript(sourceMessages),
    [projectTranscript, sourceMessages],
  );
  const cards = useMemo(() => deliveryCardsByMessage(sourceMessages, deliveries), [sourceMessages, deliveries]);
  // 固定最早的消息 ID，而不是每次重新截取末五轮；新回复不能挤走已读的行。
  const [boundary, setBoundary] = useState<{ scope: string; first: string | null }>();
  const start = useMemo(() => {
    if (!manualHistory) return 0;
    if (boundary?.scope === taskScope) {
      if (boundary.first === null) return 0;
      const i = transcript.findIndex(m => m.id === boundary.first);
      if (i >= 0) return i;
    }
    return recentTurnStart(transcript);
  }, [manualHistory, boundary, taskScope, transcript]);
  useLayoutEffect(() => {
    if (!manualHistory) { if (boundary) setBoundary(undefined); return; }
    if (!transcript[start] || (boundary?.scope === taskScope && (boundary.first === null || boundary.first === transcript[start].id))) return;
    setBoundary({ scope: taskScope, first: transcript[start].id });
  }, [manualHistory, taskScope, start, transcript, boundary]);
  const messages = useMemo(() => start ? transcript.slice(start) : transcript, [start, transcript]);
  const hasOlder = start > 0 || hasRemoteOlder;
  // Inverted FlatList places native index 0 at the visual bottom.
  // Each message keeps its own reading order, regardless of its measured height.
  const listMessages = useMemo(
    () => inverted ? messages.slice().reverse() : messages,
    [inverted, messages],
  );
  const countEnabled = active && !deferTaskContent && initialBottomReady && (chatDebug?.countToast || chatDebug?.logging);
  const counts = useMemo(() => countEnabled ? new ChatCountObserver(!!chatDebug?.countToast, chatDebug?.logging ? auditScroll : undefined, inverted) : null,
    [countEnabled, chatDebug?.countToast, chatDebug?.logging, auditScroll, inverted]);
  const countRef = useRef(counts);
  countRef.current = counts;
  const viewAnchor = useCallback<NonNullable<FlatListProps<ChatMessage>['onViewableItemsChanged']>>(({viewableItems}) => {
    if (countRef.current) countRef.current.anchor = (inverted ? viewableItems.at(-1) : viewableItems[0])?.key;
  }, [inverted]);
  useLayoutEffect(() => () => counts?.dispose(), [counts, taskScope]);
  useEffect(() => { counts?.data(messages); }, [counts, messages]);
  const headerHeight =
    theme.navHeight +
    chatMetadataHeight(
      theme,
      showWorkspaceRow({ projectId, isDefaultWorkspace, git }),
    );
  /*
    ScreenNav 的标题渐隐尾巴（24–32dp）不在 navHeight 里，却覆盖在列表上方。
    内容顶部和顶部胶囊都要让开这段，否则「加载更多历史消息」顶边会被压暗。
  */
  /*
    让位只补「渐隐尾巴超出一行正文」的部分：整段尾巴全留下会多出一行空白，
    而胶囊顶边只需要避开渐隐最深的一段。
  */
  const headerClearance =
    topInset +
    headerHeight +
    Math.max(0, titleFadeHeight(theme) - theme.typography.body.lineHeight);

  // 助手角色：设置的昵称与头像，所有助手消息名行共用
  const role = useAssistantRole();

  // ACP 阶段优先于请求错误：连接断了时「请求失败」只是表象
  const disconnected = phase === 'reconnecting' || phase === 'failed';
  const connecting = phase === 'connecting';

  /*
    附件：选中即上传。

    不在按下发送时才传，是因为上传可能几十秒；把进度留在附件条上，
    发送只需要引用已完成的槽位，失败也不会把用户刚写好的文字一起清掉。
  */
  const [attachments, setAttachments] = useScopedState<PendingAttachment[]>(
    taskScope,
    [],
  );

  const [answered, setAnswered] = useScopedState<
    (AnsweredInteraction & { at: number }) | null
  >(taskScope, null);
  useEffect(() => {
    if (!answered) return;
    const timer = setTimeout(() => {
      setAnswered(current => (current === answered ? null : current));
    }, Math.max(0, answered.at + 3000 - Date.now()));
    return () => clearTimeout(timer);
  }, [answered, setAnswered]);

  const startUpload = useCallback(
    async (item: PendingAttachment): Promise<void> => {
      setAttachments(prev =>
        prev.map(entry =>
          entry.key === item.key
            ? { ...entry, state: 'uploading', progress: 0, error: undefined }
            : entry,
        ),
      );
      try {
        const uploaded = await uploadAttachment(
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
                  uploadId: uploaded.uploadId,
                }
              : entry,
          ),
        );
        // 上传是后台动作，没有即时画面变化；靠一记轻的成功反馈告诉用户「传完了」
        haptic('success');
      } catch (cause) {
        const code =
          cause instanceof ApiError ? cause.code : 'upload_transfer_failed';
        setAttachments(prev =>
          prev.map(entry =>
            entry.key === item.key
              ? { ...entry, state: 'failed', error: code }
              : entry,
          ),
        );
        haptic('error');
        showToast(errorTextOf(code, t('chat.uploadFailed')));
      }
    },
    [uploadAttachment, setAttachments],
  );

  const addAttachment = useCallback(async (source: AttachmentSource): Promise<void> => {
    if (!fileTransferSupported()) {
      showToast(t('c5.noAttachmentSupport'));
      return;
    }
    if (attachments.length >= MAX_ATTACHMENTS_PER_MESSAGE) {
      showToast(t('chat.maxAttachments', { count: MAX_ATTACHMENTS_PER_MESSAGE }));
      return;
    }
    try {
      const picked = await chooseAttachment(source);
      if (!picked) return;
      setAttachments(prev => [...prev, picked]);
      void startUpload(picked);
    } catch (cause) {
      const code = uploadErrorCode(cause);
      showToast(errorTextOf(code, t('chat.addAttachmentFailed')));
    }
  }, [attachments.length, startUpload, setAttachments]);

  const removeAttachment = useCallback(
    (key: string): void => {
      setAttachments(prev => prev.filter(entry => entry.key !== key));
    },
    [setAttachments],
  );

  /** 有附件就等全部传完再发；失败项必须先删掉，否则用户以为发走了。 */
  const uploading = attachments.some(entry => entry.state === 'uploading');
  const attachFailed = attachments.some(entry => entry.state === 'failed');

  const [supersededAssistantId, setSupersededAssistantId] = useScopedState<
    string | undefined
  >(taskScope, undefined);

  const sendMessage = useCallback(
    async (text: string): Promise<void> => {
      const ready = attachments.filter(
        entry => entry.state === 'done' && entry.uploadId,
      );
      if (attachments.length > 0 && ready.length !== attachments.length) return;
      if (text.trim() || ready.length) stickToBottom.current = true;
      // XXX: 用新输入接替上一条助手消息近似 turn 边界；不等网络回显，排队不接替。
      // 这里只控制工具过程的展开资格，不重新分类已有正文。
      if (text.trim() && !sending && status !== 'running') {
        const last = messages[messages.length - 1];
        if (last?.role === 'assistant') setSupersededAssistantId(last.id);
      }
      // 发送是一档中等力度：与长按同一档，区别于切页的轻反馈
      haptic('medium');
      // prompt 要等整轮结束才返回；输入交互必须在发送时结束，不能迟到后收掉别页键盘。
      Keyboard.dismiss();
      setAnswered(null);
      await send(
        text,
        ready.map(entry => ({
          uploadId: entry.uploadId as string,
          name: entry.name,
        })),
      );
      // 延迟完成只清理本次已发送的附件，不清掉随后添加的内容。
      const sentKeys = new Set(ready.map(item => item.key));
      setAttachments(current =>
        current.filter(item => !sentKeys.has(item.key)),
      );
    },
    [
      attachments,
      messages,
      send,
      sending,
      setAttachments,
      setAnswered,
      setSupersededAssistantId,
      status,
      stickToBottom,
    ],
  );

  // Keep the chosen answer visible for three seconds; a new pending request takes precedence.

  const answerPermissionInline = useCallback(
    (optionId: string): void => {
      if (pendingInteraction?.kind !== 'permission') return;
      Keyboard.dismiss();
      const option = pendingInteraction.request.options.find(
        item => item.optionId === optionId,
      );
      setAnswered({
        at: Date.now(),
        kind: 'permission',
        title:
          pendingInteraction.request.toolCall.title?.trim() ||
          pendingInteraction.request.toolCall.toolCallId ||
          t('chat.untitledAction'),
        choice: option?.name ?? optionId,
        rejected: option ? option.kind.startsWith('reject') : false,
      });
      answerPermission(optionId).catch(() => undefined);
    },
    [answerPermission, pendingInteraction, setAnswered],
  );

  const answerQuestionInline = useCallback(
    (
      answers: { header: string; question: string; selected: string[] }[],
    ): void => {
      Keyboard.dismiss();
      setAnswered({
        at: Date.now(),
        kind: 'question',
        answers: answers.map(item => ({
          header: item.header,
          selected: item.selected,
        })),
      });
      answerQuestion(answers).catch(() => undefined);
    },
    [answerQuestion, setAnswered],
  );

  const dismissInline = useCallback((): void => {
    Keyboard.dismiss();
    setAnswered({ kind: 'dismissed', at: Date.now() });
    dismissInteraction().catch(() => undefined);
  }, [dismissInteraction, setAnswered]);

  /*
    故障归属：连不上服务器，还是设备不在线。

    两类要让用户做的事完全不同（查网络 vs 去看那台电脑），
    所以文案与配色都分开，而不是统一说「连接已断开」。

    只订阅设备目录还不够：断线瞬间目录里可能还写着在线，
    等 30 秒轮询回来才更新，所以把目录结论一起传进去，
    让「目录已经知道离线」这件事能压过 socket_closed_* 的未知。
  */
  // 订阅设备目录：目录刷新（30 秒轮询）会触发重渲染，下面的判定随之纠正
  useDevices();
  const knownOnline = machineId ? deviceOnlineState(machineId) : undefined;
  const knownRemoteDisabled = machineId
    ? deviceRemoteDisabled(machineId)
    : undefined;
  /*
    不用 useMemo：这里只读几个字段做一次纯判断，缓存的收益远小于
    「目录变了但依赖没跟着变」的风险（T22 正是这么漏掉的）。
  */
  const failure: LinkFailure | null = classifyLinkFailure({
    phase,
    errorCode: error?.code ?? null,
    reason: linkReason ?? null,
    deviceOnline: knownOnline,
    deviceRemoteDisabled: knownRemoteDisabled,
  });
  const reconnecting = phase === 'reconnecting';
  /*
    关了远程访问：设备在，只是不认这台手机。
    错误码与原因码都认——取票被拒时服务端回 remote_access_disabled，
    而 ACP 建连失败时原因码走的是同一条字段。
  */
  const remoteDisabled =
    error?.code === 'remote_access_disabled' ||
    linkReason === 'remote_access_disabled' ||
    knownRemoteDisabled === true;
  /** 横幅文案；没有故障时为 null */
  /*
    已读同时写两处：本机游标（离线也能判未读）+ runtime（别的端据此不再标未读）。
    上报只在同一份 revision 上做一次，切前后台、重渲染都不会重复写服务端。
  */
  const reportRead = useCallback(
    (id: string) => {
      reportTaskRead(machineId, id).catch(() => undefined);
    },
    [machineId],
  );
  useMarkTaskRead(
    archiveScopeFor(machineId),
    sessionId,
    updatedAt,
    active && !loading && !deferTaskContent,
    reportRead,
  );
  const failureText = failure
    ? linkFailureText(failure, {
        hasCache: fromCache && messages.length > 0,
        reconnecting,
        remoteDisabled,
      })
    : null;

  /*
    自动滚到底部。

    首次进入贴底；之后只在用户仍停在底部或主动发送时跟随。
    头部历史分页不属于新回复，不能触发自动贴底。
  */
  /** 上一次的消息数量，用来判断「有新内容」 */
  const lastCount = useRef(0);
  const firstMessageId = useRef<string | undefined>(undefined);

  useLayoutEffect(() => {
    lastCount.current = 0;
    firstMessageId.current = undefined;
  }, [taskScope]);

  useLayoutEffect(() => {
    const count = messages.length;
    const initial = lastCount.current === 0;
    const previousFirst = firstMessageId.current;
    lastCount.current = count;
    firstMessageId.current = messages[0]?.id;
    if (count === 0) return;
    if (
      previousFirst &&
      previousFirst !== firstMessageId.current &&
      messages.some(message => message.id === previousFirst)
    ) {
      auditScroll('history-prepend', { messageCount: count, anchorEnabled: chatDebug?.history !== false });
      cancelFrame();
      return;
    }
    if (initial || stickToBottom.current) {
      scrollToBottom(false, 'messages');
    }
  }, [messages, scrollToBottom, cancelFrame, stickToBottom, auditScroll, chatDebug?.history]);

  /**
   * 流式内容不会改变消息条数，只会让最后一条变长。
   *
   * 所以除了条数，还要在「正在发送」时按批跟随一次：
   * 用最后一条消息的长度当指纹，长度变化就滚。
   */
  const tailLength = useMemo(() => {
    const tail = messages[messages.length - 1];
    if (!tail) return 0;
    return tail.parts.reduce((sum, part) => {
      if (part.type === 'text') return sum + part.text.length;
      return sum + 1;
    }, 0);
  }, [messages]);

  useEffect(() => {
    if (!sending || !stickToBottom.current) return;
    scrollToBottom(false, 'tail-length');
  }, [tailLength, sending, scrollToBottom, stickToBottom]);

  /*
    交互出现时把最新内容带进来。

    卡片本身固定可见，但「它问的是哪一段」得让用户看到，
    所以这一下滚到底，避免提问和它引用的内容分处两屏。
  */
  const interactionIdentity = pendingInteraction
    ? `${taskScope}:${pendingInteraction.kind}:${pendingInteraction.request.requestId}:${pendingInteraction.request.interactionVersion}`
    : undefined;
  useEffect(() => {
    if (!active || !interactionIdentity) return;
    Keyboard.dismiss();
    if (chatDebug?.interaction === false) return;
    stickToBottom.current = true;
    scrollToBottom(true, 'interaction');
  }, [active, chatDebug?.interaction, interactionIdentity, scrollToBottom, stickToBottom]);

  const offline = error !== null && OFFLINE_CODES.has(error.code);

  /*
    进页就先拉一次模型目录：工具条要显示当前模型的短名（原型 07 的 `Sonnet 4.5`）。
    只在打开下拉框时拉，会让工具条一直停在「选择模型」上。
    失败不影响任何功能，下拉框打开时还会再试。
  */
  /*
    设备侧目录拉一次失败后要能重试。

    原来用 ref 一次性锁死：首次失败（设备没连上、或账号没有 resources:manage）
    就再也不问，下拉框永远空着。改成「最多试 3 次、每次间隔 1.5 秒」，
    仍然不会因为模型列表变化而无限重拉。
  */
  const modelAttempts = useRef(0);
  useEffect(() => {
    if (modelAttempts.current >= 3) return undefined;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const attempt = (): void => {
      modelAttempts.current += 1;
      loadModels()
        .then(ok => {
          // 成功就没必要再试；失败且还有额度就等一会儿再来一次
          if (ok || cancelled || modelAttempts.current >= 3) return;
          timer = setTimeout(attempt, 1_500);
        })
        .catch(() => undefined);
    };
    attempt();

    return () => {
      cancelled = true;
      if (timer !== null) clearTimeout(timer);
    };
  }, [loadModels]);

  const headerTitle =
    title?.trim() || initialTitle?.trim() || t('chat.title');

  /*
    时间文案每 30 秒重算一次。

    文案刻度是分钟，1 秒一次会让整个页头每秒重排；30 秒足够让「X 分钟前」
    在用户盯着看的时候也往前走，又不会让列表跟着抖。
  */
  /*
    本次发送的起点。

    用户刚按下发送时，最后一条 user 消息可能还没进 messages（本地追加要等
    通知回来），直接用消息时间会把上一轮的起点算成这一轮，耗时从几百分钟起跳。
    sending 翻成 true 的那一刻记下时间，比任何估算都准。
  */
  const [sendStartedAt, setSendStartedAt] = useScopedState<number | undefined>(
    taskScope,
    undefined,
  );
  useEffect(() => {
    setSendStartedAt(sending ? Date.now() : undefined);
  }, [sending, setSendStartedAt]);

  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);

  /** 最后一条助手消息的 endedAt：服务端落盘的完成时刻 */
  const lastAssistantEndedAt = useMemo(() => {
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      const message = messages[index];
      if (message.role !== 'assistant') continue;
      const at = message.endedAt;
      if (typeof at === 'number' && at > 0) return at;
      return undefined;
    }
    return undefined;
  }, [messages]);

  /** 本轮起点：最后一条用户消息的 at，与最后一条助手消息的 startedAt 取更晚的 */
  const turnStartedAt = useMemo(() => {
    let userAt: number | undefined;
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      const message = messages[index];
      if (message.role !== 'user') continue;
      userAt = message.at > 0 ? message.at : undefined;
      break;
    }
    const assistantStartedAt = messages[messages.length - 1]?.startedAt;
    if (userAt === undefined) return assistantStartedAt;
    if (assistantStartedAt === undefined) return userAt;
    return Math.max(userAt, assistantStartedAt);
  }, [messages]);

  const statusInfo = useMemo(
    () =>
      statusSubtitle({
        status,
        sending,
        now,
        lastAssistantEndedAt,
        completedAt,
        turnStartedAt: sendStartedAt ?? turnStartedAt,
        updatedAt: updatedAt ?? undefined,
      }),
    [
      completedAt,
      lastAssistantEndedAt,
      now,
      sendStartedAt,
      sending,
      status,
      turnStartedAt,
      updatedAt,
    ],
  );
  const subtitle = statusInfo.text;

  /*
    可选的模型列表 = 设备目录 ∪ 服务端目录。

    设备目录（_monkeyai/config/get）是「这台电脑认可的模型」，切换时必须用它；
    但它依赖 resources:manage，账号授权没批时会 permission_denied —— 于是下拉框
    有数据也用不了、干脆空着（T12）。

    服务端目录（/api/v1/models）不需要设备，且与设置页展示的是同一份；
    两者按 id 合并，设备优先（它带有当前会话真正接受的 id 语义）。
  */
  const catalog = useModelCatalog();
  const modelOptions = useMemo(() => {
    const byId = new Map<string, ModelOption>();
    for (const model of catalog.models) {
      byId.set(model.id, toModelOption(model));
    }
    // 设备决定可用模型，同 id 的服务端元信息补齐厂商图标所需的上游型号。
    for (const model of models) {
      byId.set(model.id, {
        ...model,
        upstreamModelId:
          model.upstreamModelId ?? byId.get(model.id)?.upstreamModelId,
      });
    }
    return [...byId.values()];
  }, [catalog.models, models]);

  // XXX: 用最后一条用户消息和会话状态近似当前 turn；正常结束折叠，异常终止保留最新过程。
  // 不用 sending / streaming 判断结束，避免请求未返回或流式标记残留而迟迟不收起。
  // 正文由 groupParts 按源位置保留，不推断最终回答。
  const latestMessage = messages[messages.length - 1];
  const runActive =
    status === 'running' ||
    (sending &&
      (completedAt === null ||
        (sendStartedAt !== undefined && completedAt < sendStartedAt)));
  const endedAbnormally =
    !runActive && (status === 'interrupted' || status === 'error');
  const latestUserIndex = useMemo(() => {
    for (let index = messages.length - 1; index >= 0; index--) {
      if (messages[index].role === 'user') return index;
    }
    return -1;
  }, [messages]);
  const latestUserId = messages[latestUserIndex]?.id;
  const activeTurnFloor = Math.max(
    latestUserIndex,
    messages.findIndex(message => message.id === supersededAssistantId),
  );
  const processGroups = useMemo(() => {
    const all: ProcessGroupRef[] = [];
    const automatic: string[] = [];
    messages.forEach((message, index) => {
      if (message.role !== 'assistant') return;
      // Disclosure eligibility is separate from actual execution (timers, copy actions, activity).
      const eligible =
        (runActive || endedAbnormally) && index > activeTurnFloor;
      let hasProcess = false;
      let hasTools = false;
      const id = processGroupId(message.id, 'process');
      groupParts(message.parts).forEach(segment => {
        if (segment.kind !== 'process') return;
        if (!hasProcess)
          all.push({ id, messageId: message.id, kind: 'process' });
        hasProcess = true;
        splitProcessEntries(segment.entries).forEach(block => {
          if (block.kind !== 'tools') return;
          hasTools = true;
          const batch = processGroupId(id, block.key);
          all.push({
            id: batch,
            messageId: message.id,
            kind: 'tools',
            parentId: id,
          });
          if (eligible) automatic.push(batch);
        });
      });
      if (eligible && hasProcess && !hasTools) automatic.push(id);
    });
    /*
      锁定范围只有「本轮最新响应的执行过程及其最后一张工具卡片」：
      那是自动展开、正在执行的那一块。同一响应里更早的工具卡片和更早的
      响应仍可手动收起；中断 / 报错已经结束，整体都不锁（T31）。
    */
    const latestGroup = runActive ? automatic.at(-1) : undefined;
    const liveMessageId = latestGroup
      ? all.find(group => group.id === latestGroup)?.messageId
      : undefined;
    const locked =
      latestGroup && liveMessageId
        ? [processGroupId(liveMessageId, 'process'), latestGroup]
        : [];
    return { all, automatic, locked, liveMessageId };
  }, [activeTurnFloor, messages, runActive, endedAbnormally]);
  useLayoutEffect(() => {
    if (active) disclosure.enter();
  }, [active, disclosure, endedAbnormally]);
  useLayoutEffect(
    () =>
      disclosure.sync(
        processGroups.all,
        processGroups.automatic,
        processGroups.locked,
      ),
    [active, disclosure, processGroups],
  );
  const observedRunStart = useMemo(
    () => ({ taskScope, latestUserId, at: runActive ? Date.now() : undefined }),
    [taskScope, runActive, latestUserId],
  );
  const activity = useMemo(
    () => ({
      clientStartedAt: sendStartedAt ?? observedRunStart.at,
      attention: pendingInteraction?.kind,
      compacting: compaction?.status === 'in_progress',
    }),
    [
      sendStartedAt,
      observedRunStart,
      pendingInteraction?.kind,
      compaction?.status,
    ],
  );
  // One activity row belongs to the active turn, even between assistant snapshots.
  // Never reuse the previous turn's timestamps while waiting for the new user echo.
  const activityMessage =
    latestMessage?.role === 'assistant' &&
    messages.length - 1 > activeTurnFloor &&
    !latestMessage.endedAt &&
    latestMessage.id !== supersededAssistantId
      ? latestMessage
      : undefined;
  const tailId = messages.at(-1)?.id;
  const checkInitialBottom = useCallback(() => {
    if (initialBottomReady || !tailId || !active || deferTaskContent) return;
    const { contentHeight, viewportHeight, offset } = scrollGeometry.current;
    if (contentHeight <= 0 || viewportHeight <= 0) return;
    const tail = disclosure.layouts.get(tailId);
    if (!tail || tail.y + tail.height > contentHeight + 2) return;
    // Respect the debug experiment that explicitly disables both follow sources.
    const follow = chatDebug?.geometry !== false || chatDebug?.lifecycle !== false;
    if (follow && (inverted ? offset : contentHeight - viewportHeight - offset) > 2) {
      scrollToBottom(false, chatDebug?.lifecycle === false ? 'content' : 'initial-bottom');
      return;
    }
    setInitialBottomReady(true);
  }, [active, chatDebug?.geometry, chatDebug?.lifecycle, deferTaskContent, disclosure, inverted,
    initialBottomReady, scrollGeometry, scrollToBottom, setInitialBottomReady, tailId]);

  useLayoutEffect(() => {
    setInitialBottomReady(false);
    autoLoadOlderRef.current = false;
    nearStartRef.current = false;
  }, [listScope, setInitialBottomReady]);

  useLayoutEffect(() => {
    if (initialBottomReady) return;
    checkInitialBottom();
    return disclosure.subscribeLayouts(checkInitialBottom);
  }, [initialBottomReady, disclosure, checkInitialBottom]);

  const showLoading = loading && messages.length === 0;
  const showList =
    !showLoading && (messages.length > 0 || runActive || stopping);
  const showEmpty = !showLoading && !showList && !error;
  const waitingForBottom = Boolean(tailId) && !initialBottomReady;

  const openDeliveredFile = useCallback((path: string) => {
    const account = archiveScopeFor(machineId);
    // 面板可在聊天页失焦后继续下载；每次请求绑定交付时的账号、设备和会话。
    async function withRuntime<T>(run: (runtime: SessionRuntime) => Promise<T>): Promise<T> {
      if (archiveScopeFor(machineId) !== account) throw new Error(t('uiX.deviceNotReady'));
      const runtime = acquireRuntime(machineId);
      try {
        await ensureConnected(runtime);
        return await run(runtime);
      } finally {
        releaseRuntime(machineId);
      }
    }
    openSheet({ kind: 'workspace-preview', path, cwd: sessionCwd ?? cwd ?? '',
      machineId, sessionId, accountKey: account ?? undefined,
      call: fn => withRuntime(runtime => fn(runtime.client)),
      downloadTarget: (target, purpose) => withRuntime(async runtime =>
        runtime.service.downloadTarget
          ? runtime.service.downloadTarget(sessionId, target, purpose)
          : { url: await workspaceDownloadUrl(runtime.client, { sessionId, path: target }) }),
    });
  }, [cwd, sessionCwd, machineId, sessionId]);
  const readToolDetail = useCallback(async (toolCallId: string, signal: AbortSignal) => {
    const ticket = await deviceService.ticket(machineId);
    if (signal.aborted) throw new Error('cancelled');
    return readSession<{input?: unknown; output?: string}>(ticket, '_monkeyai/session/tool_output', {
      sessionId, toolCallId, _meta: {reading: 'detail'},
    }, signal);
  }, [machineId, sessionId]);
  const renderItem = useCallback(
    ({ item, index: listIndex }: { item: ChatMessage; index: number }) => {
      const index = inverted ? messages.length - 1 - listIndex : listIndex;
      return item.role === 'user' ? (
        <View
          testID={`chat-turn-${item.id}`}
          style={index > 0 || hasOlder ? styles.turnStart : undefined}
        >
          <UserMessage message={item} resolveLink={resolveFileLink} />
        </View>
      ) : (
        <AssistantMessage
          deliveredItems={cards.get(item.id)}
          onOpenDeliveredFile={openDeliveredFile}
          readToolDetail={readToolDetail}
          message={item}
          toolCalls={toolCalls}
          collapseIntermediate={!(runActive && index > activeTurnFloor)}
          turnRunning={runActive && index > activeTurnFloor}
          lockProcess={item.id === processGroups.liveMessageId}
          role={role}
          serverUrl={serverUrl}
          resolveLink={resolveFileLink}
        />
      );
    },
    [
      cards,
      openDeliveredFile,
      readToolDetail,
      resolveFileLink,
      role,
      serverUrl,
      activeTurnFloor,
      runActive,
      processGroups.liveMessageId,
      toolCalls,
      inverted,
      messages.length,
      styles.turnStart,
      hasOlder,
    ],
  );

  /*
    交互卡片长在对话区域里：消息流之下、输入框之上，不弹窗。

    为什么不做成列表的 ListFooter：列表在流式输出时每一帧都在重排，
    卡片的位置跟着跳，手指按下去经常落空（真机试过，点了没反应）。
    固定在这一层，位置稳定、始终可见，也不用滚到底才看得见。

    它仍然属于对话：问题由 Agent 在这条消息里提出，答案回到同一轮，
    没有遮罩、没有全屏层，上面的上下文随时能看。
  */
  const interactionBar = useMemo(() => {
    if (pendingInteraction?.kind === 'permission') {
      return (
        <PermissionCard
          request={pendingInteraction.request}
          onAnswer={answerPermissionInline}
          onCancel={dismissInline}
        />
      );
    }
    if (pendingInteraction?.kind === 'question') {
      return (
        <QuestionCard
          request={pendingInteraction.request}
          onAnswer={answerQuestionInline}
          onCancel={dismissInline}
        />
      );
    }
    if (answered && answered.at + 3000 > Date.now())
      return <AnsweredCard answered={answered} />;
    return null;
  }, [
    answered,
    answerPermissionInline,
    answerQuestionInline,
    dismissInline,
    pendingInteraction,
  ]);

  const hasTopPanels = Boolean(
    (error && !offline && !failure) || compaction?.status === 'in_progress',
  );
  const { collapseAndJump, jumpToUser, onScrollToIndexFailed, cancelJump } = useProcessJump(
    {
      auditScroll,
      disclosure,
      list: listRef,
      messages: listMessages,
      inverted,
      viewOffset: hasTopPanels
        ? theme.space.gap
        : headerClearance + theme.space.gap,
      stopFollowing,
      getScrollOffset: () => scrollGeometry.current.offset,
      getScrollGeometry: () => scrollGeometry.current,
    },
  );
  const topJumpViewOffset = hasTopPanels
    ? theme.space.gap
    : headerClearance + theme.space.gap;
  const getViewportTop = useCallback(() => {
    const viewport = listRef.current?.getNativeScrollRef();
    if (!viewport || !('getBoundingClientRect' in viewport)) return null;
    const rect = viewport.getBoundingClientRect();
    return rect.height > 0 ? rect.top + topJumpViewOffset : null;
  }, [topJumpViewOffset]);
  const { turn: topUserTurn, onScroll: onTopUserScroll } = useTopUserJump({
    messages,
    disclosure,
    getViewportTop,
    enabled: active && !deferTaskContent && showList && initialBottomReady &&
      !bulkClosing && messageAnchorBubble,
  });
  const jumpToTopUser = useCallback(() => {
    if (topUserTurn) jumpToUser(topUserTurn.user.id);
  }, [jumpToUser, topUserTurn]);
  const loadMoreHistory = useCallback(() => {
    if (!hasOlder || loadingOlder) return;
    cancelJump();
    stopFollowing();
    if (manualHistory && start > 0) {
      setBoundary({ scope: taskScope, first: transcript[recentTurnStart(transcript, start)].id });
      return;
    }
    if (manualHistory) setBoundary({ scope: taskScope, first: null });
    loadOlder().catch(() => undefined);
  }, [hasOlder, loadingOlder, loadOlder, stopFollowing, cancelJump, manualHistory, start, transcript, taskScope]);
  useLayoutEffect(
    () =>
      disclosure.subscribeManual(() => {
        cancelJump();
        stopFollowing();
      }),
    [cancelJump, disclosure, stopFollowing],
  );
  useLayoutEffect(() => {
    if (!active || deferTaskContent) cancelJump();
  }, [active, cancelJump, deferTaskContent]);
  const connection =
    failure || offline || connecting
      ? {
          text: remoteDisabled
            ? t('chat.remoteAccessClosed')
            : failure === 'server'
            ? t('chat.serverUnreachableRetry')
            : failure === 'device'
            ? t('chat.deviceOfflineRetry')
            : offline
            ? t('chat.networkUnavailableRetry')
            : connecting
            ? t('chat.connectingDeviceEllipsis')
            : t('chat.connectionLostRetry'),
          detail:
            failureText ??
            (offline
              ? t('chat.networkUnavailableRetrying')
              : t('chat.connectingDevice')),
          retry,
        }
      : undefined;
  const updateHeaderPosition = () => {
    const { contentHeight, viewportHeight, offset } = scrollGeometry.current;
    if (viewportHeight > 0) {
      headerScrollY.setValue(Math.max(0, inverted ? contentHeight - viewportHeight - offset : offset));
    }
  };
  const maybeLoadOlder = () => {
    if (!inverted || !autoLoadOlderRef.current || !nearStartRef.current) return;
    autoLoadOlderRef.current = false;
    loadMoreHistory();
  };
  const olderHistoryButton = hasOlder ? (
    <TranscriptPill
      testID="chat-load-older"
      label={loadingOlder ? t('uiX.loading') : t('uiX.loadMoreHistory')}
      icon="chevron-up"
      loading={loadingOlder}
      disabled={start === 0 && (disconnected || connecting)}
      onPress={loadMoreHistory}
    />
  ) : null;
  const bottomOfChat = (
    <>
      {runActive || stopping ? (
        <View testID="chat-turn-activity">
          {stopping ? (
            <ActivityText
              text={t('chat.stoppingWaiting')}
              active={false}
            />
          ) : (
            <ThinkingActivity
              key={latestUserId ?? 'pending-turn'}
              message={activityMessage}
              toolCalls={toolCalls}
              {...activity}
            />
          )}
        </View>
      ) : null}
      <Animated.View
        testID="chat-bottom-spacer"
        pointerEvents="none"
        accessible={false}
        style={{ height: composerSpacerHeight }}
      />
    </>
  );

  return (
    <AppUIScope style={styles.screen} onTouchStart={Keyboard.dismiss}>
      <ProcessDisclosureProvider value={disclosure}>
        <ChatHeader
          machineId={machineId}
          sessionId={sessionId}
          attentionCount={attentionCount}
          hasUnread={hasUnread}
          title={headerTitle}
          subtitle={subtitle}
          connection={connection}
          tone={statusTone(statusInfo)}
          statusBar={{
            projectId,
            projectName: projectTitle,
            isDefaultWorkspace,
            git,
            branch,
            plan,
            tasks,
            usage,
            syncing,
            waiting: Boolean(pendingInteraction),
          }}
          backgroundSource={background}
          scrollY={headerScrollY}
          onBack={onBack}
          onOpenTasks={onOpenTasks}
          onNewTask={onNewTask}
          onOpenWorkspace={onOpenWorkspace}
          cwd={sessionCwd ?? cwd}
        />

        <View
          key={taskScope}
          nativeID="chat-blur-source"
          collapsable={false}
          style={styles.messageSurface}
        >
          <ConversationBackground source={background} />
          {!deferTaskContent ? (
            <>
              {hasTopPanels || !showList ? (
                <View style={{ height: headerClearance }} />
              ) : null}
              {error && !offline && !failure ? (
                <View style={styles.errorBox}>
                  <Text style={styles.errorText}>{error.message}</Text>
                  <HapticPressable
                    accessibilityRole="button"
                    testID="chat-retry"
                    onPress={retry}
                    style={styles.retry}
                  >
                    <Text style={styles.retryText}>{t('chat.retry')}</Text>
                  </HapticPressable>
                </View>
              ) : null}

              {/*
        没有消息可渲染时，必须有一块 flex:1 的区域顶住，
        否则 Composer 会直接钻到横幅下面（真机实测：输入框悬在半空）。
        三种「空」的原因不同，文案也不同：
        - 加载中
        - 会话确实是空的
        - 离线且本机没有这个会话的缓存（最容易被误解成「没有消息」）
      */}
              {showLoading ? (
                <View style={styles.loading} testID="chat-loading">
                  <ActivityIndicator color={theme.color.textMuted} />
                  <Text style={styles.mutedText}>{t('chat.loadingConversation')}</Text>
                </View>
              ) : null}

              {showEmpty ? (
                <View style={styles.empty} testID="chat-empty">
                  <Text style={styles.emptyTitle}>{t('chat.noMessages')}</Text>
                  <Text style={styles.mutedText}>
                    {t('chat.noMessagesHint')}
                  </Text>
                </View>
              ) : null}

              {!showLoading && !showEmpty && !showList ? (
                <View style={styles.empty} testID="chat-empty-offline">
                  <Text style={styles.emptyTitle}>
                    {failure === 'server'
                      ? t('chat.serverUnreachable')
                      : t('chat.noLocalCache')}
                  </Text>
                  <Text style={styles.mutedText}>
                    {failure === 'server'
                      ? t('chat.checkNetworkHint')
                      : t('chat.cacheOnlyHint')}
                  </Text>
                  <HapticPressable
                    accessibilityRole="button"
                    testID="chat-empty-retry"
                    onPress={retry}
                    style={({ pressed }) => [
                      styles.emptyRetry,
                      pressed && styles.retryPressed,
                    ]}
                  >
                    <Text style={styles.emptyRetryText}>{t('c7.retry')}</Text>
                  </HapticPressable>
                </View>
              ) : null}

              {compaction ? <CompactionNotice compaction={compaction} /> : null}

              {showList ? (
                <>
                <ChatCountContext.Provider value={counts}>
                <FlatList
                  key={listScope}
                  onViewableItemsChanged={viewAnchor}
                  ref={listRef}
                  testID="chat-messages"
                  data={listMessages}
                  inverted={inverted}
                  keyExtractor={item => item.id}
                  renderItem={renderItem}
                  /*
                    只挂当前窗口附近的消息：默认 windowSize=21（上下各 10 屏）
                    对变高消息太宽，长会话会一次创建大量 cell。
                  */
                  disableVirtualization={manualHistory}
                  removeClippedSubviews={manualHistory ? false : undefined}
                  initialNumToRender={manualHistory ? Math.max(1, listMessages.length) : INITIAL_CHAT_ROWS}
                  maxToRenderPerBatch={manualHistory ? Math.max(1, listMessages.length) : INITIAL_CHAT_ROWS}
                  updateCellsBatchingPeriod={50}
                  windowSize={7}
                  onEndReachedThreshold={0.5}
                  onEndReached={inverted ? maybeLoadOlder : undefined}
                  CellRendererComponent={MessageCell}
                  /*
                    关掉边界回弹。

                    RN 的 bounces 默认 true，RNOH 直接映射成 ArkUI 的
                    ARKUI_EDGE_EFFECT_SPRING——弹簧物理回弹，撞到上下边界会持续
                    回弹一段，看起来像「滑一下弹来弹去」。Android 同一 prop 不生效
                    （走 overScrollMode 的光晕），iOS 是橡皮筋，所以只有鸿蒙明显。
                    overScrollMode 是 RNOH 里的优先路径，两个都写以对齐三端。
                  */
                  bounces={false}
                  overScrollMode="never"
                  ListHeaderComponent={inverted ? bottomOfChat : olderHistoryButton}
                  ListFooterComponent={inverted ? olderHistoryButton : bottomOfChat}
                  onScrollToIndexFailed={onScrollToIndexFailed}
                  maintainVisibleContentPosition={
                    bulkClosing || (inverted && following) || chatDebug?.history === false ? undefined : VISIBLE_MESSAGE_POSITION
                  }
                  style={[styles.list, waitingForBottom && styles.listHidden]}
                  contentContainerStyle={[
                    styles.listContent,
                    (inverted ? !chatAlignTop : chatAlignTop) && styles.listContentStart,
                    {
                      [inverted ? 'paddingBottom' : 'paddingTop']: hasTopPanels
                        ? theme.space.gap
                        : headerClearance + theme.space.gap,
                    },
                  ]}
                  onScroll={event => {
                    onScroll(event);
                    checkInitialBottom();
                    const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent;
                    const offset = contentOffset.y;
                    const fromTop = inverted ? contentSize.height - layoutMeasurement.height - offset : offset;
                    nearStartRef.current = fromTop <= 48;
                    onTopUserScroll();
                    // 只在用户真正拖动时重新武装（见 onScrollBeginDrag）。
                    // 不能按 offset 判断：翻页会由 maintainVisibleContentPosition
                    // 调整位置，自动滚动会把自动翻页重新武装成循环。
                    headerScrollY.setValue(Math.max(0, fromTop));
                  }}
                  scrollEventThrottle={16}
                  onScrollBeginDrag={() => {
                    cancelJump();
                    stopFollowing();
                    scrollingByTouch.current = true;
                    autoLoadOlderRef.current = true;
                  }}
                  onScrollToTop={() => {
                    cancelJump();
                    stopFollowing();
                    if (inverted) listRef.current?.scrollToEnd({ animated: false });
                  }}
                  onScrollEndDrag={event => {
                    onScrollTracking(event);
                    scrollingByTouch.current =
                      Math.abs(event.nativeEvent.velocity?.y ?? 0) > 0;
                  }}
                  onMomentumScrollEnd={event => {
                    onScrollTracking(event);
                    scrollingByTouch.current = false;
                  }}
                  scrollIndicatorInsets={{
                    [inverted ? 'top' : 'bottom']: composerClearance,
                  }}
                  keyboardShouldPersistTaps="handled"
                  onLayout={event => {
                    onViewport(event.nativeEvent.layout.height);
                    onTopUserScroll();
                    updateHeaderPosition();
                    checkInitialBottom();
                  }}
                  // 内容没铺满一屏时也要能滚：配合 listContent 的 flexGrow
                  onContentSizeChange={(_width, height) => {
                    onContent(height);
                    onTopUserScroll();
                    updateHeaderPosition();
                    checkInitialBottom();
                  }}
                />
                </ChatCountContext.Provider>
                {waitingForBottom ? (
                  <View
                    testID="chat-initial-bottom-loading"
                    style={styles.initialLoadingOverlay}
                  >
                    <ActivityIndicator color={theme.color.textMuted} />
                    <Text style={styles.mutedText}>{t('chat.loadingConversation')}</Text>
                  </View>
                ) : null}
                </>
              ) : null}
            </>
          ) : null}
          <TaskSelectionLoading
            style={{
              top: headerClearance,
              bottom: composerClearance,
            }}
          />
        </View>
        <FadePresence
          visible={Boolean(
            topUserTurn && showList && initialBottomReady,
          )}
          testID="chat-jump-user-overlay"
          pointerEvents="box-none"
          style={[
            styles.topJumpOverlay,
            { top: headerClearance + theme.space.gap },
          ]}
        >
          {topUserTurn ? (
            <TranscriptPill
              testID="chat-jump-user"
              label={topUserTurn.label}
              icon="chevron-up"
              maxWidth={Math.round(viewportWidth * 0.7)}
              onPress={jumpToTopUser}
            />
          ) : null}
        </FadePresence>
        {!pendingInteraction ? (
          <HeaderBackdrop
            edge="bottom"
            BottomFrame={ComposerBackdropFrame}
            topInset={0}
            navHeight={composerBackdropHeight}
            fadeHeight={composerFadeHeight}
            fadeTopOffset={-composerFadeHeight}
            sourceNativeID="chat-blur-source"
          />
        ) : null}
        {/* 浮动按钮不参与输入区测高，否则淡出时列表底部会跟着少一行。 */}
        <View pointerEvents="box-none" style={[styles.bottomControls, { bottom: composerClearance }]}>
          <CollapseProcessesButton
            onPress={collapseAndJump}
            showScrollToBottom={awayFromBottom}
            onScrollToBottom={() => {
              scrollingByTouch.current = false;
              stickToBottom.current = true;
              scrollToBottom(true, 'back-to-bottom');
            }}
          />
        </View>
        {/* The card owns its bottom-pinned morph; ancestors must follow layout immediately. */}
        <View
          testID="chat-composer-overlay"
          pointerEvents="box-none"
          style={styles.composerOverlay}
          onLayout={event => {
            const height = event.nativeEvent.layout.height;
            if (Number.isFinite(height) && height > 0)
              setComposerHeight(Math.ceil(height));
          }}
        >
          {interactionBar ? (
            <View
              style={[
                styles.interactionBar,
                pendingInteraction && { paddingBottom: barInset },
              ]}
              testID="chat-interaction-bar"
              onTouchStart={event => event.stopPropagation()}
            >
              <ScrollView
                style={styles.interactionScroll}
                contentContainerStyle={styles.interactionScrollBody}
                keyboardShouldPersistTaps="handled"
              >
                {interactionBar}
              </ScrollView>
            </View>
          ) : null}

          <View
            testID="chat-composer-dock"
            style={[
              styles.composerDock,
              // 输入卡自己留出设计间距，系统导航区只补超出那一档的部分。
              {
                paddingBottom: Math.max(0, barInset - theme.space.lg),
              },
              pendingInteraction && styles.hidden,
            ]}
            onLayout={event => {
              const height = event.nativeEvent.layout.height;
              if (Number.isFinite(height) && height > 0)
                setComposerDockHeight(Math.ceil(height));
            }}
          >
            <Composer
              hidden={Boolean(pendingInteraction)}
              scopeKey={taskScope}
              // 运行中也算「忙」：按钮是停止，输入框仍可用（内容会排队，T23）
              sending={sending || status === 'running' || stopping}
              stopping={stopping}
              disabled={disconnected || connecting}
              disabledHint={
                // 与横幅同一句：设备离线时只能看历史，不能发
                remoteDisabled
                  ? remoteDisabledReadOnlyText()
                  : disconnected
                  ? offlineReadOnlyText()
                  : connecting
                  ? t('chat.connecting')
                  : t('chat.cannotSend')
              }
              modelControl={
                <ModelPicker
                  variant="bar"
                  current={modelId}
                  models={modelOptions}
                  loading={loadingModels || catalog.loading}
                  onLoad={() => {
                    loadModels().catch(() => undefined);
                  }}
                  onSelect={next => {
                    /*
                切换失败必须说出来。设备端没有这份模型目录时
                session/model/set 会回 Invalid params，静默失败等于白点。
              */
                    selectModel(next).catch(cause => {
                      const code =
                        cause instanceof ApiError ? cause.code : null;
                      showToast(
                        errorTextOf(
                          code,
                          t('c5.switchModelFailed'),
                        ),
                      );
                    });
                  }}
                />
              }
              modeControl={
                <ModePicker
                  modes={modes}
                  onSelect={next => {
                    selectMode(next).catch(() => undefined);
                  }}
                />
              }
              onOpenActions={addAttachment}
              hasPendingContent={attachments.length > 0 || queued.length > 0}
              queuedCount={queued.length}
              attachments={
                <>
                  <QueuedBar
                    items={queued}
                    paused={queuePaused}
                    onRemove={removeQueued}
                    onMove={moveQueued}
                    onSendNow={sendQueuedNow}
                  />
                  <AttachmentBar
                    items={attachments}
                    onRemove={removeAttachment}
                    disabled={sending}
                  />
                </>
              }
              blocked={uploading || attachFailed}
              blockedHint={
                attachFailed
                  ? t('chat.attachmentUploadFailedHint')
                  : t('chat.uploading')
              }
              onSend={sendMessage}
              onCancel={() => {
                haptic('light');
                if (stopping) return;
                setStopping(true);
                cancel()
                  .catch(() => undefined)
                  .finally(() => setStopping(false));
              }}
            />
          </View>
        </View>
      </ProcessDisclosureProvider>
    </AppUIScope>
  );
}

const makeStyles = (theme: Theme) =>
  StyleSheet.create({
    hidden: { display: 'none' },
    headerActions: { flexDirection: 'row', alignItems: 'center', gap: 4 },
    newTaskButton: {
      width: 44,
      height: 44,
      alignItems: 'center',
      justifyContent: 'center',
      borderRadius: 12,
    },
    screen: { flex: 1, backgroundColor: theme.color.bg },
    messageSurface: { flex: 1, backgroundColor: theme.color.bg },
    composerOverlay: {
      position: 'absolute',
      left: 0,
      right: 0,
      bottom: 0,
      maxHeight: '72%',
    },
    bottomControls: { position: 'absolute', left: 0, right: 0 },
    topJumpOverlay: {
      position: 'absolute',
      left: 0,
      right: 0,
      zIndex: 2,
      alignItems: 'center',
    },
    composerDock: { flexShrink: 0 },
    /*
      交互条：消息流与输入框之间的一条固定区域。

      浮层总高度受可见页面限制，多题提问超出时在条内滚动，
      输入框始终保留自己的高度。
    */
    interactionBar: { flexShrink: 1 },
    interactionScroll: { flexGrow: 0, flexShrink: 1 },
    interactionScrollBody: { paddingBottom: theme.space.sm },

    workspaceButton: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      height: theme.backButton,
      paddingHorizontal: theme.space.gap - 1,
      borderRadius: theme.radius.pill,
      backgroundColor: theme.color.bgSubtle,
      borderWidth: theme.hairline,
      borderColor: theme.color.border,
    },
    workspacePressed: { backgroundColor: theme.color.bgPressed },
    workspaceText: {
      ...theme.typography.label,
      color: theme.color.textSecondary,
    },

    /* 启动信息条 */
    sysbar: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      gap: theme.space.sm,
      marginBottom: theme.space.md,
      paddingHorizontal: theme.space.gap - 1,
      paddingVertical: theme.space.sm,
      borderRadius: 11,
      backgroundColor: theme.color.bgSubtle,
    },
    sysbarText: {
      flex: 1,
      ...theme.typography.description,
      color: theme.color.textMuted,
    },
    sysbarMono: {
      ...theme.typography.codeCaption,
      color: theme.color.textSecondary,
    },

    errorBox: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingHorizontal: theme.space.md,
      paddingVertical: theme.space.sm,
    },
    errorText: {
      flex: 1,
      ...theme.typography.description,
      color: theme.color.danger,
    },
    retry: {
      paddingHorizontal: theme.space.sm,
      paddingVertical: theme.space.xs,
    },
    retryText: {
      ...theme.typography.label,
      color: theme.color.primary,
    },
    loading: {
      // 占满列表区域并把内容居中：只给 paddingTop 时它只占一行高度，
      // 加载态会贴在顶栏下面（实测如此），看起来像卡在半空。
      flex: 1,
      alignItems: 'center',
      justifyContent: 'center',
    },
    mutedText: {
      marginTop: theme.space.sm,
      ...theme.typography.description,
      color: theme.color.textMuted,
      textAlign: 'center',
    },
    empty: {
      flex: 1,
      alignItems: 'center',
      justifyContent: 'center',
      paddingHorizontal: theme.gutter,
    },
    emptyTitle: {
      ...theme.typography.listTitle,
      color: theme.color.text,
    },
    list: { flex: 1 },
    listHidden: { opacity: 0 },
    initialLoadingOverlay: {
      position: 'absolute',
      top: 0,
      right: 0,
      bottom: 0,
      left: 0,
      alignItems: 'center',
      justifyContent: 'center',
      zIndex: 1,
    },
    turnStart: { marginTop: theme.space.lg },
    listContent: {
      // 短对话的实际对齐方向由列表是否倒置决定。
      flexGrow: 1,
      justifyContent: 'flex-end',
      // Align message edges with the header icons: 24pt at the standard scale.
      // Markdown, tables, code blocks and message actions share this inset.
      paddingHorizontal: theme.space.lg,
    },
    listContentStart: { justifyContent: 'flex-start' },
    emptyRetry: {
      marginTop: theme.space.md,
      paddingHorizontal: theme.gutter,
      paddingVertical: theme.space.sm + 2,
      borderRadius: theme.radius.md,
      backgroundColor: theme.color.bgSubtle,
      borderWidth: theme.hairline,
      borderColor: theme.color.border,
    },
    emptyRetryText: {
      ...theme.typography.label,
      color: theme.color.text,
    },
    retryPressed: { opacity: 0.7 },
  });

export default ChatScreen;

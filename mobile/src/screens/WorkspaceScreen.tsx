/**
 * [INPUT]: 依赖 api/workspace 的四个方法、api/terminal 的终端协议、terminal/session 的数据通道、
 *          store/sessions 的 ACP 运行时、FileTree / CodeView / DiffView 与主题 token。
 * [OUTPUT]: 工作区页（原型 08 / 09）：文件树 + 代码预览、变更摘要 + 按文件 diff、纯文本终端。
 * [POS]: 对话页「工作区」按钮的落地页；终端只做单行命令提交，不做字符级实时输入。
 * [PROTOCOL]: 连接复用 store/sessions 的 acquireRuntime + ensureConnected，不自己建连；
 *             终端数据通道见 terminal/session，能力缺失时明确显示而不是等待。
 */

import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  ActivityIndicator,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  type TextStyle,
} from 'react-native';
import { Tabs } from 'heroui-native/tabs';
import { AppUIScope } from '../ui/app-design';
import { HapticPressable } from '../ui/HapticPressable';

import type {
  WorkspaceChange,
  WorkspaceChanges,
  WorkspaceDiff,
  WorkspaceEntry,
  WorkspaceOperation,
  WorkspaceRead,
} from '../api/workspace';
import { isNoiseSegment } from '../lib/session-groups';
import {
  OPERATION_TEXT,
  baseName,
  relativePath,
  changesWorkspace,
  countDiffLines,
  describeWorkspaceError,
  diffWorkspace,
  listWorkspace,
  readWorkspace,
} from '../api/workspace';
import {
  TERMINAL_DEFAULT_COLS,
  TERMINAL_DEFAULT_ROWS,
  TERMINAL_SCROLLBACK,
  closeTerminal,
  describeTerminalError,
  getTerminal,
  hasTerminal,
  openTerminal,
  terminalCapability,
  type TerminalCapabilities,
  type TerminalState,
} from '../api/terminal';
import {
  TerminalSession,
  type TerminalConnectionPhase,
  type TerminalExitInfo,
} from '../terminal/session';
import {
  bufferText,
  createTerminalBuffer,
  pushTerminalOutput,
  type TerminalBuffer,
} from '../terminal/ansi';
import CodeView, { filePreviewSubtitle, unavailableText } from '../components/CodeView';
import DiffView from '../components/DiffView';
import FileTree from '../components/FileTree';
import { uuidV4 } from '../lib/id';
import type { AcpClient } from '../services';
import { deviceService } from '../store/devices';
import {
  acquireRuntime,
  ensureConnected,
  releaseRuntime,
  type SessionRuntime,
} from '../store/sessions';
import { Icon } from '../ui/Icon';
import { dockInset, type Theme } from '../ui/theme';
import { useStyles, useTheme } from '../ui/ThemeProvider';
import { t } from '../i18n';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useBottomBarInset } from '../ui/keyboard';
import { showToast } from '../ui/toast';
import { downloadDocument, openRemoteDocument } from '../native/file-transfer';
import type { FileTarget } from '../api/file-target';
import { canPreview, fetchViaLink, INLINE_PREVIEW_MAX_BYTES } from '../lib/workspace-preview';
import { fileCacheKey } from '../lib/file-cache';
import {
  describeDownloadFailure,
  statWorkspace,
  workspaceDownloadUrl,
} from '../api/workspace';
import { createDownloadState } from '../components/WorkspaceDownloadSheet';
import { openSheet, type WorkspacePreviewRequest } from '../store/sheets';

export interface WorkspaceScreenProps {
  machineId: string;
  sessionId: string;
  /**
   * 当前账号键（服务器 + 用户），参与文件缓存的身份判定。
   *
   * 缺省时不缓存：不同账号在可执行文件上可能有同名路径，混用会互相拿错。
   */
  accountKey?: string;
  /** 会话工作目录，头部展示 */
  cwd: string;
  onBack(): void;
}

/** 三段都有真实内容；浏览器入口暂不展示。 */
export type WorkspaceTab = 'files' | 'changes' | 'terminal';

interface ReadState {
  loading: boolean;
  error: string | null;
  data: WorkspaceRead | null;
}

interface DiffState {
  source?: { content: string } | { notice: string };
  loading: boolean;
  error: string | null;
  data: WorkspaceDiff | null;
}

function idleRead(): ReadState {
  return { loading: false, error: null, data: null };
}

/* ---------------- 纯函数（可单测） ---------------- */

/**
 * 中间省略：路径的尾部（项目名 / 文件名）比中间更有信息量。
 * 超长时保留首尾，中间用省略号替换。
 *
 * 标题下的工作目录已改用 prettyCwd（先缩短再显示，不再需要截断），
 * 这里保留给仍需限制宽度的单行文本，测试也在用。
 */
export function middleEllipsis(text: string, max = 46): string {
  if (max <= 1) return text.length > 0 ? '…' : '';
  if (text.length <= max) return text;
  const keep = max - 1;
  const head = Math.ceil(keep / 2);
  const tail = keep - head;
  return `${text.slice(0, head)}…${text.slice(text.length - tail)}`;
}

/**
 * 把工作目录显示成用户能读懂的样子。
 *
 * 三件事：
 * 1. home 缩成 `~`：`/home/ubuntu/projects/app` → `~/projects/app`。
 *    原型就是这种写法，而且省掉的正是每个人都不一样、又没有信息量的那一段。
 * 2. 运行时生成的工作区换成一句话：普通会话的 cwd 是
 *    `~/.config/MonkeyAI/workspaces/chat-<uuid>`，末段是程序自己编的 uuid，
 *    原样显示只会得到一长串「…487b-875d-7c52823f86d4」。
 * 3. 其余原样保留（含 Windows 反斜杠路径，只做前缀替换不动分隔符）。
 */
export function prettyCwd(path: string): string {
  const trimmed = path.trim();
  if (!trimmed) return '';

  let out = trimmed;
  // POSIX：/home/<user>、/Users/<user>
  out = out.replace(/^\/(home|Users)\/[^/]+/, '~');
  // Windows：C:\Users\<user>
  out = out.replace(/^[A-Za-z]:\\Users\\[^\\]+/i, '~');

  const segments = out.split(/[\\/]/).filter(segment => segment.length > 0);
  const last = segments[segments.length - 1] ?? '';
  if (!last || !isNoiseSegment(last)) return out;

  /*
    末段是运行时目录：`chat-<uuid>` 这类名字是程序自己编的，留着等于没写。

    App 自己建的工作区还落在配置目录里（`~/.config/MonkeyAI/workspaces/…`），
    那一整条前缀同样没有信息量——用户既不需要知道 uuid，也不需要知道
    MonkeyAI 把临时目录放在哪。这种情况压成一句「临时工作区」，
    与原型里 `~/projects/…` 那种一行读完的密度一致。
  */
  if (
    /[/\\]\.config[/\\]MonkeyAI[/\\]/i.test(out) ||
    /[/\\]MonkeyAI[/\\]workspaces[/\\]/i.test(out)
  ) {
    return t('workspace.tempWorkspace');
  }

  // 其它位置（比如用户自己指定的目录）：只换末段，父目录还能说明它在哪
  const parent = out.slice(0, out.length - last.length).replace(/[\\/]+$/, '');
  return parent
    ? t('workspace.sessionWorkspaceParent', { path: parent })
    : t('workspace.sessionWorkspace');
}

/** 连接阶段文案；exit 会覆盖成「进程已退出」。做成取值函数，切语言才跟着变。 */
const PHASE_TEXT: Record<TerminalConnectionPhase, () => string> = {
  idle: () => t('workspace.notConnected'),
  connecting: () => t('workspace.connecting'),
  ready: () => t('workspace.connected'),
  offline: () => t('workspace.reconnecting'),
  closed: () => t('workspace.closed'),
};

/** 等待终端从 starting / closing 进入可以 attach 的状态。 */
const TERMINAL_READY_TIMEOUT_MS = 10_000;
const TERMINAL_READY_POLL_MS = 200;

/* ---------------- 终端段 ---------------- */

interface TerminalPaneProps {
  machineId: string;
  sessionId: string;
  /** 与工作区其他请求共用同一条 ACP 连接 */
  call: <T>(fn: (client: AcpClient) => Promise<T>) => Promise<T>;
}

/**
 * 终端页签。
 *
 * 一次挂载只做三件事：查能力 → 查会话默认终端 → 有终端就接入。
 * 没有终端时停在「打开终端」，绝不自动创建进程。
 */
/**
 * 终端输入栏的高度（不含安全区）。
 *
 * 滚动区要按它留底部空白：输入栏是绝对定位的，不占布局空间，
 * 不留白的话最后一行输出会被它压住。
 */
const TERMINAL_INPUT_BAR_HEIGHT = 50;

function TerminalPane({
  machineId,
  sessionId,
  call,
}: TerminalPaneProps): React.JSX.Element {
  const theme = useTheme();
  const styles = useStyles(makeStyles);
  // 终端输入栏钉在屏幕底：系统导航区由它自己让出。
  const barInset = useBottomBarInset();

  const [loading, setLoading] = useState(true);
  const [unsupported, setUnsupported] = useState(false);
  const [capability, setCapability] = useState<TerminalCapabilities | null>(
    null,
  );
  const [info, setInfo] = useState<TerminalState | null>(null);
  const [phase, setPhase] = useState<TerminalConnectionPhase>('idle');
  const [error, setError] = useState<string | null>(null);
  const [buffer, setBuffer] = useState<TerminalBuffer>(createTerminalBuffer);
  const [exit, setExit] = useState<TerminalExitInfo | null>(null);
  const [controlling, setControlling] = useState(false);
  const [size, setSize] = useState({
    cols: TERMINAL_DEFAULT_COLS,
    rows: TERMINAL_DEFAULT_ROWS,
  });
  const [opening, setOpening] = useState(false);
  const [closing, setClosing] = useState(false);
  const [input, setInput] = useState('');

  const sessionRef = useRef<TerminalSession | null>(null);
  const scrollRef = useRef<ScrollView | null>(null);
  const mountedRef = useRef(true);
  /** 每次接入 / 关闭都 +1；异步回来看代际，避免已取消的操作复活旧终端 */
  const attemptRef = useRef(0);

  useEffect(
    () => () => {
      mountedRef.current = false;
      const session = sessionRef.current;
      sessionRef.current = null;
      session?.close();
    },
    [],
  );

  const scrollToEnd = useCallback(() => {
    scrollRef.current?.scrollToEnd({ animated: false });
  }, []);

  /**
   * 用已确认的状态接入数据通道。
   *
   * 票据每次现取：ACP 与终端共用同一张设备票据，过期由 DeviceService 处理。
   */
  const attach = useCallback(
    async (state: TerminalState): Promise<void> => {
      const terminalId = state.terminalId;
      if (!terminalId) throw new Error(t('uiX.terminalNoId'));
      const attempt = attemptRef.current + 1;
      attemptRef.current = attempt;
      const existing = sessionRef.current;
      sessionRef.current = null;
      existing?.close();

      const ticket = await deviceService.ticket(machineId);
      // 等票期间页面可能已卸载或用户已经关掉终端，别再建连接
      if (!mountedRef.current || attemptRef.current !== attempt) return;
      const session = new TerminalSession({
        httpBase: ticket.httpBase,
        ticket: ticket.ticket,
        sessionId,
        runtimeInstanceId: state.runtimeInstanceId,
        terminalId,
      });
      sessionRef.current = session;

      setInfo(state);
      setBuffer(createTerminalBuffer());
      setExit(null);
      setPhase('connecting');
      setControlling(false);

      session.on('output', text => {
        if (sessionRef.current !== session) return;
        setBuffer(previous =>
          pushTerminalOutput(previous, text, TERMINAL_SCROLLBACK),
        );
      });
      session.on('exit', payload => {
        if (sessionRef.current !== session) return;
        setExit(payload);
      });
      session.on('state', next => {
        if (sessionRef.current !== session) return;
        setPhase(next.phase);
        setControlling(next.controlling);
        setSize({ cols: next.cols, rows: next.rows });
        if (next.phase === 'ready') {
          setError(null);
        } else if (next.lastError) {
          setError(describeTerminalError(next.lastError));
        }
      });
      session.on('error', payload => {
        if (sessionRef.current !== session) return;
        setError(describeTerminalError(payload.code));
      });

      try {
        await session.connect('control-if-free');
      } catch (failure) {
        if (sessionRef.current === session) {
          setError(describeTerminalError(failure));
        }
      }
    },
    [machineId, sessionId],
  );

  /** starting / closing 不能 attach，轮询到 running / exited 再连。 */
  const waitAttachable = useCallback(
    async (initial: TerminalState): Promise<TerminalState> => {
      let current = initial;
      const deadline = Date.now() + TERMINAL_READY_TIMEOUT_MS;
      while (
        (current.state === 'starting' || current.state === 'closing') &&
        Date.now() < deadline
      ) {
        await new Promise<void>(resolve =>
          setTimeout(resolve, TERMINAL_READY_POLL_MS),
        );
        const next = await call(client => getTerminal(client, { sessionId }));
        if (!next) break;
        current = next;
      }
      if (current.state === 'starting' || current.state === 'closing') {
        throw new Error(t('wsx.startTimeout'));
      }
      return current;
    },
    [call, sessionId],
  );

  const load = useCallback(async (): Promise<void> => {
    setLoading(true);
    setError(null);
    setUnsupported(false);
    try {
      const caps = await call(async client =>
        terminalCapability(client.capabilities()),
      );
      setCapability(caps);
      if (!caps) {
        // 字段不存在 = 服务端没开终端；不要继续等一个永远不来的连接
        setUnsupported(true);
        setInfo(null);
        return;
      }

      const state = await call(client => getTerminal(client, { sessionId }));
      if (!mountedRef.current) return;
      setInfo(state);
      if (!hasTerminal(state)) return;
      if (state.state === 'starting' || state.state === 'closing') {
        const ready = await waitAttachable(state);
        if (!mountedRef.current) return;
        setInfo(ready);
        if (ready.terminalId) await attach(ready);
        return;
      }
      if (state.terminalId) await attach(state);
    } catch (failure) {
      if (mountedRef.current) setError(describeTerminalError(failure));
    } finally {
      if (mountedRef.current) setLoading(false);
    }
  }, [attach, call, sessionId, waitAttachable]);

  useEffect(() => {
    load().catch(() => undefined);
  }, [load]);

  /** 打开终端：先读最新槽位版本，再用新 terminalId 创建。 */
  const open = useCallback(async (): Promise<void> => {
    if (!capability || opening) return;
    setOpening(true);
    setError(null);
    try {
      const current = await call(client => getTerminal(client, { sessionId }));
      const opened = await call(client =>
        openTerminal(client, {
          sessionId,
          runtimeInstanceId:
            current?.runtimeInstanceId ?? capability.runtimeInstanceId,
          terminalId: uuidV4(),
          expectedRevision: current?.slotRevision ?? 0,
          cols: TERMINAL_DEFAULT_COLS,
          rows: TERMINAL_DEFAULT_ROWS,
        }),
      );
      if (!mountedRef.current) return;
      setInfo(opened);
      const ready =
        opened.state === 'starting' || opened.state === 'closing'
          ? await waitAttachable(opened)
          : opened;
      if (!mountedRef.current) return;
      setInfo(ready);
      if (ready.terminalId) await attach(ready);
    } catch (failure) {
      if (mountedRef.current) setError(describeTerminalError(failure));
    } finally {
      if (mountedRef.current) setOpening(false);
    }
  }, [attach, call, capability, opening, sessionId, waitAttachable]);

  /** 关闭终端：先断数据通道，再走协议让服务端结束进程。 */
  const close = useCallback(async (): Promise<void> => {
    if (!info?.terminalId || closing) return;
    const terminalId = info.terminalId;
    const runtimeInstanceId = info.runtimeInstanceId;
    setClosing(true);
    setError(null);

    // 让还在等票的 attach 直接作废，避免关闭后又被接回来
    attemptRef.current += 1;
    const session = sessionRef.current;
    sessionRef.current = null;
    session?.close();

    try {
      await call(client =>
        closeTerminal(client, { sessionId, runtimeInstanceId, terminalId }),
      );
    } catch (failure) {
      if (mountedRef.current) setError(describeTerminalError(failure));
    } finally {
      if (mountedRef.current) {
        setInfo(null);
        setPhase('idle');
        setControlling(false);
        setBuffer(createTerminalBuffer());
        setExit(null);
        setClosing(false);
      }
    }
  }, [call, closing, info, sessionId]);

  /** 单行命令提交：回车等价于输入 `data + \n`。 */
  const submit = useCallback((): void => {
    const session = sessionRef.current;
    if (!session || !session.canInput) {
      setError(t('workspace.noInputControl'));
      return;
    }
    if (input.length === 0) return;
    try {
      session.send(`${input}\n`);
      setInput('');
      setError(null);
    } catch (failure) {
      setError(describeTerminalError(failure));
    }
  }, [input]);

  const claim = useCallback((): void => {
    sessionRef.current?.claim();
  }, []);

  const output = useMemo(() => bufferText(buffer), [buffer]);
  const shell = info?.shell ? baseName(info.shell) : 'shell';
  const dotColor =
    phase === 'ready'
      ? theme.color.success
      : phase === 'connecting'
      ? theme.color.warning
      : phase === 'offline' || phase === 'closed'
      ? theme.color.danger
      : theme.color.textFaint;
  const exitText =
    exit === null
      ? null
      : t('workspace.processExited', {
          code:
            exit.exitCode === undefined
              ? t('workspace.processExitedUnknown')
              : exit.exitCode,
        });

  if (loading) {
    return (
      <View testID="workspace-terminal-loading" style={styles.centered}>
        <ActivityIndicator color={theme.color.textMuted} />
        <Text style={styles.muted}>{t('wsx.loadingTerminal')}</Text>
      </View>
    );
  }

  if (unsupported) {
    return (
      <View testID="workspace-terminal-unsupported" style={styles.centered}>
        <Text style={styles.emptyTitle}>{t('wsx.noTerminalCapability')}</Text>
        <Text style={styles.muted}>
          {t('vx.terminalEnableHint')}
        </Text>
        <HapticPressable
          accessibilityRole="button"
          testID="workspace-terminal-retry"
          onPress={() => {
            load().catch(() => undefined);
          }}
          hitSlop={8}
        >
          <Text style={styles.retry}>{t('wsx.retry')}</Text>
        </HapticPressable>
      </View>
    );
  }

  if (!info || !hasTerminal(info)) {
    return (
      <View testID="workspace-terminal-idle" style={styles.centered}>
        <Text style={styles.emptyTitle}>{t('wsx.noTerminal')}</Text>
        <Text style={styles.muted}>
          {t('vx.terminalLimitHint', {
            count: capability?.maxTerminals ?? 4,
          })}
        </Text>
        {error ? (
          <Text testID="workspace-terminal-error" style={styles.errorText}>
            {error}
          </Text>
        ) : null}
        <HapticPressable
          accessibilityRole="button"
          testID="workspace-terminal-open"
          disabled={opening}
          onPress={() => {
            open().catch(() => undefined);
          }}
          style={({ pressed }) => [
            styles.terminalOpen,
            pressed && styles.refreshPressed,
          ]}
        >
          {opening ? (
            <ActivityIndicator color={theme.color.primary} size="small" />
          ) : (
            <Text style={styles.terminalOpenText}>{t('wsx.openTerminal')}</Text>
          )}
        </HapticPressable>
      </View>
    );
  }

  return (
    <View testID="workspace-terminal-body" style={styles.terminalRoot}>
      <View style={styles.terminalBar}>
        <View style={[styles.terminalDot, { backgroundColor: dotColor }]} />
        <Text numberOfLines={1} style={styles.terminalShell}>
          {shell}
        </Text>
        <Text style={styles.terminalSize}>{`${size.cols}×${size.rows}`}</Text>
        <Text testID="workspace-terminal-phase" style={styles.terminalPhase}>
          {exitText ?? PHASE_TEXT[phase]()}
        </Text>
        <View style={styles.terminalSpacer} />
        <HapticPressable
          accessibilityRole="button"
          accessibilityLabel={t('wsx.closeTerminal')}
          testID="workspace-terminal-close"
          disabled={closing}
          onPress={() => {
            close().catch(() => undefined);
          }}
          hitSlop={8}
          style={({ pressed }) => [
            styles.terminalClose,
            pressed && styles.refreshPressed,
          ]}
        >
          <Text style={styles.terminalCloseText}>
            {closing ? t('workspace.closing') : t('workspace.closeTerminal')}
          </Text>
        </HapticPressable>
      </View>

      {error ? (
        <Text testID="workspace-terminal-error" style={styles.terminalError}>
          {error}
        </Text>
      ) : null}

      <ScrollView
        ref={scrollRef}
        testID="workspace-terminal-output"
        style={styles.terminalScroll}
        contentContainerStyle={[
          styles.terminalContent,
          // 输入栏是绝对定位浮在底部的，滚到底时最后几行不能被它盖住
          { paddingBottom: TERMINAL_INPUT_BAR_HEIGHT + theme.space.sm },
        ]}
        onContentSizeChange={scrollToEnd}
        keyboardShouldPersistTaps="handled"
      >
        <Text selectable style={styles.terminalText}>
          {output.length > 0 ? output : t('workspace.waitingOutput')}
        </Text>
      </ScrollView>

      {exitText ? (
        <View style={styles.terminalExitRow}>
          <Text testID="workspace-terminal-exit" style={styles.terminalExit}>
            {exitText}
            {exit?.outputTruncated ? t('workspace.truncated') : ''}
          </Text>
          <HapticPressable
            accessibilityRole="button"
            testID="workspace-terminal-reopen"
            disabled={opening}
            onPress={() => {
              open().catch(() => undefined);
            }}
            hitSlop={8}
          >
            <Text style={styles.terminalSendText}>{t('wsx.reopen')}</Text>
          </HapticPressable>
        </View>
      ) : null}

      {/*
        输入栏必须让出系统导航区：这一页是整屏页面，不让的话
        输入框会被手势条整条盖住（真机实测：能看到占位文字，
        但点不到、a11y 里 bounds 是 0）。
      */}
      <View
        style={[
          styles.terminalInputBar,
          {
            // 让出导航区；绝对定位与 bottom:0 写在 style 里，见 terminalInputBar
            paddingBottom: theme.space.sm + barInset,
          },
        ]}
      >
        {controlling ? (
          <>
            <TextInput
              underlineColorAndroid="transparent"
              testID="workspace-terminal-input"
              value={input}
              onChangeText={setInput}
              onSubmitEditing={submit}
              placeholder={t('wsx.commandPlaceholder')}
              placeholderTextColor={theme.color.textFaint}
              autoCapitalize="none"
              autoCorrect={false}
              returnKeyType="send"
              style={styles.terminalInput}
            />
            <HapticPressable
              accessibilityRole="button"
              testID="workspace-terminal-send"
              onPress={submit}
              hitSlop={8}
              style={({ pressed }) => [
                styles.terminalSend,
                pressed && styles.refreshPressed,
              ]}
            >
              <Text style={styles.terminalSendText}>{t('wsx.send')}</Text>
            </HapticPressable>
          </>
        ) : (
          <HapticPressable
            accessibilityRole="button"
            testID="workspace-terminal-claim"
            onPress={claim}
            style={({ pressed }) => [
              styles.terminalClaim,
              pressed && styles.refreshPressed,
            ]}
          >
            <Text style={styles.terminalClaimText}>
              {phase === 'ready'
                ? t('workspace.takeInputControl')
                : t('workspace.connectToType')}
            </Text>
          </HapticPressable>
        )}
      </View>
    </View>
  );
}

function previewDisplayPath(cwd: string, path: string): string {
  if (!cwd || /^(?:[\\/]|[A-Za-z]:[\\/])/.test(path)) return path;
  const separator = cwd.includes('\\') ? '\\' : '/';
  return cwd.replace(/[\\/]+$/, '') + separator + path.split('/').join(separator);
}

export function WorkspacePreviewSheet({ request, onClose }: {
  request: WorkspacePreviewRequest;
  onClose(): void;
}): React.JSX.Element {
  const { path: selectedPath, accountKey, machineId, sessionId, call, downloadTarget } = request;
  const theme = useTheme();
  const styles = useStyles(makeStyles);
  const insets = useSafeAreaInsets();
  const [read, setRead] = useState<ReadState>(idleRead);
  const subtitle = filePreviewSubtitle(read.data, previewDisplayPath(request.cwd, selectedPath));
  const [busy, setBusy] = useState<'open' | 'save' | null>(null);
  /**
   * 是否提供【打开】。
   *
   * 鸿蒙暂时不提供：那里没有「按类型打开任意文件」的通用入口（图库只声明
   * photoPicker，文件管理的 FileOpen 只覆盖压缩包），点了必然落到「没有能
   * 打开此类文件的应用」。等系统或目标应用补齐能力再放开。
   */
  const canOpenFile = String(Platform.OS) !== 'harmony';
  const downloadPending = useRef(false);
  /** 连点两个文件时，只让最后一次读取落地。 */
  const readToken = useRef(0);

  /**
   * 读一个文件用于预览。
   *
   * 先 stat 量大小，再决定走哪条通道：
   *   - 常见文本格式且不超过 512 KiB → workspace/read，把正文拉上来逐行渲染；
   *   - 其余（二进制、图片、超大文本）→ link，只签一个地址交给 HTTP 数据面。
   *
   * 后一条是这次改动的重点：read 会把整个文件塞进 JSON 走 ACP 回环，图片还会
   * base64 膨胀 33%。点一张稍大的图就能把这 条连接拖断，表现为整个工作区
   * 报「设备连接已断开」。
   */
  const readFile = useCallback(
    async (path: string): Promise<void> => {
      const token = readToken.current + 1;
      readToken.current = token;
      setRead({ loading: true, error: null, data: null });
      try {
        // stat 失败不阻断预览：拿不到大小就只按扩展名判断
        const stat = await call(client =>
          statWorkspace(client, { sessionId, path }),
        ).catch(() => null);
        if (readToken.current !== token) return;
        if (stat && !stat.exists) {
          setRead({
            loading: false,
            error: null,
            data: { path, kind: 'unavailable', reason: 'missing' },
          });
          return;
        }
        /*
          取数通道与能否预览分开判断：
            fetchViaLink 决定正文走 ACP 还是签 link 走 HTTP；
            canPreview 决定界面能不能渲染它。
          一份 800 KiB 的 markdown 两者组合是「走 link 且可预览」，zip 是
          「走 link 且不可预览」。
        */
        if (fetchViaLink(path, stat?.size)) {
          const target = await downloadTarget(path, 'resource');
          if (readToken.current !== token) return;
          setRead({
            loading: false,
            error: null,
            data: {
              path,
              kind: 'link',
              linkUrl: target.url,
              linkHeaders: target.authorization
                ? { Authorization: target.authorization }
                : undefined,
              size: stat?.size,
              /*
                缓存键用 stat 拿到的大小与修改时间，加上账号、设备与路径。
                后端没给全时 fileCacheKey 返回 null，界面就每次都下载 ——
                不能拿一个无法判断版本的键去复用旧文件。
              */
              linkCacheKey:
                fileCacheKey({
                  account: accountKey ?? null,
                  machineId,
                  path,
                  size: stat?.size,
                  mtimeMs: stat?.mtimeMs,
                }) ?? undefined,
              previewable: canPreview(path),
            },
          });
          return;
        }
        const data = await call(client =>
          readWorkspace(client, { sessionId, path }),
        );
        if (readToken.current !== token) return;
        setRead({ loading: false, error: null, data });
      } catch (error) {
        if (readToken.current !== token) return;
        setRead({
          loading: false,
          error: describeWorkspaceError(error),
          data: null,
        });
      }
    },
    [call, downloadTarget, sessionId, accountKey, machineId],
  );

  /**
   * 打开 / 下载当前选中的文件。
   *
   * 两个动作共用「取下载目标」这一段，差别只在落地与后续：
   *   open - 下到缓存并交给外部应用，不弹保存位置选择器；
   *   save - 让用户选保存位置，再在弹层里分享或去文件管理器定位。
   *
   * 下载目标由 service.downloadTarget 给出：远程设备签的 grant 会被校验并
   * 归一到本机代理前缀，同时带上设备票据，与桌面端走同一条路径。
   */
  const runFileAction = useCallback(
    async (mode: 'open' | 'save'): Promise<void> => {
      const path = selectedPath;
      if (downloadPending.current || !path) return;
      downloadPending.current = true;
      setBusy(mode);
      const job = mode === 'save' ? createDownloadState(subtitle) : null;
      if (job) openSheet({ kind: 'workspace-download', name: baseName(path), job });
      let stage: 'link' | 'download' | 'saving' = 'link';
      try {
        const target = await downloadTarget(path);
        if (!job) {
          /*
            打开失败时才提示。注意鸿蒙的兜底：原生侧找不到应用会把文件管理器
            定位到已下载的缓存副本并正常返回，不算失败，不要弹提示。

            真正失败（下载出错、连文件管理器都拉不起）时，提示里引导用户改用
            【下载】把文件存到自己选定的位置。
          */
          try {
            await openRemoteDocument(
              baseName(path),
              target.url,
              uuidV4(),
              () => undefined,
              target.authorization,
            );
          } catch (error) {
            showToast(describeDownloadFailure('open', error));
          }
          return;
        }
        stage = 'download';
        const saved = await downloadDocument(
          baseName(path), target.url, uuidV4(),
          (received, total, phase) => {
            stage = phase;
            job.update({ received, total, phase });
          },
          target.authorization,
        );
        if (saved) job.update({ phase: 'done', saved });
        else job.update({ phase: 'cancelled' });
      } catch (error) {
        const failure = describeDownloadFailure(stage, error);
        if (job) job.update({ phase: 'failed', failure });
        else showToast(failure);
      } finally {
        downloadPending.current = false;
        setBusy(null);
      }
    },
    [downloadTarget, selectedPath, subtitle],
  );

  useEffect(() => {
    void readFile(selectedPath);
    return () => { readToken.current += 1; };
  }, [readFile, selectedPath]);

  return (
    <View testID="workspace-preview-sheet" style={{ flex: 1, paddingBottom: Math.max(theme.space.gap, insets.bottom) }}>
      <CodeView
        subtitle={subtitle}
        onClose={onClose}
        file={read.data}
        loading={read.loading}
        error={read.error}
        pendingPath={selectedPath}
        onRetry={() => {
          if (selectedPath) readFile(selectedPath).catch(() => undefined);
        }}
      />

      {read.data && (read.data.kind !== 'unavailable' || read.data.reason === 'binary' || read.data.reason === 'too_large') && selectedPath && !read.loading && !read.error ? (
        /*
          【打开】【下载】并排。

          两者都要先拿签名 URL 再下字节，区别只在落地位置和后续动作：
            打开 - 下到应用缓存，直接交给外部应用，不打断用户；
            下载 - 让用户选保存位置，再在弹层里分享或去文件管理器定位。

          iOS 的下载弹层同时承担「进度可见」：它在选目录之前就要出现，否则
          用户会以为长按没反应（iOS 选目录是系统模态，会把进度盖住）。

          鸿蒙暂不提供【打开】：那里没有通用的「按类型打开任意文件」入口——
          图库只声明了 photoPicker（选图，不吃 file:// URI），文件管理的
          FileOpen 只覆盖压缩包，startAbility 对图片必定 16000019。等系统侧
          或目标应用补齐能力再放开，只留【下载】。
        */
        <View style={styles.downloadRow}>
          {canOpenFile ? (
            <HapticPressable testID="workspace-open" accessibilityRole="button"
              accessibilityLabel={t('vx.openFile')} disabled={busy !== null}
              accessibilityState={{ disabled: busy !== null, busy: busy === 'open' }}
              style={({ pressed }) => [styles.downloadButton, styles.openAction, pressed && styles.refreshPressed]}
              onPress={() => runFileAction('open')}>
              {busy === 'open'
                ? <ActivityIndicator size="small" color={theme.color.text} />
                : <Icon name="external-link" size={16} color={theme.color.text} />}
              <Text style={{ color: theme.color.text }}>{t('vx.openFile')}</Text>
            </HapticPressable>
          ) : null}
          <HapticPressable testID="workspace-download" accessibilityRole="button"
            accessibilityLabel={t('vx.downloadFile')} disabled={busy !== null}
            accessibilityState={{ disabled: busy !== null, busy: busy === 'save' }}
            style={({ pressed }) => [styles.downloadButton, styles.saveAction, pressed && { backgroundColor: theme.color.primaryPressed }]}
            onPress={() => runFileAction('save')}>
            {busy === 'save'
              ? <ActivityIndicator size="small" color={theme.color.primaryForeground} />
              : <Icon name="download" size={16} color={theme.color.primaryForeground} />}
            <Text style={{ color: theme.color.primaryForeground }}>{t('vx.downloadFile')}</Text>
          </HapticPressable>
        </View>
      ) : null}
    </View>
  );
}

/* ---------------- 页面 ---------------- */

export function WorkspaceScreen({
  machineId,
  sessionId,
  accountKey,
  cwd,
  onBack,
}: WorkspaceScreenProps): React.JSX.Element {
  const theme = useTheme();
  const styles = useStyles(makeStyles);
  const insets = useSafeAreaInsets();

  const [tab, setTab] = useState<WorkspaceTab>('files');

  /* -- 连接：与聊天页共用同一条 ACP 连接 -- */
  const runtimeRef = useRef<SessionRuntime | null>(null);
  useEffect(() => {
    const runtime = acquireRuntime(machineId);
    runtimeRef.current = runtime;
    return () => {
      runtimeRef.current = null;
      releaseRuntime(machineId);
    };
  }, [machineId]);

  /** 统一的「确保连接 → 调协议」入口；本模块不持有任何连接细节。 */
  const call = useCallback(
    async <T,>(fn: (client: AcpClient) => Promise<T>): Promise<T> => {
      const runtime = runtimeRef.current;
      if (!runtime) throw new Error(t('uiX.deviceNotReady'));
      await ensureConnected(runtime);
      return fn(runtime.client);
    },
    [],
  );

  /**
   * 取一次文件的下载目标（地址 + 可选认证头）。
   *
   * 远程设备返回的 grant 需要校验并归一到本机代理前缀，这部分在 service 里做
   * （见 src/api/file-target.ts）；服务端不支持这条通道时退回旧的签名链接，
   * 保证老版本执行端仍能下载。
   */
  const downloadTarget = useCallback(
    async (
      path: string,
      purpose: 'download' | 'resource' = 'download',
    ): Promise<FileTarget> => {
      const runtime = runtimeRef.current;
      if (!runtime) throw new Error(t('uiX.deviceNotReady'));
      await ensureConnected(runtime);
      if (runtime.service.downloadTarget) {
        return runtime.service.downloadTarget(sessionId, path, purpose);
      }
      const url = await workspaceDownloadUrl(runtime.client, {
        sessionId,
        path,
      });
      return { url };
    },
    [sessionId],
  );

  /* -- 文件段 -- */
  const [rootEntries, setRootEntries] = useState<WorkspaceEntry[]>([]);
  const [children, setChildren] = useState<Record<string, WorkspaceEntry[]>>(
    {},
  );
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [nextOffsets, setNextOffsets] = useState<Record<string, number | null>>(
    {},
  );
  const [loadingPath, setLoadingPath] = useState<string | null>(null);
  const [treeLoading, setTreeLoading] = useState(true);
  const [treeError, setTreeError] = useState<string | null>(null);
  const [selectedPath, setSelectedPath] = useState<string | null>(null);

  /* -- 变更段 -- */
  const [changes, setChanges] = useState<WorkspaceChanges | null>(null);
  const [changesLoading, setChangesLoading] = useState(true);
  const [changesError, setChangesError] = useState<string | null>(null);
  const [expandedChanges, setExpandedChanges] = useState<
    Record<string, boolean>
  >({});
  const [diffs, setDiffs] = useState<Record<string, DiffState>>({});
  /** 已发出（或已完成）的 diff 请求，避免展开状态变化时重复发。 */
  const diffRequests = useRef<Set<string>>(new Set());

  /**
   * 列一页目录。
   * 根目录失败进整块错误态；子目录失败只弹 toast，不能把已经展开的树清空。
   */
  const listDir = useCallback(
    async (path: string, offset?: number): Promise<void> => {
      setLoadingPath(path);
      try {
        const page = await call(client =>
          listWorkspace(client, {
            sessionId,
            ...(path.length > 0 ? { path } : {}),
            ...(offset === undefined ? {} : { offset }),
          }),
        );

        if (path === '') {
          setRootEntries(previous =>
            offset === undefined
              ? page.entries
              : [...previous, ...page.entries],
          );
          setTreeError(null);
        } else {
          setChildren(previous => ({
            ...previous,
            [path]:
              offset === undefined
                ? page.entries
                : [...(previous[path] ?? []), ...page.entries],
          }));
        }
        setNextOffsets(previous => ({ ...previous, [path]: page.nextOffset }));
      } catch (error) {
        const message = describeWorkspaceError(error);
        if (path === '') setTreeError(message);
        else showToast(message);
      } finally {
        setLoadingPath(current => (current === path ? null : current));
      }
    },
    [call, sessionId],
  );


  /** 目录点一下展开 / 收起；文件点一下读内容。 */
  const openEntry = useCallback(
    (entry: WorkspaceEntry): void => {
      if (entry.kind === 'directory') {
        const willOpen = expanded[entry.path] !== true;
        setExpanded(previous => ({ ...previous, [entry.path]: willOpen }));
        if (willOpen && children[entry.path] === undefined) {
          listDir(entry.path).catch(() => undefined);
        }
        return;
      }
      setSelectedPath(entry.path);
      openSheet({ kind: 'workspace-preview', path: entry.path, cwd, accountKey, machineId, sessionId, call, downloadTarget });
    },
    [children, expanded, listDir, cwd, accountKey, machineId, sessionId, call, downloadTarget],
  );

  /* -- 变更数据 -- */
  const loadChanges = useCallback(async (): Promise<void> => {
    setChangesLoading(true);
    setChangesError(null);
    setDiffs({});
    diffRequests.current.clear();
    try {
      const result = await call(client =>
        changesWorkspace(client, { sessionId }),
      );
      setChanges(result);
      // 默认展开第一个文件：原型里首屏就能看到一段 diff，其余保持收起
      const first = result.git ? result.files[0] : undefined;
      setExpandedChanges(first ? { [first.path]: true } : {});
    } catch (error) {
      setChanges(null);
      setChangesError(describeWorkspaceError(error));
    } finally {
      setChangesLoading(false);
    }
  }, [call, sessionId]);

  const loadDiff = useCallback(
    async (path: string): Promise<void> => {
      if (diffRequests.current.has(path)) return;
      diffRequests.current.add(path);
      setDiffs(previous => ({
        ...previous,
        [path]: { loading: true, error: null, data: null },
      }));
      try {
        const data = await call(client =>
          diffWorkspace(client, { sessionId, path }),
        );
        let source: DiffState['source'];
        if (data.untracked && !data.diff.trim()) {
          const stat = await call(client => statWorkspace(client, { sessionId, path })).catch(() => null);
          if (stat && !stat.exists) source = { notice: unavailableText('missing') };
          else if (fetchViaLink(path, stat?.size)) {
            source = { notice: unavailableText(stat && stat.size > INLINE_PREVIEW_MAX_BYTES ? 'too_large' : 'binary') };
          } else {
            const file = await call(client => readWorkspace(client, { sessionId, path }));
            source = typeof file.content === 'string' && file.content.length > 0
              ? { content: file.content }
              : { notice: file.kind === 'unavailable' ? unavailableText(file.reason) : t('comp.emptyFile') };
          }
        }
        setDiffs(previous => ({
          ...previous,
          [path]: { loading: false, error: null, data, source },
        }));
      } catch (error) {
        // 失败允许重试：把占位清掉，下次展开 / 点重试再发
        diffRequests.current.delete(path);
        setDiffs(previous => ({
          ...previous,
          [path]: {
            loading: false,
            error: describeWorkspaceError(error),
            data: null,
          },
        }));
      }
    },
    [call, sessionId],
  );

  /**
   * 只在「第一次展开」时请求 diff。
   * 自动展开第一个文件也算一次展开，因此首屏会取一个文件的统计。
   */
  useEffect(() => {
    if (!changes?.git) return;
    for (const file of changes.files) {
      if (expandedChanges[file.path] === true) {
        loadDiff(file.path).catch(() => undefined);
      }
    }
  }, [changes, expandedChanges, loadDiff]);

  /* -- 首次进入 / 会话变化时重新拉取 -- */
  useEffect(() => {
    let cancelled = false;

    setRootEntries([]);
    setChildren({});
    setExpanded({});
    setNextOffsets({});
    setLoadingPath(null);
    setTreeError(null);
    setSelectedPath(null);

    setChanges(null);
    setChangesError(null);
    setChangesLoading(true);
    setExpandedChanges({});
    setDiffs({});
    diffRequests.current.clear();

    setTreeLoading(true);
    listDir('')
      .catch(() => undefined)
      .finally(() => {
        if (!cancelled) setTreeLoading(false);
      });
    loadChanges().catch(() => undefined);

    return () => {
      cancelled = true;
    };
  }, [listDir, loadChanges]);

  const marks = useMemo(() => {
    const out: Record<string, WorkspaceOperation> = {};
    if (changes?.git) {
      for (const file of changes.files) out[file.path] = file.operation;
    }
    return out;
  }, [changes]);

  const totals = useMemo(() => {
    let added = 0;
    let removed = 0;
    let loaded = 0;
    if (changes?.git) {
      for (const file of changes.files) {
        const data = diffs[file.path]?.data;
        if (!data) continue;
        const count = countDiffLines(data.diff);
        added += count.added;
        removed += count.removed;
        loaded += 1;
      }
    }
    return { added, removed, loaded };
  }, [changes, diffs]);

  const changeCount = changes?.git === true ? changes.files.length : undefined;

  /*
    页签只保留有意义的几段。

    「浏览器」在原型里是把工作区的一页 HTML 挂到内置浏览器预览（`workspace/publish`
    + 宿主 webview），手机端没有这个宿主能力，先不展示入口——留一个点了只说
    「待接入」的页签比不放更让人困惑。
    「终端」现在接的是真实数据通道；打开时先查能力与会话默认终端，不会自动建进程。
  */
  const tabs: Array<{ id: WorkspaceTab; label: string; count?: number }> = [
    { id: 'files', label: t('workspace.files') },
    { id: 'changes', label: t('workspace.changes'), count: changeCount },
    { id: 'terminal', label: t('workspace.terminal') },
  ];

  const toggleChange = useCallback((path: string): void => {
    setExpandedChanges(previous => ({
      ...previous,
      [path]: previous[path] !== true,
    }));
  }, []);

  const retryDiff = useCallback(
    (path: string): void => {
      diffRequests.current.delete(path);
      loadDiff(path).catch(() => undefined);
    },
    [loadDiff],
  );

  /* ---------------- 文件段 ---------------- */

  const renderFiles = (): React.JSX.Element => (
    <View testID="workspace-files-body" style={styles.filesRoot}>
      <ScrollView
        style={styles.treeScroll}
        contentContainerStyle={{ paddingBottom: insets.bottom }}
        nestedScrollEnabled
      >
        <View style={styles.treeBox}>
          {treeLoading ? (
            <View testID="workspace-tree-loading" style={styles.stateBox}>
              <ActivityIndicator color={theme.color.textMuted} size="small" />
              <Text style={styles.muted}>{t('wsx.loadingDir')}</Text>
            </View>
          ) : treeError ? (
            <View testID="workspace-tree-error" style={styles.stateBox}>
              <Text style={styles.errorText}>{treeError}</Text>
              <HapticPressable
                accessibilityRole="button"
                testID="workspace-tree-retry"
                onPress={() => {
                  setTreeLoading(true);
                  listDir('')
                    .catch(() => undefined)
                    .finally(() => setTreeLoading(false));
                }}
                hitSlop={8}
              >
                <Text style={styles.retry}>{t('wsx.retry')}</Text>
              </HapticPressable>
            </View>
          ) : rootEntries.length === 0 ? (
            <View testID="workspace-tree-empty" style={styles.stateBox}>
              <Text style={styles.muted}>{t('wsx.emptyDir')}</Text>
            </View>
          ) : (
            <FileTree
              entries={rootEntries}
              children={children}
              expanded={expanded}
              loadingPath={loadingPath}
              selectedPath={selectedPath}
              marks={marks}
              nextOffsets={nextOffsets}
              onPressEntry={openEntry}
              onLoadMore={(path, offset) => {
                listDir(path, offset).catch(() => undefined);
              }}
            />
          )}
        </View>
      </ScrollView>

    </View>
  );

  /* ---------------- 变更段 ---------------- */

  const renderChangeBlock = (file: WorkspaceChange): React.JSX.Element => {
    const open = expandedChanges[file.path] === true;
    const state = diffs[file.path];
    const count = state?.data ? countDiffLines(state.data.diff) : null;

    return (
      <View key={file.path} style={styles.changeBlock}>
        <HapticPressable
          testID={`workspace-change-${file.path}`}
          accessibilityRole="button"
          accessibilityLabel={`${file.path}，${OPERATION_TEXT[file.operation]()}`}
          accessibilityState={{ expanded: open }}
          onPress={() => toggleChange(file.path)}
          style={({ pressed }) => [
            styles.changeHead,
            pressed && styles.changeHeadPressed,
          ]}
        >
          <Icon
            name={open ? 'chevron-down' : 'chevron-right'}
            size={9}
            color={theme.color.textFaint}
          />
          <Icon name="file" size={12} color={theme.color.textMuted} />
          {/*
            显示相对工作目录的路径。

            服务端给的是绝对路径，每条都带同一段 `/home/xxx/projects/...` 前缀，
            145 个文件看下来看到的全是同一条前缀，真正区分的部分被挤掉。
            无障碍标签仍用完整路径：读屏时能听出文件到底在哪。
          */}
          <Text numberOfLines={1} style={styles.changePath}>
            {relativePath(file.path, cwd)}
          </Text>
          <Text
            style={[styles.operation, operationStyle(file.operation, styles)]}
          >
            {OPERATION_TEXT[file.operation]()}
          </Text>
          {count ? (
            <>
              <Text style={styles.plus}>{`+${count.added}`}</Text>
              <Text style={styles.minus}>{`−${count.removed}`}</Text>
            </>
          ) : null}
        </HapticPressable>

        {open && file.previousPath ? (
          <Text style={styles.previousPath}>
            {t('vx.fromLabel')} {file.previousPath}
          </Text>
        ) : null}

        {open ? (
          state?.error ? (
            <View style={styles.inlineError}>
              <Text style={styles.errorText}>{state.error}</Text>
              <HapticPressable
                accessibilityRole="button"
                testID={`workspace-diff-retry-${file.path}`}
                onPress={() => retryDiff(file.path)}
                hitSlop={8}
              >
                <Text style={styles.retry}>{t('wsx.retry')}</Text>
              </HapticPressable>
            </View>
          ) : state?.data ? (
            <DiffView
              source={state.source}
              diff={state.data.diff}
              truncated={state.data.truncated}
              untracked={state.data.untracked}
              path={state.data.path}
            />
          ) : (
            <View
              testID={`workspace-diff-loading-${file.path}`}
              style={styles.diffLoading}
            >
              <ActivityIndicator color={theme.color.textMuted} size="small" />
              <Text style={styles.muted}>{t('wsx.loadingDiff')}</Text>
            </View>
          )
        ) : null}
      </View>
    );
  };

  const renderChanges = (): React.JSX.Element => {
    if (changesLoading) {
      return (
        <View testID="workspace-changes-loading" style={styles.centered}>
          <ActivityIndicator color={theme.color.textMuted} />
          <Text style={styles.muted}>{t('wsx.loadingChanges')}</Text>
        </View>
      );
    }

    if (changesError) {
      return (
        <View testID="workspace-changes-error" style={styles.centered}>
          <Text style={styles.errorText}>{changesError}</Text>
          <HapticPressable
            accessibilityRole="button"
            testID="workspace-changes-retry"
            onPress={() => {
              loadChanges().catch(() => undefined);
            }}
            hitSlop={8}
          >
            <Text style={styles.retry}>{t('wsx.retry')}</Text>
          </HapticPressable>
        </View>
      );
    }

    if (changes && !changes.git) {
      return (
        <View testID="workspace-changes-nogit" style={styles.centered}>
          <Text style={styles.emptyTitle}>{t('wsx.notGit')}</Text>
          <Text style={styles.muted}>
            {t('vx.gitInitHint')}
          </Text>
        </View>
      );
    }

    if (!changes || changes.files.length === 0) {
      return (
        <View testID="workspace-changes-empty" style={styles.centered}>
          <Text style={styles.emptyTitle}>{t('wsx.noChanges')}</Text>
          <Text style={styles.muted}>{t('wsx.changedHint')}</Text>
        </View>
      );
    }

    return (
      <View style={styles.changesRoot}>
        <View testID="workspace-summary" style={styles.summary}>
          <Text
            style={styles.summaryStrong}
          >{t('workspace.filesCount', { count: changes.files.length })}</Text>
          <Text style={styles.summaryDot}>·</Text>
          <Text style={styles.summaryText}>{t('wsx.modified')}</Text>
          {totals.loaded > 0 ? (
            <>
              <Text style={styles.plus}>{`+${totals.added}`}</Text>
              <Text style={styles.minus}>{`−${totals.removed}`}</Text>
            </>
          ) : null}
          {totals.loaded > 0 && totals.loaded < changes.files.length ? (
            <Text style={styles.summaryCount}>
              {t('workspace.counted', { loaded: totals.loaded, total: changes.files.length })}
            </Text>
          ) : null}
          <View style={styles.summarySpacer} />
          <HapticPressable
            accessibilityRole="button"
            accessibilityLabel={t('wsx.refreshChanges')}
            testID="workspace-changes-refresh"
            onPress={() => {
              loadChanges().catch(() => undefined);
            }}
            hitSlop={8}
            style={({ pressed }) => [
              styles.refresh,
              pressed && styles.refreshPressed,
            ]}
          >
            <Text style={styles.refreshText}>{t('c6.refresh')}</Text>
          </HapticPressable>
        </View>

        <ScrollView
          testID="workspace-changes-body"
          style={styles.body}
          contentContainerStyle={styles.bodyContent}
        >
          {changes.files.map(renderChangeBlock)}
          <Text style={styles.footnote}>
            {t('vx.diffBaseHint')}
          </Text>
        </ScrollView>
      </View>
    );
  };

  return (
    <AppUIScope style={styles.screen}>
      {/*
        这一页是整屏页面（无 AppHeader），必须自己让出状态栏：
        不然标题会直接压在时间与电量上（真机实测）。
      */}
      {/*
        顶部留一档：与原型一致，标题不贴着状态栏。
        用 gap（12）而不是 xs（4）：这一页没有 AppHeader 的 52 高空行托着，
        只留 4 时「工作区」的顶边几乎压住状态栏的时间与电量。
      */}
      <View
        style={[styles.header, { paddingTop: insets.top + theme.space.gap }]}
      >
        <HapticPressable
          testID="workspace-back"
          accessibilityRole="button"
          accessibilityLabel={t('uiX.back')}
          onPress={onBack}
          hitSlop={8}
          style={({ pressed }) => [styles.back, pressed && styles.backPressed]}
        >
          <Icon
            name="chevron-left"
            size={18}
            color={theme.color.textSecondary}
          />
        </HapticPressable>
        <View style={styles.headerText}>
          <Text style={styles.title}>{t('wsx.title')}</Text>
          <Text numberOfLines={1} style={styles.subtitle}>
            {prettyCwd(cwd)}
          </Text>
        </View>
      </View>

      <Tabs
        value={tab}
        onValueChange={value => {
          if (value === 'files' || value === 'changes' || value === 'terminal')
            setTab(value);
        }}
        variant="secondary"
        style={styles.tabsRoot}
      >
        <Tabs.List style={styles.tabList}>
          <Tabs.Indicator style={styles.tabIndicator} />
          {tabs.map(item => (
            <Tabs.Trigger
              key={item.id}
              value={item.id}
              testID={`workspace-tab-${item.id}`}
              style={styles.tabTrigger}
            >
              <Tabs.Label
                style={[
                  styles.tabText,
                  tab === item.id && styles.tabTextActive,
                ]}
              >
                {item.label}
                {typeof item.count === 'number' ? (
                  <Text style={styles.tabCount}>{item.count}</Text>
                ) : null}
              </Tabs.Label>
            </Tabs.Trigger>
          ))}
        </Tabs.List>
      </Tabs>

      {tab === 'files' ? (
        renderFiles()
      ) : tab === 'changes' ? (
        renderChanges()
      ) : (
        <TerminalPane machineId={machineId} sessionId={sessionId} call={call} />
      )}
    </AppUIScope>
  );
}

/** 改动类型 → 颜色；与文件树里的 A / M / D 标记同一套语义。 */
function operationStyle(
  operation: WorkspaceOperation,
  styles: ReturnType<typeof makeStyles>,
): TextStyle {
  switch (operation) {
    case 'created':
      return styles.operationAdd;
    case 'deleted':
      return styles.operationDel;
    case 'conflict':
      return styles.operationConflict;
    default:
      return styles.operationMod;
  }
}

const makeStyles = (theme: Theme) =>
  StyleSheet.create({
    screen: { flex: 1, backgroundColor: theme.color.bg },
    tabsRoot: {
      paddingHorizontal: theme.space.md,
      marginBottom: theme.space.sm,
    },
    tabList: {
      alignSelf: 'stretch',
      gap: 0,
      borderBottomColor: theme.color.border,
    },
    tabTrigger: {
      flex: 1,
      minHeight: 44,
      paddingVertical: theme.space.sm,
    },

    header: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.space.sm,
      paddingHorizontal: theme.space.sm,
      paddingTop: theme.space.xs,
      paddingBottom: theme.space.xxs,
    },
    back: {
      width: 32,
      height: 32,
      alignItems: 'center',
      justifyContent: 'center',
      borderRadius: theme.radius.pill,
    },
    backPressed: { backgroundColor: theme.color.bgPressed },
    headerText: { flex: 1, minWidth: 0 },
    title: {
      ...theme.typography.navigation,
      color: theme.color.text,
    },
    subtitle: {
      marginTop: 1,
      ...theme.typography.description,
      color: theme.color.textMuted,
    },

    tabText: {
      ...theme.typography.label,
      color: theme.color.textMuted,
    },
    tabTextActive: { color: theme.color.primary },
    tabCount: {
      ...theme.typography.caption,
      color: theme.color.warning,
    },
    tabIndicator: { borderColor: theme.color.primary },

    body: { flex: 1 },
    bodyContent: { paddingBottom: dockInset },
    filesRoot: { flex: 1 },
    treeScroll: { flex: 1 },
    treeBox: {
      borderBottomWidth: 0,
      borderBottomColor: theme.color.border,
    },
    stateBox: {
      alignItems: 'center',
      justifyContent: 'center',
      gap: theme.space.sm,
      paddingHorizontal: theme.space.md,
      paddingVertical: theme.space.lg,
    },
    centered: {
      flex: 1,
      alignItems: 'center',
      justifyContent: 'center',
      gap: theme.space.sm,
      paddingHorizontal: theme.space.lg,
    },
    emptyTitle: {
      ...theme.typography.listTitle,
      color: theme.color.text,
      textAlign: 'center',
    },
    muted: {
      ...theme.typography.description,
      color: theme.color.textMuted,
      textAlign: 'center',
    },
    errorText: {
      ...theme.typography.description,
      color: theme.color.danger,
      textAlign: 'center',
    },
    retry: {
      ...theme.typography.label,
      color: theme.color.primary,
    },

    changesRoot: { flex: 1 },
    summary: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.space.sm - 2,
      paddingHorizontal: theme.space.md,
      paddingVertical: theme.space.gap - 2,
      backgroundColor: theme.color.bgSubtle,
      borderBottomWidth: 0,
      borderBottomColor: theme.color.border,
    },
    summaryText: {
      flexShrink: 1,
      ...theme.typography.description,
      color: theme.color.textSecondary,
    },
    summaryDot: {
      ...theme.typography.description,
      color: theme.color.textFaint,
    },
    summaryStrong: {
      color: theme.color.text,
      ...theme.typography.section,
    },
    summaryCount: {
      ...theme.typography.caption,
      color: theme.color.textFaint,
    },
    summarySpacer: { flex: 1 },
    refresh: {
      paddingHorizontal: theme.space.sm,
      paddingVertical: theme.space.xs,
      borderRadius: theme.radius.sm,
    },
    refreshPressed: { backgroundColor: theme.color.bgPressed },
    refreshText: {
      ...theme.typography.description,
      color: theme.color.textMuted,
    },

    changeBlock: {
      borderBottomWidth: 0,
      borderBottomColor: theme.color.border,
    },
    changeHead: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.space.sm - 2,
      paddingHorizontal: theme.space.md,
      paddingVertical: theme.space.sm + 2,
      backgroundColor: theme.color.bg,
    },
    changeHeadPressed: { backgroundColor: theme.color.bgPressed },
    changePath: {
      flex: 1,
      minWidth: 0,
      ...theme.typography.code,
      color: theme.color.text,
    },
    operation: {
      ...theme.typography.caption,
    },
    operationMod: { color: theme.color.warning },
    operationAdd: { color: theme.color.success },
    operationDel: { color: theme.color.danger },
    operationConflict: { color: theme.color.danger },
    plus: {
      ...theme.typography.codeCaption,
      color: theme.color.success,
    },
    minus: {
      ...theme.typography.codeCaption,
      color: theme.color.danger,
    },
    previousPath: {
      paddingHorizontal: theme.space.md,
      paddingBottom: theme.space.xs,
      ...theme.typography.codeCaption,
      color: theme.color.textFaint,
    },
    diffLoading: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: theme.space.sm,
      paddingVertical: theme.space.md,
    },
    inlineError: {
      alignItems: 'center',
      gap: theme.space.xs,
      paddingVertical: theme.space.md,
      paddingHorizontal: theme.space.md,
    },

    downloadButton: { minHeight: 44, borderRadius: 22, borderWidth: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6 },
    openAction: { flex: 3, borderColor: theme.color.borderStrong },
    saveAction: { flex: 7, borderColor: theme.color.primary, backgroundColor: theme.color.primary },
    /** 【打开】【下载】并排；两个都只是文字加图标，不铺底色，避免抢预览区。 */
    downloadRow: { flexDirection: 'row', gap: theme.space.sm, marginHorizontal: theme.space.gap + 2 },
    footnote: {
      paddingHorizontal: theme.space.md,
      paddingTop: theme.space.sm,
      paddingBottom: theme.space.md,
      ...theme.typography.caption,
      color: theme.color.textFaint,
    },

    /* ---------------- 终端 ---------------- */
    terminalRoot: { flex: 1 },
    terminalBar: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.space.sm - 2,
      paddingHorizontal: theme.space.md,
      paddingVertical: theme.space.sm,
      backgroundColor: theme.color.bgSubtle,
      borderBottomWidth: 0,
      borderBottomColor: theme.color.border,
    },
    terminalDot: { width: 6, height: 6, borderRadius: 3 },
    terminalShell: {
      maxWidth: 120,
      ...theme.typography.codeCaption,
      color: theme.color.text,
    },
    terminalSize: {
      ...theme.typography.caption,
      color: theme.color.textMuted,
    },
    terminalPhase: {
      ...theme.typography.caption,
      color: theme.color.textMuted,
    },
    terminalSpacer: { flex: 1 },
    terminalClose: {
      paddingHorizontal: theme.space.sm,
      paddingVertical: theme.space.xs,
      borderRadius: theme.radius.sm,
    },
    terminalCloseText: {
      ...theme.typography.label,
      color: theme.color.textMuted,
    },
    terminalError: {
      paddingHorizontal: theme.space.md,
      paddingVertical: theme.space.xs,
      ...theme.typography.description,
      color: theme.color.danger,
      backgroundColor: theme.color.bgSubtle,
    },
    terminalScroll: { flex: 1, backgroundColor: theme.color.bg },
    terminalContent: {
      paddingHorizontal: theme.space.md,
      paddingVertical: theme.space.sm,
    },
    terminalText: {
      ...theme.typography.code,
      color: theme.color.text,
    },
    terminalExit: {
      flex: 1,
      ...theme.typography.caption,
      color: theme.color.warning,
    },
    terminalExitRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.space.sm,
      paddingHorizontal: theme.space.md,
      paddingVertical: theme.space.xs,
      backgroundColor: theme.color.bgSubtle,
    },
    terminalInputBar: {
      /*
        绝对定位贴底：参与上面的 flex 分配时，滚动区会把剩余空间全吃掉，
        输入栏被挤到屏幕外（真机实测 a11y bounds 为 0，键盘都弹不出来）。
      */
      position: 'absolute',
      left: 0,
      right: 0,
      bottom: 0,
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.space.sm,
      paddingHorizontal: theme.space.md,
      paddingVertical: theme.space.sm,
      borderTopWidth: 0,
      borderTopColor: theme.color.border,
      backgroundColor: theme.color.bgSubtle,
    },
    terminalInput: {
      flex: 1,
      minHeight: 34,
      paddingHorizontal: theme.space.sm,
      paddingVertical: theme.space.xs,
      borderRadius: theme.radius.sm,
      backgroundColor: theme.color.bg,
      color: theme.color.text,
      ...theme.typography.terminalInput,
    },
    terminalSend: {
      paddingHorizontal: theme.space.sm,
      paddingVertical: theme.space.xs,
      borderRadius: theme.radius.sm,
    },
    terminalSendText: {
      ...theme.typography.label,
      color: theme.color.primary,
    },
    terminalClaim: {
      flex: 1,
      paddingVertical: theme.space.xs,
      borderRadius: theme.radius.sm,
    },
    terminalClaimText: {
      ...theme.typography.label,
      color: theme.color.textMuted,
    },
    terminalOpen: {
      minWidth: 120,
      alignItems: 'center',
      justifyContent: 'center',
      paddingHorizontal: theme.space.md,
      paddingVertical: theme.space.sm,
      borderRadius: theme.radius.sm,
      backgroundColor: theme.color.bgSubtle,
    },
    terminalOpenText: {
      ...theme.typography.label,
      color: theme.color.primary,
    },
  });

export default WorkspaceScreen;

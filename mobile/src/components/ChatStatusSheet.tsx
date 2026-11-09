/** Independent native sheets for checklist, background tasks, context and workspace metadata. */
import React, { useContext, useEffect, useState } from 'react';
import { Clipboard, StyleSheet, Text, View } from 'react-native';
import type { SessionTask } from '@monkeyai/protocol';
import {
  backgroundTasks,
  contextOccupancy,
  workspaceLabel,
} from '../lib/chat-status';
import { formatContextWindow } from '../lib/model-text';
import { errorTextOf } from '../lib/error-text';
import { ApiError } from '../api/http';
import { stopBackgroundTask, useChatStatus } from '../store/chat';
import type { ChatStatusSheetRequest } from '../store/sheets';
import { Icon, type IconName } from '../ui/Icon';
import { useStyles, useTheme } from '../ui/ThemeProvider';
import { SettingsButton, SettingsScope } from '../ui/settings/controls';
import type { Theme } from '../ui/theme';
import { SheetContent } from './SheetContent';
import { SheetHeightContext } from '../ui/sheet-height';
import { HapticPressable } from '../ui/HapticPressable';
import { showToast } from '../ui/toast';

const TASK_STATUS = {
  running: '运行中',
  completed: '已完成',
  stopped: '已停止',
  error: '失败',
} as const;

function elapsed(task: SessionTask, now: number): string {
  const seconds = Math.max(
    0,
    Math.floor(((task.finishedAt ?? now) - task.startedAt) / 1000),
  );
  if (seconds < 60) return `${seconds}秒`;
  const minutes = Math.floor(seconds / 60);
  return minutes < 60
    ? `${minutes}分${seconds % 60}秒`
    : `${Math.floor(minutes / 60)}时${minutes % 60}分`;
}

export function ChatStatusSheet({
  request,
  onClose,
}: {
  request: ChatStatusSheetRequest;
  onClose(): void;
}) {
  const theme = useTheme();
  const styles = useStyles(makeStyles);
  // Android/Harmony sheets already have a bounded native panel. Fill that panel
  // so the gesture root cannot collapse before SheetContent measures its text.
  // UIKit fitToContents has no fixed height and must retain the natural-size scope.
  const boundedHost = useContext(SheetHeightContext) !== null;
  const current = useChatStatus(request.machineId, request.sessionId);
  const tasks = backgroundTasks(current.tasks)
    .slice()
    .sort(
      (a, b) =>
        Number(b.status === 'running') - Number(a.status === 'running') ||
        b.startedAt - a.startedAt,
    );
  const running = tasks.filter(task => task.status === 'running').length;
  const done = current.plan.filter(
    entry => entry.status === 'completed',
  ).length;
  const context = contextOccupancy(current.usage);
  const stale = current.syncing || current.phase !== 'ready';
  const [now, setNow] = useState(Date.now);
  const [stopping, setStopping] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (request.kind !== 'chat-tasks' || !running) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [request.kind, running]);
  const stop = async (task: SessionTask) => {
    if (stale || stopping.has(task.id)) return;
    setStopping(previous => new Set(previous).add(task.id));
    setError(null);
    try {
      await stopBackgroundTask(request.machineId, request.sessionId, task);
    } catch (failure) {
      setError(
        failure instanceof ApiError
          ? errorTextOf(failure.code, failure.message)
          : failure instanceof Error
          ? failure.message
          : '停止后台任务失败，请重试',
      );
    } finally {
      setStopping(previous => {
        const next = new Set(previous);
        next.delete(task.id);
        return next;
      });
    }
  };
  const cwd = current.cwd ?? request.cwd;
  const location = workspaceLabel({
    cwd,
    projectId: current.projectId,
    projectName: current.projectName,
    isDefaultWorkspace: current.isDefaultWorkspace,
  });
  const headings = {
    'chat-plan': {
      title: '任务清单',
      description: `已完成 ${done} 项，共 ${current.plan.length} 项`,
    },
    'chat-tasks': {
      title: '后台任务',
      description: running
        ? `${running} 个任务正在运行`
        : '当前没有运行中的后台任务',
    },
    'chat-context': {
      title: '上下文占用',
      description: '当前对话使用的上下文空间。',
    },
    'chat-workspace': {
      title: location.kind === 'project' ? '项目与分支' : '工作目录与分支',
      description: '当前任务的工作位置。',
    },
  };
  const heading = headings[request.kind];
  const field = (label: string, value: string, copyID?: string) => (
    <View style={styles.field} key={label}>
      <View style={styles.fieldHeading}>
        <Text style={styles.muted}>{label}</Text>
        {copyID ? (
          <HapticPressable
            testID={copyID}
            accessibilityRole="button"
            accessibilityLabel={`复制${label}`}
            hitSlop={8}
            style={styles.copy}
            onPress={() => {
              try {
                if (!Clipboard?.setString)
                  throw new Error('clipboard_unavailable');
                Clipboard.setString(value);
                showToast(`${label}已复制`);
              } catch {
                showToast('这台设备暂不支持一键复制，可长按选择文本');
              }
            }}
          >
            <Icon name="copy" size={14} color={theme.color.textMuted} />
          </HapticPressable>
        ) : null}
      </View>
      <Text selectable style={styles.fieldValue}>
        {value}
      </Text>
    </View>
  );
  return (
    <SettingsScope
      testID="chat-status-sheet-scope"
      style={[styles.scope, boundedHost && styles.boundedScope]}
    >
      <SheetContent
        testID={`${request.kind}-sheet`}
        title={heading.title}
        description={heading.description}
        closeTestID={`${request.kind}-close`}
        onClose={onClose}
      >
        {stale && request.kind !== 'chat-workspace' ? (
          <Text testID="chat-status-stale" style={styles.notice}>
            最新状态待同步，以下为上次获取的结果。
          </Text>
        ) : null}
        {request.kind === 'chat-plan' ? (
          <View>
            {current.plan.length ? (
              current.plan.map((entry, index) => {
                const doneEntry = entry.status === 'completed';
                const cancelled =
                  entry.status === 'cancelled' || entry.status === 'canceled';
                const active = entry.status === 'in_progress';
                const icon: IconName = doneEntry
                  ? 'check'
                  : cancelled
                  ? 'close'
                  : active
                  ? 'disc'
                  : 'circle';
                return (
                  <View
                    key={`${index}:${entry.content}`}
                    style={styles.planRow}
                    accessibilityLabel={`${entry.content}，${
                      doneEntry
                        ? '已完成'
                        : cancelled
                        ? '已取消'
                        : active
                        ? '进行中'
                        : '待开始'
                    }`}
                  >
                    <View style={styles.marker}>
                      <Icon
                        name={icon}
                        size={15}
                        color={
                          active
                            ? theme.color.warning
                            : doneEntry
                            ? theme.color.success
                            : theme.color.textMuted
                        }
                      />
                    </View>
                    <Text
                      style={[
                        styles.planText,
                        (doneEntry || cancelled) && styles.muted,
                      ]}
                    >
                      {entry.content}
                    </Text>
                    {active ? <Text style={styles.active}>进行中</Text> : null}
                  </View>
                );
              })
            ) : (
              <Text style={styles.empty}>当前任务没有清单。</Text>
            )}
          </View>
        ) : null}
        {request.kind === 'chat-tasks' ? (
          <View>
            {tasks.length ? (
              tasks.map(task => (
                <View key={task.id} style={styles.task}>
                  <View style={styles.taskIcon}>
                    <Icon
                      name={task.type === 'agent' ? 'bot' : 'square-terminal'}
                      size={18}
                      color={theme.color.textMuted}
                    />
                  </View>
                  <View style={styles.taskBody}>
                    <Text style={styles.taskTitle}>
                      {task.subject ||
                        (task.type === 'agent' ? '子任务' : '后台命令')}
                    </Text>
                    <Text
                      style={[
                        styles.muted,
                        task.status === 'error' && styles.error,
                      ]}
                    >
                      {task.type === 'agent' ? '子代理' : '后台命令'} ·{' '}
                      {task.ready && task.status === 'running'
                        ? '已就绪'
                        : TASK_STATUS[task.status]}{' '}
                      · {elapsed(task, now)}
                    </Text>
                    {task.command ? (
                      <Text selectable style={styles.command}>
                        {task.command}
                      </Text>
                    ) : null}
                  </View>
                  {task.status === 'running' ? (
                    <SettingsButton
                      variant="ghost"
                      size="sm"
                      testID={`chat-task-stop-${task.id}`}
                      accessibilityLabel={`停止${task.subject || '后台任务'}`}
                      disabled={
                        stale ||
                        stopping.has(task.id) ||
                        (task.type === 'agent' && !task.sessionId)
                      }
                      onPress={() => {
                        stop(task).catch(() => undefined);
                      }}
                      style={styles.stop}
                    >
                      <SettingsButton.Label style={styles.stopLabel}>
                        {stopping.has(task.id) ? '停止中…' : '停止'}
                      </SettingsButton.Label>
                    </SettingsButton>
                  ) : null}
                </View>
              ))
            ) : (
              <Text style={styles.empty}>当前没有后台任务。</Text>
            )}
            {error ? (
              <Text accessibilityRole="alert" style={styles.error}>
                {error}
              </Text>
            ) : null}
          </View>
        ) : null}
        {request.kind === 'chat-context' ? (
          <View style={styles.context}>
            {context ? (
              <>
                <View style={styles.contextHeading}>
                  <Text style={styles.muted}>已使用</Text>
                  <Text style={styles.percent}>{context.percent}%</Text>
                </View>
                <View
                  testID="chat-context-meter"
                  accessibilityRole="progressbar"
                  accessibilityValue={{
                    min: 0,
                    max: 100,
                    now: Math.min(100, context.percent),
                    text: `已占用 ${context.percent}%`,
                  }}
                  style={styles.track}
                >
                  <View
                    style={[
                      styles.fill,
                      {
                        width: `${context.fraction * 100}%`,
                        backgroundColor:
                          context.percent >= 80
                            ? theme.color.warning
                            : theme.color.primary,
                      },
                    ]}
                  />
                </View>
                <Text style={styles.tokens}>
                  {context.used === 0 ? '0' : formatContextWindow(context.used)}
                  <Text style={styles.muted}>
                    {' '}
                    / {formatContextWindow(context.window)} tokens
                  </Text>
                </Text>
                {context.percent >= 80 ? (
                  <Text style={styles.notice}>上下文占用较高。</Text>
                ) : null}
              </>
            ) : (
              <Text testID="chat-context-unknown" style={styles.empty}>
                设备尚未报告上下文占用。
              </Text>
            )}
          </View>
        ) : null}
        {request.kind === 'chat-workspace' ? (
          <View>
            {field('位置类型', location.type)}
            {location.kind !== 'default'
              ? field(
                  location.kind === 'project' ? '项目名称' : '目录名称',
                  location.name,
                  current.projectName || cwd
                    ? 'workspace-copy-name'
                    : undefined,
                )
              : null}
            {current.branch ? field('当前分支', current.branch) : null}
            {field(
              '工作目录',
              cwd || '尚未获取',
              cwd ? 'workspace-copy-path' : undefined,
            )}
          </View>
        ) : null}
      </SheetContent>
    </SettingsScope>
  );
}

const makeStyles = (theme: Theme) =>
  StyleSheet.create({
    scope: { flex: 0, flexShrink: 1 },
    boundedScope: { flex: 1 },
    muted: { ...theme.typography.caption, color: theme.color.textMuted },
    empty: {
      ...theme.typography.description,
      color: theme.color.textMuted,
      padding: theme.space.gap,
    },
    notice: {
      ...theme.typography.caption,
      color: theme.color.warning,
      paddingHorizontal: theme.space.xs,
      paddingBottom: theme.space.sm,
    },
    planRow: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      gap: theme.space.sm,
      paddingVertical: theme.space.sm,
      paddingHorizontal: theme.space.xs,
    },
    marker: {
      height: theme.typography.description.lineHeight,
      justifyContent: 'center',
    },
    planText: {
      ...theme.typography.description,
      color: theme.color.text,
      flex: 1,
    },
    active: {
      ...theme.typography.caption,
      color: theme.color.warning,
      paddingTop: theme.space.xxs,
    },
    task: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      gap: theme.space.sm,
      paddingVertical: theme.space.gap,
      paddingHorizontal: theme.space.xs,
      borderBottomWidth: theme.hairline,
      borderBottomColor: theme.color.border,
    },
    taskIcon: { paddingTop: theme.space.xxs },
    taskBody: { flex: 1, minWidth: 0, gap: theme.space.xs },
    taskTitle: { ...theme.typography.section, color: theme.color.text },
    command: {
      ...theme.typography.codeCaption,
      color: theme.color.textSecondary,
    },
    stop: {
      paddingHorizontal: theme.space.sm,
      minWidth: 44,
      alignSelf: 'flex-start',
    },
    stopLabel: { ...theme.typography.caption, color: theme.color.danger },
    error: {
      ...theme.typography.caption,
      color: theme.color.danger,
      paddingVertical: theme.space.sm,
    },
    context: { padding: theme.space.sm },
    contextHeading: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      marginBottom: theme.space.md,
    },
    percent: { ...theme.typography.title, color: theme.color.text },
    track: {
      height: 6 * theme.scale,
      backgroundColor: theme.color.chipBg,
      borderRadius: theme.radius.pill,
      overflow: 'hidden',
    },
    fill: { height: '100%', borderRadius: theme.radius.pill },
    tokens: {
      ...theme.typography.title,
      color: theme.color.text,
      marginVertical: theme.space.md,
    },
    field: {
      gap: theme.space.xs,
      marginBottom: theme.space.md,
      paddingHorizontal: theme.space.xs,
    },
    fieldValue: { ...theme.typography.description, color: theme.color.text },
    fieldHeading: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.space.xs,
    },
    copy: {
      width: 28,
      height: 28,
      alignItems: 'center',
      justifyContent: 'center',
    },
  });

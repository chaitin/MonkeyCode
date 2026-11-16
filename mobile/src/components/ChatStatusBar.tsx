/** Conversation header metadata: project/branch, then independent status disclosures. */
import React from 'react';
import { StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import Svg, { Circle } from 'react-native-svg';
import type { SessionTask } from '@monkeyai/protocol';
import type { PlanEntry, TurnUsage } from '../types';
import {
  compactTaskStatus,
  contextOccupancy,
  runningTaskCount,
  workspaceLabel,
  showWorkspaceRow,
} from '../lib/chat-status';
import { openSheet, type ChatStatusSheetKind } from '../store/sheets';
import { t } from '../i18n';
import { HapticPressable } from '../ui/HapticPressable';
import { Icon, type IconName } from '../ui/Icon';
import { useStyles, useTheme } from '../ui/ThemeProvider';
import type { Theme } from '../ui/theme';

export function chatMetadataHeight(theme: Theme, showWorkspace = true): number {
  return (
    (showWorkspace ? Math.round(26 * theme.scale) : 0) +
    Math.round(32 * theme.scale)
  );
}

export function ContextRing({
  fraction,
  warning = false,
}: {
  fraction: number;
  warning?: boolean;
}) {
  const theme = useTheme();
  const size = Math.round(14 * theme.scale);
  const circumference = 2 * Math.PI * 5;
  return (
    <Svg width={size} height={size} viewBox="0 0 14 14" accessible={false}>
      <Circle
        cx={7}
        cy={7}
        r={5}
        fill="none"
        stroke={theme.color.borderStrong}
        strokeWidth={2}
      />
      {fraction > 0 ? (
        <Circle
          cx={7}
          cy={7}
          r={5}
          fill="none"
          stroke={warning ? theme.color.warning : theme.color.primary}
          strokeWidth={2}
          strokeDasharray={`${circumference * fraction} ${circumference}`}
          rotation={-90}
          origin="7,7"
        />
      ) : null}
    </Svg>
  );
}

export interface ChatStatusBarProps {
  machineId: string;
  sessionId: string;
  cwd?: string;
  branch: string | null;
  projectId?: string | null;
  projectName?: string | null;
  isDefaultWorkspace?: boolean;
  git?: boolean | null;
  plan: PlanEntry[];
  tasks: SessionTask[];
  usage: TurnUsage | null;
  statusText: string;
  tone: 'running' | 'idle' | 'error';
  syncing: boolean;
  waiting: boolean;
  connection?: { text: string; detail: string; retry(): Promise<void> };
}

export function ChatStatusBar({
  machineId,
  sessionId,
  cwd,
  branch,
  projectId,
  projectName,
  isDefaultWorkspace,
  git,
  plan,
  tasks,
  usage,
  statusText,
  tone,
  syncing,
  waiting,
  connection,
}: ChatStatusBarProps) {
  const theme = useTheme();
  const styles = useStyles(makeStyles);
  const { width } = useWindowDimensions();
  const compact = width < 360 * theme.scale;
  const done = plan.filter(entry => entry.status === 'completed').length;
  const taskCount = runningTaskCount(tasks);
  const context = contextOccupancy(usage);
  const location = workspaceLabel({
    cwd,
    projectId,
    projectName,
    isDefaultWorkspace,
  });
  const showWorkspace = showWorkspaceRow({
    projectId,
    isDefaultWorkspace,
    git,
  });
  const open = (kind: ChatStatusSheetKind) =>
    openSheet({ kind, machineId, sessionId, cwd });
  // tone 已经表达了三档语义，不必再解析 statusText 的中文前缀
  const compactStatus = compactTaskStatus(
    tone === 'running' ? 'running' : tone === 'error' ? 'interrupted' : 'completed',
  );
  const text =
    connection?.text ??
    (syncing
      ? t('chat.syncing')
      : waiting
      ? t('chat.awaitingConfirm')
      : tone === 'idle' && taskCount > 0
      ? t('chat.backgroundRunning')
      : compactStatus);
  const dotColor =
    connection || waiting
      ? theme.color.warning
      : syncing
      ? theme.color.textMuted
      : tone === 'error'
      ? theme.color.danger
      : tone === 'running' || taskCount > 0
      ? theme.color.warning
      : theme.color.success;
  const detail =
    connection?.detail ??
    (syncing
      ? t('chat.syncingStatus')
      : waiting
      ? t('chat.pendingConfirmations')
      : statusText);
  const metric = (
    kind: ChatStatusSheetKind,
    icon: IconName,
    label: string,
    accessibilityLabel: string,
    id: string,
  ) => (
    <HapticPressable
      testID={id}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityHint={t('c7.openDetails')}
      onPress={() => open(kind)}
      style={styles.metric}
    >
      {!compact ? (
        <Icon name={icon} size={14} color={theme.color.textMuted} />
      ) : null}
      <Text style={styles.caption}>{label}</Text>
      <Icon name="chevron-down" size={11} color={theme.color.textMuted} />
    </HapticPressable>
  );
  const stateContent = (
    <>
      <View style={[styles.dot, { backgroundColor: dotColor }]} />
      <Text
        numberOfLines={1}
        style={[styles.caption, connection && styles.warning]}
      >
        {text}
      </Text>
    </>
  );
  return (
    <View
      testID="chat-status-bar"
      style={[
        styles.root,
        { height: chatMetadataHeight(theme, showWorkspace) },
      ]}
    >
      {showWorkspace ? (
        <View testID="chat-project-row" style={styles.projectRow}>
          <HapticPressable
            testID="chat-project-name"
            accessibilityRole="button"
            accessibilityLabel={t('chat.workspaceLabel', {
              type: location.type,
              name: location.name,
            })}
            onPress={() => open('chat-workspace')}
            style={[styles.project, !branch && styles.projectFullWidth]}
          >
            <Icon
              name={location.icon}
              size={14}
              color={theme.color.textMuted}
            />
            <Text
              numberOfLines={1}
              ellipsizeMode="tail"
              style={[styles.caption, styles.name]}
            >
              {location.name}
            </Text>
          </HapticPressable>
          {branch ? (
            <HapticPressable
              testID="chat-branch-name"
              accessibilityRole="button"
              accessibilityLabel={t('chat.branchLabel', { branch })}
              onPress={() => open('chat-workspace')}
              style={styles.branch}
            >
              <Icon name="git-branch" size={14} color={theme.color.textMuted} />
              <Text
                numberOfLines={1}
                ellipsizeMode="tail"
                style={[styles.caption, styles.name, styles.branchName]}
              >
                {branch}
              </Text>
            </HapticPressable>
          ) : null}
        </View>
      ) : null}
      <View testID="chat-status-row" style={styles.statusRow}>
        {connection ? (
          <HapticPressable
            testID="chat-connection-status"
            accessibilityRole="button"
            accessibilityLabel={t('chat.reconnectWith', {
              text: connection.text,
            })}
            accessibilityHint={connection.detail}
            onPress={() => {
              connection.retry().catch(() => undefined);
            }}
            style={styles.state}
          >
            {stateContent}
          </HapticPressable>
        ) : (
          <View
            accessible
            accessibilityRole="text"
            accessibilityLabel={detail}
            style={styles.state}
          >
            {stateContent}
          </View>
        )}
        {plan.length
          ? metric(
              'chat-plan',
              'list-checks',
              t('chat.planProgressShort', { done, total: plan.length }),
              t('chat.expandPlan', { done, total: plan.length }),
              'chat-plan-open',
            )
          : null}
        {taskCount
          ? metric(
              'chat-tasks',
              'layers',
              t('chat.backgroundCount', { count: taskCount }),
              t('chat.expandBackground', { count: taskCount }),
              'chat-background-open',
            )
          : null}
        <HapticPressable
          testID="chat-context-open"
          accessibilityRole="button"
          accessibilityLabel={
            context
              ? t('chat.viewContextPercent', { percent: context.percent })
              : t('chat.viewContextUnknown')
          }
          onPress={() => open('chat-context')}
          style={styles.metric}
        >
          <ContextRing
            fraction={context?.fraction ?? 0}
            warning={(context?.percent ?? 0) >= 80}
          />
          <Text style={styles.caption}>
            {context ? `${context.percent}%` : '—'}
          </Text>
          <Icon name="chevron-down" size={11} color={theme.color.textMuted} />
        </HapticPressable>
      </View>
    </View>
  );
}

const makeStyles = (theme: Theme) =>
  StyleSheet.create({
    root: {
      height: chatMetadataHeight(theme),
      paddingHorizontal: theme.space.lg,
    },
    projectRow: {
      height: Math.round(26 * theme.scale),
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
    },
    project: {
      maxWidth: '48%',
      minWidth: 0,
      flexShrink: 1,
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.space.xs,
      height: '100%',
    },
    branch: {
      maxWidth: '48%',
      minWidth: 0,
      flexShrink: 1,
      marginLeft: 'auto',
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'flex-end',
      gap: theme.space.xs,
      height: '100%',
    },
    projectFullWidth: { maxWidth: '100%', flexGrow: 1 },
    name: { flexShrink: 1, minWidth: 0 },
    branchName: { textAlign: 'right' },
    statusRow: {
      flex: 1,
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.space.sm,
    },
    state: {
      flex: 1,
      minWidth: 0,
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.space.xs,
      height: '100%',
    },
    metric: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.space.xs,
      height: '100%',
      flexShrink: 0,
    },
    caption: { ...theme.typography.caption, color: theme.color.textMuted },
    warning: { color: theme.color.warning },
    dot: {
      width: 5 * theme.scale,
      height: 5 * theme.scale,
      borderRadius: theme.radius.pill,
    },
  });

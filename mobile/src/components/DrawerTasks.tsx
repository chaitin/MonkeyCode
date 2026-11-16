import { SettingsListGroup } from '../ui/settings/controls';
/** Project and ordinary tasks share the live session cache; no execution state is invented. */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Keyboard,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useProjects } from '../store/projects';
import { useSessions } from '../store/sessions';
import { useTaskAttention } from '../store/attention';
import { useTaskUnread } from '../store/reply-alerts';
import { archiveScopeFor } from '../store/devices';
import { useUI } from '../store/ui';
import { useMotionReduced } from '../ui/motion';
import { DrawerTaskSearch } from './DrawerTaskSearch';
import {
  enterSelection,
  syncSelectionTargets,
  toggleSelection,
  useSessionSelection,
} from '../store/selection';
import {
  projectDisplayName,
  sessionBelongsToProject,
  sessionsOfProject,
} from '../lib/project-tasks';
import {
  groupSessionsByDay,
  pinnedSessions,
  unpinnedSessions,
} from '../lib/session-groups';
import { relativeTime } from '../lib/time';
import { HapticPressable } from '../ui/HapticPressable';
import { Icon } from '../ui/Icon';
import { useStyles, useTheme } from '../ui/ThemeProvider';
import type { Theme } from '../ui/theme';
import type { SessionSummary } from '../types';
import { sessionTitle, STATUS_TEXT } from './SessionRow';
import { t } from '../i18n';

/** 侧栏状态点使用语义色；待确认优先，未读不改变执行状态颜色。 */
export function taskStatusDotColor(
  status: SessionSummary['status'],
  attention: boolean,
  theme: Theme,
): string {
  if (attention || status === 'running') return theme.color.primary;
  switch (status) {
    case 'idle':
      return theme.color.success;
    case 'interrupted':
      return theme.color.warning;
    case 'error':
      return theme.color.danger;
    default:
      return theme.color.textMuted;
  }
}

export function DrawerTasks({
  machineId,
  activeSessionId,
  onOpenSession,
}: {
  machineId: string;
  activeSessionId?: string;
  onOpenSession(id: string, cwd: string, title?: string): void;
}) {
  const theme = useTheme();
  const styles = useStyles(makeStyles);
  const {
    sessions: allSessions,
    loading,
    error,
    offline,
    fromCache,
    refresh,
  } = useSessions(machineId);
  const sessions = useMemo(
    // 子会话不进列表：搜索、选择、项目分组都以这一份为准
    () => allSessions.filter(item => !item.archivedAt && !item.parent),
    [allSessions],
  );
  /*
    置顶任务跨项目单列在最前，其余分组只看 unpinned：同一条会话只能出现一次。
    桌面端侧栏也按这个口径分层，项目文件夹里不会再重复画出置顶行。
  */
  const pinned = useMemo(() => pinnedSessions(sessions), [sessions]);
  const unpinned = useMemo(() => unpinnedSessions(sessions), [sessions]);
  const {
    projects,
    loading: loadingProjects,
    error: projectsError,
    refresh: refreshProjects,
  } = useProjects(machineId);
  const waiting = useTaskAttention(machineId);
  /*
    有新回复的任务在侧栏里加重显示（T22）。

    读的是 ReplyBanner 广播出来的共享集合，与标题红点同源；
    这里不自己算未读，否则两处口径一旦分叉，红亮点起来而列表没变、
    或者反过来，都很难解释给用户听。
  */
  const unread = useTaskUnread(machineId);
  const selection = useSessionSelection();
  /*
    项目的展开 / 收起是持久化偏好，按「服务器 + 账号 + 设备」隔离：
    项目 id 只在同一台设备上唯一，换账号或换设备后沿用别人的状态会串值。
    拿不到 scope（还没登录 / 设备为空）时只退回内存键，不落盘。
  */
  const { drawerProjectsCollapsed, setDrawerProjectCollapsed } = useUI();
  const scope = archiveScopeFor(machineId) ?? `device:${machineId}`;
  const collapsed = drawerProjectsCollapsed[scope] ?? {};
  const toggleProject = useCallback(
    (projectId: string, next: boolean) => {
      setDrawerProjectCollapsed(scope, projectId, next);
    },
    [scope, setDrawerProjectCollapsed],
  );
  const motionReduced = useMotionReduced();
  const scroll = useRef<ScrollView>(null);
  const content = useRef<View>(null);
  const taskNodes = useRef(new Map<string, View>());
  const pendingLocation = useRef<string | undefined>(undefined);
  const [location, setLocation] = useState<{ id: string } | null>(null);
  const searchTasks = useMemo(
    () =>
      sessions.map(item => {
        const project = projects.find(entry =>
          sessionBelongsToProject(item, entry),
        );
        return {
          id: item.sessionId,
          title: sessionTitle(item),
          group: project ? projectDisplayName(project) : t('comp.normalTask'),
        };
      }),
    [projects, sessions],
  );
  const scrollToLocation = useCallback(() => {
    const id = pendingLocation.current;
    const node = id ? taskNodes.current.get(id) : undefined;
    if (!id || !node || !content.current) return;
    node.measureLayout(content.current, (_x, y) => {
      if (pendingLocation.current !== id) return;
      scroll.current?.scrollTo({
        y: Math.max(0, y - theme.space.sm),
        animated: !motionReduced,
      });
      pendingLocation.current = undefined;
    });
  }, [motionReduced, theme.space.sm]);
  useEffect(() => {
    if (!location) return;
    const frame = requestAnimationFrame(scrollToLocation);
    const timer = setTimeout(() => setLocation(null), 2500);
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(timer);
    };
  }, [location, scrollToLocation]);
  const locate = (id: string) => {
    const item = sessions.find(task => task.sessionId === id);
    if (!item) return;
    const project = projects.find(entry =>
      sessionBelongsToProject(item, entry),
    );
    if (project) toggleProject(project.id, false);
    pendingLocation.current = id;
    setLocation({ id });
  };
  const ordinary = useMemo(
    () =>
      unpinned.filter(
        item =>
          !projects.some(project => sessionBelongsToProject(item, project)),
      ),
    [projects, unpinned],
  );
  /*
    普通任务再按时间分组：今天 / 昨天 / 本周 / 上周 / 这个月 / 很久以前。
    空组不出现（groupSessionsByDay 已经过滤），所以没有任何普通任务时
    这一整块连标题都不画。
  */
  const ordinaryGroups = useMemo(
    () => groupSessionsByDay(ordinary),
    [ordinary],
  );
  useEffect(() => {
    const ids = sessions.map(item => item.sessionId);
    syncSelectionTargets(ids, ids);
  }, [sessions]);
  const renderTask = (item: SessionSummary) => {
    /*
      当前打开的任务不再标「等你确认」和「未读」：用户就在那个对话里，
      审批卡片和最新一轮正文都在眼前，列表再标一次只是噪音。

      底层状态不动——审批还在等回答、未读游标照旧，只是这一行的展示按
      「已经到过」处理。切走之后如果仍未读/未确认，标注会自然回来。
    */
    const isOpen = activeSessionId === item.sessionId;
    /*
      两个来源合并：本地集合（打开过这条会话时的实时状态）和摘要字段
      （runtime 直接给的，冷启动、从没打开过也能知道）。任一成立就算等确认。
    */
    const pending = item.pendingInteraction;
    const attention =
      !isOpen && (waiting.has(item.sessionId) || Boolean(pending));
    const hasUnread = !isOpen && unread.has(item.sessionId);
    const selected = selection.ids.includes(item.sessionId);
    return (
      <View
        key={item.sessionId}
        ref={node => {
          if (node) taskNodes.current.set(item.sessionId, node);
          else taskNodes.current.delete(item.sessionId);
        }}
        testID={`drawer-task-target-${item.sessionId}`}
        collapsable={false}
        onLayout={scrollToLocation}
      >
        <SettingsListGroup.Item
          testID={`drawer-task-${item.sessionId}`}
          accessibilityRole="button"
          accessibilityLabel={`${sessionTitle(item)}，${
            attention ? t('home.awaitingConfirm') : STATUS_TEXT[item.status]
          }${hasUnread ? t('comp.newReply') : ''}`}
          accessibilityState={{
            selected: selection.active
              ? selected
              : activeSessionId === item.sessionId,
          }}
          onLongPress={() => enterSelection(item.sessionId)}
          onPress={() =>
            selection.active
              ? toggleSelection(item.sessionId)
              : onOpenSession(item.sessionId, item.cwd, sessionTitle(item))
          }
          style={({ pressed }) => [
            styles.task,
            activeSessionId === item.sessionId && styles.active,
            location?.id === item.sessionId && styles.located,
            attention && styles.attention,
            !attention && hasUnread && styles.unread,
            (pressed || selected) && styles.active,
          ]}
        >
          {selection.active ? (
            <Icon
              name={selected ? 'check' : 'dot'}
              size={15}
              color={theme.color.primary}
            />
          ) : null}
          <SettingsListGroup.ItemContent style={styles.taskBody}>
            <SettingsListGroup.ItemTitle
              numberOfLines={2}
              style={[
                styles.taskTitle,
                attention && styles.attentionText,
                !attention && hasUnread && styles.unreadTitle,
              ]}
            >
              {sessionTitle(item)}
            </SettingsListGroup.ItemTitle>
            <View style={styles.meta}>
              <View
                style={[
                  styles.dot,
                  {
                    backgroundColor: taskStatusDotColor(
                      item.status,
                      attention,
                      theme,
                    ),
                  },
                ]}
              />
              <SettingsListGroup.ItemDescription
                style={[
                  styles.taskMeta,
                  attention && styles.attentionText,
                  !attention && hasUnread && styles.unreadMeta,
                ]}
              >
                {attention ? t('home.awaitingConfirm') : STATUS_TEXT[item.status]()}
              </SettingsListGroup.ItemDescription>
              <Text
                style={[
                  styles.taskMeta,
                  !attention && hasUnread && styles.unreadMeta,
                ]}
              >
                · {relativeTime(item.updatedAt)}
              </Text>
              {!attention && hasUnread ? (
                <Text style={[styles.taskMeta, styles.unreadMeta]}>
                  {t('comp.dotUnread')}
                </Text>
              ) : null}
            </View>
          </SettingsListGroup.ItemContent>
          {/*
            需要你确认的任务在行右放一颗问号：底色与行背景一致，只有圆环是主色，
            读起来像从行里挖出来的一块，比再写一行黄字更抓眼。
          */}
          {attention ? (
            <View testID="drawer-task-question" style={styles.questionBadge}>
              <Icon
                name="question"
                size={16}
                strokeWidth={2.2}
                color={theme.color.selected}
              />
            </View>
          ) : null}
        </SettingsListGroup.Item>
      </View>
    );
  };
  return (
    <View style={styles.root}>
      {!selection.active ? (
        <View style={styles.search}>
          <DrawerTaskSearch
            key={machineId}
            tasks={searchTasks}
            loading={loading}
            error={error?.message}
            onLocate={locate}
          />
        </View>
      ) : null}
      <ScrollView
        ref={scroll}
        testID="drawer-task-list"
        style={styles.scroll}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        onTouchStart={Keyboard.dismiss}
        contentContainerStyle={styles.content}
        refreshControl={
          <RefreshControl
            refreshing={loading && sessions.length > 0}
            onRefresh={() => {
              refresh().catch(() => undefined);
              refreshProjects().catch(() => undefined);
            }}
            tintColor={theme.color.textMuted}
          />
        }
      >
        <View
          ref={content}
          collapsable={false}
          testID="drawer-task-content"
          onLayout={scrollToLocation}
        >
          {offline || fromCache ? (
            <Text style={styles.notice}>
              {fromCache
                ? t('comp.showingCache')
                : t('comp.deviceUnreachable')}
            </Text>
          ) : null}
          {error ? (
            <HapticPressable
              onPress={() => refresh().catch(() => undefined)}
              style={styles.retry}
            >
              <Text style={styles.notice}>
                {error.message}
                {t('vx.retrySuffix')}
              </Text>
            </HapticPressable>
          ) : null}
          {/*
            置顶跨项目排最前，与桌面端侧栏一致。
            没有置顶任务时整块不画，避免出现一个空标题。
          */}
          {pinned.length ? (
            <View testID="drawer-pinned-group">
              <View style={styles.section}>
                <Text style={[styles.sectionTitle, styles.sectionTitleStrong]}>
                  {t('vx.pinned')}
                </Text>
              </View>
              {pinned.map(renderTask)}
            </View>
          ) : null}
          <View style={styles.section}>
            <Text style={[styles.sectionTitle, styles.sectionTitleStrong]}>
              {t('vx.projectsGroup')}
            </Text>
          </View>
          {loadingProjects && !projects.length ? (
            <ActivityIndicator size="small" color={theme.color.textMuted} />
          ) : null}
          {projectsError ? (
            <HapticPressable
              onPress={() => refreshProjects().catch(() => undefined)}
            >
              <Text style={styles.notice}>{t('comp.projectsLoadFailed')}</Text>
            </HapticPressable>
          ) : null}
          {projects.map(project => {
            const tasks = sessionsOfProject(unpinned, project),
              open = !collapsed[project.id];
            return (
              <View key={project.id} style={styles.project}>
                <HapticPressable
                  testID={`drawer-project-${project.id}`}
                  accessibilityRole="button"
                  accessibilityState={{ expanded: open }}
                  onPress={() => toggleProject(project.id, open)}
                  style={styles.folder}
                >
                  <Icon name="folder" size={16} color={theme.color.textMuted} />
                  <Text numberOfLines={1} style={styles.folderName}>
                    {projectDisplayName(project)}
                  </Text>
                  <Text style={styles.metaText}>{tasks.length}</Text>
                  <Icon
                    name={open ? 'chevron-down' : 'chevron-right'}
                    size={12}
                    color={theme.color.textMuted}
                  />
                </HapticPressable>
                {open ? (
                  <View style={styles.nested}>
                    {tasks.length ? (
                      tasks.map(renderTask)
                    ) : (
                      <Text style={styles.empty}>{t('comp.noTasks')}</Text>
                    )}
                  </View>
                ) : null}
              </View>
            );
          })}
          {!projects.length && !loadingProjects && !projectsError ? (
            <Text style={styles.empty}>{t('comp.noProjects')}</Text>
          ) : null}
          {/*
            普通任务按时间分组，组标题只在有任务时出现；因此这里不再有
            单独的「普通任务」总标题，也没有「暂无普通任务」空态——
            没有普通任务时整块不画，与「有满足条件的任务才显示分组」一致。
          */}
          {ordinaryGroups.map(group => (
            <View key={group.kind} testID={`drawer-group-${group.kind}`}>
              <View style={styles.section}>
                <Text style={[styles.sectionTitle, styles.sectionTitleStrong]}>
                  {group.title()}
                </Text>
              </View>
              {group.sessions.map(renderTask)}
            </View>
          ))}
          {loading && !sessions.length ? (
            <ActivityIndicator size="small" color={theme.color.textMuted} />
          ) : null}
        </View>
      </ScrollView>
    </View>
  );
}
const makeStyles = (theme: Theme) =>
  StyleSheet.create({
    root: { flex: 1 },
    search: {
      marginHorizontal: theme.space.md,
      marginTop: theme.space.sm,
      marginBottom: theme.space.xs,
    },
    scroll: { flex: 1 },
    content: {
      paddingHorizontal: theme.space.gap,
      paddingBottom: theme.space.md,
    },
    section: {
      minHeight: 40,
      marginTop: theme.space.xs,
      paddingHorizontal: theme.space.sm,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
    },
    sectionTitle: {
      ...theme.typography.section,
      color: theme.color.textMuted,
    },
    /*
      分组行（项目 / 今天 / 昨天…）统一加粗。

      typography.section 本身是 600，但在 Android 的默认字重映射里 600
      往往落到常规字形；改用 700 的角色才会真的渲染成粗体。
    */
    sectionTitleStrong: { ...theme.typography.sectionStrong },
    project: { marginBottom: theme.space.xs },
    folder: {
      minHeight: 44,
      paddingHorizontal: theme.space.sm,
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.space.sm,
    },
    folderName: {
      flex: 1,
      ...theme.typography.listTitle,
      color: theme.color.text,
    },
    nested: { paddingLeft: theme.space.gap },
    task: {
      minHeight: 52,
      borderRadius: theme.radius.lg,
      paddingHorizontal: theme.space.sm,
      paddingVertical: theme.space.sm - theme.space.xxs,
      marginBottom: theme.space.sm,
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.space.sm,
    },
    taskBody: { flex: 1 },
    taskTitle: {
      ...theme.typography.sidebarTaskTitle,
      color: theme.color.text,
    },
    meta: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.space.xs,
      marginTop: theme.space.xxs,
    },
    metaText: {
      ...theme.typography.caption,
      color: theme.color.textMuted,
    },
    taskMeta: {
      ...theme.typography.sidebarTaskMeta,
      color: theme.color.textMuted,
    },
    dot: { width: 4, height: 4, borderRadius: 2 },
    active: { backgroundColor: theme.color.bgPressed },
    located: { backgroundColor: theme.color.selected },
    /* 等你确认与「已完成」共用同一块高亮底，区别只在行右那颗问号 */
    attention: { backgroundColor: theme.color.selected },
    attentionText: { color: theme.color.primary },
    /*
      实心主色圆 + 与整行底色同色的问号：问号看起来是从圆里挖空的，
      不引入第二种文字色，也就不用管深浅主题下的对比度。
    */
    questionBadge: {
      width: 28,
      height: 28,
      borderRadius: 14,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: theme.color.primary,
    },
    /* 未读用主色的淡底 + 主色标题：比「等你确认」的黄色更轻，但扫一眼能挑出来 */
    unread: { backgroundColor: theme.color.selected },
    unreadTitle: { color: theme.color.primary },
    /* 未读时第二行整体跟着标题走主色，并补一个「未读」标签，光有底色不够明确 */
    unreadMeta: { color: theme.color.primary },
    empty: {
      padding: theme.space.sm,
      ...theme.typography.description,
      color: theme.color.textMuted,
    },
    notice: {
      ...theme.typography.description,
      color: theme.color.textMuted,
      margin: theme.space.sm,
    },
    retry: { minHeight: 44 },
  });

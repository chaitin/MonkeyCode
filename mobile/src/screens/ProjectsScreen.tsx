/**
 * [INPUT]: 依赖 store/projects 与 store/sessions、lib/project-tasks 的归属与统计、主题 token。
 * [OUTPUT]: 项目页（原型 16L）：项目胶囊选择、当前项目概览卡、项目任务列表。
 * [POS]: 主界面第二个 Tab 的内容区；大标题与底部胶囊由 App 渲染，这里只画滚动内容。
 * [PROTOCOL]: 一个项目可以关联多个目录（`project.directories`）：
 *            归属判断走 `sessionsOfProject()`，不要在页面里写 `session.cwd === project.cwd`。
 *            选中项由 App 持有（新建任务要用），页面只在列表变化时校正。
 */

import React, { useCallback, useEffect, useMemo, useRef } from 'react';
import {
  ActivityIndicator,
  Animated,
  type FlatList,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { HapticPressable } from '../ui/HapticPressable';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import type { Project } from '../api/projects';
import {
  isProjectUsable,
  projectDirectoryLabel,
  projectDisplayName,
  projectTaskStats,
  sessionsOfProject,
} from '../lib/project-tasks';
import type { SessionSummary } from '../types';
import { useSessions } from '../store/sessions';
import { useProjects } from '../store/projects';
import { SessionRow, sessionTitle } from '../components/SessionRow';
import { tabScrollY, registerTabScrollToTop } from '../ui/home-scroll';
import { Icon } from '../ui/Icon';
import { dockInset, type Theme } from '../ui/theme';
import { useStyles, useTheme } from '../ui/ThemeProvider';
import { t } from '../i18n';

export interface ProjectsScreenProps {
  machineId: string;
  /** 当前选中的项目 id；null 表示还没选 */
  selectedProjectId: string | null;
  /** 选中项目时把完整对象交给 App：新建任务要带 projectId 与目录 */
  onSelectProject(project: Project): void;
  onOpenSession(sessionId: string, cwd: string, title?: string): void;
  /** 打开项目管理页（右上「管理」与空态按钮共用） */
  onOpenManage(): void;
}

/** 项目胶囊：名称 + 任务数，当前项反白。 */
function ProjectChip({
  project,
  count,
  active,
  onPress,
}: {
  project: Project;
  count: number;
  active: boolean;
  onPress(): void;
}): React.JSX.Element {
  const styles = useStyles(makeStyles);
  const theme = useTheme();
  const label = projectDisplayName(project);

  return (
    <HapticPressable
      testID={`projects-chip-${project.id}`}
      accessibilityRole="tab"
      accessibilityState={{ selected: active }}
      accessibilityLabel={t('proj.labelCount', { label, count })}
      onPress={onPress}
      style={({ pressed }) => [
        styles.chip,
        active && styles.chipActive,
        pressed && !active && styles.chipPressed,
      ]}
    >
      <Text
        numberOfLines={1}
        style={[styles.chipName, active && styles.chipNameActive]}
      >
        {label}
      </Text>
      <Text style={[styles.chipCount, active && styles.chipCountActive]}>
        {count}
      </Text>
      {project.missing ? (
        <Icon
          name="close"
          size={10}
          color={active ? theme.color.primaryForeground : theme.color.danger}
          strokeWidth={2}
        />
      ) : null}
    </HapticPressable>
  );
}

/** 概览卡里的四个数字；顺序与原型一致。 */
function ProjectStats({
  project,
  sessions,
}: {
  project: Project;
  sessions: readonly SessionSummary[];
}): React.JSX.Element {
  const styles = useStyles(makeStyles);
  const list = useMemo(
    () => sessionsOfProject(sessions, project),
    [sessions, project],
  );
  const stats = useMemo(() => projectTaskStats(list), [list]);

  const cells = [
    { value: stats.total, label: t('proj.allTasks') },
    { value: stats.running, label: t('proj.running') },
    { value: stats.done, label: t('proj.completed') },
    { value: stats.interrupted, label: t('proj.interrupted') },
  ];

  return (
    <View style={styles.stats} testID="projects-stats">
      {cells.map((cell, index) => (
        <View
          key={cell.label}
          style={[styles.stat, index > 0 && styles.statDivider]}
        >
          <Text style={styles.statValue}>{cell.value}</Text>
          <Text style={styles.statLabel}>{cell.label}</Text>
        </View>
      ))}
    </View>
  );
}

/** 当前项目概览：名称、目录摘要、四档统计。 */
function ProjectCard({
  project,
  sessions,
}: {
  project: Project;
  sessions: readonly SessionSummary[];
}): React.JSX.Element {
  const styles = useStyles(makeStyles);
  const theme = useTheme();

  return (
    <View style={styles.card} testID="projects-overview">
      <View style={styles.cardHead}>
        <View style={styles.cardIcon}>
          <Icon name="folder" size={17} color={theme.color.textSecondary} />
        </View>
        <View style={styles.cardMeta}>
          <Text numberOfLines={1} style={styles.cardName}>
            {projectDisplayName(project)}
          </Text>
          {/*
            多目录项目在这里给「N 个目录 · 首目录」一行摘要，
            完整列表在项目管理页展开；单目录时就是普通路径。
          */}
          <Text numberOfLines={1} style={styles.cardPath}>
            {projectDirectoryLabel(project)}
          </Text>
        </View>
        {!isProjectUsable(project) ? (
          <Text style={styles.missingTag}>{t('proj.dirMissing')}</Text>
        ) : null}
      </View>
      <ProjectStats project={project} sessions={sessions} />
    </View>
  );
}

export function ProjectsScreen({
  machineId,
  selectedProjectId,
  onSelectProject,
  onOpenSession,
  onOpenManage,
}: ProjectsScreenProps): React.JSX.Element {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const styles = useStyles(makeStyles);

  const {
    projects,
    loading: projectsLoading,
    error: projectsError,
    refresh: refreshProjects,
  } = useProjects(machineId);
  const {
    sessions,
    loading: sessionsLoading,
    refresh: refreshSessions,
  } = useSessions(machineId);

  /*
    选中项校正。

    项目可能在桌面端被删掉，或者这是第一次进来：只要当前 id 不在列表里，
    就落到第一个项目。列表为空时上报 null 的语义由 App 决定，这里不主动清。
  */
  const current = useMemo(
    () =>
      projects.find(project => project.id === selectedProjectId) ??
      projects[0] ??
      null,
    [projects, selectedProjectId],
  );

  const reported = useRef<string | null>(null);
  useEffect(() => {
    if (!current) {
      reported.current = null;
      return;
    }
    if (reported.current === current.id && selectedProjectId === current.id)
      return;
    reported.current = current.id;
    if (selectedProjectId !== current.id) onSelectProject(current);
  }, [current, selectedProjectId, onSelectProject]);

  /** 项目下的任务，按更新时间倒序：最近动过的排前面。 */
  const tasks = useMemo(() => {
    if (!current) return [];
    return sessionsOfProject(sessions, current).sort(
      (left, right) =>
        (Date.parse(right.updatedAt) || 0) - (Date.parse(left.updatedAt) || 0),
    );
  }, [sessions, current]);

  const refresh = useCallback(() => {
    refreshProjects().catch(() => undefined);
    refreshSessions().catch(() => undefined);
  }, [refreshProjects, refreshSessions]);

  const loading = (projectsLoading || sessionsLoading) && projects.length === 0;

  /** 点当前 tab 时真正滚回顶部；只归零滚动量会让标题浮在内容中间。 */
  const listRef = useRef<FlatList<SessionSummary>>(null);
  useEffect(
    () =>
      registerTabScrollToTop('projects', () => {
        listRef.current?.scrollToOffset({ offset: 0, animated: true });
      }),
    [],
  );

  const header = (
    <View>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.chips}
        style={styles.chipsWrap}
        testID="projects-chips"
      >
        {projects.map(project => (
          <ProjectChip
            key={project.id}
            project={project}
            /*
              胶囊上的数字是该项目下的任务数：与概览卡同一口径，
              不在页面里各算一套。
            */
            count={sessionsOfProject(sessions, project).length}
            active={project.id === current?.id}
            onPress={() => onSelectProject(project)}
          />
        ))}
        <HapticPressable
          testID="projects-add-chip"
          accessibilityRole="button"
          accessibilityLabel={t('vx.addProject')}
          onPress={onOpenManage}
          style={({ pressed }) => [
            styles.addChip,
            pressed && styles.addChipPressed,
          ]}
        >
          <Icon
            name="plus"
            size={14}
            color={theme.color.textMuted}
            strokeWidth={2}
          />
        </HapticPressable>
      </ScrollView>

      {current ? <ProjectCard project={current} sessions={sessions} /> : null}

      {current ? (
        <View style={styles.sectionHead}>
          <Text style={styles.sectionTitle}>{t('proj.projectTasks')}</Text>
          <Text style={styles.sectionCount}>{tasks.length}</Text>
        </View>
      ) : null}
    </View>
  );

  const empty = (
    <View style={styles.empty} testID="projects-empty">
      <View style={styles.emptyIcon}>
        <Icon name="folder" size={17} color={theme.color.textMuted} />
      </View>
      <Text style={styles.emptyTitle}>
        {projectsError ? t('proj.loadFailed') : t('proj.empty')}
      </Text>
      <Text style={styles.emptyText}>
        {projectsError
          ? projectsError.message
          : t('proj.hint')}
      </Text>
      <HapticPressable
        accessibilityRole="button"
        testID={projectsError ? 'projects-retry' : 'projects-empty-manage'}
        onPress={() =>
          projectsError
            ? refreshProjects().catch(() => undefined)
            : onOpenManage()
        }
        style={({ pressed }) => [
          styles.emptyButton,
          pressed && styles.emptyButtonPressed,
        ]}
      >
        <Text style={styles.emptyButtonText}>
          {projectsError ? t('proj.retry') : t('proj.manage')}
        </Text>
      </HapticPressable>
    </View>
  );

  return (
    <View style={styles.screen}>
      {loading ? (
        <View style={styles.loading} testID="projects-loading">
          <ActivityIndicator color={theme.color.textMuted} />
          <Text style={styles.loadingText}>{t('proj.loading')}</Text>
        </View>
      ) : projects.length === 0 ? (
        <View
          style={{
            paddingTop: insets.top + theme.navHeight + theme.titleBlock,
          }}
        >
          {empty}
        </View>
      ) : (
        <Animated.FlatList
          testID="projects-list"
          ref={listRef}
          data={tasks}
          keyExtractor={item => item.sessionId}
          style={styles.list}
          onScroll={Animated.event(
            [{ nativeEvent: { contentOffset: { y: tabScrollY('projects') } } }],
            { useNativeDriver: true },
          )}
          scrollEventThrottle={16}
          ListHeaderComponent={header}
          ListEmptyComponent={
            <View style={styles.taskEmpty} testID="projects-task-empty">
              <Text style={styles.taskEmptyTitle}>
                {t('proj.noTasks')}
              </Text>
              <Text style={styles.taskEmptyText}>
                {t('vx.emptyProjectHint')}
              </Text>
            </View>
          }
          contentContainerStyle={[
            styles.listContent,
            {
              paddingTop: insets.top + theme.navHeight + theme.titleBlock + 12,
            },
          ]}
          refreshControl={
            <RefreshControl
              refreshing={projectsLoading || sessionsLoading}
              onRefresh={refresh}
              tintColor={theme.color.textMuted}
            />
          }
          renderItem={({ item, index }) => (
            <View
              style={[styles.taskCard, index === 0 && styles.taskCardFirst]}
            >
              <SessionRow
                item={item}
                divider={index > 0}
                selecting={false}
                selected={false}
                showProject={false}
                onPress={() =>
                  onOpenSession(item.sessionId, item.cwd, sessionTitle(item))
                }
              />
            </View>
          )}
        />
      )}
    </View>
  );
}

const makeStyles = (theme: Theme) =>
  StyleSheet.create({
    screen: { flex: 1, backgroundColor: theme.color.bg },
    list: { flex: 1 },
    listContent: {
      paddingHorizontal: theme.gutter,
      paddingBottom: dockInset + theme.space.sm,
    },

    /* 项目胶囊：横向滚动，右端留出渐隐前的呼吸 */
    chipsWrap: { marginHorizontal: -theme.gutter },
    chips: {
      gap: theme.space.sm,
      paddingHorizontal: theme.gutter,
      paddingVertical: theme.space.xs,
      paddingRight: theme.gutter + theme.space.lg,
    },
    chip: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      height: 34,
      maxWidth: 220,
      paddingHorizontal: theme.space.gap,
      borderRadius: theme.radius.pill,
      backgroundColor: theme.color.card,
    },
    chipPressed: { backgroundColor: theme.color.cardPressed },
    chipActive: { backgroundColor: theme.color.primary },
    chipName: {
      flexShrink: 1,
      ...theme.typography.description,
      color: theme.color.textSecondary,
    },
    chipNameActive: {
      color: theme.color.primaryForeground,
      ...theme.typography.emphasis,
    },
    chipCount: {
      ...theme.typography.caption,
      color: theme.color.textFaint,
    },
    chipCountActive: { color: theme.color.primaryForeground, opacity: 0.62 },
    addChip: {
      width: 34,
      height: 34,
      borderRadius: theme.radius.pill,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: theme.color.bgSubtle,
      borderWidth: theme.hairline,
      borderColor: theme.color.border,
    },
    addChipPressed: { backgroundColor: theme.color.bgPressed },

    /* 概览卡 */
    card: {
      marginTop: theme.space.gap,
      paddingHorizontal: theme.space.gap + 3,
      paddingTop: theme.space.gap + 3,
      paddingBottom: theme.space.gap + 1,
      borderRadius: theme.radius.card,
      backgroundColor: theme.color.card,
    },
    cardHead: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      gap: theme.space.sm + 2,
    },
    cardIcon: {
      width: 34,
      height: 34,
      marginTop: 1,
      borderRadius: 11,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: theme.color.chipBg,
    },
    cardMeta: { flex: 1, minWidth: 0 },
    cardName: {
      ...theme.typography.listTitle,
      color: theme.color.text,
    },
    cardPath: {
      marginTop: 2,
      ...theme.typography.codeCaption,
      color: theme.color.textMuted,
    },
    missingTag: {
      ...theme.typography.caption,
      color: theme.color.danger,
    },

    stats: {
      flexDirection: 'row',
      marginTop: theme.space.gap + 1,
      paddingTop: theme.space.gap,
      borderTopWidth: 0,
      borderTopColor: theme.color.border,
    },
    stat: { flex: 1, minWidth: 0, gap: 2 },
    statDivider: {
      paddingLeft: theme.space.gap,
      borderLeftWidth: 0,
      borderLeftColor: theme.color.border,
    },
    statValue: {
      ...theme.typography.navigation,
      color: theme.color.text,
    },
    statLabel: {
      ...theme.typography.caption,
      color: theme.color.textMuted,
    },

    /* 组头 */
    sectionHead: {
      flexDirection: 'row',
      alignItems: 'baseline',
      justifyContent: 'space-between',
      paddingTop: theme.space.md,
      paddingBottom: theme.space.sm - 2,
    },
    sectionTitle: {
      ...theme.typography.section,
      color: theme.color.textMuted,
    },
    sectionCount: {
      ...theme.typography.caption,
      color: theme.color.textFaint,
    },

    /*
      任务卡：每行单独一层圆角容器。

      FlatList 的行彼此独立，不能像任务页那样「一组一张卡」；
      用相邻行圆角收口会破坏虚拟化的回收，这里让每行自己成卡，
      行间距 8，扫视时反而更像「一条任务一块」。
    */
    taskCard: {
      marginTop: theme.space.sm,
      borderRadius: theme.radius.card,
      backgroundColor: theme.color.card,
      overflow: 'hidden',
    },
    taskCardFirst: { marginTop: 0 },

    taskEmpty: {
      marginTop: theme.space.md,
      paddingVertical: theme.space.lg,
      alignItems: 'center',
    },
    taskEmptyTitle: {
      ...theme.typography.listTitle,
      color: theme.color.text,
    },
    taskEmptyText: {
      marginTop: theme.space.xs,
      ...theme.typography.description,
      color: theme.color.textMuted,
    },

    loading: { flex: 1, alignItems: 'center', justifyContent: 'center' },
    loadingText: {
      marginTop: theme.space.sm,
      ...theme.typography.description,
      color: theme.color.textMuted,
    },

    /* 空态 */
    empty: {
      alignItems: 'center',
      paddingHorizontal: theme.gutter,
      paddingTop: theme.space.xl,
    },
    emptyIcon: {
      width: 38,
      height: 38,
      marginBottom: theme.space.sm + 2,
      borderRadius: 12,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: theme.color.chipBg,
    },
    emptyTitle: {
      ...theme.typography.listTitle,
      color: theme.color.text,
    },
    emptyText: {
      marginTop: theme.space.sm,
      ...theme.typography.description,
      color: theme.color.textMuted,
      textAlign: 'center',
    },
    emptyButton: {
      marginTop: theme.space.md,
      height: 38,
      paddingHorizontal: theme.space.md,
      borderRadius: theme.radius.pill,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: theme.color.card,
      borderWidth: theme.hairline,
      borderColor: theme.color.border,
    },
    emptyButtonPressed: { backgroundColor: theme.color.cardPressed },
    emptyButtonText: {
      ...theme.typography.label,
      color: theme.color.text,
    },
  });

export default ProjectsScreen;

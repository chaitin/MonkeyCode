/**
 * [INPUT]: 依赖 store/projects、store/sessions、lib/project-tasks 与 BottomSheet。
 * [OUTPUT]: 项目管理页（原型 17L）：项目列表、添加项目、重命名、查看任务、移除项目。
 * [POS]: 项目页右上「管理」的下钻页，路由为 `projectsManage`。
 * [PROTOCOL]: 项目可以关联多个目录：行内只给摘要（`projectDirectoryLabel`），
 *            完整目录列表在底部操作表里逐条列出。
 *            「移除项目」只从列表隐藏，不删本地文件——文案里必须写清。
 */

import React, { useCallback, useMemo, useState } from 'react';
import {
  Alert,
  Animated,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { HapticPressable } from '../ui/HapticPressable';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import type { Project } from '../api/projects';
import { projectsErrorCode, projectsErrorText } from '../api/projects';
import { relativeTime } from '../lib/time';
import { describeError, createLogger } from '../lib/log';
import {
  projectDirectoryLabel,
  projectDisplayName,
  sessionsOfProject,
} from '../lib/project-tasks';
import {
  useProjects,
  removeExistingProject,
  renameExistingProject,
} from '../store/projects';
import { useSessions } from '../store/sessions';
import { BottomSheet } from '../components/BottomSheet';
import { ScreenDescription, ScreenNav } from '../components/ScreenHeader';
import { SettingsSection } from '../components/SettingsSection';
import { Icon } from '../ui/Icon';
import { showToast } from '../ui/toast';
import { t } from '../i18n';
import { type Theme } from '../ui/theme';
import { useStyles, useTheme } from '../ui/ThemeProvider';

const log = createLogger('projects-manage');

export interface ProjectsManageScreenProps {
  machineId: string;
  onBack(): void;
  /** 去选目录、创建项目 */
  onAddProject(): void;
  /** 回到项目页并选中该项目 */
  onOpenProject(project: Project): void;
}

/** 项目行：名称 + 目录摘要 + 「N 个任务 · 最近活动」。 */
function ProjectManageRow({
  project,
  taskCount,
  lastActivity,
  divider,
  onMore,
}: {
  project: Project;
  taskCount: number;
  /** 最近一条任务的更新时间；没有任务时用创建时间 */
  lastActivity: string;
  divider: boolean;
  onMore(): void;
}): React.JSX.Element {
  const theme = useTheme();
  const styles = useStyles(makeStyles);

  return (
    <View
      style={[styles.row, divider && styles.rowDivider]}
      testID={`manage-project-${project.id}`}
    >
      <View style={styles.rowIcon}>
        <Icon name="folder" size={16} color={theme.color.textSecondary} />
      </View>

      <View style={styles.rowBody}>
        <Text numberOfLines={1} style={styles.rowName}>
          {projectDisplayName(project)}
        </Text>
        {/*
          单目录给完整路径；多目录给「N 个目录 · 首目录」，
          完整列表在操作表里看，不在行里挤成两行路径。
        */}
        <Text numberOfLines={1} style={styles.rowPath}>
          {projectDirectoryLabel(project)}
        </Text>
        <View style={styles.rowMeta}>
          <Text style={styles.rowMetaText}>
            {t('vx.taskCountMeta', {
              count: taskCount,
              time: relativeTime(lastActivity),
            })}
          </Text>
          {project.missing ? (
            <>
              <Text style={styles.rowMetaSep}>·</Text>
              <Text style={styles.rowMissing}>{t('projects.missingTag')}</Text>
            </>
          ) : null}
        </View>
      </View>

      <HapticPressable
        testID={`manage-project-more-${project.id}`}
        accessibilityRole="button"
        accessibilityLabel={t('projects.manageA11y', {
          name: projectDisplayName(project),
        })}
        hitSlop={6}
        onPress={onMore}
        style={({ pressed }) => [styles.more, pressed && styles.morePressed]}
      >
        <Icon name="more" size={15} color={theme.color.textFaint} />
      </HapticPressable>
    </View>
  );
}

export function ProjectsManageScreen({
  machineId,
  onBack,
  onAddProject,
  onOpenProject,
}: ProjectsManageScreenProps): React.JSX.Element {
  const theme = useTheme();
  const styles = useStyles(makeStyles);
  const insets = useSafeAreaInsets();
  const scrollY = React.useRef(new Animated.Value(0)).current;

  const { projects, loading, error, refresh } = useProjects(machineId);
  const { sessions, refresh: refreshSessions } = useSessions(machineId);

  const [menuFor, setMenuFor] = useState<Project | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [draftName, setDraftName] = useState('');
  const [busy, setBusy] = useState(false);

  /** 项目 → 任务数与最近活动时间；一次遍历算完，避免每行各扫一遍。 */
  const taskMeta = useMemo(() => {
    const map = new Map<string, { count: number; lastActivity: string }>();
    for (const project of projects) {
      const list = sessionsOfProject(sessions, project);
      let latest = 0;
      for (const session of list) {
        const at = Date.parse(session.updatedAt) || 0;
        if (at > latest) latest = at;
      }
      map.set(project.id, {
        count: list.length,
        lastActivity: latest
          ? new Date(latest).toISOString()
          : project.createdAt,
      });
    }
    return map;
  }, [projects, sessions]);

  const closeMenu = useCallback(() => {
    setMenuFor(null);
    setRenaming(false);
    setDraftName('');
  }, []);

  const saveRename = useCallback(async () => {
    if (!menuFor || busy) return;
    const name = draftName.trim();
    if (!name) {
      showToast(t('projects.nameRequired'));
      return;
    }
    if (name === menuFor.name) {
      closeMenu();
      return;
    }
    setBusy(true);
    try {
      await renameExistingProject(machineId, menuFor.id, name);
      closeMenu();
      showToast(t('projects.renamed'));
    } catch (failure) {
      const code = projectsErrorCode(failure);
      log.warn('重命名项目失败', { code, ...describeError(failure) });
      showToast(projectsErrorText(code));
    } finally {
      setBusy(false);
    }
  }, [machineId, menuFor, draftName, busy, closeMenu]);

  const confirmRemove = useCallback(() => {
    if (!menuFor || busy) return;
    const target = menuFor;
    Alert.alert(
      t('projects.removeTitle'),
      t('projects.removeConfirm', { name: projectDisplayName(target) }),
      [
        { text: t('common.cancel'), style: 'cancel' },
        {
          text: t('common.remove'),
          style: 'destructive',
          onPress: () => {
            (async () => {
              setBusy(true);
              try {
                await removeExistingProject(machineId, target.id);
                closeMenu();
                showToast(t('projects.removed'));
              } catch (failure) {
                const code = projectsErrorCode(failure);
                log.warn('移除项目失败', { code, ...describeError(failure) });
                showToast(projectsErrorText(code));
              } finally {
                setBusy(false);
              }
            })().catch(() => undefined);
          },
        },
      ],
    );
  }, [machineId, menuFor, busy, closeMenu]);

  const totalTasks = useMemo(
    () => [...taskMeta.values()].reduce((sum, meta) => sum + meta.count, 0),
    [taskMeta],
  );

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
            paddingTop: theme.navHeight + insets.top + theme.space.sm,
            paddingBottom: theme.space.xl,
          },
        ]}
        showsVerticalScrollIndicator={false}
      >
        <ScreenDescription text={t('projects.manageHint')} />

        <View style={styles.actions}>
          <HapticPressable
            testID="manage-add-project"
            accessibilityRole="button"
            accessibilityLabel={t('projects.add')}
            onPress={onAddProject}
            style={({ pressed }) => [
              styles.addButton,
              pressed && styles.addButtonPressed,
            ]}
          >
            <Icon
              name="plus"
              size={12}
              color={theme.color.primaryForeground}
              strokeWidth={2.2}
            />
            <Text style={styles.addButtonText}>{t('projects.add')}</Text>
          </HapticPressable>
          <HapticPressable
            testID="manage-refresh"
            accessibilityRole="button"
            accessibilityLabel={t('vx.refreshProjects')}
            onPress={() => {
              refresh().catch(() => undefined);
              refreshSessions().catch(() => undefined);
            }}
            style={({ pressed }) => [
              styles.refreshButton,
              pressed && styles.refreshButtonPressed,
            ]}
          >
            <Icon name="swap" size={14} color={theme.color.textMuted} />
          </HapticPressable>
        </View>

        <SettingsSection
          label={t('projects.all')}
          value={t('projects.summary', {
            projects: projects.length,
            tasks: totalTasks,
          })}
          testID="manage-projects-section"
        >
          {projects.length === 0 ? (
            <View style={styles.empty} testID="manage-projects-empty">
              <Text style={styles.emptyTitle}>
                {loading
                  ? t('projects.loading')
                  : error
                  ? t('projects.loadFailed')
                  : t('projects.empty')}
              </Text>
              <Text style={styles.emptyText}>
                {error
                  ? error.message
                  : t('projects.emptyHint')}
              </Text>
            </View>
          ) : (
            projects.map((project, index) => {
              const meta = taskMeta.get(project.id);
              return (
                <ProjectManageRow
                  key={project.id}
                  project={project}
                  taskCount={meta?.count ?? 0}
                  lastActivity={meta?.lastActivity ?? project.createdAt}
                  divider={index > 0}
                  onMore={() => {
                    setMenuFor(project);
                    setDraftName(project.name);
                    setRenaming(false);
                  }}
                />
              );
            })
          )}
        </SettingsSection>

        <View style={styles.hint}>
          <Icon name="folder" size={13} color={theme.color.textFaint} />
          <Text style={styles.hintText}>
            {t('vx.projectManageNote')}
          </Text>
        </View>
      </Animated.ScrollView>

      <ScreenNav
        title={t('projects.manageTitle')}
        backTestID="manage-back"
        onBack={onBack}
        scrollY={scrollY}
      />

      <BottomSheet
        visible={menuFor !== null}
        onClose={closeMenu}
        backdropLabel={t('projects.closeManage')}
        sheetTestID="manage-project-sheet"
      >
        {(close: () => void) =>
          menuFor ? (
            <View>
              <View style={styles.sheetHead}>
                <View style={styles.sheetIcon}>
                  <Icon
                    name="folder"
                    size={15}
                    color={theme.color.textSecondary}
                  />
                </View>
                <View style={styles.sheetMeta}>
                  <Text numberOfLines={1} style={styles.sheetName}>
                    {projectDisplayName(menuFor)}
                  </Text>
                  {/* 多目录项目在这里逐条列出，行内只放摘要 */}
                  <ScrollView style={styles.sheetDirs} nestedScrollEnabled>
                    {menuFor.directories.map(directory => (
                      <Text
                        key={directory.path}
                        numberOfLines={1}
                        style={[
                          styles.sheetPath,
                          directory.missing && styles.sheetPathMissing,
                        ]}
                      >
                        {directory.path}
                        {directory.missing ? t('projects.missing') : ''}
                      </Text>
                    ))}
                  </ScrollView>
                </View>
              </View>

              {renaming ? (
                <View style={styles.renameBox}>
                  <TextInput
                    underlineColorAndroid="transparent"
                    testID="manage-rename-input"
                    value={draftName}
                    onChangeText={setDraftName}
                    autoFocus
                    maxLength={80}
                    placeholder={t('projects.namePlaceholder')}
                    placeholderTextColor={theme.color.textFaint}
                    style={styles.renameInput}
                  />
                  <View style={styles.renameActions}>
                    <HapticPressable
                      accessibilityRole="button"
                      onPress={() => setRenaming(false)}
                      style={({ pressed }) => [
                        styles.renameCancel,
                        pressed && styles.pressed,
                      ]}
                    >
                      <Text style={styles.renameCancelText}>
                        {t('common.cancel')}
                      </Text>
                    </HapticPressable>
                    <HapticPressable
                      testID="manage-rename-save"
                      accessibilityRole="button"
                      disabled={busy}
                      onPress={() => {
                        saveRename().catch(() => undefined);
                      }}
                      style={({ pressed }) => [
                        styles.renameSave,
                        busy && styles.actionDisabled,
                        pressed && !busy && styles.pressed,
                      ]}
                    >
                      <Text style={styles.renameSaveText}>
                        {t('modelForm.save')}
                      </Text>
                    </HapticPressable>
                  </View>
                </View>
              ) : (
                <>
                  <HapticPressable
                    testID="manage-rename"
                    accessibilityRole="button"
                    onPress={() => setRenaming(true)}
                    style={({ pressed }) => [
                      styles.sheetAction,
                      pressed && styles.sheetActionPressed,
                    ]}
                  >
                    <Icon
                      name="pencil"
                      size={16}
                      color={theme.color.textMuted}
                    />
                    <Text style={styles.sheetActionText}>{t('projects.rename')}</Text>
                  </HapticPressable>

                  <HapticPressable
                    testID="manage-view-tasks"
                    accessibilityRole="button"
                    onPress={() => {
                      const project = menuFor;
                      close();
                      onOpenProject(project);
                    }}
                    style={({ pressed }) => [
                      styles.sheetAction,
                      pressed && styles.sheetActionPressed,
                    ]}
                  >
                    <Icon name="list" size={16} color={theme.color.textMuted} />
                    <Text style={styles.sheetActionText}>
                      {t('projects.viewTasks')}
                    </Text>
                  </HapticPressable>

                  <View style={styles.sheetDivider} />

                  <HapticPressable
                    testID="manage-remove"
                    accessibilityRole="button"
                    disabled={busy}
                    onPress={confirmRemove}
                    style={({ pressed }) => [
                      styles.sheetAction,
                      busy && styles.actionDisabled,
                      pressed && !busy && styles.sheetActionPressed,
                    ]}
                  >
                    <Icon name="trash" size={16} color={theme.color.danger} />
                    <Text style={[styles.sheetActionText, styles.danger]}>
                      {t('vx.removeProject')}
                    </Text>
                    <Text style={styles.sheetActionHint}>
                      {t('projects.noLocalImpact')}
                    </Text>
                  </HapticPressable>
                </>
              )}
            </View>
          ) : null
        }
      </BottomSheet>
    </View>
  );
}

const makeStyles = (theme: Theme) =>
  StyleSheet.create({
    screen: { flex: 1, backgroundColor: theme.color.bg },
    body: { paddingTop: theme.space.sm },

    actions: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.space.sm,
      marginTop: theme.space.md,
      paddingHorizontal: theme.gutter,
    },
    addButton: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      height: 34,
      paddingHorizontal: theme.space.gap + 1,
      borderRadius: 12,
      backgroundColor: theme.color.primary,
    },
    addButtonPressed: { backgroundColor: theme.color.primaryPressed },
    addButtonText: {
      ...theme.typography.label,
      color: theme.color.primaryForeground,
    },
    refreshButton: {
      width: 34,
      height: 34,
      borderRadius: 12,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: theme.color.card,
    },
    refreshButtonPressed: { backgroundColor: theme.color.cardPressed },

    /* 项目行 */
    row: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      gap: theme.space.sm + 2,
      paddingVertical: theme.space.gap + 1,
      paddingHorizontal: theme.space.gap,
    },
    rowDivider: {
      borderTopWidth: 0,
      borderTopColor: theme.color.border,
    },
    rowIcon: {
      width: 30,
      height: 30,
      marginTop: 1,
      borderRadius: 10,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: theme.color.chipBg,
    },
    rowBody: { flex: 1, minWidth: 0 },
    rowName: {
      ...theme.typography.listTitle,
      color: theme.color.text,
    },
    rowPath: {
      marginTop: 2,
      ...theme.typography.codeCaption,
      color: theme.color.textMuted,
    },
    rowMeta: {
      flexDirection: 'row',
      alignItems: 'center',
      flexWrap: 'wrap',
      gap: 5,
      marginTop: 5,
    },
    rowMetaText: {
      ...theme.typography.caption,
      color: theme.color.textMuted,
    },
    rowMetaSep: {
      ...theme.typography.caption,
      color: theme.color.textMuted,
      opacity: 0.5,
    },
    rowMissing: {
      ...theme.typography.caption,
      color: theme.color.danger,
    },
    more: {
      width: 30,
      height: 30,
      borderRadius: 9,
      alignItems: 'center',
      justifyContent: 'center',
    },
    morePressed: { backgroundColor: theme.color.cardPressed },

    empty: {
      paddingHorizontal: theme.space.gap,
      paddingVertical: theme.space.lg,
      alignItems: 'center',
    },
    emptyTitle: {
      ...theme.typography.listTitle,
      color: theme.color.text,
    },
    emptyText: {
      marginTop: theme.space.xs,
      ...theme.typography.description,
      color: theme.color.textMuted,
      textAlign: 'center',
    },

    hint: {
      flexDirection: 'row',
      gap: theme.space.sm,
      marginTop: theme.space.gap,
      marginHorizontal: theme.gutter,
      paddingVertical: theme.space.sm + 1,
      paddingHorizontal: theme.space.gap,
      borderRadius: 12,
      backgroundColor: theme.color.chipBg,
    },
    hintText: {
      flex: 1,
      ...theme.typography.description,
      color: theme.color.textMuted,
    },

    /* 操作表 */
    sheetHead: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      gap: theme.space.gap - 1,
      paddingHorizontal: theme.space.sm,
      paddingBottom: theme.space.gap,
    },
    sheetIcon: {
      width: 28,
      height: 28,
      borderRadius: 9,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: theme.color.chipBg,
    },
    sheetMeta: { flex: 1, minWidth: 0 },
    sheetName: {
      ...theme.typography.title,
      color: theme.color.text,
    },
    sheetDirs: { maxHeight: 72, marginTop: 2 },
    sheetPath: {
      ...theme.typography.codeCaption,
      color: theme.color.textMuted,
    },
    sheetPathMissing: { color: theme.color.danger },

    sheetAction: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.space.sm + 2,
      height: 46,
      paddingHorizontal: theme.space.sm + 2,
      borderRadius: 12,
    },
    sheetActionPressed: { backgroundColor: theme.color.cardPressed },
    sheetActionText: {
      ...theme.typography.listTitle,
      color: theme.color.text,
    },
    sheetActionHint: {
      marginLeft: 'auto',
      ...theme.typography.description,
      color: theme.color.textFaint,
    },
    danger: { color: theme.color.danger },
    sheetDivider: {
      height: 0,
      marginVertical: 6,
      marginHorizontal: theme.space.sm + 2,
      backgroundColor: theme.color.border,
    },
    actionDisabled: { opacity: 0.5 },
    pressed: { opacity: 0.85 },

    renameBox: {
      paddingHorizontal: theme.space.sm,
      paddingBottom: theme.space.xs,
    },
    renameInput: {
      height: 40,
      paddingHorizontal: theme.space.gap,
      borderRadius: 12,
      backgroundColor: theme.color.bgSubtle,
      borderWidth: theme.hairline,
      borderColor: theme.color.border,
      ...theme.typography.inputSingleLine,
      color: theme.color.text,
    },
    renameActions: {
      flexDirection: 'row',
      justifyContent: 'flex-end',
      gap: theme.space.sm,
      marginTop: theme.space.sm,
    },
    renameCancel: {
      height: 34,
      paddingHorizontal: theme.space.gap,
      borderRadius: theme.radius.pill,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: theme.color.bgSubtle,
    },
    renameCancelText: {
      ...theme.typography.label,
      color: theme.color.textSecondary,
    },
    renameSave: {
      height: 34,
      paddingHorizontal: theme.space.gap,
      borderRadius: theme.radius.pill,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: theme.color.primary,
    },
    renameSaveText: {
      ...theme.typography.label,
      color: theme.color.primaryForeground,
    },
  });

export default ProjectsManageScreen;

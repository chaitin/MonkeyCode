/**
 * [INPUT]: 依赖 `_monkeyai/projects/list` 的封装、store/sessions 的运行时、主题 token。
 * [OUTPUT]: 选择项目页（原型 15）：机器名头部、搜索、项目列表、底部取消/确认。
 * [POS]: 新建任务页「选择项目」的下钻页。
 * [PROTOCOL]: 项目来自 `_monkeyai/projects/list`（session:read）；
 *             `missing` 为 true 的行（cwd 已不存在）置灰且不可选。见 docs/UI-REFACTOR-PLAN.md §P5。
 */

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { FlatList, StyleSheet, Text, TextInput, View } from 'react-native';
import { HapticPressable } from '../ui/HapticPressable';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ScreenNav } from '../components/ScreenHeader';

import {
  listProjects,
  projectsErrorCode,
  projectsErrorText,
  type Project,
} from '../api/projects';
import { createLogger, describeError } from '../lib/log';
import { useDevices } from '../store/devices';
import {
  acquireRuntime,
  ensureConnected,
  releaseRuntime,
} from '../store/sessions';
import { Icon } from '../ui/Icon';
import { type Theme } from '../ui/theme';
import { useStyles, useTheme } from '../ui/ThemeProvider';
import { t } from '../i18n';

const log = createLogger('project-screen');

export interface ProjectChoice {
  id: string;
  name: string;
  cwd: string;
  /** cwd 已不存在（被改名/删除） */
  missing?: boolean;
}

export interface ProjectScreenProps {
  machineId: string;
  onBack(): void;
  onPick(project: ProjectChoice): void;
}

/** 路径省略中间：末尾通常是项目文件夹名，必须留着。 */
export function middleTruncate(value: string, max = 36): string {
  if (value.length <= max || max < 8) return value;
  const head = Math.ceil((max - 1) / 2);
  const tail = Math.floor((max - 1) / 2);
  return `${value.slice(0, head)}…${value.slice(-tail)}`;
}

/** 本地过滤：名称或路径包含关键词（忽略大小写）。 */
export function filterProjects(
  projects: Project[],
  keyword: string,
): Project[] {
  const query = keyword.trim().toLowerCase();
  if (!query) return projects;
  return projects.filter(
    project =>
      project.name.toLowerCase().includes(query) ||
      project.cwd.toLowerCase().includes(query),
  );
}

/** 行内是否可选中：目录已不存在的项目不能作为工作目录。 */
export function isSelectable(project: Project): boolean {
  return project.missing !== true;
}

function ProjectRow({
  project,
  selected,
  first,
  onPress,
}: {
  project: Project;
  selected: boolean;
  /** 第一行不画上分隔线，避免和卡片边框叠成两条 */
  first: boolean;
  onPress(): void;
}): React.JSX.Element {
  const theme = useTheme();
  const styles = useStyles(makeStyles);
  const disabled = !isSelectable(project);

  return (
    <HapticPressable
      testID={`project-row-${project.id}`}
      accessibilityRole="button"
      accessibilityState={{ disabled, selected }}
      accessibilityLabel={
        disabled
          ? t('pick.missingOption', { name: project.name })
          : `${project.name}，${project.cwd}`
      }
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.row,
        first && styles.rowFirst,
        selected && styles.rowSelected,
        pressed && styles.rowPressed,
      ]}
    >
      <View style={styles.rowIcon}>
        <Icon
          name="folder"
          size={15}
          color={disabled ? theme.color.textFaint : theme.color.textMuted}
        />
      </View>

      <View style={styles.rowBody}>
        <Text
          numberOfLines={1}
          style={[styles.rowTitle, disabled && styles.rowTitleDisabled]}
        >
          {project.name}
        </Text>
        <Text numberOfLines={1} style={styles.rowPath}>
          {middleTruncate(project.cwd)}
        </Text>
      </View>

      {disabled ? (
        <Text style={styles.missingTag}>{t('pick.dirMissing')}</Text>
      ) : null}

      {selected ? (
        <View style={styles.check}>
          <Icon
            name="check"
            size={10}
            strokeWidth={2}
            color={theme.color.primaryForeground}
          />
        </View>
      ) : null}
    </HapticPressable>
  );
}

export function ProjectScreen({
  machineId,
  onBack,
  onPick,
}: ProjectScreenProps): React.JSX.Element {
  const theme = useTheme();
  const styles = useStyles(makeStyles);
  const insets = useSafeAreaInsets();

  const { devices } = useDevices();
  const deviceName = useMemo(() => {
    const found = devices.find(item => item.machineId === machineId);
    const label = found?.displayName?.trim();
    return label || machineId || t('pick.device');
  }, [devices, machineId]);

  const [projects, setProjects] = useState<Project[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const [query, setQuery] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);

  useEffect(() => {
    if (!machineId) {
      setProjects([]);
      setLoading(false);
      setError(t('pick.noDevices'));
      return undefined;
    }

    let cancelled = false;
    const runtime = acquireRuntime(machineId);
    setLoading(true);
    setError(null);

    (async () => {
      try {
        await ensureConnected(runtime);
        const list = await listProjects(runtime.client);
        if (!cancelled) setProjects(list);
      } catch (failure) {
        if (cancelled) return;
        const code = projectsErrorCode(failure);
        log.warn('读取项目列表失败', { code, ...describeError(failure) });
        setError(projectsErrorText(code));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })().catch(() => undefined);

    return () => {
      cancelled = true;
      releaseRuntime(machineId);
    };
  }, [machineId, reload]);

  // 默认选中第一个可用项目（与原型一致）；列表变化后旧选择不在其中就重选
  useEffect(() => {
    const usable = projects.filter(isSelectable);
    setSelectedId(current =>
      current && usable.some(project => project.id === current)
        ? current
        : usable[0]?.id ?? null,
    );
  }, [projects]);

  const filtered = useMemo(
    () => filterProjects(projects, query),
    [projects, query],
  );
  const selected = useMemo(
    () =>
      filtered.find(
        project => project.id === selectedId && isSelectable(project),
      ) ?? null,
    [filtered, selectedId],
  );

  const retry = useCallback(() => setReload(value => value + 1), []);

  return (
    <View style={styles.screen}>
      <View style={{ height: insets.top + theme.navHeight }}>
        <ScreenNav
          backTestID="project-back"
          backLabel={t('pick.backToNewTask')}
          onBack={onBack}
          title={t('pick.title')}
          subtitle={
            <View style={styles.headerDevice}>
              <View style={styles.deviceDot} />
              <Text numberOfLines={1} style={styles.headerDeviceText}>
                {deviceName}
              </Text>
            </View>
          }
        />
      </View>

      <View style={styles.searchBar}>
        <TextInput
          underlineColorAndroid="transparent"
          testID="project-search"
          value={query}
          onChangeText={setQuery}
          placeholder={t('pick.searchAdded')}
          placeholderTextColor={theme.color.textFaint}
          autoCorrect={false}
          autoCapitalize="none"
          style={styles.searchInput}
        />
      </View>

      <View style={styles.listWrap}>
        <View style={styles.card}>
          {loading ? (
            <View testID="project-loading" style={styles.skeleton}>
              {[0, 1, 2].map(index => (
                <View key={index} style={styles.skeletonRow}>
                  <View style={styles.skeletonIcon} />
                  <View style={styles.skeletonBody}>
                    <View style={styles.skeletonBar} />
                    <View
                      style={[styles.skeletonBar, styles.skeletonBarShort]}
                    />
                  </View>
                </View>
              ))}
            </View>
          ) : error ? (
            <View testID="project-error" style={styles.empty}>
              <Text style={styles.emptyTitle}>{t('pick.loadFailed')}</Text>
              <Text style={styles.emptyText}>{error}</Text>
              <HapticPressable
                accessibilityRole="button"
                testID="project-retry"
                onPress={retry}
                style={({ pressed }) => [
                  styles.retry,
                  pressed && styles.pressed,
                ]}
              >
                <Text style={styles.retryText}>{t('pick.retry')}</Text>
              </HapticPressable>
            </View>
          ) : filtered.length === 0 ? (
            <View testID="project-empty" style={styles.empty}>
              <View style={styles.emptyIcon}>
                <Icon name="folder" size={17} color={theme.color.textMuted} />
              </View>
              <Text style={styles.emptyTitle}>{t('pick.noMatch')}</Text>
              <Text style={styles.emptyText}>
                {t('vx.noMatchHint')}
              </Text>
            </View>
          ) : (
            <FlatList
              testID="project-list"
              data={filtered}
              keyExtractor={project => project.id}
              keyboardShouldPersistTaps="handled"
              style={styles.list}
              renderItem={({ item, index }) => (
                <ProjectRow
                  project={item}
                  selected={item.id === selected?.id}
                  first={index === 0}
                  onPress={() => setSelectedId(item.id)}
                />
              )}
            />
          )}
        </View>
      </View>

      {/* 底部固定区：导航栏让位由 App 根容器统一处理 */}
      <View style={styles.footer}>
        <HapticPressable
          accessibilityRole="button"
          accessibilityLabel={t('pick.cancelSelection')}
          onPress={onBack}
          style={({ pressed }) => [styles.cancel, pressed && styles.pressed]}
        >
          <Text style={styles.cancelText}>{t('pick.cancel')}</Text>
        </HapticPressable>
        <HapticPressable
          testID="project-confirm"
          accessibilityRole="button"
          accessibilityLabel={t('vx.chooseProject')}
          accessibilityState={{ disabled: !selected }}
          disabled={!selected}
          onPress={() => {
            if (selected) onPick(selected);
          }}
          style={({ pressed }) => [
            styles.confirm,
            !selected && styles.confirmDisabled,
            pressed && selected && styles.confirmPressed,
          ]}
        >
          <Text
            style={[styles.confirmText, !selected && styles.confirmTextIdle]}
          >
            {t('vx.chooseProject')}
          </Text>
          <Icon
            name="check"
            size={12}
            strokeWidth={2}
            color={
              selected ? theme.color.primaryForeground : theme.color.textMuted
            }
          />
        </HapticPressable>
      </View>
    </View>
  );
}

const makeStyles = (theme: Theme) =>
  StyleSheet.create({
    screen: { flex: 1, backgroundColor: theme.color.bg },

    pressed: { opacity: 0.85 },
    headerDevice: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 5,
      maxWidth: '100%',
    },
    deviceDot: {
      width: 5,
      height: 5,
      borderRadius: 3,
      backgroundColor: theme.color.success,
    },
    headerDeviceText: {
      flexShrink: 1,
      ...theme.typography.description,
      color: theme.color.textMuted,
    },

    searchBar: {
      paddingHorizontal: theme.space.md,
      paddingTop: theme.space.gap,
    },
    searchInput: {
      height: 38,
      paddingHorizontal: theme.space.gap - 1,
      borderRadius: 12,
      // 同上：搜索框用 bgSubtle，深色下 bgMuted 与页面同色会看不出边界
      backgroundColor: theme.color.bgSubtle,
      borderWidth: theme.hairline,
      borderColor: theme.color.border,
      ...theme.typography.inputSingleLine,
      color: theme.color.text,
    },

    listWrap: {
      flex: 1,
      minHeight: 0,
      paddingHorizontal: theme.space.md,
      paddingTop: theme.space.gap,
    },
    card: {
      flex: 1,
      minHeight: 0,
      overflow: 'hidden',
      borderRadius: theme.radius.lg,
      backgroundColor: theme.color.card,
    },
    list: { flex: 1 },

    row: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.space.gap - 1,
      paddingVertical: theme.space.gap,
      paddingHorizontal: theme.space.gap,
      borderTopWidth: 0,
      borderTopColor: theme.color.border,
    },
    rowSelected: { backgroundColor: theme.color.selected },
    rowFirst: { borderTopWidth: 0 },
    rowPressed: { backgroundColor: theme.color.cardPressed },
    rowIcon: {
      width: 32,
      height: 32,
      borderRadius: 10,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: theme.color.bgPressed,
      borderWidth: theme.hairline,
      borderColor: theme.color.border,
    },
    rowBody: { flex: 1, minWidth: 0 },
    rowTitle: {
      ...theme.typography.listTitle,
      color: theme.color.text,
    },
    rowTitleDisabled: { color: theme.color.textMuted },
    rowPath: {
      marginTop: 2,
      ...theme.typography.codeCaption,
      color: theme.color.textMuted,
    },
    missingTag: {
      ...theme.typography.caption,
      color: theme.color.textFaint,
    },
    check: {
      width: 20,
      height: 20,
      borderRadius: 10,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: theme.color.primary,
    },

    skeleton: { padding: theme.space.gap },
    skeletonRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.space.gap,
      paddingVertical: theme.space.gap - 1,
    },
    skeletonIcon: {
      width: 32,
      height: 32,
      borderRadius: 10,
      backgroundColor: theme.color.cardPressed,
    },
    skeletonBody: { flex: 1, gap: theme.space.sm },
    skeletonBar: {
      height: 11,
      borderRadius: 5,
      backgroundColor: theme.color.cardPressed,
    },
    skeletonBarShort: { width: '64%' },

    empty: {
      flex: 1,
      alignItems: 'center',
      justifyContent: 'center',
      paddingHorizontal: theme.space.lg,
      paddingVertical: theme.space.xl,
    },
    emptyIcon: {
      width: 38,
      height: 38,
      marginBottom: theme.space.sm + 2,
      borderRadius: 12,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: theme.color.cardPressed,
    },
    emptyTitle: {
      marginBottom: theme.space.xs,
      ...theme.typography.listTitle,
      color: theme.color.text,
    },
    emptyText: {
      ...theme.typography.description,
      color: theme.color.textMuted,
      textAlign: 'center',
    },
    retry: {
      marginTop: theme.space.gap,
      paddingHorizontal: theme.space.md,
      paddingVertical: theme.space.xs + 2,
      borderRadius: theme.radius.pill,
      borderWidth: theme.hairline,
      borderColor: theme.color.border,
    },
    retryText: {
      ...theme.typography.label,
      color: theme.color.text,
    },

    footer: {
      flexShrink: 0,
      flexDirection: 'row',
      gap: theme.space.sm + 1,
      paddingHorizontal: theme.space.md,
      paddingTop: theme.space.gap,
      paddingBottom: theme.space.lg - 4,
      borderTopWidth: 0,
      borderTopColor: theme.color.border,
      backgroundColor: theme.color.bg,
    },
    cancel: {
      height: 44,
      paddingHorizontal: theme.space.md,
      borderRadius: theme.radius.pill,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: theme.color.bgSubtle,
      borderWidth: theme.hairline,
      borderColor: theme.color.border,
    },
    cancelText: {
      ...theme.typography.label,
      color: theme.color.textSecondary,
    },
    confirm: {
      flex: 1,
      height: 44,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 7,
      borderRadius: theme.radius.pill,
      backgroundColor: theme.color.primary,
    },
    confirmPressed: { opacity: 0.88 },
    confirmDisabled: { backgroundColor: theme.color.bgPressed },
    confirmText: {
      ...theme.typography.label,
      color: theme.color.primaryForeground,
    },
    confirmTextIdle: { color: theme.color.textMuted },
  });

export default ProjectScreen;

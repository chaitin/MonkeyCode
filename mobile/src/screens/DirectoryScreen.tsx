/**
 * [INPUT]: 依赖 `_monkeyai/directories/list` 的封装、store/sessions 的运行时、主题 token。
 * [OUTPUT]: 选择工作目录页（原型 13）：路径输入、快捷入口、连续滚动列表、底部确认。
 * [POS]: 新建任务页「选择工作目录」的下钻页。
 * [PROTOCOL]: 目录来自 `_monkeyai/directories/list`（session:control + files:read），
 *             每页 100 条；翻页必须带上上一页的 revision，服务端据此拒绝被改写的目录。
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
  ActivityIndicator,
  Alert,
  FlatList,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { HapticPressable } from '../ui/HapticPressable';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ScreenNav } from '../components/ScreenHeader';

import {
  DIRECTORY_ROOTS_MAX,
  directoriesErrorCode,
  directoriesErrorText,
  listDirectories,
  type DirectoryChoice,
  type DirectoryPage,
  type ListDirectoriesParams,
} from '../api/directories';
import { createLogger, describeError } from '../lib/log';
import { useDevices } from '../store/devices';
import {
  acquireRuntime,
  ensureConnected,
  releaseRuntime,
  type SessionRuntime,
} from '../store/sessions';
import { Icon } from '../ui/Icon';
import { type Theme } from '../ui/theme';
import { useStyles, useTheme } from '../ui/ThemeProvider';
import { t } from '../i18n';
import {
  listProjects,
  projectsErrorCode,
  projectsErrorText,
  type Project,
} from '../api/projects';
import { createNewProject } from '../store/projects';
import {
  readLocations,
  rememberLocation,
  type TaskLocation,
} from '../store/recent-locations';
import { showToast } from '../ui/toast';

const log = createLogger('directory-screen');

/** 第一页的 offset 固定为 0；翻页游标来自上一页的 nextOffset。 */
const FIRST_OFFSET = 0;

export interface DirectoryScreenProps {
  machineId: string;
  onBack(): void;
  /** 选定目录的绝对路径 */
  onPick(
    path: string,
    project?: { id: string; cwd: string; name: string },
  ): void;
  accountKey?: string;
  /**
   * 页头标题。
   *
   * 同一个目录浏览页被两处复用：为新建任务选工作目录、为新建项目选文件夹。
   * 标题必须说清这一次选完拿去做什么，否则用户会以为选完就开始建任务了。
   */
  title?: string;
  /** 返回钮的无障碍标签，默认「返回新建任务」 */
  backLabel?: string;
  /**
   * 这一次选完拿去做什么。
   *
   * 不能从 title 里搜「项目」二字：多语言下标题换成外文，搜不到就会退成工作目录。
   */
  target?: 'newProject' | 'workdir';
}

/**
 * 展开 `~`。
 *
 * 服务端只认绝对路径，用户可能按桌面习惯输入 `~/projects`。
 * 主目录来自 roots 里 `home: true` 的那一项；拿不到就不展开，原样交给服务端报错。
 */
export function expandHome(value: string, home: string | undefined): string {
  const trimmed = value.trim();
  if (!trimmed) return trimmed;
  if (!home) return trimmed;
  if (trimmed === '~') return home;
  if (trimmed.startsWith('~/')) return `${home}${trimmed.slice(1)}`;
  return trimmed;
}

function DirectoryRow({
  entry,
  onPress,
  onAdd,
}: {
  entry: DirectoryChoice;
  onPress(): void;
  onAdd?: () => void;
}): React.JSX.Element {
  const theme = useTheme();
  const styles = useStyles(makeStyles);

  return (
    <View style={styles.dirRow}>
      <HapticPressable
        testID={`directory-row-${entry.path}`}
        accessibilityRole="button"
        accessibilityLabel={
          entry.home ? t('api.homeEntry', { name: entry.name }) : entry.name
        }
        onPress={onPress}
        style={({ pressed }) => [
          styles.row,
          styles.grow,
          pressed && styles.rowPressed,
        ]}
      >
        <Icon name="folder" size={15} color={theme.color.textMuted} />
        <Text numberOfLines={1} style={styles.rowName}>
          {entry.name}
        </Text>
      </HapticPressable>
      {onAdd ? (
        <HapticPressable
          iconFeedback
          accessibilityRole="button"
          accessibilityLabel={t('vx.addProject') + ' ' + entry.name}
          testID={'directory-add-' + entry.path}
          onPress={onAdd}
          style={styles.actionIcon}
        >
          <Icon name="plus" size={18} strokeWidth={1.4} color={theme.color.textFaint} />
        </HapticPressable>
      ) : null}
      <HapticPressable
        iconFeedback
        accessibilityRole="button"
        accessibilityLabel={entry.name}
        onPress={onPress}
        style={styles.actionIcon}
      >
        <Icon name="chevron-right" size={12} color={theme.color.textFaint} />
      </HapticPressable>
    </View>
  );
}

export function DirectoryScreen({
  machineId,
  onBack,
  accountKey,
  onPick,
  title,
  backLabel,
  target = 'workdir',
}: DirectoryScreenProps): React.JSX.Element {
  const theme = useTheme();
  const styles = useStyles(makeStyles);
  const insets = useSafeAreaInsets();
  const historyKey =
    target === 'workdir' && accountKey && machineId
      ? 'task.locations.v1:' + JSON.stringify([accountKey, machineId])
      : '';
  const [view, setView] = useState<'browse' | 'projects' | 'recent'>(
    historyKey ? 'recent' : 'browse',
  );
  const [recents, setRecents] = useState<TaskLocation[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [selected, setSelected] = useState<TaskLocation | null>(null);
  const [projectsPending, setProjectsPending] = useState(false);
  const [projectsError, setProjectsError] = useState('');
  const creating = useRef(false);
  useEffect(() => {
    if (!historyKey) return;
    let live = true;
    readLocations(historyKey)
      .catch(() => [])
      .then(items => {
        if (!live) return;
        setRecents(items);
        if (!items.length)
          setView(current => (current === 'recent' ? 'browse' : current));
      });
    return () => {
      live = false;
    };
  }, [historyKey]);
  const { devices } = useDevices();
  const deviceName = useMemo(() => {
    const found = devices.find(item => item.machineId === machineId);
    const label = found?.displayName?.trim();
    return label || machineId || t('api.device');
  }, [devices, machineId]);

  const [page, setPage] = useState<DirectoryPage | null>(null);
  const [roots, setRoots] = useState<DirectoryChoice[]>([]);
  const [pathInput, setPathInput] = useState('');
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState<string | null>(null);
  const [error, setError] = useState<{ code: string; text: string } | null>(
    null,
  );

  const runtimeRef = useRef<SessionRuntime | null>(null);
  /** 请求序号：切换目录时丢弃过期响应。 */
  const seqRef = useRef(0);
  /** 同一帧内重复触底也只能发出一次续读请求。 */
  const loadingRef = useRef(true);
  /** 最近一次请求，供「重试」原样再来一遍。 */
  const lastRequest = useRef<ListDirectoriesParams>({ offset: FIRST_OFFSET });

  /**
   * 读一页目录。
   *
   * 首次打开或切换目录时替换列表；触底续读时保留已加载条目和滚动位置。
   */
  const load = useCallback(
    async (request: ListDirectoriesParams): Promise<void> => {
      const runtime = runtimeRef.current;
      if (!runtime) return;
      const append = (request.offset ?? FIRST_OFFSET) > FIRST_OFFSET;
      if (append && loadingRef.current) return;
      loadingRef.current = true;
      lastRequest.current = request;
      const seq = seqRef.current + 1;
      seqRef.current = seq;
      setLoading(!append);
      setLoadingMore(append);
      setMoreError(null);
      setError(null);

      try {
        await ensureConnected(runtime);
        const next = await listDirectories(runtime.client, request);
        if (seq !== seqRef.current) return;
        setPage(previous => {
          if (!append || !previous) return next;
          const seen = new Set(previous.entries.map(entry => entry.path));
          return {
            ...next,
            entries: [
              ...previous.entries,
              ...next.entries.filter(entry => !seen.has(entry.path)),
            ],
          };
        });
        if (!append) setPathInput(next.path);
        setRoots(next.roots.slice(0, DIRECTORY_ROOTS_MAX));
      } catch (failure) {
        if (seq !== seqRef.current) return;
        const code = directoriesErrorCode(failure);
        log.warn('读取目录失败', { code, ...describeError(failure) });
        if (append) {
          setMoreError(code);
        } else {
          setPage(null);
          setError({ code, text: directoriesErrorText(code) });
        }
      } finally {
        if (seq === seqRef.current) {
          loadingRef.current = false;
          setLoading(false);
          setLoadingMore(false);
        }
      }
    },
    [],
  );

  // 一条连接供本页所有请求复用；卸载时归还引用
  useEffect(() => {
    if (!machineId) {
      setLoading(false);
      setError({ code: 'no_machine', text: t('api.noDevices') });
      return undefined;
    }
    const runtime = acquireRuntime(machineId);
    runtimeRef.current = runtime;
    return () => {
      // 让在途响应作废，避免卸载后 setState
      seqRef.current += 1;
      runtimeRef.current = null;
      releaseRuntime(machineId);
    };
  }, [machineId]);

  // 首屏：从用户主目录开始，最多 100 条一页
  useEffect(() => {
    load({ offset: FIRST_OFFSET }).catch(() => undefined);
  }, [load, machineId]);

  const homePath = useMemo(() => roots.find(root => root.home)?.path, [roots]);
  const showProjects = async (focus?: Project) => {
    const runtime = runtimeRef.current;
    if (!runtime) return;
    setView('projects');
    setSelected(focus ?? null);
    setProjectsError('');
    setProjectsPending(true);
    if (focus) setProjects([focus]);
    const run = ++projectSeq.current;
    try {
      await ensureConnected(runtime);
      const all = await listProjects(runtime.client);
      if (runtime === runtimeRef.current && run === projectSeq.current)
        setProjects(
          focus ? [focus, ...all.filter(p => p.id !== focus.id)] : all,
        );
    } catch (e) {
      if (runtime === runtimeRef.current && run === projectSeq.current)
        setProjectsError(projectsErrorText(projectsErrorCode(e)));
    } finally {
      if (runtime === runtimeRef.current && run === projectSeq.current)
        setProjectsPending(false);
    }
  };
  const projectSeq = useRef(0);
  const addProject = (entry: DirectoryChoice) =>
    Alert.alert(t('newTask.addDirectoryProject'), entry.path, [
      { text: t('api.cancel'), style: 'cancel' },
      {
        text: t('vx.addProject'),
        onPress: async () => {
          const runtime = runtimeRef.current;
          if (!runtime || creating.current) return;
          creating.current = true;
          try {
            const project = await createNewProject(
              machineId,
              entry.name,
              entry.path,
            );
            if (runtime === runtimeRef.current) await showProjects(project);
          } catch (e) {
            if (runtime === runtimeRef.current)
              showToast(projectsErrorText(projectsErrorCode(e)));
          } finally {
            creating.current = false;
          }
        },
      },
    ]);

  const openPath = useCallback(
    (path: string) => {
      setView('browse');
      setSelected(null);
      load({ path, offset: FIRST_OFFSET }).catch(() => undefined);
    },
    [load],
  );

  const openTyped = useCallback(() => {
    const nextPath = expandHome(pathInput, homePath);
    if (!nextPath) return;
    openPath(nextPath);
  }, [openPath, homePath, pathInput]);

  const loadMore = useCallback(() => {
    if (!page || page.nextOffset === null || loading || moreError) return;
    load({
      path: page.path,
      offset: page.nextOffset,
      revision: page.revision,
    }).catch(() => undefined);
  }, [load, page, loading, moreError]);

  const retryMore = useCallback(() => {
    if (moreError === 'directory_changed' && page) {
      openPath(page.path);
    } else {
      load(lastRequest.current).catch(() => undefined);
    }
  }, [load, moreError, openPath, page]);

  const retry = useCallback(() => {
    // 首屏失败时没有有效路径，重新走一次「主目录」
    load(lastRequest.current).catch(() => undefined);
  }, [load]);

  /** 只有「输入框里的路径已经载入成功」才允许选择，避免把拼错的路径带进会话。 */
  const landed =
    page !== null && !loading && expandHome(pathInput, homePath) === page.path;

  const canPick = view === 'browse' ? landed : Boolean(selected);
  const confirmText =
    view === 'projects' || (view === 'recent' && selected?.id)
      ? t('vx.chooseProject')
      : t('vx.chooseFolder');
  const confirm = () => {
    if (!canPick) return;
    const item =
      view === 'browse' && page
        ? {
            cwd: page.path,
            name: page.path.split(/[\\/]/).filter(Boolean).pop() || page.path,
          }
        : selected;
    if (!item) return;
    const location: TaskLocation = {
      cwd: item.cwd,
      name: item.name,
      ...('id' in item && item.id ? { id: item.id } : {}),
    };
    if (historyKey)
      rememberLocation(historyKey, recents, location).catch(() => undefined);
    onPick(
      location.cwd,
      location.id
        ? { id: location.id, name: location.name, cwd: location.cwd }
        : undefined,
    );
  };

  return (
    <View style={styles.screen}>
      <View style={{ height: insets.top + theme.navHeight }}>
        <ScreenNav
          backTestID="directory-back"
          backLabel={backLabel ?? t('api.backToNewTask')}
          onBack={onBack}
          title={title ?? t('api.title')}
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

      <View style={styles.pathRow}>
        <View style={styles.pathBox}>
          <Icon name="folder" size={13} color={theme.color.textMuted} />
          <TextInput
            underlineColorAndroid="transparent"
            testID="directory-path"
            value={pathInput}
            onChangeText={setPathInput}
            onSubmitEditing={openTyped}
            placeholder={t('api.pathPlaceholder')}
            placeholderTextColor={theme.color.textFaint}
            autoCorrect={false}
            autoCapitalize="none"
            returnKeyType="go"
            style={styles.pathInput}
          />
        </View>
        <HapticPressable
          testID="directory-open"
          accessibilityRole="button"
          accessibilityLabel={t('uiX.openPath')}
          onPress={openTyped}
          style={({ pressed }) => [styles.open, pressed && styles.openPressed]}
        >
          <Text style={styles.openText}>{t('api.open')}</Text>
        </HapticPressable>
      </View>

      <FlatList
        testID="directory-roots"
        data={roots}
        horizontal
        keyExtractor={root => root.path}
        showsHorizontalScrollIndicator={false}
        style={styles.roots}
        contentContainerStyle={styles.rootsContent}
        ListHeaderComponent={
          target === 'workdir' ? (
            <View style={styles.tabs}>
              {(['projects', 'recent'] as const).map(tab => (
                <HapticPressable
                  key={tab}
                  testID={'directory-tab-' + tab}
                  accessibilityRole="button"
                  accessibilityState={{ selected: view === tab }}
                  onPress={() => {
                    if (tab === 'projects') showProjects().catch(() => undefined);
                    else {
                      setView(tab);
                      setSelected(null);
                    }
                  }}
                  style={[styles.root, view === tab && styles.rootActive]}
                >
                  <Text style={styles.rootText}>
                    {t(
                      tab === 'projects'
                        ? 'newTask.myProjects'
                        : 'newTask.recentLocations',
                    )}
                  </Text>
                </HapticPressable>
              ))}
              <View style={styles.divider} />
            </View>
          ) : null
        }
        renderItem={({ item }) => {
          const active = view === 'browse' && page?.path === item.path;
          return (
            <HapticPressable
              testID={`directory-root-${item.path}`}
              accessibilityRole="button"
              accessibilityState={{ selected: active }}
              onPress={() => openPath(item.path)}
              style={({ pressed }) => [
                styles.root,
                active && styles.rootActive,
                pressed && styles.rootPressed,
              ]}
            >
              <Text style={[styles.rootText, active && styles.rootTextActive]}>
                {item.home ? t('api.home') : item.name}
              </Text>
            </HapticPressable>
          );
        }}
      />

      <View style={styles.listWrap}>
        <View style={styles.list}>
          {view !== 'browse' ? (
            <FlatList<TaskLocation>
              key={view + (view === 'projects' ? projects[0]?.id ?? '' : '')}
              data={view === 'projects' ? projects : recents}
              keyExtractor={x => x.id || x.cwd}
              ListHeaderComponent={
                view === 'projects' && projectsError ? (
                  <Text style={styles.emptyText}>{projectsError}</Text>
                ) : null
              }
              ListEmptyComponent={
                view === 'projects' && projectsPending ? (
                  <ActivityIndicator />
                ) : (
                  <View style={[styles.empty, styles.emptyWithoutParentRow]}>
                    <Text style={styles.emptyTitle}>{t('newTask.noLocations')}</Text>
                  </View>
                )
              }
              renderItem={({ item }) => {
                const checked =
                  selected?.cwd === item.cwd && selected?.id === item.id;
                const disabled = 'missing' in item && item.missing === true;
                return (
                  <HapticPressable
                    accessibilityRole="radio"
                    accessibilityState={{ checked, disabled }}
                    disabled={disabled}
                    onPress={() => setSelected(item)}
                    style={[styles.row, checked && styles.rootActive]}
                  >
                    <Icon
                      name={item.id ? 'folder-kanban' : 'folder'}
                      size={16}
                      color={theme.color.textMuted}
                    />
                    <View style={styles.grow}>
                      <Text numberOfLines={1} style={styles.rowName}>
                        {item.name}
                      </Text>
                      <Text
                        numberOfLines={1}
                        ellipsizeMode="middle"
                        style={styles.locationPath}
                      >
                        {item.cwd}
                      </Text>
                    </View>
                    <Text style={styles.rootText}>{checked ? '◉' : '○'}</Text>
                  </HapticPressable>
                );
              }}
            />
          ) : loading ? (
            <View testID="directory-loading" style={styles.skeleton}>
              {[0, 1, 2].map(index => (
                <View key={index} style={styles.skeletonRow}>
                  <View style={styles.skeletonBar} />
                  <View style={[styles.skeletonBar, styles.skeletonBarShort]} />
                </View>
              ))}
            </View>
          ) : error ? (
            <View testID="directory-error" style={styles.empty}>
              <View style={styles.emptyIcon}>
                <Icon name="folder" size={17} color={theme.color.textMuted} />
              </View>
              <Text style={styles.emptyTitle}>{t('api.cannotOpen')}</Text>
              <Text style={styles.emptyText}>{error.text}</Text>
              <HapticPressable
                accessibilityRole="button"
                testID="directory-retry"
                onPress={retry}
                style={({ pressed }) => [
                  styles.retry,
                  pressed && styles.pressed,
                ]}
              >
                <Text style={styles.retryText}>{t('api.retry')}</Text>
              </HapticPressable>
            </View>
          ) : page ? (
            <FlatList
              testID="directory-list"
              key={page.path}
              data={page.entries}
              keyExtractor={entry => entry.path}
              keyboardShouldPersistTaps="handled"
              onEndReached={loadMore}
              onEndReachedThreshold={0.4}
              ListHeaderComponent={
                page.parent ? (
                  <HapticPressable
                    accessibilityRole="button"
                    testID="directory-parent"
                    disabled={loading}
                    onPress={() => {
                      if (page.parent) openPath(page.parent);
                    }}
                    style={styles.row}
                  >
                    <Icon
                      name="chevron-left"
                      size={14}
                      color={theme.color.textMuted}
                    />
                    <Text style={styles.rowName}>{t('api.up')}</Text>
                  </HapticPressable>
                ) : null
              }
              ListEmptyComponent={
                <View testID="directory-empty" style={styles.empty}>
                  <Text style={styles.emptyTitle}>{t('api.noSubfolders')}</Text>
                </View>
              }
              ListFooterComponent={
                loadingMore ? (
                  <View testID="directory-loading-more" style={styles.more}>
                    <ActivityIndicator color={theme.color.textMuted} />
                  </View>
                ) : moreError ? (
                  <View style={styles.more}>
                    <Text style={styles.emptyText}>
                      {directoriesErrorText(moreError)}
                    </Text>
                    <HapticPressable
                      testID="directory-retry-more"
                      accessibilityRole="button"
                      onPress={retryMore}
                      style={styles.retry}
                    >
                      <Text style={styles.retryText}>
                        {moreError === 'directory_changed'
                          ? t('api.reload')
                          : t('api.retry')}
                      </Text>
                    </HapticPressable>
                  </View>
                ) : null
              }
              renderItem={({ item }) => (
                <DirectoryRow
                  entry={item}
                  onAdd={
                    target === 'workdir' ? () => addProject(item) : undefined
                  }
                  onPress={() => openPath(item.path)}
                />
              )}
            />
          ) : null}
        </View>
      </View>

      {/* 底部固定区：导航栏让位由 App 根容器统一处理 */}
      <View style={styles.footer}>
        <View style={styles.footerRow}>
          <HapticPressable
            accessibilityRole="button"
            accessibilityLabel={t('api.cancelSelection')}
            onPress={onBack}
            style={({ pressed }) => [styles.cancel, pressed && styles.pressed]}
          >
            <Text style={styles.cancelText}>{t('api.cancel')}</Text>
          </HapticPressable>
          <HapticPressable
            testID="directory-confirm"
            accessibilityRole="button"
            accessibilityLabel={confirmText}
            accessibilityState={{ disabled: !canPick }}
            disabled={!canPick}
            onPress={confirm}
            style={({ pressed }) => [
              styles.confirm,
              !canPick && styles.confirmDisabled,
              pressed && canPick && styles.confirmPressed,
            ]}
          >
            <Text
              style={[styles.confirmText, !canPick && styles.confirmTextIdle]}
            >
              {confirmText}
            </Text>
            <Icon
              name="check"
              size={12}
              strokeWidth={2}
              color={
                canPick ? theme.color.primaryForeground : styles.confirmTextIdle.color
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
    grow: { flex: 1, minWidth: 0 },
    locationPath: {
      ...theme.typography.description,
      color: theme.color.textMuted,
      textAlign: 'left',
    },
    dirRow: { flexDirection: 'row', alignItems: 'center' },
    tabs: { flexDirection: 'row', alignItems: 'center', gap: 6 },
    divider: {
      width: 1,
      height: 18,
      backgroundColor: theme.color.borderStrong,
    },
    actionIcon: {
      minWidth: 40,
      minHeight: 44,
      alignItems: 'center',
      justifyContent: 'center',
    },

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

    pathRow: {
      flexDirection: 'row',
      gap: theme.space.sm,
      paddingHorizontal: theme.space.md,
      paddingTop: theme.space.gap,
    },
    pathBox: {
      flex: 1,
      minWidth: 0,
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.space.sm,
      height: 40,
      paddingHorizontal: theme.space.gap - 1,
      borderRadius: 12,
      // 输入框要比页面亮一档才看得出是「可输入区域」；bgMuted 在深色下等于页面底色
      backgroundColor: theme.color.bgSubtle,
      borderWidth: theme.hairline,
      borderColor: theme.color.border,
    },
    pathInput: {
      flex: 1,
      minWidth: 0,
      height: '100%',
      padding: 0,
      ...theme.typography.inputSingleLine,
      color: theme.color.text,
    },
    open: {
      height: 40,
      paddingHorizontal: theme.space.gap + 1,
      borderRadius: 12,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: theme.color.bgPressed,
      borderWidth: theme.hairline,
      borderColor: theme.color.border,
    },
    openPressed: { borderColor: theme.color.borderStrong },
    openText: {
      ...theme.typography.label,
      color: theme.color.text,
    },

    roots: { flexGrow: 0, marginTop: theme.space.sm + 2 },
    parentRoot: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.space.xs,
    },
    parentDisabled: { opacity: 0.4 },
    rootsContent: {
      gap: 6,
      paddingHorizontal: theme.space.md,
    },
    root: {
      height: 28,
      justifyContent: 'center',
      paddingHorizontal: theme.space.gap - 2,
      borderRadius: theme.radius.pill,
      backgroundColor: theme.color.bgSubtle,
      borderWidth: theme.hairline,
      borderColor: theme.color.border,
    },
    rootActive: {
      backgroundColor: theme.color.selected,
      borderColor: 'transparent',
    },
    rootPressed: { backgroundColor: theme.color.bgPressed },
    rootText: {
      ...theme.typography.description,
      color: theme.color.textSecondary,
    },
    rootTextActive: { color: theme.color.text },

    listWrap: {
      flex: 1,
      minHeight: 0,
      paddingHorizontal: theme.space.md,
      paddingTop: theme.space.gap,
    },
    list: {
      flex: 1,
      minHeight: 0,
      overflow: 'hidden',
      borderRadius: theme.radius.lg,
      backgroundColor: theme.color.card,
    },
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.space.sm + 2,
      paddingVertical: theme.space.gap - 1,
      paddingHorizontal: theme.space.gap,
      borderTopWidth: 0,
      borderTopColor: theme.color.border,
    },
    rowPressed: { backgroundColor: theme.color.cardPressed },
    rowName: {
      flex: 1,
      minWidth: 0,
      ...theme.typography.listTitle,
      color: theme.color.text,
    },

    skeleton: { padding: theme.space.gap },
    skeletonRow: { paddingVertical: theme.space.gap - 1, gap: theme.space.sm },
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
    // 项目和最近使用没有「返回上一层」行，留出等高空间以对齐空目录提示。
    emptyWithoutParentRow: {
      marginTop: theme.typography.listTitle.lineHeight + 2 * (theme.space.gap - 1),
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

    more: {
      alignItems: 'center',
      padding: theme.space.gap,
    },

    footer: {
      flexShrink: 0,
      paddingHorizontal: theme.space.md,
      paddingTop: theme.space.gap,
      paddingBottom: theme.space.lg - 4,
      borderTopWidth: 0,
      borderTopColor: theme.color.border,
      backgroundColor: theme.color.bg,
    },
    hint: {
      marginBottom: theme.space.sm + 2,
      ...theme.typography.description,
      color: theme.color.textMuted,
    },
    footerRow: { flexDirection: 'row', gap: theme.space.sm + 1 },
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
    confirmDisabled: { backgroundColor: theme.mode === 'dark' ? '#303030' : '#e6e6e6' },
    confirmText: {
      ...theme.typography.label,
      color: theme.color.primaryForeground,
    },
    confirmTextIdle: { color: theme.mode === 'dark' ? '#969696' : '#808080' },
  });

export default DirectoryScreen;

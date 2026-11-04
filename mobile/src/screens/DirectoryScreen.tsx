/**
 * [INPUT]: 依赖 `_monkeyai/directories/list` 的封装、store/sessions 的运行时、主题 token。
 * [OUTPUT]: 选择工作目录页（原型 13）：路径输入、根目录快捷入口、分页列表、底部确认。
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
import { FlatList, StyleSheet, Text, TextInput, View } from 'react-native';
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

const log = createLogger('directory-screen');

/** 第一页的 offset 固定为 0；翻页游标来自上一页的 nextOffset。 */
const FIRST_OFFSET = 0;

export interface DirectoryScreenProps {
  machineId: string;
  onBack(): void;
  /** 选定目录的绝对路径 */
  onPick(path: string): void;
  /**
   * 页头标题。
   *
   * 同一个目录浏览页被两处复用：为新建任务选工作目录、为新建项目选文件夹。
   * 标题必须说清这一次选完拿去做什么，否则用户会以为选完就开始建任务了。
   */
  title?: string;
  /** 返回钮的无障碍标签，默认「返回新建任务」 */
  backLabel?: string;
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

/** 上一页/下一页的页码从 1 开始；这是展示值，内部 offset 索引从 0 开始。 */
export function pageLabel(index: number): string {
  return `第 ${index + 1} 页`;
}

function DirectoryRow({
  entry,
  onPress,
}: {
  entry: DirectoryChoice;
  onPress(): void;
}): React.JSX.Element {
  const theme = useTheme();
  const styles = useStyles(makeStyles);

  return (
    <HapticPressable
      testID={`directory-row-${entry.path}`}
      accessibilityRole="button"
      accessibilityLabel={entry.home ? `${entry.name}，用户主目录` : entry.name}
      onPress={onPress}
      style={({ pressed }) => [styles.row, pressed && styles.rowPressed]}
    >
      <Icon name="folder" size={15} color={theme.color.textMuted} />
      <Text numberOfLines={1} style={styles.rowName}>
        {entry.name}
      </Text>
      <Icon name="chevron-right" size={11} color={theme.color.textFaint} />
    </HapticPressable>
  );
}

export function DirectoryScreen({
  machineId,
  onBack,
  onPick,
  title = '选择工作目录',
  backLabel = '返回新建任务',
}: DirectoryScreenProps): React.JSX.Element {
  const theme = useTheme();
  const styles = useStyles(makeStyles);
  const insets = useSafeAreaInsets();

  const { devices } = useDevices();
  const deviceName = useMemo(() => {
    const found = devices.find(item => item.machineId === machineId);
    const label = found?.displayName?.trim();
    return label || machineId || '执行设备';
  }, [devices, machineId]);

  const [page, setPage] = useState<DirectoryPage | null>(null);
  const [roots, setRoots] = useState<DirectoryChoice[]>([]);
  const [pathInput, setPathInput] = useState('');
  const [offsets, setOffsets] = useState<number[]>([FIRST_OFFSET]);
  const [pageIndex, setPageIndex] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<{ code: string; text: string } | null>(
    null,
  );

  const runtimeRef = useRef<SessionRuntime | null>(null);
  /** 请求序号：目录/页码切得快时，丢弃过期响应。 */
  const seqRef = useRef(0);
  /** 最近一次请求，供「重试」原样再来一遍。 */
  const lastRequest = useRef<ListDirectoriesParams>({ offset: FIRST_OFFSET });

  /**
   * 读一页目录。
   *
   * offset 为 0（含首屏与切换目录）时把分页游标重置回第一页；
   * 翻页时保留游标数组，只移动当前页号。
   */
  const load = useCallback(
    async (request: ListDirectoriesParams): Promise<void> => {
      const runtime = runtimeRef.current;
      if (!runtime) return;
      lastRequest.current = request;
      const seq = seqRef.current + 1;
      seqRef.current = seq;
      setLoading(true);
      setError(null);

      try {
        await ensureConnected(runtime);
        const next = await listDirectories(runtime.client, request);
        if (seq !== seqRef.current) return;
        setPage(next);
        setPathInput(next.path);
        setRoots(next.roots.slice(0, DIRECTORY_ROOTS_MAX));
        if ((request.offset ?? FIRST_OFFSET) === FIRST_OFFSET) {
          setOffsets([FIRST_OFFSET]);
          setPageIndex(0);
        }
      } catch (failure) {
        if (seq !== seqRef.current) return;
        const code = directoriesErrorCode(failure);
        log.warn('读取目录失败', { code, ...describeError(failure) });
        setPage(null);
        setError({ code, text: directoriesErrorText(code) });
      } finally {
        if (seq === seqRef.current) setLoading(false);
      }
    },
    [],
  );

  // 一条连接供本页所有请求复用；卸载时归还引用
  useEffect(() => {
    if (!machineId) {
      setLoading(false);
      setError({ code: 'no_machine', text: '没有可用的设备。' });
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

  const openPath = useCallback(
    (path: string) => {
      load({ path, offset: FIRST_OFFSET }).catch(() => undefined);
    },
    [load],
  );

  const openTyped = useCallback(() => {
    const target = expandHome(pathInput, homePath);
    if (!target) return;
    openPath(target);
  }, [openPath, homePath, pathInput]);

  const goNext = useCallback(() => {
    if (!page || page.nextOffset === null) return;
    const nextOffset = page.nextOffset;
    setOffsets(prev => [...prev.slice(0, pageIndex + 1), nextOffset]);
    setPageIndex(index => index + 1);
    load({
      path: page.path,
      offset: nextOffset,
      revision: page.revision,
    }).catch(() => undefined);
  }, [load, page, pageIndex]);

  const goPrev = useCallback(() => {
    if (!page || pageIndex === 0) return;
    const target = offsets[pageIndex - 1] ?? FIRST_OFFSET;
    setOffsets(prev => prev.slice(0, pageIndex));
    setPageIndex(index => Math.max(0, index - 1));
    load({ path: page.path, offset: target, revision: page.revision }).catch(
      () => undefined,
    );
  }, [load, offsets, page, pageIndex]);

  const retry = useCallback(() => {
    // 首屏失败时没有有效路径，重新走一次「主目录」
    load(lastRequest.current).catch(() => undefined);
  }, [load]);

  /** 只有「输入框里的路径已经载入成功」才允许选择，避免把拼错的路径带进会话。 */
  const landed =
    page !== null && !loading && expandHome(pathInput, homePath) === page.path;

  const hint = error
    ? error.text
    : landed
    ? title.includes('项目')
      ? '当前目录可直接作为项目文件夹。'
      : '当前目录可直接选为工作目录。'
    : '目录尚未打开，先按「打开」载入该路径才能选择。';

  return (
    <View style={styles.screen}>
      <View style={{ height: insets.top + theme.navHeight }}>
        <ScreenNav
          backTestID="directory-back"
          backLabel={backLabel}
          onBack={onBack}
          title={title}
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
            testID="directory-path"
            value={pathInput}
            onChangeText={setPathInput}
            onSubmitEditing={openTyped}
            placeholder="输入绝对路径，如 /Users/you/projects"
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
          accessibilityLabel="打开该路径"
          onPress={openTyped}
          style={({ pressed }) => [styles.open, pressed && styles.openPressed]}
        >
          <Text style={styles.openText}>打开</Text>
        </HapticPressable>
      </View>

      {roots.length > 0 ? (
        <FlatList
          testID="directory-roots"
          data={roots}
          horizontal
          keyExtractor={root => root.path}
          showsHorizontalScrollIndicator={false}
          style={styles.roots}
          contentContainerStyle={styles.rootsContent}
          renderItem={({ item }) => {
            const active = page?.path === item.path;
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
                <Text
                  style={[styles.rootText, active && styles.rootTextActive]}
                >
                  {item.home ? '主目录' : item.name}
                </Text>
              </HapticPressable>
            );
          }}
        />
      ) : null}

      <View style={styles.listWrap}>
        <View style={styles.list}>
          {loading ? (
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
              <Text style={styles.emptyTitle}>无法打开该目录</Text>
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
                <Text style={styles.retryText}>重试</Text>
              </HapticPressable>
            </View>
          ) : page && page.entries.length === 0 ? (
            <View testID="directory-empty" style={styles.empty}>
              <View style={styles.emptyIcon}>
                <Icon name="folder" size={17} color={theme.color.textMuted} />
              </View>
              <Text style={styles.emptyTitle}>此目录没有子文件夹</Text>
              <Text style={styles.emptyText}>
                可以直接把当前目录选作工作目录。
              </Text>
            </View>
          ) : page ? (
            <FlatList
              testID="directory-list"
              data={page.entries}
              keyExtractor={entry => entry.path}
              keyboardShouldPersistTaps="handled"
              renderItem={({ item }) => (
                <DirectoryRow
                  entry={item}
                  onPress={() => openPath(item.path)}
                />
              )}
            />
          ) : null}
        </View>
      </View>

      <View style={styles.pager}>
        <HapticPressable
          testID="directory-prev"
          accessibilityRole="button"
          accessibilityLabel="上一页"
          accessibilityState={{ disabled: pageIndex === 0 || loading }}
          disabled={pageIndex === 0 || loading}
          onPress={goPrev}
          style={({ pressed }) => [
            styles.pageButton,
            (pageIndex === 0 || loading) && styles.pageButtonDisabled,
            pressed && styles.pressed,
          ]}
        >
          <Text style={styles.pageButtonText}>上一页</Text>
        </HapticPressable>
        <Text style={styles.pageNumber} testID="directory-page">
          {pageLabel(pageIndex)}
        </Text>
        <HapticPressable
          testID="directory-next"
          accessibilityRole="button"
          accessibilityLabel="下一页"
          accessibilityState={{
            disabled: page?.nextOffset === null || loading,
          }}
          disabled={page?.nextOffset === null || loading}
          onPress={goNext}
          style={({ pressed }) => [
            styles.pageButton,
            (page?.nextOffset === null || loading) && styles.pageButtonDisabled,
            pressed && styles.pressed,
          ]}
        >
          <Text style={styles.pageButtonText}>下一页</Text>
        </HapticPressable>
      </View>

      {/* 底部固定区：导航栏让位由 App 根容器统一处理 */}
      <View style={styles.footer}>
        <Text style={styles.hint} testID="directory-hint">
          {hint}
        </Text>
        <View style={styles.footerRow}>
          <HapticPressable
            accessibilityRole="button"
            accessibilityLabel="取消选择"
            onPress={onBack}
            style={({ pressed }) => [styles.cancel, pressed && styles.pressed]}
          >
            <Text style={styles.cancelText}>取消</Text>
          </HapticPressable>
          <HapticPressable
            testID="directory-confirm"
            accessibilityRole="button"
            accessibilityLabel="选择此文件夹"
            accessibilityState={{ disabled: !landed }}
            disabled={!landed}
            onPress={() => {
              if (page) onPick(page.path);
            }}
            style={({ pressed }) => [
              styles.confirm,
              !landed && styles.confirmDisabled,
              pressed && landed && styles.confirmPressed,
            ]}
          >
            <Text
              style={[styles.confirmText, !landed && styles.confirmTextIdle]}
            >
              选择此文件夹
            </Text>
            <Icon
              name="check"
              size={12}
              strokeWidth={2}
              color={
                landed ? theme.color.primaryForeground : theme.color.textMuted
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

    pager: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: theme.space.sm + 2,
      paddingHorizontal: theme.space.md,
      paddingTop: theme.space.sm + 2,
    },
    pageButton: {
      height: 29,
      paddingHorizontal: theme.space.gap - 1,
      borderRadius: 9,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: theme.color.bgSubtle,
      borderWidth: theme.hairline,
      borderColor: theme.color.border,
    },
    pageButtonDisabled: { opacity: 0.35 },
    pageButtonText: {
      ...theme.typography.label,
      color: theme.color.textSecondary,
    },
    pageNumber: {
      ...theme.typography.caption,
      color: theme.color.textMuted,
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
    confirmDisabled: { backgroundColor: theme.color.bgPressed },
    confirmText: {
      ...theme.typography.label,
      color: theme.color.primaryForeground,
    },
    confirmTextIdle: { color: theme.color.textMuted },
  });

export default DirectoryScreen;
